import { describe, expect, it } from "vitest";
import { checkExpression, conditionHolds, evaluateExpression, formatLogMessage } from "../expressions";
import { decode, parseType, type TypeSource, type ValueNode } from "../values";

/** Fake memory: little-endian values at addresses. */
class Memory {
  private bytes = new Map<bigint, number>();
  write(address: bigint, size: number, value: bigint) {
    for (let i = 0; i < size; i++) this.bytes.set(address + BigInt(i), Number((BigInt.asUintN(64, value) >> BigInt(8 * i)) & 0xffn));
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
  enumVariants: (name) => (name === "Color" ? [{ name: "Red", value: 0, carries: null }, { name: "Green", value: 5, carries: null }] : null),
  enumLayout: () => null,
};

const memory = new Memory();
// p: P { x = 4, y = -7 } at 0x100; ptr: (P) → p; nil: (P) = &null; i: i32 = 2;
// values: [i32, 3] = [10, 20, 30]; name: str → "Ada"; ok: bool; c: Color.Green; ch: u8 'A'
memory.write(0x100n, 4, 4n);
memory.write(0x108n, 8, -7n);
memory.write(0x200n, 8, 0x100n);
memory.write(0x208n, 8, 0n);
memory.write(0x210n, 4, 2n);
[10n, 20n, 30n].forEach((v, k) => memory.write(0x220n + BigInt(4 * k), 4, v));
memory.write(0x230n, 8, 0x300n);
memory.string(0x300n, "Ada");
memory.write(0x238n, 4, 1n);
memory.write(0x240n, 4, 5n);
memory.write(0x244n, 1, 65n);

const variable = async (name: string, type: string, address: bigint, size: number) =>
  decode(name, parseType(type), await memory.read(address, size), 0, address, types, memory.read);

let roots: ValueNode[];
const load = async () =>
  (roots = [
    await variable("p", "P", 0x100n, 16),
    await variable("ptr", "(P)", 0x200n, 8),
    await variable("nil", "(P)", 0x208n, 8),
    await variable("i", "i32", 0x210n, 4),
    await variable("values", "[i32, 3]", 0x220n, 12),
    await variable("name", "str", 0x230n, 8),
    await variable("ok", "bool", 0x238n, 4),
    await variable("c", "Color", 0x240n, 4),
    await variable("ch", "u8", 0x244n, 1),
  ]);

const value = async (text: string) => {
  const r = await evaluateExpression(text, roots ?? (await load()));
  return "node" in r ? r.node.value : r.value;
};

describe("debugger expressions", () => {
  it("reads names, fields, pointers, indexes and sizes", async () => {
    expect(await value("i")).toBe("2");
    expect(await value("p.x")).toBe("4");
    expect(await value("ptr->y")).toBe("-7");
    expect(await value("@ptr")).toBe("P { … }");
    expect(await value("values[1]")).toBe("20");
    expect(await value("values[i]")).toBe("30");
    expect(await value("values.size")).toBe(3);
    expect(await value("name")).toBe('"Ada"');
  });

  it("keeps objects expandable", async () => {
    await load();
    const r = await evaluateExpression("ptr->x", roots);
    expect("node" in r && r.node.type).toBe("i32");
    const obj = await evaluateExpression("p", roots);
    expect("node" in obj && (await obj.node.children!()).map((c) => c.name)).toEqual(["x", "y"]);
  });

  it("computes and compares", async () => {
    expect(await value("p.x * 2 + values[0]")).toBe(18);
    expect(await value("values[2] / 4")).toBe(7);
    expect(await value("i == 2 and ok")).toBe(true);
    expect(await value("not ok || i > 5")).toBe(false);
    expect(await value("nil == &null")).toBe(true);
    expect(await value("ptr != &null")).toBe(true);
    expect(await value('name == "Ada"')).toBe(true);
    expect(await value("c == Color.Green")).toBe(true);
    expect(await value("ch == 'A'")).toBe(true);
    expect(await value("-(i - 5)")).toBe(3);
  });

  it("says what's wrong", async () => {
    await load();
    const error = async (text: string) => evaluateExpression(text, roots).then(() => "no error", (e: Error) => e.message);
    expect(await error("missing")).toBe("No variable named 'missing' here");
    expect(await error("ptr.x")).toBe("ptr is a pointer: write ptr->x");
    expect(await error("nil->x")).toBe("nil is &null");
    expect(await error("p.z")).toBe("p has no field 'z'");
    expect(await error("values[3]")).toBe("values[3] is out of bounds (3 elements)");
    expect(await error("i / 0")).toBe("Division by zero");
    expect(checkExpression("i ==")).toBe("Expected a value at the end");
    expect(checkExpression("(i")).toBe("Expected ')' at the end");
    expect(checkExpression("i == 2 and p->x")).toBeNull();
  });

  it("checks conditions and writes log messages", async () => {
    await load();
    expect(await conditionHolds("values[i] == 30", roots)).toBe(true);
    expect(await conditionHolds("i", roots)).toBe(true);
    expect(await conditionHolds("nil", roots)).toBe(false);
    expect(await formatLogMessage("i is {i}, x is {ptr->x}, {{literal}}, {nope}", roots)).toBe(
      "i is 2, x is 4, {literal}, <No variable named 'nope' here>",
    );
  });
});
