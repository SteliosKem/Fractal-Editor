import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { gitExtension, lineChanges } from "../gitgutter";

const changes = (base: string, doc: string) =>
  lineChanges(EditorState.create({ doc, extensions: gitExtension(base) }));

describe("git change bars", () => {
  it("marks changed and added lines", () => {
    expect(changes("a\nb\nc\n", "a\nB\nc\nd\n")).toEqual([
      { line: 2, kind: "modified" },
      { line: 4, kind: "added" },
    ]);
  });

  it("marks where lines were deleted", () => {
    expect(changes("a\nb\nc\n", "a\nc\n")).toEqual([{ line: 2, kind: "deleted" }]);
  });

  it("is empty when nothing changed, and follows edits", () => {
    let state = EditorState.create({ doc: "x\ny\n", extensions: gitExtension("x\ny\n") });
    expect(lineChanges(state)).toEqual([]);
    state = state.update({ changes: { from: 0, insert: "new\n" } }).state;
    expect(lineChanges(state)).toEqual([{ line: 1, kind: "added" }]);
  });
});
