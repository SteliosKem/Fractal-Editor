/**
 * Showing a stopped program's variables. The assembly carries no DWARF
 * variable information, so the compiler's `-g` map (<name>.debug.json) says
 * where each variable lives ([rbp + offset]) and its Fractal type; values
 * are read from memory and decoded here, using class and enum layouts.
 */

/** One function in the compiler's debug map. */
export interface DebugMapFunction {
  name: string;
  symbol: string;
  file: string | null;
  line: number;
  variables: DebugMapVariable[];
}

export interface DebugMapVariable {
  name: string;
  type: string;
  /** Where it's declared (a parameter: the function's line). */
  line: number;
  /** The value (or, if `indirect`, its address) is at [rbp + offset]. */
  offset: number;
  size: number;
  indirect: boolean;
}

export interface DebugMap {
  version: number;
  functions: DebugMapFunction[];
  globals: { name: string; symbol: string; type: string; size: number }[];
}

export interface Layout {
  size: number;
  alignment: number;
  fields: { name: string; type: string; offset: number; size: number }[];
}

/** What the decoder needs to know about the program's types. */
export interface TypeSource {
  /** A class's layout, or null. */
  classLayout(name: string): Layout | null;
  /** An enum's variants (value numbers, carried types), or null if `name` isn't an enum. */
  enumVariants(name: string): { name: string; value: number; carries: string | null }[] | null;
  /** An enum whose variants carry values: its layout (tag, then the value at `fields[1].offset`). */
  enumLayout(name: string): Layout | null;
}

/** Reads memory from the stopped program. */
export type ReadMemory = (address: bigint, count: number) => Promise<Uint8Array | null>;

/** A row in the Variables view; `children` loads on expand. */
export interface ValueNode {
  name: string;
  type: string;
  value: string;
  children?: () => Promise<ValueNode[]>;
}

// ---------- Types ----------

type Type =
  | { kind: "int"; name: string; signed: boolean }
  | { kind: "bool" }
  | { kind: "float"; bits: 32 | 64 }
  | { kind: "str" }
  | { kind: "pointer"; to: Type; text: string }
  | { kind: "array"; of: Type; size: number | null; text: string }
  | { kind: "named"; name: string }
  | { kind: "other"; text: string };

/** Read a Fractal type as written: `i32`, `(Vec)`, `[i32, 3]`, `[(P)]`, `Color`. */
export function parseType(text: string): Type {
  const t = text.trim();
  if (t.startsWith("(") && t.endsWith(")")) return { kind: "pointer", to: parseType(t.slice(1, -1)), text: t };
  if (t.startsWith("[") && t.endsWith("]")) {
    let depth = 0;
    for (let i = 1; i < t.length - 1; i++) {
      if ("([".includes(t[i])) depth++;
      else if (")]".includes(t[i])) depth--;
      else if (t[i] === "," && depth === 0) {
        return { kind: "array", of: parseType(t.slice(1, i)), size: Number(t.slice(i + 1, -1)), text: t };
      }
    }
    return { kind: "array", of: parseType(t.slice(1, -1)), size: null, text: t };
  }
  if (/^[iu](8|16|32|64)$/.test(t)) return { kind: "int", name: t, signed: t[0] === "i" };
  if (t === "bool") return { kind: "bool" };
  if (t === "f32" || t === "f64") return { kind: "float", bits: t === "f32" ? 32 : 64 };
  if (t === "str") return { kind: "str" };
  // A class or enum, or a generic instance (`Box<i64>`, named as the compiler names it).
  if (/^[A-Za-z_]\w*(<.*>)?$/.test(t) && t !== "null") return { kind: "named", name: t };
  return { kind: "other", text: t };
}

const typeText = (t: Type): string =>
  t.kind === "int"
    ? t.name
    : t.kind === "bool"
      ? "bool"
      : t.kind === "float"
        ? `f${t.bits}`
        : t.kind === "str"
          ? "str"
          : t.kind === "named"
            ? t.name
            : t.text;

/** Bytes of an integer type: i8/u8 1, i16/u16 2, i64/u64 8, the rest 4. */
const intSize = (name: string) => (name.endsWith("64") ? 8 : name.endsWith("16") ? 2 : name.endsWith("8") ? 1 : 4);

/** Bytes a value of `t` takes in memory (as the compiler lays it out), or null. */
export function sizeOf(t: Type, types: TypeSource): number | null {
  switch (t.kind) {
    case "int":
      return intSize(t.name);
    case "bool":
      return 4;
    case "float":
      return t.bits / 8;
    case "str":
    case "pointer":
      return 8;
    case "array": {
      const element = sizeOf(t.of, types);
      return element !== null && t.size !== null ? element * t.size : null;
    }
    case "named": {
      const variants = types.enumVariants(t.name);
      if (variants) return variants.some((v) => v.carries) ? (types.enumLayout(t.name)?.size ?? null) : 4;
      return types.classLayout(t.name)?.size ?? null;
    }
    default:
      return null;
  }
}

// ---------- Decoding ----------

function readInt(bytes: Uint8Array, offset: number, size: number, signed: boolean): bigint {
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, size);
  if (size === 8) return signed ? view.getBigInt64(0, true) : view.getBigUint64(0, true);
  if (size === 4) return BigInt(signed ? view.getInt32(0, true) : view.getUint32(0, true));
  if (size === 2) return BigInt(signed ? view.getInt16(0, true) : view.getUint16(0, true));
  return BigInt(signed ? view.getInt8(0) : view.getUint8(0));
}

const hex = (n: bigint) => "0x" + n.toString(16).padStart(12, "0");
const MAX_ELEMENTS = 100;
const MAX_STRING = 200;

/** Read a C string at `address` (up to MAX_STRING bytes). */
async function readString(address: bigint, read: ReadMemory): Promise<string | null> {
  if (address === 0n) return null;
  const bytes = await read(address, MAX_STRING);
  if (!bytes) return null;
  const end = bytes.indexOf(0);
  const text = new TextDecoder().decode(bytes.subarray(0, end < 0 ? bytes.length : end));
  return JSON.stringify(text) + (end < 0 ? "…" : "");
}

/**
 * A value of type `t` in `bytes` at `offset` (the bytes were read from
 * `address`). Pointers, arrays and objects get children, read on expand.
 */
export async function decode(
  name: string,
  t: Type,
  bytes: Uint8Array,
  offset: number,
  address: bigint,
  types: TypeSource,
  read: ReadMemory,
): Promise<ValueNode> {
  const type = typeText(t);
  const node = (value: string, children?: () => Promise<ValueNode[]>): ValueNode => ({ name, type, value, ...(children ? { children } : {}) });
  switch (t.kind) {
    case "int": {
      const n = readInt(bytes, offset, intSize(t.name), t.signed);
      // A u8 is usually a character: show it too ('A').
      if (t.name === "u8" && n >= 32n && n < 127n) return node(`${n} '${String.fromCharCode(Number(n))}'`);
      return node(n.toString());
    }
    case "float": {
      const view = new DataView(bytes.buffer, bytes.byteOffset + offset, t.bits / 8);
      const value = t.bits === 32 ? view.getFloat32(0, true) : view.getFloat64(0, true);
      return node(t.bits === 32 ? String(Math.fround(value)) : String(value));
    }
    case "bool":
      return node(readInt(bytes, offset, 4, false) !== 0n ? "true" : "false");
    case "str": {
      const pointer = readInt(bytes, offset, 8, false);
      return node((await readString(pointer, read)) ?? (pointer === 0n ? "null" : hex(pointer)));
    }
    case "pointer": {
      const pointer = readInt(bytes, offset, 8, false);
      if (pointer === 0n) return node("&null");
      const size = sizeOf(t.to, types);
      return node(
        hex(pointer),
        size === null
          ? undefined
          : async () => {
              const target = await read(pointer, size);
              return target ? [await decode(`@${name}`, t.to, target, 0, pointer, types, read)] : [];
            },
      );
    }
    case "array": {
      const element = sizeOf(t.of, types);
      if (element === null || t.size === null) return node("");
      const count = Math.min(t.size, MAX_ELEMENTS);
      return node(`${t.size} elements`, async () => {
        const out: ValueNode[] = [];
        for (let i = 0; i < count; i++) {
          out.push(await decode(`[${i}]`, t.of, bytes, offset + i * element, address + BigInt(i * element), types, read));
        }
        return out;
      });
    }
    case "named": {
      const variants = types.enumVariants(t.name);
      if (variants) {
        const tag = Number(readInt(bytes, offset, 4, true));
        const variant = variants.find((v) => v.value === tag);
        const label = variant ? `${t.name}.${variant.name}` : `${t.name}(${tag})`;
        const layout = variant?.carries ? types.enumLayout(t.name) : null;
        if (!variant?.carries || !layout || layout.fields.length < 2) return node(label);
        const carried = parseType(variant.carries);
        const at = offset + layout.fields[1].offset;
        const inner = await decode("value", carried, bytes, at, address + BigInt(layout.fields[1].offset), types, read);
        return node(`${label}(${inner.value})`, async () => [inner]);
      }
      const layout = types.classLayout(t.name);
      if (!layout) return node("");
      return node(`${t.name} { … }`, async () => {
        const out: ValueNode[] = [];
        for (const f of layout.fields) {
          out.push(await decode(f.name, parseType(f.type), bytes, offset + f.offset, address + BigInt(f.offset), types, read));
        }
        return out;
      });
    }
    default:
      return node("");
  }
}

/**
 * The variables of a stopped frame: the debug map's for its function that
 * are declared before `line` (later declarations, and shadowed ones, left out),
 * read through `rbp`.
 */
export async function frameVariables(
  fn: DebugMapFunction,
  line: number,
  rbp: bigint,
  types: TypeSource,
  read: ReadMemory,
): Promise<ValueNode[]> {
  // The latest declaration of each name visible at `line` (parameters: always).
  const visible = new Map<string, DebugMapVariable>();
  for (const v of fn.variables) {
    if (v.name.endsWith(".size")) continue; // shown with its array
    // Stopped *before* `line` runs: a variable declared there isn't set yet.
    if (v.line >= line && v.line !== fn.line) continue;
    const seen = visible.get(v.name);
    if (!seen || v.line >= seen.line) visible.set(v.name, v);
  }
  const out: ValueNode[] = [];
  for (const v of [...visible.values()].sort((a, b) => a.line - b.line)) {
    const address = rbp + BigInt(v.offset);
    let t = parseType(v.type);
    if (v.indirect && t.kind === "array") {
      // An array parameter: its address, and its size in "<name>.size".
      const sizeVar = fn.variables.find((s) => s.name === `${v.name}.size`);
      const sizeBytes = sizeVar ? await read(rbp + BigInt(sizeVar.offset), 8) : null;
      const count = sizeBytes ? Number(readInt(sizeBytes, 0, 8, true)) : null;
      t = { ...t, size: count, text: v.type };
    }
    const bytes = await read(address, v.indirect ? 8 : Math.max(v.size, 1));
    if (!bytes) {
      out.push({ name: v.name, type: v.type, value: "(unreadable)" });
      continue;
    }
    if (!v.indirect) {
      out.push(await decode(v.name, t, bytes, 0, address, types, read));
      continue;
    }
    // Object / array parameters hold the address of the caller's value.
    const pointer = readInt(bytes, 0, 8, false);
    const size = sizeOf(t, types);
    const target = size !== null && pointer !== 0n ? await read(pointer, size) : null;
    out.push(
      target ? await decode(v.name, t, target, 0, pointer, types, read) : { name: v.name, type: v.type, value: hex(pointer) },
    );
  }
  return out;
}
