// Fork-only: the dictation hook records each cleaned paste here, and the toast
// listener drains it once to offer the raw words.
const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../src/stores/pasteSwapStore.ts");

test("a recorded swap is drained once, newest first", async () => {
  const { usePasteSwapStore, recordPasteSwap, consumePasteSwap } = await load();
  assert.equal(consumePasteSwap(), null);

  recordPasteSwap({ raw: "um first", cleaned: "First.", enhanced: false });
  recordPasteSwap({ raw: "uh second", cleaned: "Second.", enhanced: true });
  const seq = usePasteSwapStore.getState().seq;
  assert.ok(seq >= 2);

  const swap = consumePasteSwap();
  assert.equal(swap.raw, "uh second");
  assert.equal(swap.cleaned, "Second.");
  assert.equal(swap.enhanced, true);
  assert.equal(typeof swap.id, "number");
  assert.equal(consumePasteSwap(), null, "drained");
  assert.equal(usePasteSwapStore.getState().seq, seq, "draining does not bump seq");
});

test("identical or empty raw text records nothing", async () => {
  const { recordPasteSwap, consumePasteSwap } = await load();
  recordPasteSwap({ raw: "Same.", cleaned: "Same.", enhanced: false });
  recordPasteSwap({ raw: "", cleaned: "Text.", enhanced: false });
  recordPasteSwap({ raw: "   ", cleaned: "Text.", enhanced: false });
  recordPasteSwap(null);
  assert.equal(consumePasteSwap(), null);
});

test("enhanced is a strict boolean", async () => {
  const { recordPasteSwap, consumePasteSwap } = await load();
  recordPasteSwap({ raw: "a", cleaned: "b", enhanced: "yes" });
  assert.equal(consumePasteSwap().enhanced, false);
});

test("the swap action names what a click would paste next", async () => {
  const { pasteSwapActionKey } = await load();
  assert.equal(pasteSwapActionKey("cleaned"), "pasteSwap.pasteRaw");
  assert.equal(pasteSwapActionKey("raw"), "pasteSwap.pasteCleaned");
  assert.equal(pasteSwapActionKey(undefined), "pasteSwap.pasteRaw");
});
