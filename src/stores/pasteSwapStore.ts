import { create } from "zustand";

// Fork-only: the latest cleaned paste whose raw words differ, waiting for
// PasteSwapToastListener to offer them. Only the newest one matters: a second
// dictation replaces the first, as main's armed swap does.

export interface PasteSwap {
  id: number;
  /** The speaker's words with snippets expanded, as they would have been pasted. */
  raw: string;
  /** The cleaned (or enhanced) text that was pasted. */
  cleaned: string;
  enhanced: boolean;
}

interface PasteSwapState {
  /** Bumped on every record, so a listener's effect runs once per paste. */
  seq: number;
  pending: PasteSwap | null;
}

export const usePasteSwapStore = create<PasteSwapState>(() => ({
  seq: 0,
  pending: null,
}));

export function recordPasteSwap(
  swap: { raw?: unknown; cleaned?: unknown; enhanced?: unknown } | null | undefined
): void {
  const raw = typeof swap?.raw === "string" ? swap.raw : "";
  const cleaned = typeof swap?.cleaned === "string" ? swap.cleaned : "";
  if (!raw.trim() || !cleaned || raw === cleaned) return;
  usePasteSwapStore.setState((state) => ({
    seq: state.seq + 1,
    pending: { id: state.seq + 1, raw, cleaned, enhanced: swap?.enhanced === true },
  }));
}

/** The swap button's label key: it names what a click would paste next. */
export function pasteSwapActionKey(showing: "raw" | "cleaned" | undefined): string {
  return showing === "raw" ? "pasteSwap.pasteCleaned" : "pasteSwap.pasteRaw";
}

export function consumePasteSwap(): PasteSwap | null {
  const { pending } = usePasteSwapStore.getState();
  if (pending) usePasteSwapStore.setState({ pending: null });
  return pending;
}
