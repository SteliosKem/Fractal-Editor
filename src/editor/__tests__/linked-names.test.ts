import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { linkedNames, linkedNamesExtension, setLinkedNames } from "../linked-names";

const doc = "let x = 1;\nreturn x + x;\n";
const at = (n: number) => [...doc.matchAll(/\bx\b/g)][n].index!;

function linked(source: boolean) {
  const state = EditorState.create({ doc, extensions: linkedNamesExtension(), selection: { anchor: at(1) } });
  const ranges = [0, 1, 2].map((i) => ({ from: at(i), to: at(i) + 1 }));
  return state.update({ effects: setLinkedNames.of({ ranges, source }) }).state;
}
const texts = (state: EditorState) => linkedNames(state)!.ranges.map((r) => state.sliceDoc(r.from, r.to));

describe("linked names", () => {
  it("cover each name as it's retyped: emptied, then grown at either end", () => {
    let state = linked(true);
    // Replace every name at once (what typing over a multi-selection does), via empty.
    const replace = (s: EditorState, insert: string) =>
      s.update({ changes: linkedNames(s)!.ranges.map((r) => ({ from: r.from, to: r.to, insert })) }).state;
    state = replace(state, "");
    expect(texts(state)).toEqual(["", "", ""]);
    state = replace(state, "width");
    expect(texts(state)).toEqual(["width", "width", "width"]);
    expect(state.doc.toString()).toBe("let width = 1;\nreturn width + width;\n");
  });

  it("end when the cursor leaves every name, in the buffer being typed in only", () => {
    let source = linked(true);
    source = source.update({ selection: { anchor: 0 } }).state;
    expect(linkedNames(source)).toBeNull();
    let follower = linked(false);
    follower = follower.update({ selection: { anchor: 0 } }).state;
    expect(linkedNames(follower)).not.toBeNull();
    follower = follower.update({ effects: setLinkedNames.of(null) }).state;
    expect(linkedNames(follower)).toBeNull();
  });
});
