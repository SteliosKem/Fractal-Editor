import { StateEffect, StateField, type EditorState, type Text } from "@codemirror/state";

/**
 * What the compiler knows about names (`--symbols`): every definition, what
 * each name refers to and its type. A check gives every open file of the
 * project its part; positions follow edits until the next check, and a name
 * that's edited is dropped (the syntax-based navigation covers it meanwhile).
 */

export interface CompilerPlace {
  /** null: the buffer itself (an unsaved file). */
  path: string | null;
  /** 1-based line; UTF-16 column and length. */
  line: number;
  col: number;
  len: number;
}

export interface CompilerLayout {
  size: number;
  alignment: number;
  fields: { name: string; type: string; offset: number; size: number }[];
}

export interface CompilerDefinition {
  id: number;
  /** function, file, method, class, field, enum, enumerator, global, constant, parameter, local, test, example */
  kind: string;
  name: string;
  type?: string;
  signature?: string;
  container?: string;
  /** The id of the method this one overrides in a parent class. */
  overrides?: number;
  private?: boolean;
  external?: boolean;
  place?: CompilerPlace;
  layout?: CompilerLayout;
  /** Its `///` documentation (compilers that report it). */
  doc?: string;
}

export interface CompilerName {
  line: number;
  col: number;
  len: number;
  definition?: number;
  type?: string;
}

/** One check's symbols, for every file it compiled. */
export interface CompilerSymbols {
  definitions: CompilerDefinition[];
  files: { path: string | null; names: CompilerName[] }[];
}

/** A name in the buffer (a use, or a definition's own name). */
export interface NameEntry {
  from: number;
  to: number;
  definition?: CompilerDefinition;
  type?: string;
  /** This is the definition itself. */
  own?: boolean;
}

interface Value {
  run: CompilerSymbols | null;
  path: string | null;
  names: NameEntry[];
}

/** New symbols from a check of this buffer's text (`path` is the buffer's). */
export const setCompilerSymbols = StateEffect.define<{ run: CompilerSymbols | null; path: string | null }>();

function positionOf(doc: Text, line: number, col: number) {
  if (line < 1 || line > doc.lines) return null;
  const l = doc.line(line);
  return l.from + col <= l.to ? l.from + col : null;
}

function entriesFor(doc: Text, run: CompilerSymbols, path: string | null): NameEntry[] {
  const out: NameEntry[] = [];
  const add = (place: { line: number; col: number; len: number }, entry: Omit<NameEntry, "from" | "to">) => {
    const from = positionOf(doc, place.line, place.col);
    if (from === null) return;
    out.push({ from, to: Math.min(from + place.len, doc.lineAt(from).to), ...entry });
  };
  const file = run.files.find((f) => f.path === path);
  for (const n of file?.names ?? []) {
    add(n, { definition: n.definition === undefined ? undefined : run.definitions[n.definition], type: n.type });
  }
  for (const d of run.definitions) {
    if (d.place && d.place.path === path) add(d.place, { definition: d, own: true, type: d.type });
  }
  return out.sort((a, b) => a.from - b.from);
}

export const compilerSymbolsField = StateField.define<Value>({
  create: () => ({ run: null, path: null, names: [] }),
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setCompilerSymbols)) {
        const { run, path } = e.value;
        return { run, path, names: run ? entriesFor(tr.state.doc, run, path) : [] };
      }
    }
    if (!tr.docChanged || !value.names.length) return value;
    const names = value.names.flatMap((n) =>
      tr.changes.touchesRange(n.from, n.to) ? [] : [{ ...n, from: tr.changes.mapPos(n.from, 1), to: tr.changes.mapPos(n.to, -1) }],
    );
    return { ...value, names };
  },
});

/** The compiler's entry for the name at `pos` (either side), if any. */
export function compilerNameAt(state: EditorState, pos: number): NameEntry | null {
  const value = state.field(compilerSymbolsField, false);
  if (!value) return null;
  for (const n of value.names) {
    if (n.from > pos) break;
    if (pos <= n.to) return n;
  }
  return null;
}

/** This buffer's path as the last check saw it, and that check's symbols. */
export function compilerRun(state: EditorState): { run: CompilerSymbols | null; path: string | null } {
  const value = state.field(compilerSymbolsField, false);
  return { run: value?.run ?? null, path: value?.path ?? null };
}

/**
 * The ids of the definitions that are the same name in the source as
 * `definition`: a generic has one for each instance (`Box<i32>`,
 * `Box<bool>`), all at one place. With `overrides`, also the methods it
 * overrides and those that override it, which must all keep one name.
 */
export function sameName(run: CompilerSymbols, definition: CompilerDefinition, overrides = false): Set<number> {
  const placeOf = (d: CompilerDefinition) => d.place && `${d.kind} ${d.name} ${d.place.line}:${d.place.col} ${d.place.path}`;
  const at = new Map<string, number[]>();
  const linked = new Map<number, number[]>();
  const push = <K>(map: Map<K, number[]>, key: K, id: number) => void map.set(key, [...(map.get(key) ?? []), id]);
  for (const d of run.definitions) {
    if (d.name !== definition.name) continue;
    const place = placeOf(d);
    if (place) push(at, place, d.id);
    if (overrides && d.overrides !== undefined) {
      push(linked, d.overrides, d.id);
      push(linked, d.id, d.overrides);
    }
  }
  const out = new Set<number>();
  const pending = [definition.id];
  while (pending.length) {
    const id = pending.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    const d = run.definitions[id];
    const place = d && placeOf(d);
    pending.push(...((place && at.get(place)) || []), ...(linked.get(id) ?? []));
  }
  return out;
}

/**
 * Every place in this buffer that is `definition` or refers to it (current
 * positions); with `overrides`, also the methods it shares its name with.
 */
export function compilerReferencesIn(state: EditorState, definition: CompilerDefinition, overrides = false): NameEntry[] {
  const value = state.field(compilerSymbolsField, false);
  if (!value?.run) return [];
  const ids = sameName(value.run, definition, overrides);
  const seen = new Set<number>();
  return value.names.filter((n) => {
    if (!n.definition || !ids.has(n.definition.id) || seen.has(n.from)) return false;
    seen.add(n.from);
    return true;
  });
}

/** Where `definition` is in this buffer now, if it's here. */
export function compilerDefinitionIn(state: EditorState, definition: CompilerDefinition): NameEntry | null {
  return compilerReferencesIn(state, definition).find((n) => n.own) ?? null;
}

const title = (kind: string) => kind[0].toUpperCase() + kind.slice(1);

/** How Quick Help writes a definition, e.g. `fn add(a: i32): i32`, `let v: Vec`. */
export function describeDefinition(d: CompilerDefinition): string {
  switch (d.kind) {
    case "function":
      return `${d.external ? "@external " : ""}fn ${d.signature ?? d.name}`;
    case "file":
      return d.signature ?? d.name;
    case "method":
      return `${d.private ? "private" : "public"} ${d.container}.${d.signature ?? d.name}`;
    case "class":
      return `class ${d.name}`;
    case "enum":
      return `enum ${d.name}`;
    case "enumerator":
      return `${d.container}.${d.signature ?? d.name}`;
    case "field":
      return `${d.private ? "private" : "public"} ${d.container}.${d.name}: ${d.type}`;
    case "constant":
      return `const ${d.name}: ${d.type}`;
    case "test":
      return d.signature ?? `test "${d.name}"`;
    case "example":
      return `example ${d.name}`;
    case "global":
    case "local":
      return `let ${d.name}: ${d.type}`;
    default:
      return `${d.name}: ${d.type}`;
  }
}

/** "Local · line 3", "Function · square.frc, line 1", "The code of square.frc". */
export function describePlace(d: CompilerDefinition, ownPath: string | null): string {
  const kind = d.kind === "file" ? "File's code" : d.kind === "enumerator" ? "Enum value" : title(d.kind);
  if (!d.place) return d.external ? `${kind} · C` : kind;
  const file = d.place.path && d.place.path !== ownPath ? `${d.place.path.slice(d.place.path.lastIndexOf("/") + 1)}, ` : "";
  return `${kind} · ${file}line ${d.place.line}`;
}

/** This buffer's compiler names at their current places (as the compiler writes them). */
export function compilerNamesIn(state: EditorState): CompilerName[] {
  const value = state.field(compilerSymbolsField, false);
  return (value?.names ?? []).map((n) => {
    const line = state.doc.lineAt(n.from);
    return { line: line.number, col: n.from - line.from, len: n.to - n.from, definition: n.definition?.id, type: n.type };
  });
}
