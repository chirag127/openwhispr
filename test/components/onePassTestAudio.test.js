// Fork-only "Unified dictation": the "Test with audio" button sends one request
// with a silent WAV and shows testing, ok and failed states with text.
const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { mountSettingsPanel } = require("../lib/settingsPanelHarness");

const copy = "settingsPage.unifiedDictation";
const unmanaged = { status: "unmanaged", policy: null };
const baseSecrets = {
  onePassDictation: true,
  onePassModel: "dictation",
  onePassReasoningEffort: "low",
  useLocalWhisper: false,
  cloudTranscriptionMode: "byok",
  cleanupMode: "providers",
  cleanupProvider: "custom",
  cleanupCloudBaseUrl: "http://127.0.0.1:8787/v1",
};

function texts(node, found = []) {
  if (Array.isArray(node)) for (const child of node) texts(child, found);
  else if (typeof node === "string") found.push(node);
  else if (node && typeof node === "object") texts(node.props?.children, found);
  return found;
}

async function mount(t, secrets = {}) {
  const panel = await mountSettingsPanel(t, {
    module: "/components/settings/unifiedDictation/OnePassTestAudio.tsx",
    props: {},
    secrets: { ...baseSecrets, ...secrets },
    policy: unmanaged,
  });
  // The harness serves ReasoningService as a plain mock object; the button reads
  // processText at click time.
  const { default: reasoning } = await panel.vite.ssrLoadModule("/services/ReasoningService");
  const calls = [];
  const pending = [];
  reasoning.processText = (...args) => {
    calls.push(args);
    return new Promise((resolve, reject) => pending.push({ resolve, reject }));
  };
  t.after(() => delete reasoning.processText);
  const button = () => panel.find((n) => typeof n.props?.onClick === "function")[0];
  // act would wait for the click's request, which is still pending here.
  const click = () =>
    React.act(async () => {
      void button().props.onClick();
    });
  const settle = (fn) => React.act(async () => fn(pending.at(-1)));
  const shown = () => texts(panel.find(() => true)[0] ?? null);
  return { panel, calls, button, click, settle, shown };
}

test("one request with a silent WAV as input_audio, no retry, then Accepts audio", async (t) => {
  const { calls, button, click, settle, shown } = await mount(t);
  assert.equal(button().props.disabled, false);
  assert.ok(shown().includes(`${copy}.model.testAudio`));

  await click();
  assert.equal(calls.length, 1);
  const [text, model, agentName, config] = calls[0];
  assert.equal(typeof text, "string");
  assert.equal(model, "dictation");
  assert.equal(agentName, null);
  assert.equal(config.audioInput.format, "wav");
  const wav = Buffer.from(config.audioInput.data, "base64");
  assert.equal(wav.length, 44 + 32000);
  assert.equal(wav.subarray(0, 4).toString("ascii"), "RIFF");
  assert.equal(config.maxRetries, 0);
  assert.equal(config.requestTimeoutSeconds, 30);
  assert.equal(config.maxTokens, 2048);
  assert.equal(config.reasoningEffort, "low");
  assert.equal(config.disableThinking, false);
  assert.equal(config.inferenceScope, "dictationCleanup");

  assert.equal(button().props.disabled, true, "disabled while testing");
  assert.ok(shown().includes(`${copy}.model.testAudioRunning`));

  await settle((p) => p.resolve('{"transcript":"","cleaned":"","corrected_terms":[]}'));
  assert.ok(shown().includes(`${copy}.model.testAudioOk`));
  assert.equal(button().props.disabled, false);
});

test("a provider error shows its message; a code-only error shows the code", async (t) => {
  const { calls, click, settle, shown } = await mount(t);
  await click();
  await settle((p) =>
    p.reject(Object.assign(new Error("This model does not support audio input."), { status: 400 }))
  );
  assert.ok(
    shown().includes(
      `${copy}.model.testAudioFailed ${JSON.stringify({ error: "This model does not support audio input." })}`
    )
  );
  await click();
  assert.equal(calls.length, 2);
  await settle((p) => p.reject({ code: "LLM_REQUEST_TIMEOUT" }));
  assert.ok(
    shown().includes(
      `${copy}.model.testAudioFailed ${JSON.stringify({ error: "LLM_REQUEST_TIMEOUT" })}`
    )
  );
});

test("an ineligible setup disables the button with a reason line", async (t) => {
  const { calls, button, click, shown } = await mount(t, { cleanupMode: "openwhispr" });
  assert.equal(button().props.disabled, true);
  assert.ok(shown().includes(`${copy}.status.inactive.cleanupNotCustom`));
  await click();
  assert.equal(calls.length, 0, "no request while ineligible");
});

test("a streaming speech-to-text setup disables the button, as the status line does", async (t) => {
  const { calls, button, click, shown } = await mount(t, {
    cloudTranscriptionProvider: "deepgram",
    cloudTranscriptionModel: "nova-3",
    deepgramApiKey: "dg-key",
  });
  assert.equal(button().props.disabled, true);
  assert.ok(shown().includes(`${copy}.status.inactive.streamingStt`));
  await click();
  assert.equal(calls.length, 0, "no request while ineligible");
});

test("a result goes away once the model, effort or endpoint changes", async (t) => {
  const { panel, click, settle, shown } = await mount(t);
  await click();
  await settle((p) => p.resolve("{}"));
  assert.ok(shown().includes(`${copy}.model.testAudioOk`));
  await panel.setStore({ onePassModel: "gemini-4-neon" });
  assert.ok(!shown().includes(`${copy}.model.testAudioOk`), "stale after a model change");
  await panel.setStore({ onePassModel: "dictation" });
  assert.ok(!shown().includes(`${copy}.model.testAudioOk`), "a new test is needed");

  await click();
  await settle((p) => p.reject(new Error("nope")));
  assert.ok(shown().some((s) => s.startsWith(`${copy}.model.testAudioFailed`)));
  await panel.setStore({ cleanupCloudBaseUrl: "http://127.0.0.1:9999/v1" });
  assert.ok(!shown().some((s) => s.startsWith(`${copy}.model.testAudioFailed`)));
});

test("Auto effort sends none, and a result after unmount is ignored", async (t) => {
  const { panel, calls, click, settle } = await mount(t, { onePassReasoningEffort: "" });
  await click();
  assert.equal(calls[0][3].reasoningEffort, undefined);
  await panel.unmount();
  await settle((p) => p.resolve("{}"));
});
