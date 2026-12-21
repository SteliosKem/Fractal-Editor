// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  breakpointAt,
  breakpointLines,
  breakpointsOf,
  breakpoints,
  onBreakpointMenu,
  setBreakpointOptionsEffect,
  setBreakpointsEffect,
  toggleBreakpointEffect,
} from "../breakpoints";

Range.prototype.getClientRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

const doc = "a\nb\nc\nd\n";
const make = () => EditorState.create({ doc, extensions: [breakpoints()] });
const lineStart = (state: EditorState, n: number) => state.doc.line(n).from;

describe("breakpoints with options", () => {
  it("keeps a condition or a log message per breakpoint, through edits", () => {
    let state = make();
    state = state.update({ effects: toggleBreakpointEffect.of(lineStart(state, 2)) }).state;
    state = state.update({ effects: setBreakpointOptionsEffect.of({ from: lineStart(state, 2), condition: " i == 3 " }) }).state;
    // Options on a line without a breakpoint add one.
    state = state.update({ effects: setBreakpointOptionsEffect.of({ from: lineStart(state, 4), log: "i is {i}" }) }).state;
    expect(breakpointsOf(state)).toEqual([
      { line: 2, condition: "i == 3" },
      { line: 4, log: "i is {i}" },
    ]);
    // A line inserted above moves them, options and all.
    state = state.update({ changes: { from: 0, insert: "new\n" } }).state;
    expect(breakpointsOf(state)).toEqual([
      { line: 3, condition: "i == 3" },
      { line: 5, log: "i is {i}" },
    ]);
    expect(breakpointAt(state, lineStart(state, 5) + 1)).toEqual({ line: 5, log: "i is {i}" });
    expect(breakpointLines(state)).toEqual([3, 5]);
    // Clearing the options leaves a plain breakpoint; toggling removes it.
    state = state.update({ effects: setBreakpointOptionsEffect.of({ from: lineStart(state, 3) }) }).state;
    expect(breakpointAt(state, lineStart(state, 3))).toEqual({ line: 3 });
    state = state.update({ effects: toggleBreakpointEffect.of(lineStart(state, 3)) }).state;
    expect(breakpointLines(state)).toEqual([5]);
  });

  it("restores breakpoints with their options, and old ones without", () => {
    let state = make();
    state = state.update({ effects: setBreakpointsEffect.of([lineStart(state, 1), { from: lineStart(state, 3), condition: "x > 1" }]) }).state;
    expect(breakpointsOf(state)).toEqual([{ line: 1 }, { line: 3, condition: "x > 1" }]);
  });

  it("marks conditional breakpoints and logpoints, and opens a menu on right-click", () => {
    const parent = document.createElement("div");
    document.body.append(parent);
    const view = new EditorView({ state: make(), parent });
    view.dispatch({
      effects: setBreakpointsEffect.of([
        { from: lineStart(view.state, 1), condition: "x > 1" },
        { from: lineStart(view.state, 2), log: "x={x}" },
        lineStart(view.state, 3),
      ]),
    });
    const markers = [...parent.querySelectorAll<HTMLElement>(".cm-breakpoint")];
    expect(markers.map((m) => m.className)).toEqual(["cm-breakpoint conditional", "cm-breakpoint logpoint", "cm-breakpoint"]);
    expect(markers[0].title).toContain("Breakpoint when x > 1");
    expect(markers[1].title).toContain("Logpoint: x={x}");

    const menu = vi.fn();
    onBreakpointMenu(menu);
    parent.querySelector(".cm-breakpoint-gutter")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(menu).toHaveBeenCalledTimes(1);
    view.destroy();
    parent.remove();
  });
});
