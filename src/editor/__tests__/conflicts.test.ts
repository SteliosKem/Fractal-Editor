import { describe, expect, it } from "vitest";
import { EditorState, Text } from "@codemirror/state";
import { conflictCount, conflictHelpers, findConflicts, resolution } from "../conflicts";

const doc = (s: string) => Text.of(s.split("\n"));
const SRC = "start\n<<<<<<< HEAD\nours 1\nours 2\n=======\ntheirs\n>>>>>>> other\nend\n";

describe("merge conflicts", () => {
  it("finds the sides and labels", () => {
    const d = doc(SRC);
    const [c] = findConflicts(d);
    expect(d.sliceString(c.ours.from, c.ours.to)).toBe("ours 1\nours 2\n");
    expect(d.sliceString(c.theirs.from, c.theirs.to)).toBe("theirs\n");
    expect([c.ours.label, c.theirs.label]).toEqual(["HEAD", "other"]);
    expect(c.markers).toHaveLength(3);
  });

  it("resolves to current, incoming or both", () => {
    const d = doc(SRC);
    const [c] = findConflicts(d);
    const apply = (choice: "ours" | "theirs" | "both") =>
      d.sliceString(0, c.from) + resolution(d, c, choice) + d.sliceString(c.to);
    expect(apply("ours")).toBe("start\nours 1\nours 2\nend\n");
    expect(apply("theirs")).toBe("start\ntheirs\nend\n");
    expect(apply("both")).toBe("start\nours 1\nours 2\ntheirs\nend\n");
  });

  it("understands diff3 (with the base) and a conflict at the very end", () => {
    const d = doc("<<<<<<< HEAD\na\n||||||| base\nb\n=======\nc\n>>>>>>> x");
    const [c] = findConflicts(d);
    expect(d.sliceString(c.ours.from, c.ours.to)).toBe("a\n");
    expect(d.sliceString(c.base!.from, c.base!.to)).toBe("b\n");
    expect(d.sliceString(c.theirs.from, c.theirs.to)).toBe("c\n");
    expect(resolution(d, c, "theirs")).toBe("c");
  });

  it("ignores incomplete markers and counts per state", () => {
    expect(findConflicts(doc("<<<<<<< HEAD\na\n=======\nb\n"))).toEqual([]);
    const state = EditorState.create({ doc: SRC + SRC, extensions: conflictHelpers() });
    expect(conflictCount(state)).toBe(2);
    const fixed = state.update({ changes: { from: 0, to: state.doc.length, insert: "clean\n" } }).state;
    expect(conflictCount(fixed)).toBe(0);
  });
});

import { blameGroups } from "../blame";

describe("blame groups", () => {
  it("groups consecutive lines from the same commit", () => {
    const l = (hash: string) => ({ hash, author: "A", date: 1, summary: "s" });
    expect(blameGroups([l("a"), l("a"), l("b"), l("a")]).map((g) => [g.line, g.length, g.info.hash])).toEqual([
      [1, 2, "a"],
      [3, 1, "b"],
      [4, 1, "a"],
    ]);
  });
});
