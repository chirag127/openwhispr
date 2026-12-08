// Fork-only settings: Also enhance, its context sources and limits, per-app
// profiles, the paste swap and GitHub data sync. Defaults stay in memory: the
// running dev instance hot-reloads this store, so reading must never write.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");

const FORK_KEYS = [
  "cleanupEnhanceEnabled",
  "cleanupEnhanceTimeoutSeconds",
  "cleanupEnhanceMaxTokens",
  "cleanupAutoLearnTerms",
  "cleanupPasteSwapNotice",
  "pasteSwapHotkey",
  "cleanupContextScreenshot",
  "cleanupContextCursorText",
  "cleanupContextAppInfo",
  "cleanupContextRecentDictations",
  "cleanupContextClaudeSession",
  "cleanupContextTerminal",
  "cleanupContextHistory",
  "cleanupContextGit",
  "cleanupContextClaudeMessages",
  "cleanupContextTerminalLines",
  "cleanupContextHistoryCount",
  "cleanupContextRecentCount",
  "cleanupContextRecentMinutes",
  "cleanupContextSurroundingChars",
  "cleanupContextGitCommits",
  "cleanupAppProfiles",
  "githubSyncEnabled",
  "githubSyncRepoUrl",
  "githubSyncIntervalMinutes",
  "githubSyncIncludeNotes",
];

async function loadStore(t, initialStorage = {}) {
  const listeners = [];
  const { storage } = installBrowserGlobals(t, {
    initialStorage,
    window: {
      addEventListener(type, listener) {
        if (type === "storage") listeners.push(listener);
      },
    },
  });
  const vite = await createRendererServer(t, {
    cachePrefix: "openwhispr-settings-cleanup-enhance-test-",
    resolveAlias: { "@": path.resolve(__dirname, "../../src") },
  });
  await vite.ssrLoadModule("/models/ModelRegistry.ts");
  const store = await vite.ssrLoadModule("/stores/settingsStore.ts");
  const profiles = await vite.ssrLoadModule("/config/cleanupAppProfiles.ts");
  return { ...store, profiles, storage, listeners };
}

const managed = (screenContextEnabled) => ({
  status: "managed",
  appVersion: "1.12.3",
  policy: {
    version: 1,
    transcription: {
      allowedModes: ["openwhispr", "providers", "local", "self-hosted"],
      allowedByokProviders: ["openai"],
    },
    llm: {
      allowedModes: ["openwhispr", "providers", "local", "self-hosted", "enterprise"],
      allowedByokProviders: ["openai", "anthropic", "gemini", "custom"],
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

test("fork settings", async (t) => {
  const { useSettingsStore, selectPolicyEffectiveSettings, profiles, storage } = await loadStore(
    t,
    {
      cleanupContextTerminalLines: "999999",
      cleanupEnhanceTimeoutSeconds: "5",
      cleanupContextHistoryCount: "abc",
    }
  );
  // Keys the test seeded are not "written by reading"; drop them from the check.
  const seeded = new Set([
    "cleanupContextTerminalLines",
    "cleanupEnhanceTimeoutSeconds",
    "cleanupContextHistoryCount",
  ]);

  await t.test("defaults are on, generous, and live in memory only", () => {
    const s = useSettingsStore.getState();
    assert.equal(s.cleanupEnhanceEnabled, true);
    assert.equal(s.cleanupAutoLearnTerms, true);
    assert.equal(s.cleanupPasteSwapNotice, true);
    assert.equal(s.pasteSwapHotkey, "CommandOrControl+Alt+Z");
    assert.equal(s.cleanupEnhanceMaxTokens, 16384);
    for (const source of [
      "Screenshot",
      "CursorText",
      "AppInfo",
      "RecentDictations",
      "ClaudeSession",
      "Terminal",
      "History",
      "Git",
    ]) {
      assert.equal(s[`cleanupContext${source}`], true, source);
    }
    assert.equal(s.cleanupContextClaudeMessages, 40);
    assert.equal(s.cleanupContextRecentCount, 10);
    assert.equal(s.cleanupContextRecentMinutes, 60);
    assert.equal(s.cleanupContextSurroundingChars, 4000);
    assert.equal(s.cleanupContextGitCommits, 10);
    assert.equal(s.githubSyncEnabled, true);
    assert.equal(s.githubSyncRepoUrl, "https://github.com/chirag127/openwhispr-data.git");
    assert.equal(s.githubSyncIntervalMinutes, 15);
    assert.equal(s.githubSyncIncludeNotes, true);
    assert.deepEqual(
      s.cleanupAppProfiles.map((p) => p.match.exe),
      ["windowsterminal.exe", "code.exe", "olk.exe", "outlook.exe"]
    );
    for (const key of FORK_KEYS) {
      if (!seeded.has(key)) assert.equal(storage.getItem(key), null, `${key} was written on read`);
    }
  });

  await t.test("stored numbers are clamped, and a bad number falls back", () => {
    const s = useSettingsStore.getState();
    assert.equal(s.cleanupContextTerminalLines, 5000);
    assert.equal(s.cleanupEnhanceTimeoutSeconds, 30);
    assert.equal(s.cleanupContextHistoryCount, 20);
  });

  await t.test("setters persist and clamp", () => {
    const s = useSettingsStore.getState();
    s.setCleanupEnhanceEnabled(false);
    assert.equal(storage.getItem("cleanupEnhanceEnabled"), "false");
    assert.equal(useSettingsStore.getState().cleanupEnhanceEnabled, false);
    s.setCleanupEnhanceTimeoutSeconds(10_000);
    assert.equal(useSettingsStore.getState().cleanupEnhanceTimeoutSeconds, 600);
    assert.equal(storage.getItem("cleanupEnhanceTimeoutSeconds"), "600");
    s.setCleanupEnhanceMaxTokens(1);
    assert.equal(useSettingsStore.getState().cleanupEnhanceMaxTokens, 1024);
    s.setGithubSyncIntervalMinutes(1);
    assert.equal(useSettingsStore.getState().githubSyncIntervalMinutes, 5);
    s.setCleanupContextRecentMinutes(Number.NaN);
    assert.equal(useSettingsStore.getState().cleanupContextRecentMinutes, 60);
    s.setPasteSwapHotkey("");
    assert.equal(storage.getItem("pasteSwapHotkey"), "");
    assert.equal(useSettingsStore.getState().pasteSwapHotkey, "");
    s.setGithubSyncRepoUrl("https://github.com/someone/data.git");
    assert.equal(storage.getItem("githubSyncRepoUrl"), "https://github.com/someone/data.git");
  });

  await t.test("profiles are normalized on save and keep a stable reference", () => {
    const s = useSettingsStore.getState();
    s.setCleanupAppProfiles([
      { id: "x", label: "Slack", match: { exe: "Slack.EXE" }, enhance: "off", instructions: "Hi" },
      { id: "bad", match: { exe: "C:\\evil.exe" } },
    ]);
    const saved = useSettingsStore.getState().cleanupAppProfiles;
    assert.deepEqual(
      saved.map((p) => [p.id, p.match.exe, p.enhance]),
      [["x", "slack.exe", "off"]]
    );
    assert.deepEqual(JSON.parse(storage.getItem("cleanupAppProfiles")), saved);
    assert.equal(useSettingsStore.getState().cleanupAppProfiles, saved, "same array on re-read");
    assert.equal(typeof profiles.normalizeCleanupAppProfiles, "function");
  });

  await t.test("a managed policy without screen capture turns the screenshot source off", () => {
    const raw = useSettingsStore.getState();
    assert.equal(raw.cleanupContextScreenshot, true);
    assert.equal(
      selectPolicyEffectiveSettings(raw, managed(false)).cleanupContextScreenshot,
      false
    );
    assert.equal(selectPolicyEffectiveSettings(raw, managed(true)).cleanupContextScreenshot, true);
    assert.equal(useSettingsStore.getState().cleanupContextScreenshot, true, "raw state untouched");
  });
});

test("the storage listener parses fork keys by type", async (t) => {
  const listeners = [];
  const { storage } = installBrowserGlobals(t, {
    window: {
      addEventListener(type, listener) {
        if (type === "storage") listeners.push(listener);
      },
      electronAPI: { setDictionary: async () => ({ success: true }) },
    },
  });
  const vite = await createRendererServer(t, {
    cachePrefix: "openwhispr-settings-cleanup-enhance-listener-test-",
    resolveAlias: { "@": path.resolve(__dirname, "../../src") },
  });
  await vite.ssrLoadModule("/models/ModelRegistry.ts");
  const { useSettingsStore, initializeSettings } = await vite.ssrLoadModule(
    "/stores/settingsStore.ts"
  );
  await initializeSettings();
  assert.ok(listeners.length > 0, "initializeSettings subscribes to storage events");
  const emit = (key, newValue) => {
    storage.setItem(key, newValue);
    for (const listener of listeners) listener({ key, newValue, storageArea: storage });
  };

  emit("cleanupEnhanceEnabled", "false");
  assert.equal(useSettingsStore.getState().cleanupEnhanceEnabled, false);
  emit("cleanupContextTerminalLines", "77777");
  assert.equal(useSettingsStore.getState().cleanupContextTerminalLines, 5000);
  emit("cleanupAppProfiles", JSON.stringify([{ id: "a", match: { exe: "Code.exe" } }]));
  const profiles = useSettingsStore.getState().cleanupAppProfiles;
  assert.deepEqual(
    profiles.map((p) => [p.id, p.match.exe, p.enhance]),
    [["a", "code.exe", "inherit"]]
  );
  emit("cleanupAppProfiles", "{broken");
  assert.deepEqual(useSettingsStore.getState().cleanupAppProfiles, []);
});
