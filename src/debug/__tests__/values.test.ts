import { describe, expect, it } from "vitest";
import { encodeValue, frameVariables, parseType, sizeOf, type DebugMapFunction, type TypeSource, type ValueNode } from "../values";

/** A little fake memory: little-endian writes at addresses. */
class Memory {
  private bytes = new Map<bigint, number>();
  write(address: bigint, size: number, value: bigint) {
    for (let i = 0; i < size; i++) this.bytes.set(address + BigInt(i), Number((value >> BigInt(8 * i)) & 0xffn));
  }
  string(address: bigint, text: string) {
    [...new TextEncoder().encode(text), 0].forEach((b, i) => this.bytes.set(address + BigInt(i), b));
  }
  read = async (address: bigint, count: number) => {
    const out = new Uint8Array(count);
    for (let i = 0; i < count; i++) out[i] = this.bytes.get(address + BigInt(i)) ?? 0;
    return out;
  };
}

const types: TypeSource = {
  classLayout: (name) =>
    name === "P"
      ? { size: 16, alignment: 8, fields: [{ name: "x", type: "i32", offset: 0, size: 4 }, { name: "y", type: "i64", offset: 8, size: 8 }] }
      : null,
  enumVariants: (name) =>
    name === "Color"
      ? [{ name: "Red", value: 0, carries: null }, { name: "Green", value: 5, carries: null }]
      : name === "Node"
        ? [{ name: "Num", value: 0, carries: "i32" }, { name: "Empty", value: 1, carries: null }]
        : null,
  enumLayout: (name) =>
    name === "Node" ? { size: 8, alignment: 4, fields: [{ name: "tag", type: "i32", offset: 0, size: 4 }, { name: "value", type: "(largest variant)", offset: 4, size: 4 }] } : null,
};

async function flatten(nodes: ValueNode[], depth = 2): Promise<string[]> {
  const out: string[] = [];
  for (const n of nodes) {
    out.push(`${n.name}: ${n.type} = ${n.value}`);
    if (n.children && depth > 0) out.push(...(await flatten(await n.children(), depth - 1)).map((l) => "  " + l));
  }
  return out;
}

const RBP = 0x7000n;
const fn: DebugMapFunction = {
  name: "f",
  symbol: "_f",
  file: "/p/app.frc",
  line: 3,
  variables: [
    { name: "n", type: "i32", line: 3, offset: -4, size: 4, indirect: false },
    { name: "p", type: "P", line: 3, offset: -16, size: 8, indirect: true },
    { name: "ps", type: "[i32]", line: 3, offset: -24, size: 8, indirect: true },
    { name: "ps.size", type: "i64", line: 3, offset: -32, size: 8, indirect: false },
    { name: "total", type: "i64", line: 4, offset: -40, size: 8, indirect: false },
    { name: "c", type: "Color", line: 5, offset: -44, size: 4, indirect: false },
    { name: "s", type: "str", line: 6, offset: -56, size: 8, indirect: false },
    { name: "arr", type: "[i32, 2]", line: 7, offset: -64, size: 8, indirect: false },
    { name: "node", type: "Node", line: 8, offset: -72, size: 8, indirect: false },
    { name: "next", type: "(P)", line: 9, offset: -80, size: 8, indirect: false },
    { name: "later", type: "i32", line: 20, offset: -84, size: 4, indirect: false },
  ],
};

describe("debugger values", () => {
  it("reads types and their sizes as the compiler lays them out", () => {
    expect(sizeOf(parseType("i16"), types)).toBe(2);
    expect(sizeOf(parseType("u8"), types)).toBe(1);
    expect(sizeOf(parseType("f32"), types)).toBe(4);
    expect(sizeOf(parseType("f64"), types)).toBe(8);
    expect(sizeOf(parseType("bool"), types)).toBe(4);
    expect(sizeOf(parseType("[P, 3]"), types)).toBe(48);
    expect(sizeOf(parseType("Color"), types)).toBe(4);
    expect(sizeOf(parseType("Node"), types)).toBe(8);
    expect(sizeOf(parseType("(Node)"), types)).toBe(8);
  });

  it("decodes a frame's variables, following parameters' addresses", async () => {
    const m = new Memory();
    m.write(RBP - 4n, 4, -3n & 0xffffffffn);
    m.write(RBP - 16n, 8, 0x9000n); // p: the caller's P
    m.write(0x9000n, 4, 7n);
    m.write(0x9008n, 8, 1n << 40n);
    m.write(RBP - 24n, 8, 0xa000n); // ps: 3 elements
    m.write(RBP - 32n, 8, 3n);
    [10n, 20n, 30n].forEach((v, i) => m.write(0xa000n + BigInt(4 * i), 4, v));
    m.write(RBP - 40n, 8, 123456789012n);
    m.write(RBP - 44n, 4, 5n);
    m.write(RBP - 56n, 8, 0xb000n);
    m.string(0xb000n, "hi\n");
    m.write(RBP - 64n, 4, 1n);
    m.write(RBP - 60n, 4, 2n);
    m.write(RBP - 72n, 4, 0n); // Node.Num(42)
    m.write(RBP - 68n, 4, 42n);
    m.write(RBP - 80n, 8, 0n);
    const lines = await flatten(await frameVariables(fn, 10, RBP, types, m.read));
    expect(lines).toEqual([
      "n: i32 = -3",
      "p: P = P { … }",
      "  x: i32 = 7",
      "  y: i64 = 1099511627776",
      "ps: [i32] = 3 elements",
      "  [0]: i32 = 10",
      "  [1]: i32 = 20",
      "  [2]: i32 = 30",
      "total: i64 = 123456789012",
      "c: Color = Color.Green",
      's: str = "hi\\n"',
      "arr: [i32, 2] = 2 elements",
      "  [0]: i32 = 1",
      "  [1]: i32 = 2",
      "node: Node = Node.Num(42)",
      "  value: i32 = 42",
      "next: (P) = &null",
    ]); // `later` is declared after line 10
  });

  it("follows a pointer on expand", async () => {
    const m = new Memory();
    m.write(RBP - 80n, 8, 0x9000n);
    m.write(0x9000n, 4, 9n);
    const one: DebugMapFunction = { ...fn, variables: [fn.variables[9]] };
    const [next] = await frameVariables(one, 10, RBP, types, m.read);
    expect(next.value).toBe("0x000000009000");
    const [target] = await next.children!();
    expect(target.name).toBe("@next");
    expect((await target.children!())[0].value).toBe("9");
  });

  it("decodes bytes, characters and floats", async () => {
    const m = new Memory();
    m.write(RBP - 1n, 1, 65n);
    m.write(RBP - 2n, 1, 0xffn);
    m.write(RBP - 8n, 4, BigInt(new Uint32Array(new Float32Array([1.5]).buffer)[0]));
    m.write(RBP - 16n, 8, new BigUint64Array(new Float64Array([-2.25]).buffer)[0]);
    const small: DebugMapFunction = {
      ...fn,
      variables: [
        { name: "c", type: "u8", line: 3, offset: -1, size: 1, indirect: false },
        { name: "b", type: "i8", line: 3, offset: -2, size: 1, indirect: false },
        { name: "f", type: "f32", line: 3, offset: -8, size: 4, indirect: false },
        { name: "d", type: "f64", line: 3, offset: -16, size: 8, indirect: false },
      ],
    };
    expect(await flatten(await frameVariables(small, 4, RBP, types, m.read))).toEqual([
      "c: u8 = 65 'A'",
      "b: i8 = -1",
      "f: f32 = 1.5",
      "d: f64 = -2.25",
    ]);
  });
});

describe("setting values", () => {
  const bytes = (text: string, type: string) => [...encodeValue(text, parseType(type), types)];

  it("encodes numbers as the compiler lays them out (little-endian)", () => {
    expect(bytes("-2", "i32")).toEqual([0xfe, 0xff, 0xff, 0xff]);
    expect(bytes("0x1_00", "u16")).toEqual([0, 1]);
    expect(bytes("'A'", "u8")).toEqual([65]);
    expect(bytes("9007199254740993", "i64")).toEqual([1, 0, 0, 0, 0, 0, 0x20, 0]);
    expect(bytes("1.5", "f64")).toEqual([0, 0, 0, 0, 0, 0, 0xf8, 0x3f]);
    expect(bytes("1.5", "f32")).toEqual([0, 0, 0xc0, 0x3f]);
  });

  it("encodes bools and plain enums by name", () => {
    expect(bytes("true", "bool")).toEqual([1, 0, 0, 0]);
    expect(bytes("Green", "Color")).toEqual([5, 0, 0, 0]);
    expect(bytes("Color.Red", "Color")).toEqual([0, 0, 0, 0]);
  });

  it("refuses what doesn't fit, with the reason", () => {
    expect(() => bytes("256", "u8")).toThrow("doesn't fit in u8 (0 to 255)");
    expect(() => bytes("-1", "u32")).toThrow("doesn't fit in u32");
    expect(() => bytes("two", "i64")).toThrow("isn't a whole number");
    expect(() => bytes("yes", "bool")).toThrow("true or false");
    expect(() => bytes("Blue", "Color")).toThrow("Color has no variant “Blue” (Red, Green)");
    expect(() => bytes("1", "Node")).toThrow("can't be set");
    expect(() => bytes("x", "str")).toThrow("can't be set");
  });

  it("marks numbers, bools and plain enums as settable, at their address", async () => {
    const mem = new Memory();
    const nodes = await frameVariables({ ...fn, variables: fn.variables.filter((v) => ["n", "c", "s", "node"].includes(v.name)) }, 30, RBP, types, mem.read);
    const settable = Object.fromEntries(nodes.map((n) => [n.name, n.editable?.address ?? null]));
    expect(settable).toEqual({ n: RBP - 4n, c: RBP - 44n, s: null, node: null });
  });
});
