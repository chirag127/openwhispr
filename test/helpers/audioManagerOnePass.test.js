const test = require("node:test");
const assert = require("node:assert/strict");
const { loadAudioManager } = require("./harness/audioManager");

// Fork "Unified dictation": one request carries the audio, the active window's
// screenshot and the cleanup prompt; any failure but a cancel falls back to
// speech to text, then cleanup.

const SETTINGS_KEY = "__onePassSettings";
const REASONING_KEY = "__onePassProcessText";

const USER_SETTINGS = {
  onePassDictation: true,
  useLocalWhisper: false,
  cloudTranscriptionMode: "byok",
  cloudTranscriptionProvider: "groq",
  cleanupMode: "providers",
  cleanupProvider: "custom",
  cleanupCloudBaseUrl: "http://127.0.0.1:8787/v1",
  useCleanupModel: true,
  preferredLanguage: "en",
  uiLanguage: "en",
  customDictionary: ["Defender", "Sonar", "submodule"],
  customPrompts: {},
  snippets: [],
};

async function load(t, settings = {}) {
  const harness = await loadAudioManager(t, {
    cachePrefix: "openwhispr-one-pass-test-",
    settingsKey: SETTINGS_KEY,
    settings: { ...USER_SETTINGS, ...settings },
    mockModules: {
      "/stores/settingsStore": `
        export const getSettings = () => globalThis.${SETTINGS_KEY};
        export const useSettingsStore = {
          subscribe: () => () => {},
          getState: () => globalThis.${SETTINGS_KEY},
        };
        export const getEffectiveCleanupModel = () => null;
        export const selectResolvedLLMConfig = () => ({ model: null, provider: null });
        export const isCloudCleanupMode = () => false;
        export const isCloudDictationAgentMode = () => false;
        export const isCloudTranslationMode = () => false;
      `,
      "/services/ReasoningService": `
        export default {
          processText: (...args) => globalThis.${REASONING_KEY}(...args),
          cancelAllRequests() {},
        };
      `,
    },
  });
  t.after(() => delete globalThis[REASONING_KEY]);
  const calls = [];
  const setReply = (fn) => {
    globalThis[REASONING_KEY] = async (...args) => {
      calls.push(args);
      return fn(...args);
    };
  };
  const records = [];
  harness.window.electronAPI.saveSendRecord = async (record) => records.push(record);
  const fallbacks = [];
  const manager = harness.createManager({
    getTranscriptionModel: () => "whisper-large-v3-turbo",
    processWithOpenAIAPI: async function () {
      fallbacks.push({ tone: this.toneStylePromise });
      return { success: true, text: "Fallback text.", rawText: "fallback text", source: "openai" };
    },
  });
  return { ...harness, manager, calls, setReply, records, fallbacks };
}

const audioBlob = () => new Blob([new Uint8Array(4000)], { type: "audio/webm;codecs=opus" });
const json = (body) => JSON.stringify(body);
const run = (manager, cancelled = () => false) =>
  manager._processOnePassDictation(audioBlob(), { durationSeconds: 2 }, cancelled);

test("an eligible dictation makes one request and pastes the cleaned text", async (t) => {
  const { manager, calls, setReply, records, fallbacks } = await load(t);
  setReply(() => json({ transcript: "um defender is on", cleaned: "Defender is on." }));

  const { result, activeModel } = await run(manager);

  assert.equal(calls.length, 1);
  assert.equal(fallbacks.length, 0, "no speech-to-text call");
  const [userText, model, , config] = calls[0];
  assert.equal(model, "dictation");
  assert.equal(activeModel, "dictation");
  assert.match(userText, /attached audio is the dictation/);
  assert.equal(config.audioInput.format, "webm");
  assert.equal(config.audioInput.data, Buffer.alloc(4000).toString("base64"));
  assert.equal(config.reasoningEffort, "low");
  assert.equal(config.disableThinking, false);
  assert.equal(config.maxRetries, 0);
  assert.equal(config.inferenceScope, "dictationCleanup");
  assert.ok(config.systemPrompt.includes("Defender, Sonar, submodule"), "full dictionary");
  assert.ok(config.systemPrompt.includes("OUTPUT: Reply with one JSON object"));
  assert.equal(result.text, "Defender is on.");
  assert.equal(result.rawText, "um defender is on");
  assert.equal(result.source, "onepass-reasoned");

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(records.length, 1);
  assert.equal(records[0].outcome, "ok");
  assert.equal(records[0].hasAudio, true);
  assert.equal(records[0].audioBytes, 4000);
  assert.equal(records[0].model, "dictation");
  assert.equal(records[0].effort, "low");
  assert.equal(records[0].effortSent, "low", "the proxy's generic list offers low");
  assert.ok(records[0].sections.some((s) => s.name === "output"));
  assert.deepEqual(Object.keys(records[0].timings).sort(), ["captureMs", "requestMs", "totalMs"]);
});

test("the record keeps the chosen effort and the effort actually sent", async (t) => {
  // DeepSeek offers low and high only, so a chosen medium is not sent.
  const { manager, setReply, records } = await load(t, {
    cleanupCloudBaseUrl: "https://api.deepseek.com/v1",
    onePassModel: "deepseek-chat",
    onePassReasoningEffort: "medium",
  });
  setReply(() => json({ transcript: "x", cleaned: "X." }));
  await run(manager);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(records.length, 1);
  assert.equal(records[0].effort, "medium");
  assert.equal(records[0].effortSent, null);
});

test("Auto effort records no effort sent", async (t) => {
  const { manager, calls, setReply, records } = await load(t, { onePassReasoningEffort: "" });
  setReply(() => json({ transcript: "x", cleaned: "X." }));
  await run(manager);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls[0][3].reasoningEffort, undefined);
  assert.equal(records[0].effort, "");
  assert.equal(records[0].effortSent, null);
});

test("a failed request falls back with the Tone & Style capture restored", async (t) => {
  const { manager, setReply, fallbacks } = await load(t);
  const tone = Promise.resolve("email");
  manager.toneStylePromise = tone;
  setReply(() => {
    throw Object.assign(new Error("boom"), { status: 500 });
  });

  const { result, activeModel } = await run(manager);

  assert.equal(fallbacks.length, 1);
  assert.equal(fallbacks[0].tone, tone);
  assert.equal(result.text, "Fallback text.");
  assert.equal(activeModel, "whisper-large-v3-turbo");
  assert.deepEqual(
    { outcome: manager.onePassLastResult.outcome, code: manager.onePassLastResult.code },
    { outcome: "fellBack", code: "HTTP_500" }
  );
});

test("a reply outside the JSON contract is never pasted", async (t) => {
  const { manager, setReply, fallbacks } = await load(t);
  setReply(() => "I cannot hear any audio in this request.");
  const { result } = await run(manager);
  assert.equal(fallbacks.length, 1);
  assert.equal(result.text, "Fallback text.");
  assert.equal(manager.onePassLastResult.code, "ONE_PASS_BAD_REPLY");
});

test("with the fallback off the error surfaces", async (t) => {
  const { manager, setReply, fallbacks } = await load(t, { onePassFallbackToStt: false });
  setReply(() => {
    throw Object.assign(new Error("boom"), { status: 503 });
  });
  await assert.rejects(run(manager), { status: 503 });
  assert.equal(fallbacks.length, 0);
  assert.equal(manager.onePassLastResult.outcome, "failed");
});

test("a cancel aborts the tracked request and makes no fallback call", async (t) => {
  const { manager, setReply, fallbacks, vite } = await load(t);
  const { requestSignal } = await vite.ssrLoadModule("/services/ai/requestCancellation.ts");
  let cancelled = false;
  let aborted = null;
  setReply((_text, _model, _agent, config) => {
    manager._requestStreamingCancellation();
    cancelled = true;
    aborted = requestSignal(config.requestId)?.aborted === true;
    throw Object.assign(new Error("Request cancelled"), { status: 499 });
  });
  await assert.rejects(run(manager, () => cancelled));
  assert.equal(aborted, true);
  assert.equal(fallbacks.length, 0);
  assert.equal(manager._onePassRequestId, null);
});

test("silence returns no speech and is never re-sent", async (t) => {
  const { manager, setReply, fallbacks } = await load(t);
  setReply(() => json({ transcript: "", cleaned: "" }));
  await assert.rejects(run(manager), { code: "NO_SPEECH_DETECTED" });
  assert.equal(fallbacks.length, 0);
});

test("an emptied cleaned text keeps the transcript", async (t) => {
  const { manager, setReply } = await load(t);
  setReply(() => json({ transcript: "Ship it today.", cleaned: "" }));
  const { result } = await run(manager);
  assert.equal(result.text, "Ship it today.");
});

test("voice assistant, translation and ineligible setups take the two-step path", async (t) => {
  const { manager, calls, setReply, fallbacks, setSettings } = await load(t);
  setReply(() => json({ transcript: "x", cleaned: "X." }));
  manager.voiceAgentRequested = true;
  await run(manager);
  manager.voiceAgentRequested = false;
  manager.translationRequested = true;
  await run(manager);
  manager.translationRequested = false;
  setSettings({ ...USER_SETTINGS, cleanupProvider: "gemini" });
  await run(manager);
  assert.equal(calls.length, 0);
  assert.equal(fallbacks.length, 3);
});

test("streaming or managed speech to text never takes the one-pass request", async (t) => {
  const { manager, calls, setReply, fallbacks, setSettings, vite } = await load(t);
  setReply(() => json({ transcript: "x", cleaned: "X." }));
  manager.shouldUseStreaming = () => true;
  await run(manager);
  assert.equal(calls.length, 0);
  assert.equal(fallbacks.length, 1);
  assert.equal(manager._onePassIneligibleReason(USER_SETTINGS, 1), "streamingStt");
  delete manager.shouldUseStreaming;
  assert.equal(manager._onePassIneligibleReason(USER_SETTINGS, 1), null);

  const settings = {
    ...USER_SETTINGS,
    enterpriseSetupMode: "auto",
    enterpriseTranscriptionSetupMode: "auto",
  };
  setSettings(settings);
  const { useEnterpriseIdentityStore } = await vite.ssrLoadModule(
    "/stores/enterpriseIdentityStore.ts"
  );
  useEnterpriseIdentityStore.setState({
    status: "ready",
    accountId: "account-a",
    workspaceId: "workspace-a",
    authGeneration: 1,
    config: {
      generation: 1,
      providers: [
        {
          provider: "openai-compatible",
          mode: "managed_required",
          allowManualSetup: false,
          version: 1,
          config: { batch: { defaultDeployment: "company-batch" } },
        },
      ],
    },
  });
  assert.equal(manager._onePassIneligibleReason(settings, 1), "managedTranscription");
});

test("prompt section edits reach the request; the dictionary is still added", async (t) => {
  const { manager, calls, setReply } = await load(t, {
    onePassPromptSections: { rules: "MY RULES {{agentName}}", audio: "MY AUDIO" },
  });
  setReply(() => json({ transcript: "x", cleaned: "X." }));
  await run(manager);
  const { systemPrompt } = calls[0][3];
  assert.ok(systemPrompt.startsWith("MY RULES "), "rules replace the cleanup prompt");
  assert.ok(!systemPrompt.includes("{{agentName}}"), "variables are substituted");
  assert.ok(systemPrompt.includes("Defender, Sonar, submodule"), "full dictionary");
  assert.ok(systemPrompt.includes("MY AUDIO"));
  assert.ok(systemPrompt.includes("OUTPUT: Reply with one JSON object"));
});

test("the capture follows the one-pass app info and recent dictations keys", async (t) => {
  const { manager, window } = await load(t, {
    onePassInputAppInfo: false,
    onePassRecentDictations: 4,
  });
  const asked = [];
  window.electronAPI.captureCleanupContext = async (options) => {
    asked.push(options);
    return null;
  };
  manager.beginEnhanceContextCapture();
  await manager.enhanceContextPromise;
  assert.equal(asked.length, 1);
  assert.equal(asked[0].sources.appInfo, false);
  assert.equal(asked[0].sources.recentDictations, true);
  assert.equal(asked[0].limits.recentCount, 4);
});

test("a fell-back dictation keeps the one-pass id, so its send record links to the row", async (t) => {
  const { manager, setReply, records } = await load(t);
  manager.processWithOpenAIAPI = async () => ({
    success: true,
    text: "Fallback text.",
    rawText: "fallback text",
    source: "openai",
    clientTranscriptionId: "stt-lane-id",
  });
  setReply(() => {
    throw Object.assign(new Error("boom"), { status: 500 });
  });
  const { result } = await run(manager);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(records.length, 1);
  // Intended fork correction: the row's text came from the fallback.
  assert.equal(records[0].outcome, "fellBack");
  assert.ok(records[0].clientTranscriptionId);
  assert.equal(result.clientTranscriptionId, records[0].clientTranscriptionId);
});

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("effortSent follows the chat body: a family's cleanup effort for Auto", async (t) => {
  const { manager, setReply, records } = await load(t, {
    onePassModel: "gpt-oss-120b",
    onePassReasoningEffort: "",
  });
  setReply(() => json({ transcript: "x", cleaned: "X." }));
  await run(manager);
  await tick();
  assert.equal(records[0].effort, "");
  assert.equal(records[0].effortSent, "low");
});

test("effortSent follows the chat body: a level the family lacks sends its default", async (t) => {
  const { manager, setReply, records } = await load(t, {
    onePassModel: "glm-5.3",
    onePassReasoningEffort: "medium",
  });
  setReply(() => json({ transcript: "x", cleaned: "X." }));
  await run(manager);
  await tick();
  assert.equal(records[0].effort, "medium");
  assert.equal(records[0].effortSent, "high");
});

test("a cancelled dictation keeps no send record", async (t) => {
  const { manager, setReply, records } = await load(t);
  let cancelled = false;
  setReply(() => {
    cancelled = true;
    throw Object.assign(new Error("Request cancelled"), { status: 499 });
  });
  await assert.rejects(run(manager, () => cancelled));
  await tick();
  assert.equal(records.length, 0);
});

test("silence and a fallback-off failure name the one-pass row, so its record links", async (t) => {
  const { manager, setReply, records, setSettings } = await load(t);
  setReply(() => json({ transcript: "", cleaned: "" }));
  const silence = await run(manager).then(
    () => null,
    (error) => error
  );
  await tick();
  assert.equal(silence.code, "NO_SPEECH_DETECTED");
  assert.equal(records.length, 1);
  assert.equal(silence.transcriptClientId, records[0].clientTranscriptionId);
  assert.ok(!Object.keys(silence).includes("transcriptClientId"), "not enumerable");

  setSettings({ ...USER_SETTINGS, onePassFallbackToStt: false });
  setReply(() => {
    throw Object.assign(new Error("boom"), { status: 503 });
  });
  const failed = await run(manager).then(
    () => null,
    (error) => error
  );
  await tick();
  assert.equal(records.length, 2);
  assert.equal(records[1].outcome, "failed");
  assert.equal(failed.transcriptClientId, records[1].clientTranscriptionId);
});

test("a fallback that fails too names the one-pass row", async (t) => {
  const { manager, setReply, records } = await load(t);
  manager.processWithOpenAIAPI = async () => {
    throw Object.assign(new Error("stt down"), { status: 502 });
  };
  setReply(() => {
    throw Object.assign(new Error("boom"), { status: 500 });
  });
  const error = await run(manager).then(
    () => null,
    (e) => e
  );
  await tick();
  assert.equal(error.status, 502);
  assert.equal(records.length, 1);
  assert.equal(records[0].outcome, "fellBack");
  assert.equal(error.transcriptClientId, records[0].clientTranscriptionId);
});

test("with Keep a local copy off no send record is saved", async (t) => {
  const { manager, setReply, records } = await load(t, { onePassKeepSendRecords: false });
  setReply(() => json({ transcript: "x", cleaned: "X." }));
  await run(manager);
  await tick();
  assert.equal(records.length, 0);
});

test("a blank model takes the two-step path", async (t) => {
  const { manager, calls, setReply, fallbacks } = await load(t, { onePassModel: "  " });
  setReply(() => json({ transcript: "x", cleaned: "X." }));
  await run(manager);
  assert.equal(calls.length, 0);
  assert.equal(fallbacks.length, 1);
});
