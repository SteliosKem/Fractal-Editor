//! Open Quickly (fuzzy file matching) and Find in Workspace (streamed text search).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use ignore::gitignore::{Gitignore, GitignoreBuilder};
use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Runtime, State};

use crate::history::{self, History, Source};
use crate::settings::SettingsStore;
use crate::text;
use crate::workspace::{Workspace, walker};

// ---------- Open Quickly ----------

#[derive(Serialize, Debug)]
pub struct QuickOpenMatch {
    path: PathBuf,
    relative: String,
    /// Char indices into `relative` that matched (for highlighting).
    indices: Vec<u32>,
}

/// Best fuzzy matches for `query` among `files`, best first.
pub fn fuzzy_match(files: &[String], query: &str, limit: usize) -> Vec<(String, Vec<u32>)> {
    let mut matcher = Matcher::new(Config::DEFAULT.match_paths());
    let pattern = Pattern::parse(query, CaseMatching::Smart, Normalization::Smart);
    let mut buf = Vec::new();

    let mut scored: Vec<(u32, &String)> = files
        .iter()
        .filter_map(|f| {
            pattern
                .score(Utf32Str::new(f, &mut buf), &mut matcher)
                .map(|s| (s, f))
        })
        .collect();
    // Higher score first; among equals, shorter (shallower) paths first.
    scored.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then(a.1.len().cmp(&b.1.len()))
            .then(a.1.cmp(b.1))
    });
    scored.truncate(limit);

    scored
        .into_iter()
        .map(|(_, f)| {
            let mut indices = Vec::new();
            pattern.indices(Utf32Str::new(f, &mut buf), &mut matcher, &mut indices);
            indices.sort_unstable();
            indices.dedup();
            (f.clone(), indices)
        })
        .collect()
}

/// Workspace files with this extension (not ignored), absolute; for the
/// symbol index. At most `limit`.
#[tauri::command]
pub fn workspace_files(
    extension: String,
    limit: usize,
    workspace: State<'_, Workspace>,
) -> Vec<PathBuf> {
    let Some((root, files)) = workspace.files() else {
        return Vec::new();
    };
    let suffix = format!(".{}", extension.to_lowercase());
    files
        .iter()
        .filter(|f| f.to_lowercase().ends_with(&suffix))
        .take(limit)
        .map(|f| root.join(f))
        .collect()
}

#[tauri::command]
pub async fn quick_open(
    query: String,
    limit: usize,
    workspace: State<'_, Workspace>,
) -> Result<Vec<QuickOpenMatch>, String> {
    let Some((root, files)) = workspace.files() else {
        return Ok(Vec::new());
    };
    if query.trim().is_empty() {
        return Ok(Vec::new());
    }
    Ok(fuzzy_match(&files, &query, limit.min(200))
        .into_iter()
        .map(|(relative, indices)| QuickOpenMatch {
            path: root.join(&relative),
            relative,
            indices,
        })
        .collect())
}

// ---------- Find in Workspace ----------

/// Stop after this many matching lines.
const MAX_MATCHES: usize = 5_000;
/// Skip files larger than this.
const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;
/// Send accumulated results at least this often.
const FLUSH_EVERY: Duration = Duration::from_millis(80);
/// Longest preview shown for a matching line (UTF-16 units, roughly).
const PREVIEW_LEN: usize = 240;
/// Context kept before the first match when the line is long.
const PREVIEW_CONTEXT: usize = 40;

/// The search that's allowed to keep running; anything else stops.
static CURRENT_SEARCH: AtomicU64 = AtomicU64::new(0);

#[derive(Deserialize, Clone)]
pub struct SearchOptions {
    query: String,
    case_sensitive: bool,
    whole_word: bool,
    regex: bool,
    /// Only files matching these patterns ("*.frc, src/"); all when empty.
    #[serde(default)]
    include: String,
    /// Not files matching these ("Tests/, *.gen.*").
    #[serde(default)]
    exclude: String,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct LineMatch {
    /// 1-based line number.
    line: usize,
    /// UTF-16 column range of the first match in the line (for selecting it).
    col: usize,
    col_end: usize,
    preview: String,
    /// UTF-16 ranges of every match within `preview`.
    ranges: Vec<[usize; 2]>,
}

#[derive(Serialize)]
pub struct FileMatches {
    path: PathBuf,
    relative: String,
    matches: Vec<LineMatch>,
}

#[derive(Serialize, Clone)]
struct SearchResults<'a> {
    id: u64,
    files: &'a [FileMatches],
}

#[derive(Serialize, Clone)]
struct SearchDone {
    id: u64,
    files: usize,
    matches: usize,
    truncated: bool,
    cancelled: bool,
}

pub fn build_regex(options: &SearchOptions) -> Result<Regex, String> {
    let mut pattern = if options.regex {
        options.query.clone()
    } else {
        regex::escape(&options.query)
    };
    if options.whole_word {
        pattern = format!(r"\b(?:{pattern})\b");
    }
    RegexBuilder::new(&pattern)
        .case_insensitive(!options.case_sensitive)
        .build()
        .map_err(|e| format!("Invalid regular expression: {e}"))
}

/// Which files a search looks in: the "files to include" / "exclude" fields.
/// Patterns are .gitignore's: `*.frc` and `Tests` match at any depth, a
/// folder means everything in it, and one with a slash inside (`src/ui`)
/// starts at the workspace. `!pattern` among the included ones excludes.
#[derive(Debug)]
pub struct FileFilter {
    include: Option<Gitignore>,
    exclude: Gitignore,
}

/// Comma-separated patterns; commas in braces (`*.{c,h}`) don't separate.
fn split_patterns(text: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    let mut depth = 0usize;
    for c in text.chars() {
        match c {
            '{' => depth += 1,
            '}' => depth = depth.saturating_sub(1),
            _ => {}
        }
        if c == ',' && depth == 0 {
            out.push(String::new());
        } else {
            // Windows paths work too (there's no use for escapes here).
            out.last_mut()
                .unwrap()
                .push(if c == '\\' { '/' } else { c });
        }
    }
    out.iter()
        .map(|p| p.trim())
        .map(|p| p.strip_prefix("./").unwrap_or(p).to_string())
        .filter(|p| !p.is_empty() && p != "!")
        .collect()
}

fn matcher(patterns: &[String]) -> Result<Gitignore, String> {
    // Relative to the workspace, which paths are given relative to.
    let mut builder = GitignoreBuilder::new("");
    let _ = builder.case_insensitive(true);
    for pattern in patterns {
        // "#" would start a comment, and "!" is dealt with by the caller.
        let line = match pattern.strip_prefix('#') {
            Some(rest) => format!("\\#{rest}"),
            None => pattern.clone(),
        };
        builder
            .add_line(None, &line)
            .map_err(|_| format!("Invalid file pattern: {pattern}"))?;
    }
    builder
        .build()
        .map_err(|e| format!("Invalid file pattern: {e}"))
}

impl FileFilter {
    pub fn new(include: &str, exclude: &str) -> Result<Self, String> {
        let (negated, included): (Vec<_>, Vec<_>) = split_patterns(include)
            .into_iter()
            .partition(|p| p.starts_with('!'));
        let excluded: Vec<String> = split_patterns(exclude)
            .into_iter()
            .chain(negated)
            .map(|p| p.trim_start_matches('!').trim().to_string())
            .filter(|p| !p.is_empty())
            .collect();
        Ok(Self {
            include: if included.is_empty() {
                None
            } else {
                Some(matcher(&included)?)
            },
            exclude: matcher(&excluded)?,
        })
    }

    /// Whether to search the file at `relative` (to the workspace).
    pub fn allows(&self, relative: &Path) -> bool {
        let hit = |m: &Gitignore| m.matched_path_or_any_parents(relative, false).is_ignore();
        self.include.as_ref().is_none_or(hit) && !hit(&self.exclude)
    }
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// Preview text for one line, plus UTF-16 ranges of the matches inside it.
fn preview(line: &str, byte_ranges: &[(usize, usize)]) -> (String, Vec<[usize; 2]>) {
    let first = byte_ranges[0].0;
    // The indentation is dropped, unless the match is in it.
    let indent = (line.len() - line.trim_start().len()).min(first);
    let mut start = indent;
    let mut prefix = "";
    if utf16_len(&line[indent..first]) > PREVIEW_CONTEXT + 20 {
        start = line
            .floor_char_boundary(first.saturating_sub(PREVIEW_CONTEXT))
            .max(indent);
        prefix = "…";
    }
    let mut end = line.len();
    if utf16_len(&line[start..]) > PREVIEW_LEN {
        end = line.ceil_char_boundary((start + PREVIEW_LEN).min(line.len()));
    }
    let text = format!("{prefix}{}", &line[start..end]);
    let offset = utf16_len(prefix);
    let ranges = byte_ranges
        .iter()
        .filter(|(s, _)| *s >= start && *s < end)
        .map(|&(s, e)| {
            let from = offset + utf16_len(&line[start..s]);
            [from, from + utf16_len(&line[s..e.min(end)])]
        })
        .collect();
    (text, ranges)
}

/// All matching lines of `text`.
pub fn search_text(text: &str, regex: &Regex) -> Vec<LineMatch> {
    let mut out = Vec::new();
    for (i, raw) in text.split('\n').enumerate() {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        let ranges: Vec<(usize, usize)> = regex
            .find_iter(line)
            .filter(|m| !m.is_empty())
            .map(|m| (m.start(), m.end()))
            .collect();
        if ranges.is_empty() {
            continue;
        }
        let (preview, preview_ranges) = preview(line, &ranges);
        out.push(LineMatch {
            line: i + 1,
            col: utf16_len(&line[..ranges[0].0]),
            col_end: utf16_len(&line[..ranges[0].1]),
            preview,
            ranges: preview_ranges,
        });
    }
    out
}

fn search_file(path: &Path, regex: &Regex) -> Vec<LineMatch> {
    let too_big = std::fs::metadata(path)
        .map(|m| m.len() > MAX_FILE_BYTES)
        .unwrap_or(true);
    if too_big {
        return Vec::new();
    }
    let Ok(bytes) = std::fs::read(path) else {
        return Vec::new();
    };
    match text::decode(&bytes) {
        Ok((text, _)) => search_text(&text, regex),
        Err(_) => Vec::new(), // binary
    }
}

fn run_search<R: Runtime>(
    app: AppHandle<R>,
    id: u64,
    root: PathBuf,
    regex: Regex,
    filter: FileFilter,
    unsaved: std::collections::HashMap<PathBuf, String>,
) {
    let live = || CURRENT_SEARCH.load(Ordering::Relaxed) == id;
    let mut pending: Vec<FileMatches> = Vec::new();
    let mut last_flush = Instant::now();
    let (mut files, mut matches, mut truncated) = (0, 0, false);

    let flush = |pending: &mut Vec<FileMatches>| {
        if !pending.is_empty() {
            let _ = app.emit("search-results", SearchResults { id, files: pending });
            pending.clear();
        }
    };

    for entry in walker(&root).filter_map(Result::ok) {
        if !live() {
            break;
        }
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        let Ok(relative) = entry.path().strip_prefix(&root) else {
            continue;
        };
        if !filter.allows(relative) {
            continue;
        }
        // Files with unsaved edits are searched as the editor has them.
        let mut found = match unsaved.get(entry.path()) {
            Some(text) => search_text(text, &regex),
            None => search_file(entry.path(), &regex),
        };
        if found.is_empty() {
            continue;
        }
        if matches + found.len() > MAX_MATCHES {
            found.truncate(MAX_MATCHES - matches);
            truncated = true;
        }
        files += 1;
        matches += found.len();
        let relative = relative.to_string_lossy().replace('\\', "/");
        pending.push(FileMatches {
            path: entry.path().to_path_buf(),
            relative,
            matches: found,
        });
        if truncated {
            break;
        }
        if last_flush.elapsed() >= FLUSH_EVERY {
            flush(&mut pending);
            last_flush = Instant::now();
        }
    }

    let cancelled = !live();
    if !cancelled {
        flush(&mut pending);
    }
    let _ = app.emit(
        "search-done",
        SearchDone {
            id,
            files,
            matches,
            truncated,
            cancelled,
        },
    );
}

/// Start a workspace search. Results stream as `search-results` events and
/// finish with `search-done`; starting another search (or cancelling) stops it.
#[tauri::command]
pub fn search_workspace<R: Runtime>(
    app: AppHandle<R>,
    id: u64,
    options: SearchOptions,
    unsaved: Option<std::collections::HashMap<PathBuf, String>>,
    workspace: State<'_, Workspace>,
) -> Result<(), String> {
    let root = workspace.root().ok_or("Open a folder to search it.")?;
    let regex = build_regex(&options)?;
    let filter = FileFilter::new(&options.include, &options.exclude)?;
    CURRENT_SEARCH.store(id, Ordering::Relaxed);
    let unsaved = unsaved.unwrap_or_default();
    std::thread::spawn(move || run_search(app, id, root, regex, filter, unsaved));
    Ok(())
}

#[tauri::command]
pub fn cancel_search() {
    CURRENT_SEARCH.store(0, Ordering::Relaxed);
}

// ---------- Replace ----------

/// Replace matches in `text`, line by line (so results line up with what the
/// search showed). Only lines in `lines` (1-based) when given. Empty matches
/// are skipped, as in search. With `expand`, `$1` / `${name}` in the
/// replacement refer to regex groups. Returns the new text and the count.
pub fn replace_text(
    text: &str,
    regex: &Regex,
    replacement: &str,
    expand: bool,
    lines: Option<&[usize]>,
) -> (String, usize) {
    let mut out = String::with_capacity(text.len());
    let mut count = 0;
    for (i, chunk) in text.split_inclusive('\n').enumerate() {
        let body_end = chunk.len() - chunk.strip_suffix('\n').map_or(0, |_| 1);
        let body_end = if chunk[..body_end].ends_with('\r') {
            body_end - 1
        } else {
            body_end
        };
        let (body, ending) = chunk.split_at(body_end);
        if lines.is_some_and(|l| !l.contains(&(i + 1))) {
            out.push_str(chunk);
            continue;
        }
        let mut last = 0;
        for caps in regex.captures_iter(body) {
            let m = caps.get(0).unwrap();
            if m.is_empty() {
                continue;
            }
            out.push_str(&body[last..m.start()]);
            if expand {
                caps.expand(replacement, &mut out);
            } else {
                out.push_str(replacement);
            }
            last = m.end();
            count += 1;
        }
        out.push_str(&body[last..]);
        out.push_str(ending);
    }
    (out, count)
}

#[derive(Deserialize, Clone)]
pub struct ReplaceOptions {
    #[serde(flatten)]
    search: SearchOptions,
    replacement: String,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Replaced {
    text: String,
    count: usize,
}

/// Replace in a text the editor holds (an open file): same rules as search.
#[tauri::command]
pub fn replace_in_text(
    text: String,
    options: ReplaceOptions,
    lines: Option<Vec<usize>>,
) -> Result<Replaced, String> {
    let regex = build_regex(&options.search)?;
    let (text, count) = replace_text(
        &text,
        &regex,
        &options.replacement,
        options.search.regex,
        lines.as_deref(),
    );
    Ok(Replaced { text, count })
}

#[derive(Deserialize)]
pub struct FileToReplace {
    path: PathBuf,
    /// Only these lines (1-based); all when absent.
    lines: Option<Vec<usize>>,
}

#[derive(Serialize, Debug)]
pub struct FileReplaced {
    path: PathBuf,
    count: usize,
    error: Option<String>,
}

/// A file on disk before and after a replacement.
#[derive(Default)]
struct Replacement {
    before: Vec<u8>,
    bytes: Vec<u8>,
    /// The new text, with `\n` line endings.
    text: String,
}

fn replace_file(
    file: &FileToReplace,
    regex: &Regex,
    options: &ReplaceOptions,
) -> Result<(usize, Replacement), String> {
    let before = std::fs::read(&file.path).map_err(|e| e.to_string())?;
    let (text, encoding) = text::decode(&before).map_err(|_| "not a text file".to_string())?;
    let (new, count) = replace_text(
        &text,
        regex,
        &options.replacement,
        options.search.regex,
        file.lines.as_deref(),
    );
    if count == 0 {
        return Ok((0, Replacement::default()));
    }
    let bytes = text::encode(&new, encoding)?;
    let mut tmp = file.path.clone().into_os_string();
    tmp.push(".fractal-tmp");
    let tmp = PathBuf::from(tmp);
    std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &file.path).map_err(|e| e.to_string())?;
    let replacement = Replacement {
        before,
        bytes,
        text: text::normalize_line_endings(&new).0,
    };
    Ok((count, replacement))
}

/// Replace in files on disk (ones not open in the editor), keeping each
/// file's encoding and line endings.
#[tauri::command]
pub fn replace_in_files(
    files: Vec<FileToReplace>,
    options: ReplaceOptions,
    watcher: State<'_, crate::watch::FileWatcher>,
    history: State<'_, History>,
    settings: State<'_, SettingsStore>,
) -> Result<Vec<FileReplaced>, String> {
    let regex = build_regex(&options.search)?;
    Ok(files
        .iter()
        .map(|file| match replace_file(file, &regex, &options) {
            Ok((count, new)) => {
                if count > 0 {
                    watcher.record(&file.path, &new.bytes);
                    // Undo can't bring these back; the local history can.
                    history::record_save(
                        &history,
                        &settings,
                        &file.path,
                        Some(&new.before),
                        &new.text,
                        Source::Replaced,
                    );
                }
                FileReplaced {
                    path: file.path.clone(),
                    count,
                    error: None,
                }
            }
            Err(e) => FileReplaced {
                path: file.path.clone(),
                count: 0,
                error: Some(e),
            },
        })
        .collect())
}

#[cfg(test)]
mod tests {
    #[test]
    fn replaces_literally_keeping_line_endings() {
        let re = build_regex(&opts("a.b", false, false, false)).unwrap();
        let (out, n) = replace_text("a.b axb\r\nA.B\nend", &re, "$1", false, None);
        assert_eq!(out, "$1 axb\r\n$1\nend");
        assert_eq!(n, 2);
    }

    #[test]
    fn expands_groups_in_regex_mode_and_respects_lines() {
        let re = build_regex(&opts(r"(\w+)=(\d+)", true, false, true)).unwrap();
        let text = "x=1 y=2\nz=3\n";
        assert_eq!(
            replace_text(text, &re, "$2=$1", true, None),
            ("1=x 2=y\n3=z\n".to_string(), 3)
        );
        assert_eq!(
            replace_text(text, &re, "$2=$1", true, Some(&[2])),
            ("x=1 y=2\n3=z\n".to_string(), 1)
        );
    }

    #[test]
    fn whole_words_and_empty_matches() {
        let re = build_regex(&opts("let", true, true, false)).unwrap();
        assert_eq!(
            replace_text("let letter = let;", &re, "var", false, None).0,
            "var letter = var;"
        );
        let empty = build_regex(&opts("x*", true, false, true)).unwrap();
        assert_eq!(
            replace_text("ab", &empty, "!", true, None),
            ("ab".to_string(), 0)
        );
    }

    #[test]
    fn replaces_in_files_keeping_encoding() {
        let dir = std::env::temp_dir().join(format!("fe-replace-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let utf16 = dir.join("a.txt");
        let mut bytes = vec![0xFF, 0xFE];
        for unit in "foo\r\nfoo".encode_utf16() {
            bytes.extend(unit.to_le_bytes());
        }
        std::fs::write(&utf16, &bytes).unwrap();
        let options = ReplaceOptions {
            search: opts("foo", true, false, false),
            replacement: "bär".into(),
        };
        let regex = build_regex(&options.search).unwrap();
        let (count, _) = replace_file(
            &FileToReplace {
                path: utf16.clone(),
                lines: None,
            },
            &regex,
            &options,
        )
        .unwrap();
        assert_eq!(count, 2);
        let (text, encoding) = text::decode(&std::fs::read(&utf16).unwrap()).unwrap();
        assert_eq!(text, "bär\r\nbär");
        assert!(matches!(encoding, text::Encoding::Utf16Le));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    use super::*;

    fn opts(query: &str, case_sensitive: bool, whole_word: bool, regex: bool) -> SearchOptions {
        SearchOptions {
            query: query.into(),
            case_sensitive,
            whole_word,
            regex,
            include: String::new(),
            exclude: String::new(),
        }
    }

    #[test]
    fn filters_files_by_pattern() {
        let files = [
            "main.frc",
            "src/app.frc",
            "src/ui/view.h",
            "Tests/app.frc",
            "docs/src/notes.md",
        ];
        let kept = |include: &str, exclude: &str| {
            let filter = FileFilter::new(include, exclude).unwrap();
            files
                .into_iter()
                .filter(|f| filter.allows(Path::new(f)))
                .collect::<Vec<_>>()
        };
        assert_eq!(kept("", ""), files);
        assert_eq!(
            kept("*.frc", ""),
            ["main.frc", "src/app.frc", "Tests/app.frc"]
        );
        assert_eq!(kept("*.frc", "tests/"), ["main.frc", "src/app.frc"]);
        assert_eq!(kept("*.frc, !Tests/", ""), ["main.frc", "src/app.frc"]);
        assert_eq!(kept("*.{h,md}", ""), ["src/ui/view.h", "docs/src/notes.md"]);
        assert_eq!(kept("src\\ui", ""), ["src/ui/view.h"]);
        assert_eq!(kept("./src/ui", ""), ["src/ui/view.h"]);
        assert_eq!(
            kept("src", ""),
            ["src/app.frc", "src/ui/view.h", "docs/src/notes.md"]
        );
        assert_eq!(kept(" , ", "*"), Vec::<&str>::new());
        assert!(FileFilter::new("a{b", "").unwrap_err().contains("a{b"));
    }

    #[test]
    fn fuzzy_prefers_file_names_and_highlights() {
        let files: Vec<String> = [
            "src/main.ts",
            "src/ui/tabs.ts",
            "docs/maintenance.md",
            "src/editor/tabbed.ts",
        ]
        .map(String::from)
        .into();
        let results = fuzzy_match(&files, "tabs", 10);
        assert_eq!(results[0].0, "src/ui/tabs.ts");
        assert_eq!(results[0].1, vec![7, 8, 9, 10]);
        assert!(fuzzy_match(&files, "zzz", 10).is_empty());
    }

    #[test]
    fn literal_search_escapes_and_respects_case() {
        let text = "let a = b.c;\nLET A = B.C;\nletter\n";
        let insensitive = build_regex(&opts("b.c", false, false, false)).unwrap();
        assert_eq!(
            search_text(text, &insensitive)
                .iter()
                .map(|m| m.line)
                .collect::<Vec<_>>(),
            [1, 2]
        );
        let sensitive = build_regex(&opts("let", true, false, false)).unwrap();
        assert_eq!(
            search_text(text, &sensitive)
                .iter()
                .map(|m| m.line)
                .collect::<Vec<_>>(),
            [1, 3]
        );
    }

    #[test]
    fn whole_word_and_regex() {
        let text = "let letter = 1\n";
        let word = build_regex(&opts("let", true, true, false)).unwrap();
        assert_eq!(search_text(text, &word)[0].ranges, vec![[0, 3]]);
        let re = build_regex(&opts(r"\d+", true, false, true)).unwrap();
        assert_eq!(search_text(text, &re)[0].col, 13);
        assert!(build_regex(&opts("(", true, false, true)).is_err());
    }

    #[test]
    fn columns_are_utf16_and_preview_is_trimmed() {
        let text = "    const 𝄞 = \"match\"; // match\r\n";
        let re = build_regex(&opts("match", true, false, false)).unwrap();
        let m = &search_text(text, &re)[0];
        assert_eq!(m.line, 1);
        // `    const 𝄞 = "` is 16 UTF-16 units (𝄞 is a surrogate pair).
        assert_eq!((m.col, m.col_end), (16, 21));
        assert_eq!(m.preview, "const 𝄞 = \"match\"; // match");
        assert_eq!(m.ranges, vec![[12, 17], [23, 28]]);
    }

    #[test]
    fn long_lines_are_windowed_around_the_match() {
        let line = format!("{}needle{}", "x".repeat(500), "y".repeat(500));
        let re = build_regex(&opts("needle", true, false, false)).unwrap();
        let m = &search_text(&line, &re)[0];
        assert!(m.preview.starts_with('…'));
        assert!(m.preview.encode_utf16().count() <= PREVIEW_LEN + 1);
        let [s, e] = m.ranges[0];
        let units: Vec<u16> = m.preview.encode_utf16().collect();
        assert_eq!(String::from_utf16(&units[s..e]).unwrap(), "needle");
    }

    #[test]
    fn finds_matches_inside_the_indentation() {
        let re = build_regex(&opts(r"^\s+", true, false, true)).unwrap();
        let m = &search_text("    let x\n", &re)[0];
        assert_eq!((m.col, m.col_end), (0, 4));
        assert_eq!(
            (m.preview.as_str(), &m.ranges[..]),
            ("    let x", &[[0, 4]][..])
        );
    }
}
