// Fork-only "Also enhance" through the dictation pipeline: the capture taken at
// dictation start reaches the cleanup request, a refused screenshot retries
// text-only, a timeout never retries, and corrected terms join the dictionary.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");

const RAW = "ask prianka to run cube control";
const BUNDLE = {
  capturedAt: 0,
  app: {
    exeName: "WindowsTerminal.exe",
    windowClass: null,
    windowTitle: "✳ Claude Code",
    isTerminal: true,
  },
  includeAppInfo: true,
  screenshot: { mediaType: "image/jpeg", data: "QUJD" },
  selectedText: null,
  textBeforeCursor: null,
  textAfterCursor: null,
  terminalTail: "PS C:\\repo> kubectl get pods",
  cwd: null,
  git: null,
  claudeSession: null,
  recentDictations: [],
  history: [],
  sourceStatus: {},
};

test("dictation cleanup carries the enhance context captured at start", async (t) => {
  const { window } = installBrowserGlobals(t, { window: { dispatchEvent() {} } });
  const vite = await createRendererServer(t, {
    cachePrefix: "openwhispr-audio-enhance-",
    mockModules: {
      "/utils/logger":
        "export default { debug() {}, info() {}, warn() {}, error() {}, logReasoning() {} };",
    },
  });
  const AudioManager = (await vite.ssrLoadModule("/helpers/audioManager.js")).default;
  const service = (await vite.ssrLoadModule("/services/ReasoningService.ts")).default;
  t.after(() => service.destroy());
  const { useSettingsStore } = await vite.ssrLoadModule("/stores/settingsStore.ts");
  const { usePolicyStore } = await vite.ssrLoadModule("/stores/policyStore.ts");
  usePolicyStore.setState({ status: "unmanaged", policy: null });
  useSettingsStore.setState({
    useCleanupModel: true,
    cleanupMode: "providers",
    cleanupProvider: "custom",
    cleanupModel: "anthropic--claude-5.5-opus",
    useDictationAgent: false,
    customPrompts: { cleanup: "" },
    preferredLanguage: "en",
    toneStyleEnabled: false,
    customDictionary: [],
  });

  const captureRequests = [];
  window.electronAPI.captureCleanupContext = async (options) => {
    captureRequests.push(options);
    return BUNDLE;
  };
  const dictionaryChanges = [];
  window.electronAPI.applyDictionaryChanges = async (changes) => {
    dictionaryChanges.push(changes);
    return { success: true };
  };
  window.electronAPI.getDictionary = async () => useSettingsStore.getState().customDictionary;

  const originalProcessText = service.processText;
  t.after(() => {
    service.processText = originalProcessText;
  });
  const calls = [];
  let respond = async () => "Ask Priyanka to run kubectl.";
  service.processText = async (...args) => {
    calls.push(args);
    return respond(...args);
  };

  const createManager = (overrides = {}) =>
    Object.assign(Object.create(AudioManager.prototype), {
      voiceAgentRequested: false,
      translationRequested: false,
      pendingCleanupFailure: null,
      isReasoningAvailable: async () => true,
      finalizeChineseScript: async (text) => text,
      ...overrides,
    });

  await t.test("the request gets context, image, budget and deadline", async () => {
    calls.length = 0;
    const manager = createManager();
    manager.setVoiceAgentRequested(false);
    manager.beginEnhanceContextCapture();
    const text = await manager.processTranscription(RAW, "local");
    assert.equal(text, "Ask Priyanka to run kubectl.");
    assert.equal(captureRequests.at(-1).sources.screenshot, true);
    const [, , , config] = calls.at(-1);
    assert.equal(config.enhance, true);
    assert.equal(config.requestTimeoutSeconds, 120);
    assert.equal(config.maxTokens, 16384);
    assert.equal(config.systemPrompt, undefined);
    assert.deepEqual(config.screenContext, BUNDLE.screenshot);
    assert.equal(config.enhanceContext.terminalTail, BUNDLE.terminalTail);
    assert.equal(config.enhanceContext.screenshot, "attached");
    assert.deepEqual(manager._takePendingResultExtras(), { enhanced: true });
  });

  await t.test("enhance off globally sends nothing extra", async () => {
    calls.length = 0;
    useSettingsStore.setState({ cleanupEnhanceEnabled: false });
    t.after(() => useSettingsStore.setState({ cleanupEnhanceEnabled: true }));
    const manager = createManager();
    manager.setVoiceAgentRequested(false);
    manager.beginEnhanceContextCapture();
    const before = captureRequests.length;
    await manager.processTranscription(RAW, "local");
    // The four seeds inherit and carry no instructions, so nothing is captured.
    assert.equal(captureRequests.length, before);
    const [, , , config] = calls.at(-1);
    assert.equal(config.enhance, undefined);
    assert.equal(config.enhanceContext, undefined);
    assert.equal(config.screenContext, undefined);
    useSettingsStore.setState({ cleanupEnhanceEnabled: true });
  });

  await t.test("a refused screenshot retries text-only with the cleanup prompt", async () => {
    calls.length = 0;
    respond = async (_text, _model, _agent, config) => {
      if (config.screenContext) {
        throw Object.assign(new Error("bad image"), { code: "PROVIDER_BAD_REQUEST", status: 400 });
      }
      return "Ask Priyanka to run kubectl.";
    };
    const notices = [];
    const manager = createManager({ onError: (notice) => notices.push(notice) });
    manager.setVoiceAgentRequested(false);
    manager.beginEnhanceContextCapture();
    const text = await manager.processTranscription(RAW, "local");
    assert.equal(text, "Ask Priyanka to run kubectl.");
    assert.equal(calls.length, 2);
    const retryConfig = calls[1][3];
    assert.equal("screenContext" in retryConfig, false);
    assert.equal(retryConfig.systemPrompt, undefined, "the cleanup prompt is kept");
    assert.equal(retryConfig.enhance, true);
    assert.equal(retryConfig.enhanceContext.screenshot, "dropped");
    assert.equal(notices.length, 1);
    assert.equal(notices[0].messageKey, "notices.cleanupContext.screenshotSkipped");
    assert.equal(notices[0].variant, "default");
  });

  await t.test("a timeout is never retried", async () => {
    calls.length = 0;
    respond = async () => {
      throw Object.assign(new Error("slow"), { code: "LLM_REQUEST_TIMEOUT" });
    };
    const manager = createManager({ onError() {} });
    manager.setVoiceAgentRequested(false);
    manager.beginEnhanceContextCapture();
    const text = await manager.processTranscription(RAW, "local");
    assert.equal(text, RAW, "the raw transcript is kept");
    assert.equal(calls.length, 1);
    assert.ok(manager._takePendingResultExtras().cleanupFailure);
  });

  await t.test("any other enhanced failure falls back once to plain cleanup", async () => {
    calls.length = 0;
    respond = async (_text, _model, _agent, config) => {
      if (config.enhance) {
        throw Object.assign(new Error("context too large"), { code: "CONTEXT_TOO_LARGE" });
      }
      return "Ask Priyanka to run cube control.";
    };
    const manager = createManager({ onError() {} });
    manager.setVoiceAgentRequested(false);
    manager.beginEnhanceContextCapture();
    const text = await manager.processTranscription(RAW, "local");
    assert.equal(text, "Ask Priyanka to run cube control.");
    assert.equal(calls.length, 2);
    const plain = calls[1][3];
    for (const key of [
      "enhance",
      "enhanceContext",
      "screenContext",
      "requestTimeoutSeconds",
      "maxTokens",
    ]) {
      assert.equal(key in plain, false, key);
    }
    assert.equal(calls[1][5], undefined, "plain cleanup learns no terms");
    assert.equal(manager._takePendingResultExtras().cleanupFailure, undefined);
  });

  await t.test("a refused screenshot whose text-only retry fails falls back to plain", async () => {
    calls.length = 0;
    respond = async (_text, _model, _agent, config) => {
      if (config.screenContext) {
        throw Object.assign(new Error("bad image"), { code: "PROVIDER_BAD_REQUEST", status: 400 });
      }
      if (config.enhance) throw Object.assign(new Error("too long"), { status: 400 });
      return "Plain.";
    };
    const manager = createManager({ onError() {} });
    manager.setVoiceAgentRequested(false);
    manager.beginEnhanceContextCapture();
    assert.equal(await manager.processTranscription(RAW, "local"), "Plain.");
    assert.equal(calls.length, 3);
    assert.equal(calls[2][3].enhance, undefined);
  });

  await t.test("corrected terms join the dictionary and ride with the result", async () => {
    calls.length = 0;
    respond = async (_text, _model, _agent, _config, _onScript, onCorrectedTerms) => {
      const output = "Ask Priyanka to run kubectl.";
      onCorrectedTerms?.(["Priyanka", "kubectl", "run"], output);
      return output;
    };
    const manager = createManager();
    manager.setVoiceAgentRequested(false);
    manager.beginEnhanceContextCapture();
    await manager.processTranscription(RAW, "local");
    assert.deepEqual(dictionaryChanges.at(-1), { add: ["Priyanka", "kubectl"], remove: [] });
    assert.deepEqual(manager._takePendingResultExtras(), {
      enhanced: true,
      learnedTerms: ["Priyanka", "kubectl"],
    });
  });

  await t.test("auto-learn off passes no callback", async () => {
    calls.length = 0;
    useSettingsStore.setState({ cleanupAutoLearnTerms: false });
    t.after(() => useSettingsStore.setState({ cleanupAutoLearnTerms: true }));
    const manager = createManager();
    manager.setVoiceAgentRequested(false);
    manager.beginEnhanceContextCapture();
    await manager.processTranscription(RAW, "local");
    assert.equal(calls.at(-1)[5], undefined);
    useSettingsStore.setState({ cleanupAutoLearnTerms: true });
  });

  await t.test("a retried transcription without a capture gets no enhance", async () => {
    calls.length = 0;
    respond = async () => "Clean.";
    const manager = createManager();
    manager.setVoiceAgentRequested(false);
    await manager.processTranscription(RAW, "local");
    assert.equal(calls.at(-1)[3].enhance, undefined);
  });
});
