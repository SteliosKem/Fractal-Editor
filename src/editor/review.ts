import { Compartment, type EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { getChunks, getOriginalDoc, goToNextChunk, goToPreviousChunk, unifiedMergeView } from "@codemirror/merge";
import type { Buffer } from "./buffer";

/**
 * Reviewing the agent's edits in the editor: the file is compared with its
 * text from before the agent touched it, shown inline (removed lines in
 * red above the green new ones), with Accept / Reject on each change and
 * for the whole file. Accepting moves the change into the baseline;
 * rejecting puts the old text back (an ordinary, undoable edit). The review
 * ends when no differences are left.
 */

/** Holds the merge view in every tab's state (empty when not reviewing). */
export const reviewCompartment = new Compartment();


/** The number of differences still to review (0 if not reviewing). */
export function pendingChanges(state: EditorState): number {
  return getChunks(state)?.chunks.length ?? 0;
}

export function isReviewing(state: EditorState): boolean {
  return getChunks(state) !== null;
}

/** Start (or keep) reviewing `buffer` against `original`. */
export function startReview(buffer: Buffer, original: string, settled: () => void) {
  if (isReviewing(buffer.state)) return; // keep the first baseline: it shows every change since
  buffer.dispatch({ effects: reviewCompartment.reconfigure(reviewExtension(original, settled)) });
}

export function endReview(buffer: Buffer) {
  if (isReviewing(buffer.state)) buffer.dispatch({ effects: reviewCompartment.reconfigure([]) });
}

/** Keep everything as it is now. */
export function acceptAll(buffer: Buffer) {
  endReview(buffer);
}

/** Put the whole file back as it was before the agent's edits. */
export function rejectAll(buffer: Buffer) {
  const state = buffer.state;
  if (!isReviewing(state)) return;
  const original = getOriginalDoc(state).toString();
  if (state.doc.toString() !== original) {
    buffer.dispatch({ changes: { from: 0, to: state.doc.length, insert: original } });
  }
  endReview(buffer);
}

export const nextChange = (view: EditorView) => goToNextChunk(view);
export const previousChange = (view: EditorView) => goToPreviousChunk(view);

function reviewExtension(original: string, settled: () => void) {
  return [
    unifiedMergeView({
      original,
      gutter: true,
      highlightChanges: true,
      syntaxHighlightDeletions: true,
      mergeControls: (type, action) => {
        const button = document.createElement("button");
        button.className = `cm-review-${type}`;
        button.textContent = type === "accept" ? "Accept" : "Reject";
        button.title = type === "accept" ? "Keep this change" : "Undo this change";
        button.addEventListener("mousedown", (e) => {
          action(e);
          // The chunk list updates in the same transaction; let the view settle.
          setTimeout(settled, 0);
        });
        return button;
      },
    }),
    // Editing can also remove the last difference.
    EditorView.updateListener.of((u) => {
      if (u.docChanged && pendingChanges(u.state) === 0) setTimeout(settled, 0);
    }),
  ];
}
