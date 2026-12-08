// Fork-only: an enhanced cleanup (large context, screenshot) waits longer than
// the 30-second interactive deadline, through an explicit override.
const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../src/helpers/llmRequestTimeout.js");

test("an override replaces the non-streaming deadline", async () => {
  const { getLlmRequestTimeoutSeconds } = await load();
  assert.equal(
    getLlmRequestTimeoutSeconds({ scope: "dictationCleanup", overrideSeconds: 120 }),
    120
  );
  assert.equal(getLlmRequestTimeoutSeconds({ scope: "noteFormatting", overrideSeconds: 45 }), 45);
});

test("streaming ignores the override", async () => {
  const { getLlmRequestTimeoutSeconds } = await load();
  assert.equal(getLlmRequestTimeoutSeconds({ streaming: true, overrideSeconds: 300 }), 60);
});

test("a missing or invalid override keeps the scope's deadline", async () => {
  const { getLlmRequestTimeoutSeconds } = await load();
  for (const overrideSeconds of [undefined, null, 0, -5, Number.NaN, Infinity, "120"]) {
    assert.equal(
      getLlmRequestTimeoutSeconds({ scope: "dictationCleanup", overrideSeconds }),
      30,
      String(overrideSeconds)
    );
  }
});
