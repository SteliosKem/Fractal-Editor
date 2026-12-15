//! Open Quickly (fuzzy file matching) and Find in Workspace (streamed text search).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Runtime, State};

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

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// Preview text for one line, plus UTF-16 ranges of the matches inside it.
fn preview(line: &str, byte_ranges: &[(usize, usize)]) -> (String, Vec<[usize; 2]>) {
    let indent = line.len() - line.trim_start().len();
    let first = byte_ranges[0].0;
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

fn run_search<R: Runtime>(app: AppHandle<R>, id: u64, root: PathBuf, regex: Regex) {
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
        let mut found = search_file(entry.path(), &regex);
        if found.is_empty() {
            continue;
        }
        if matches + found.len() > MAX_MATCHES {
            found.truncate(MAX_MATCHES - matches);
            truncated = true;
        }
        files += 1;
        matches += found.len();
        let relative = entry
            .path()
            .strip_prefix(&root)
            .map(|r| r.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();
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
    workspace: State<'_, Workspace>,
) -> Result<(), String> {
    let root = workspace.root().ok_or("Open a folder to search it.")?;
    let regex = build_regex(&options)?;
    CURRENT_SEARCH.store(id, Ordering::Relaxed);
    std::thread::spawn(move || run_search(app, id, root, regex));
    Ok(())
}

#[tauri::command]
pub fn cancel_search() {
    CURRENT_SEARCH.store(0, Ordering::Relaxed);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opts(query: &str, case_sensitive: bool, whole_word: bool, regex: bool) -> SearchOptions {
        SearchOptions {
            query: query.into(),
            case_sensitive,
            whole_word,
            regex,
        }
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
}
