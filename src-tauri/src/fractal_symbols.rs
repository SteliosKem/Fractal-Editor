//! The compiler's `--symbols` output: every definition (with its type,
//! signature and, for classes, memory layout), every reference to one, and
//! the type of every name in an expression. Positions become the editor's
//! (line, UTF-16 column, length) in the file they're in.

use std::collections::HashMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::fractal::{JsonRange, locate};

#[derive(Deserialize)]
struct Document {
    #[serde(default)]
    symbols: Option<JsonSymbols>,
}

#[derive(Deserialize, Default)]
struct JsonSymbols {
    #[serde(default)]
    definitions: Vec<JsonDefinition>,
    #[serde(default)]
    references: Vec<JsonReference>,
    #[serde(default)]
    types: Vec<JsonType>,
}

#[derive(Deserialize)]
struct JsonDefinition {
    id: usize,
    kind: String,
    name: String,
    #[serde(default, rename = "type")]
    ty: Option<String>,
    #[serde(default)]
    signature: Option<String>,
    #[serde(default)]
    container: Option<String>,
    #[serde(default)]
    overrides: Option<usize>,
    #[serde(default)]
    private: bool,
    #[serde(default)]
    external: bool,
    #[serde(default)]
    file: Option<String>,
    #[serde(default)]
    range: Option<JsonRange>,
    #[serde(default)]
    layout: Option<serde_json::Value>,
    /// The `///` comment above it (compilers that report it).
    #[serde(default)]
    doc: Option<String>,
}

#[derive(Deserialize)]
struct JsonReference {
    file: String,
    range: JsonRange,
    definition: usize,
}

#[derive(Deserialize)]
struct JsonType {
    file: String,
    range: JsonRange,
    #[serde(rename = "type")]
    ty: String,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct SymbolDefinition {
    id: usize,
    kind: String,
    name: String,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    ty: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    signature: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    container: Option<String>,
    /// The method this one overrides in a parent class.
    #[serde(skip_serializing_if = "Option::is_none")]
    overrides: Option<usize>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    private: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    external: bool,
    /// Where it's defined (the file, `null` for the buffer itself when it has
    /// no path); absent for definitions without a place in a source.
    #[serde(skip_serializing_if = "Option::is_none")]
    place: Option<Place>,
    #[serde(skip_serializing_if = "Option::is_none")]
    layout: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    doc: Option<String>,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct Place {
    path: Option<PathBuf>,
    /// 1-based line; UTF-16 column and length.
    line: usize,
    col: usize,
    len: usize,
}

/// A name in a file: what it refers to (`definition`) and/or its type.
#[derive(Serialize, Debug, PartialEq)]
pub struct Name {
    line: usize,
    col: usize,
    len: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    definition: Option<usize>,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    ty: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct FileSymbols {
    path: Option<PathBuf>,
    names: Vec<Name>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Symbols {
    definitions: Vec<SymbolDefinition>,
    files: Vec<FileSymbols>,
}

/// A source the compiler saw: its path in the editor (None for an unsaved
/// buffer) and the text it compiled.
pub struct Source<'a> {
    pub path: Option<PathBuf>,
    pub text: &'a str,
}

/// The `symbols` object of the compiler's JSON on stdout, if it has one.
/// `which` says which of `sources` a reported file is (None: not ours).
pub fn read_symbols(
    stdout: &str,
    sources: &[Source],
    which: impl Fn(&str) -> Option<usize>,
) -> Option<Symbols> {
    let doc: Document = serde_json::from_str(stdout.trim()).ok()?;
    let json = doc.symbols?;
    // Definitions in files outside the sources the editor sent (the standard
    // library): read them from disk, so they have a place to jump to.
    let mut library: HashMap<String, String> = HashMap::new();
    for d in &json.definitions {
        let Some(file) = d.file.as_deref() else {
            continue;
        };
        if which(file).is_some() || library.contains_key(file) || !file.ends_with(".frc") {
            continue;
        }
        if let Ok(text) = std::fs::read_to_string(file) {
            library.insert(file.to_string(), text);
        }
    }
    let library_place = |file: &str, range: &JsonRange| -> Option<Place> {
        let text = library.get(file)?;
        let (line, col, len) = locate(text, range);
        Some(Place {
            path: Some(PathBuf::from(file)),
            line,
            col,
            len,
        })
    };
    let place = |file: &str, range: &JsonRange| -> Option<(usize, Place)> {
        let index = which(file)?;
        let source = &sources[index];
        let (line, col, len) = locate(source.text, range);
        Some((
            index,
            Place {
                path: source.path.clone(),
                line,
                col,
                len,
            },
        ))
    };
    let definitions = json
        .definitions
        .into_iter()
        .map(|d| SymbolDefinition {
            place: d
                .file
                .as_deref()
                .zip(d.range.as_ref())
                .and_then(|(f, r)| place(f, r).map(|(_, p)| p).or_else(|| library_place(f, r))),
            id: d.id,
            kind: d.kind,
            name: d.name,
            ty: d.ty,
            signature: d.signature,
            container: d.container,
            overrides: d.overrides,
            private: d.private,
            external: d.external,
            layout: d.layout,
            doc: d.doc,
        })
        .collect();

    // References and types of the same name are merged into one entry.
    let mut names: Vec<HashMap<(usize, usize), Name>> =
        sources.iter().map(|_| HashMap::new()).collect();
    for r in &json.references {
        if let Some((index, p)) = place(&r.file, &r.range) {
            names[index]
                .entry((p.line, p.col))
                .or_insert(Name {
                    line: p.line,
                    col: p.col,
                    len: p.len,
                    definition: None,
                    ty: None,
                })
                .definition = Some(r.definition);
        }
    }
    for t in &json.types {
        if let Some((index, p)) = place(&t.file, &t.range) {
            names[index]
                .entry((p.line, p.col))
                .or_insert(Name {
                    line: p.line,
                    col: p.col,
                    len: p.len,
                    definition: None,
                    ty: None,
                })
                .ty = Some(t.ty.clone());
        }
    }
    let files = sources
        .iter()
        .zip(names)
        .map(|(source, names)| {
            let mut names: Vec<Name> = names.into_values().collect();
            names.sort_by_key(|n| (n.line, n.col));
            FileSymbols {
                path: source.path.clone(),
                names,
            }
        })
        .collect();
    Some(Symbols { definitions, files })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_definitions_references_and_types_per_file() {
        let app = "let v = Vec { x: 3 };\nreturn v.x;\n";
        let lib = "<define>\nclass Vec { public x: i32; }\n<!define>\n";
        let json = serde_json::json!({
            "version": 1, "success": true, "diagnostics": [],
            "symbols": {
                "definitions": [
                    {"id": 0, "kind": "class", "name": "Vec", "file": "/t/src/lib.frc",
                     "range": {"start": {"offset": 15}, "end": {"offset": 18}},
                     "layout": {"size": 4, "alignment": 4, "fields": []}, "doc": "A vector."},
                    {"id": 1, "kind": "field", "name": "x", "type": "i32", "container": "Vec", "file": "/t/src/lib.frc",
                     "range": {"start": {"offset": 28}, "end": {"offset": 29}}},
                    {"id": 2, "kind": "local", "name": "v", "type": "Vec", "overrides": 1, "file": "/t/src/app.frc",
                     "range": {"start": {"offset": 4}, "end": {"offset": 5}}},
                    {"id": 3, "kind": "function", "name": "puts", "file": null, "range": null}
                ],
                "references": [
                    {"file": "/t/src/app.frc", "range": {"start": {"offset": 8}, "end": {"offset": 11}}, "definition": 0},
                    {"file": "/t/src/app.frc", "range": {"start": {"offset": 29}, "end": {"offset": 30}}, "definition": 2},
                    {"file": "/t/src/app.frc", "range": {"start": {"offset": 31}, "end": {"offset": 32}}, "definition": 1},
                    {"file": "/elsewhere.frc", "range": {"start": {"offset": 0}, "end": {"offset": 1}}, "definition": 1}
                ],
                "types": [
                    {"file": "/t/src/app.frc", "range": {"start": {"offset": 29}, "end": {"offset": 30}}, "type": "Vec"},
                    {"file": "/t/src/app.frc", "range": {"start": {"offset": 31}, "end": {"offset": 32}}, "type": "i32"}
                ]
            }
        })
        .to_string();
        let sources = [
            Source {
                path: Some("/p/src/app.frc".into()),
                text: app,
            },
            Source {
                path: Some("/p/src/lib.frc".into()),
                text: lib,
            },
        ];
        let symbols = read_symbols(&json, &sources, |f| match f {
            "/t/src/app.frc" => Some(0),
            "/t/src/lib.frc" => Some(1),
            _ => None,
        })
        .unwrap();
        let vec = &symbols.definitions[0];
        assert_eq!(
            vec.place,
            Some(Place {
                path: Some("/p/src/lib.frc".into()),
                line: 2,
                col: 6,
                len: 3
            })
        );
        assert!(vec.layout.is_some());
        assert_eq!(vec.doc.as_deref(), Some("A vector."));
        assert_eq!(symbols.definitions[1].doc, None);
        assert_eq!(symbols.definitions[1].overrides, None);
        assert_eq!(symbols.definitions[2].overrides, Some(1));
        assert_eq!(symbols.definitions[3].place, None);
        let app = &symbols.files[0];
        assert_eq!(
            app.names,
            vec![
                Name {
                    line: 1,
                    col: 8,
                    len: 3,
                    definition: Some(0),
                    ty: None
                },
                Name {
                    line: 2,
                    col: 7,
                    len: 1,
                    definition: Some(2),
                    ty: Some("Vec".into())
                },
                Name {
                    line: 2,
                    col: 9,
                    len: 1,
                    definition: Some(1),
                    ty: Some("i32".into())
                },
            ]
        );
        assert!(symbols.files[1].names.is_empty());
        // Without a symbols object: nothing.
        assert!(read_symbols(r#"{"version":1,"diagnostics":[]}"#, &sources, |_| None).is_none());
    }
}
