//! A project's packages (other people's Fractal code from git), through the
//! compiler: `Fractal packages --json` lists them with their files, `add`,
//! `remove` and `fetch` change them.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::fractal::{LibraryFile, run_in, search_dirs, usable_compiler};
use crate::fractal_project::project_for;

/// Cloning a large repository takes a while.
const GIT_TIMEOUT: Duration = Duration::from_secs(300);
const LIST_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Deserialize)]
struct Listed {
    name: String,
    git: String,
    rev: Option<String>,
    commit: Option<String>,
    #[serde(rename = "neededBy")]
    needed_by: Option<String>,
    #[serde(default)]
    fetched: bool,
    #[serde(default)]
    files: Vec<PathBuf>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Package {
    pub name: String,
    pub git: String,
    /// The tag, branch or commit asked for.
    pub rev: Option<String>,
    /// The commit fractal.lock pins.
    pub commit: Option<String>,
    /// The package that needs it, when the project doesn't list it itself.
    pub needed_by: Option<String>,
    pub fetched: bool,
    /// Its sources, for completion and Quick Help.
    pub files: Vec<LibraryFile>,
}

/// The packages of the project in `root`, its own first.
pub fn list_packages(compiler: &Path, root: &Path) -> Result<Vec<Package>, String> {
    let args = ["packages", "--json"].map(OsStr::new);
    let out = run_in(compiler, root, &args, LIST_TIMEOUT)?;
    let listed: Vec<Listed> = serde_json::from_str(out.stdout.trim()).map_err(|_| {
        "This compiler can't list packages: update it to manage them here.".to_string()
    })?;
    Ok(listed
        .into_iter()
        .map(|p| Package {
            name: p.name,
            git: p.git,
            rev: p.rev,
            commit: p.commit,
            needed_by: p.needed_by,
            fetched: p.fetched,
            files: p
                .files
                .into_iter()
                .filter_map(|path| {
                    let text = std::fs::read_to_string(&path).ok()?;
                    Some(LibraryFile { path, text })
                })
                .collect(),
        })
        .collect())
}

/// The compiler's arguments for a change to the packages.
fn change_args(action: &str, what: Option<&str>, rev: Option<&str>) -> Result<Vec<String>, String> {
    let given = |text: Option<&str>, name: &str| -> Result<Option<String>, String> {
        match text.map(str::trim).filter(|t| !t.is_empty()) {
            // The compiler would read it as an option.
            Some(t) if t.starts_with('-') => Err(format!("“{t}” isn't a {name}.")),
            t => Ok(t.map(str::to_string)),
        }
    };
    match action {
        "fetch" => Ok(vec!["fetch".into()]),
        "add" => {
            let url = given(what, "git URL")?.ok_or("Which repository? Enter its git URL.")?;
            let mut args = vec!["add".into(), url];
            if let Some(rev) = given(rev, "tag, branch or commit")? {
                args.extend(["--rev".into(), rev]);
            }
            Ok(args)
        }
        "remove" => {
            let name = given(what, "package")?.ok_or("Which package?")?;
            Ok(vec!["remove".into(), name])
        }
        _ => Err(format!("Unknown action {action}.")),
    }
}

/// Add, remove or fetch packages; what the compiler said.
pub fn change_packages(compiler: &Path, root: &Path, args: &[String]) -> Result<String, String> {
    if project_for(root).is_none_or(|p| p.root != root) {
        return Err(format!("{} isn't a Fractal project.", root.display()));
    }
    let args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
    let out = run_in(compiler, root, &args, GIT_TIMEOUT)?;
    let said = format!("{}{}", out.stdout, out.stderr).trim().to_string();
    if out.success { Ok(said) } else { Err(said) }
}

#[tauri::command]
pub async fn fractal_packages(root: PathBuf, setting: String) -> Result<Vec<Package>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        list_packages(&usable_compiler(&setting, &search_dirs())?, &root)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Product › Packages: `action` is add (`what` is the URL), remove (its name) or fetch.
#[tauri::command]
pub async fn fractal_packages_change(
    root: PathBuf,
    setting: String,
    action: String,
    what: Option<String>,
    rev: Option<String>,
) -> Result<String, String> {
    let args = change_args(&action, what.as_deref(), rev.as_deref())?;
    tauri::async_runtime::spawn_blocking(move || {
        change_packages(&usable_compiler(&setting, &search_dirs())?, &root, &args)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arguments_for_changes() {
        let args = |action, what, rev| change_args(action, what, rev);
        assert_eq!(args("fetch", None, None).unwrap(), ["fetch"]);
        assert_eq!(
            args("add", Some(" https://x/vec.git "), Some("v1")).unwrap(),
            ["add", "https://x/vec.git", "--rev", "v1"]
        );
        assert_eq!(
            args("add", Some("https://x/vec.git"), Some(" ")).unwrap(),
            ["add", "https://x/vec.git"]
        );
        assert_eq!(
            args("remove", Some("vec"), None).unwrap(),
            ["remove", "vec"]
        );
        // Nothing, or something the compiler would read as an option.
        assert!(args("add", Some("  "), None).is_err());
        assert!(args("add", Some("--name"), None).is_err());
        assert!(args("add", Some("https://x/vec.git"), Some("--name")).is_err());
        assert!(args("remove", None, None).is_err());
        assert!(args("build", None, None).is_err());
    }

    /// With the real compiler (FRACTAL_COMPILER) and git: add, list, remove.
    #[test]
    fn adds_lists_and_removes_a_package() {
        let Ok(compiler) = std::env::var("FRACTAL_COMPILER") else {
            return;
        };
        let compiler = PathBuf::from(compiler);
        let dir = std::env::temp_dir().join(format!("fe-packages-{}", std::process::id()));
        let (app, vec) = (dir.join("app"), dir.join("vec"));
        for d in [&app, &vec] {
            std::fs::create_dir_all(d.join("src")).unwrap();
        }
        std::fs::write(app.join("build_config.json"), r#"{"Name": "app"}"#).unwrap();
        std::fs::write(app.join("src/app.frc"), "return 0;\n").unwrap();
        let code = "<define>\nfn twice(n: i64): i64 { return n * 2; }\n<!define>\n";
        std::fs::write(vec.join("src/vec.frc"), code).unwrap();
        for args in [
            vec!["init", "-q"],
            vec!["add", "-A"],
            vec!["commit", "-q", "-m", "v1"],
        ] {
            let done = std::process::Command::new("git")
                .arg("-C")
                .arg(&vec)
                .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
                .args(args)
                .status()
                .unwrap();
            assert!(done.success());
        }
        assert_eq!(project_for(&app).unwrap().packages, None);
        if list_packages(&compiler, &app).is_err() {
            return; // an older compiler
        }
        let change = |action: &str, what: &str| {
            change_packages(
                &compiler,
                &app,
                &change_args(action, Some(what), None).unwrap(),
            )
        };
        let said = change("add", vec.to_str().unwrap()).unwrap();
        assert!(said.contains("Added vec"), "{said}");
        assert!(project_for(&app).unwrap().packages.is_some());
        let listed = list_packages(&compiler, &app).unwrap();
        assert_eq!(listed.len(), 1);
        assert!(listed[0].fetched && listed[0].commit.is_some());
        // git may check it out with Windows line endings.
        assert_eq!(listed[0].files[0].text.replace("\r\n", "\n"), code);
        // What goes wrong is said.
        assert!(
            change("add", vec.to_str().unwrap())
                .unwrap_err()
                .contains("already")
        );
        change("remove", "vec").unwrap();
        assert!(list_packages(&compiler, &app).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
