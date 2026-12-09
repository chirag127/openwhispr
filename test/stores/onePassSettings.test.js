// Fork-only "Unified dictation" (one-pass) settings: defaults, setters, policy
// and cross-window sync. Defaults stay in memory: reading must never write.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");

const ONE_PASS_KEYS = [
  "onePassDictation",
  "onePassModel",
  "onePassReasoningEffort",
  "onePassScreenContext",
  "onePassInputAppInfo",
  "onePassRecentDictations",
  "onePassFallbackToStt",
  "onePassKeepSendRecords",
  "onePassPromptSections",
  "onePassLastResult",
];

const managed = (screenContextEnabled) => ({
  status: "managed",
  appVersion: "1.12.3",
  policy: {
    version: 1,
    transcription: { allowedModes: ["providers"], allowedByokProviders: ["groq"] },
    llm: {
      allowedModes: ["providers"],
      allowedByokProviders: ["custom"],
      allowedEnterpriseProviders: [],
    },
    features: { agentEnabled: true, webSearchEnabled: true, screenContextEnabled },
    sharing: { externalLinkSharing: "allowed" },
    dataRetention: {
      audioRetentionMaxDays: null,
      localHistoryMode: "user_choice",
      cloudBackupAllowed: true,
    },
    minAppVersion: null,
  },
});

test("one-pass settings", async (t) => {
  const listeners = [];
  const { storage } = installBrowserGlobals(t, {
    initialStorage: { onePassRecentDictations: "99" },
    window: {
      addEventListener(type, listener) {
        if (type === "storage") listeners.push(listener);
      },
      electronAPI: { setDictionary: async () => ({ success: true }) },
    },
  });
  const vite = await createRendererServer(t, {
    cachePrefix: "openwhispr-one-pass-settings-test-",
    resolveAlias: { "@": path.resolve(__dirname, "../../src") },
  });
  await vite.ssrLoadModule("/models/ModelRegistry.ts");
  const { useSettingsStore, selectPolicyEffectiveSettings, initializeSettings } =
    await vite.ssrLoadModule("/stores/settingsStore.ts");

  await t.test("defaults: on, dictation model at low effort, live in memory only", () => {
    const s = useSettingsStore.getState();
    assert.equal(s.onePassDictation, true);
    assert.equal(s.onePassModel, "dictation");
    assert.equal(s.onePassReasoningEffort, "low");
    assert.equal(s.onePassScreenContext, true);
    assert.equal(s.onePassInputAppInfo, true);
    assert.equal(s.onePassFallbackToStt, true);
    assert.equal(s.onePassKeepSendRecords, true, "Keep a local copy defaults on");
    assert.deepEqual(s.onePassPromptSections, {});
    assert.equal(s.onePassLastResult, null);
    for (const key of ONE_PASS_KEYS) {
      if (key !== "onePassRecentDictations")
        assert.equal(storage.getItem(key), null, `${key} was written on read`);
    }
  });

  await t.test("a stored count is clamped to 0..10", () => {
    assert.equal(useSettingsStore.getState().onePassRecentDictations, 10);
    useSettingsStore.getState().setOnePassRecentDictations(-4);
    assert.equal(useSettingsStore.getState().onePassRecentDictations, 0);
    assert.equal(storage.getItem("onePassRecentDictations"), "0");
  });

  await t.test("toggling the switch writes only its own key", () => {
    const before = new Map(
      Array.from({ length: storage.length }, (_, i) => storage.key(i)).map((k) => [
        k,
        storage.getItem(k),
      ])
    );
    useSettingsStore.getState().setOnePassDictation(false);
    assert.equal(storage.getItem("onePassDictation"), "false");
    assert.equal(useSettingsStore.getState().onePassDictation, false);
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key !== "onePassDictation") assert.equal(storage.getItem(key), before.get(key), key);
    }
  });

  await t.test("a preset writes model and effort together", () => {
    useSettingsStore.getState().setOnePassModelAndEffort("gemini-4-neon", "medium");
    const s = useSettingsStore.getState();
    assert.equal(s.onePassModel, "gemini-4-neon");
    assert.equal(s.onePassReasoningEffort, "medium");
    assert.equal(storage.getItem("onePassModel"), "gemini-4-neon");
    assert.equal(storage.getItem("onePassReasoningEffort"), "medium");
  });

  await t.test("prompt sections keep strings only; a section can be reset", () => {
    const s = useSettingsStore.getState();
    s.setOnePassPromptSection("rules", "My rules");
    s.setOnePassPromptSection("screenshot", "");
    assert.deepEqual(useSettingsStore.getState().onePassPromptSections, {
      rules: "My rules",
      screenshot: "",
    });
    s.resetOnePassPromptSection("rules");
    assert.deepEqual(useSettingsStore.getState().onePassPromptSections, { screenshot: "" });
    assert.deepEqual(JSON.parse(storage.getItem("onePassPromptSections")), { screenshot: "" });
    s.setOnePassPromptSection("outputFormat", "ignored");
    assert.equal(useSettingsStore.getState().onePassPromptSections.outputFormat, undefined);
  });

  await t.test("the last result keeps only outcome, time and code", () => {
    useSettingsStore.getState().setOnePassLastResult({
      at: 1700000000000,
      outcome: "fellBack",
      code: "LLM_REQUEST_TIMEOUT",
      text: "secret",
    });
    assert.deepEqual(useSettingsStore.getState().onePassLastResult, {
      at: 1700000000000,
      outcome: "fellBack",
      code: "LLM_REQUEST_TIMEOUT",
    });
    useSettingsStore.getState().setOnePassLastResult({ at: 1, outcome: "weird" });
    assert.equal(useSettingsStore.getState().onePassLastResult, null);
  });

  await t.test("a policy without screen capture turns the screenshot off, raw value kept", () => {
    const raw = useSettingsStore.getState();
    assert.equal(selectPolicyEffectiveSettings(raw, managed(false)).onePassScreenContext, false);
    assert.equal(selectPolicyEffectiveSettings(raw, managed(true)).onePassScreenContext, true);
    assert.equal(useSettingsStore.getState().onePassScreenContext, true);
  });

  await t.test("storage events parse each key by type", async () => {
    await initializeSettings();
    const emit = (key, newValue) => {
      storage.setItem(key, newValue);
      for (const listener of listeners) listener({ key, newValue, storageArea: storage });
    };
    emit("onePassDictation", "true");
    assert.equal(useSettingsStore.getState().onePassDictation, true);
    emit("onePassRecentDictations", "50");
    assert.equal(useSettingsStore.getState().onePassRecentDictations, 10);
    emit("onePassPromptSections", JSON.stringify({ rules: "R", outputFormat: "x", bad: 3 }));
    assert.deepEqual(useSettingsStore.getState().onePassPromptSections, { rules: "R" });
    emit("onePassPromptSections", "{broken");
    assert.deepEqual(useSettingsStore.getState().onePassPromptSections, {});
    emit("onePassLastResult", JSON.stringify({ at: 5, outcome: "ok", code: null }));
    assert.deepEqual(useSettingsStore.getState().onePassLastResult, {
      at: 5,
      outcome: "ok",
      code: null,
    });
    emit("onePassLastResult", "nope");
    assert.equal(useSettingsStore.getState().onePassLastResult, null);
  });
});
