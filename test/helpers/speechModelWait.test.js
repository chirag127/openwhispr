const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../src/utils/speechModelWait.js");
const identity = { model: "base", artifact: "sha256:abc", backend: "cpu", runtime: "offline", build: "1.11.1" };
const sample = (waitMs, durationMs = 10000) => ({ ...identity, mode: "batch", waitMs, durationMs });

test("wait history keeps only five observations and reports their duration range", async () => {
  const { appendWaitSample, summarizeWaitSamples } = await load();
  let history = [];
  for (const wait of [999, 100, 200, 300, 400, 500]) history = appendWaitSample(history, sample(wait, wait * 100));
  assert.equal(history.length, 5);
  assert.deepEqual(summarizeWaitSamples(history, identity), {
    waitMs: 300, count: 5, minDurationMs: 10000, maxDurationMs: 50000, mode: "batch",
  });
});

test("changed backend, artifact or build never borrows old observations", async () => {
  const { summarizeWaitSamples } = await load();
  for (const change of [{ backend: "vulkan" }, { artifact: "sha256:def" }, { build: "1.12.0" }]) {
    assert.equal(summarizeWaitSamples([sample(100)], { ...identity, ...change }), null);
  }
});

test("invalid and private payload fields cannot enter the persisted wait history", async () => {
  const { appendWaitSample } = await load();
  for (const change of [{ waitMs: -1 }, { waitMs: NaN }, { durationMs: 0 }, { backend: "" }, { mode: "cloud" }]) {
    assert.deepEqual(appendWaitSample([], { ...sample(100), ...change }), []);
  }
  assert.deepEqual(appendWaitSample([], { ...sample(100), text: "private", audio: "private", account: "private" }), [sample(100)]);
});

test("streaming fallback observations remain distinguishable and malformed storage fails soft", async () => {
  const { appendWaitSample, summarizeWaitSamples } = await load();
  const history = appendWaitSample(null, { ...sample(0), mode: "streaming" });
  assert.equal(summarizeWaitSamples(history, identity).mode, "streaming");
  assert.equal(summarizeWaitSamples([...history, { ...sample(120), mode: "batch" }], identity).mode, "mixed");
  assert.equal(summarizeWaitSamples({}, identity), null);
});
