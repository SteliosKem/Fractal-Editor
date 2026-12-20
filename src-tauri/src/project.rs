//! New Fractal projects, in the layout `Fractal create <name>` makes:
//!
//! ```text
//! <Name>/
//!   build_config.json   {"Architecture", "BuildPath": "build", "Name", "SourcePath": "src"}
//!   src/<Name>.frc      the main file (named after the project)
//!   build/
//!   .gitignore          build/
//! ```

use std::path::{Path, PathBuf};

use serde::Serialize;

/// Same as the compiler's `defaultArchitecture()`.
pub(crate) fn default_architecture() -> &'static str {
    if cfg!(windows) {
        "x86_64-intel-win"
    } else {
        "x86_64-intel-mac"
    }
}

/// The main file: its code outside `<define>` / `<external>` is the program
/// (like `Fractal create`'s sample). Every other .frc file in src/ is part
/// of the program too.
const MAIN_TEMPLATE: &str = r#"// {name} — a Fractal program.
// The code outside <define> and <external> is the program: it runs from the
// top, and `return n;` sets the exit code. Every other .frc file in src/ is
// part of it too: its definitions are visible here without imports, and its
// code is a function named after the file. The standard library ("Std": true
// in build_config.json) provides println, printf and the rest of std/.

println("Hello, Fractal!");
"#;

/// Project names become a file and a program name: keep them simple.
pub fn check_name(name: &str) -> Result<(), String> {
    let mut chars = name.chars();
    let first_ok = chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_');
    if name.is_empty() {
        return Err("Enter a project name.".into());
    }
    if !first_ok
        || !name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        || name.len() > 64
    {
        return Err("Use letters, digits, - and _, starting with a letter.".into());
    }
    Ok(())
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CreatedProject {
    folder: PathBuf,
    main_file: PathBuf,
    /// Asked for a Git repository but part of it didn't work (e.g. no
    /// user.name / user.email for the first commit): why.
    git_problem: Option<String>,
}

pub fn create(parent: &Path, name: &str) -> Result<CreatedProject, String> {
    check_name(name)?;
    if !parent.is_dir() {
        return Err(format!("{} isn't a folder.", parent.display()));
    }
    let folder = parent.join(name);
    if folder.exists() {
        return Err(format!("“{name}” already exists in {}.", parent.display()));
    }
    let write = || -> std::io::Result<PathBuf> {
        std::fs::create_dir(&folder)?;
        std::fs::create_dir(folder.join("src"))?;
        std::fs::create_dir(folder.join("build"))?;
        let config = serde_json::json!({
            "Architecture": default_architecture(),
            "BuildPath": "build",
            "Name": name,
            "SourcePath": "src",
            "Std": true,
        });
        std::fs::write(folder.join("build_config.json"), config.to_string())?;
        std::fs::write(folder.join(".gitignore"), "build/\n")?;
        let main = folder.join("src").join(format!("{name}.frc"));
        std::fs::write(&main, MAIN_TEMPLATE.replace("{name}", name))?;
        Ok(main)
    };
    match write() {
        Ok(main_file) => Ok(CreatedProject {
            folder,
            main_file,
            git_problem: None,
        }),
        Err(e) => {
            let _ = std::fs::remove_dir_all(&folder); // don't leave half a project
            Err(format!("Couldn't create the project: {e}"))
        }
    }
}

/// Make the project a Git repository with everything in a first commit.
/// The repository stays even if the commit fails (it's reported instead).
pub fn init_git(folder: &Path) -> Result<(), String> {
    crate::git::git_ok(folder, &["init", "--quiet"])?;
    crate::git::git_ok(folder, &["add", "--all"])?;
    crate::git::git_ok(folder, &["commit", "--quiet", "-m", "Initial commit"])
        .map(|_| ())
        .map_err(|e| format!("The repository was created, but the first commit failed: {e}"))
}

#[tauri::command]
pub async fn create_project(
    parent: PathBuf,
    name: String,
    git: Option<bool>,
) -> Result<CreatedProject, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut made = create(&parent, name.trim())?;
        if git.unwrap_or(false) {
            made.git_problem = init_git(&made.folder).err();
        }
        Ok(made)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A name that's free in `parent`: `MyProject`, `MyProject2`, …
#[tauri::command]
pub fn suggest_project_name(parent: PathBuf) -> String {
    (1..)
        .map(|n| {
            if n == 1 {
                "MyProject".to_string()
            } else {
                format!("MyProject{n}")
            }
        })
        .find(|name| !parent.join(name).exists())
        .unwrap()
}

/// The default place for new projects: ~/Documents if it exists, else home.
#[tauri::command]
pub fn default_project_location() -> Option<PathBuf> {
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)?;
    let documents = home.join("Documents");
    Some(if documents.is_dir() { documents } else { home })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fe-project-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn creates_the_compiler_layout() {
        let dir = temp("create");
        let made = create(&dir, "Hello").unwrap();
        assert_eq!(made.folder, dir.join("Hello"));
        assert_eq!(made.main_file, dir.join("Hello/src/Hello.frc"));
        let config: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(dir.join("Hello/build_config.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(config["Name"], "Hello");
        assert_eq!(config["SourcePath"], "src");
        assert_eq!(config["BuildPath"], "build");
        assert!(dir.join("Hello/build").is_dir());
        assert!(
            std::fs::read_to_string(&made.main_file)
                .unwrap()
                .contains("println(\"Hello, Fractal!\");")
        );
        assert!(
            create(&dir, "Hello")
                .unwrap_err()
                .contains("already exists")
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn initializes_git_with_a_first_commit() {
        let dir = temp("git");
        let made = create(&dir, "Hello").unwrap();
        // Give the test repo an identity (the user's global one may not exist here).
        crate::git::git_ok(&made.folder, &["init", "--quiet"]).unwrap();
        crate::git::git_ok(&made.folder, &["config", "user.email", "test@example.com"]).unwrap();
        crate::git::git_ok(&made.folder, &["config", "user.name", "Test"]).unwrap();
        crate::git::git_ok(&made.folder, &["config", "commit.gpgsign", "false"]).unwrap();
        init_git(&made.folder).unwrap();
        let log = crate::git::git_ok(&made.folder, &["log", "--format=%s"]).unwrap();
        assert_eq!(log.trim(), "Initial commit");
        let files = crate::git::git_ok(&made.folder, &["ls-files"]).unwrap();
        assert!(
            files.contains("src/Hello.frc")
                && files.contains("build_config.json")
                && files.contains(".gitignore")
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn checks_names() {
        assert!(check_name("my_app-2").is_ok());
        for bad in ["", "2fast", "a b", "../x", "x/y", "héllo"] {
            assert!(check_name(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn suggests_a_free_name() {
        let dir = temp("suggest");
        assert_eq!(suggest_project_name(dir.clone()), "MyProject");
        std::fs::create_dir(dir.join("MyProject")).unwrap();
        assert_eq!(suggest_project_name(dir.clone()), "MyProject2");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
