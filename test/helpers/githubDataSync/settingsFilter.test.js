const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  isSyncableSettingKey,
  isSyncableSettingValue,
  filterSyncableSettings,
  STALE_SECRET_LOCALSTORAGE_KEYS,
  SECRET_SETTING_KEYS,
} = require("../../../src/helpers/githubDataSync/settingsFilter.js");
const { BYOK_API_KEYS, SECRET_STORE_KEYS_BY_ENV } = require("../../../src/config/secretKeys.js");

const ROOT = path.join(__dirname, "..", "..", "..");

function readStoreStaleList() {
  const source = fs.readFileSync(path.join(ROOT, "src", "stores", "settingsStore.ts"), "utf8");
  const match = source.match(/const STALE_SECRET_LOCALSTORAGE_KEYS = \[([\s\S]*?)\]/);
  assert.ok(match, "settingsStore still declares STALE_SECRET_LOCALSTORAGE_KEYS");
  return [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

test("the copied stale-secret list equals the settings store's list", () => {
  assert.deepEqual([...STALE_SECRET_LOCALSTORAGE_KEYS].sort(), readStoreStaleList().sort());
});

test("every secret-store key and BYOK store key is dropped", () => {
  const all = [
    ...Object.values(SECRET_STORE_KEYS_BY_ENV),
    ...BYOK_API_KEYS.map((k) => k.storeKey),
    ...readStoreStaleList(),
  ];
  for (const key of all) {
    assert.equal(SECRET_SETTING_KEYS.has(key), true, `${key} is in the copied list`);
    assert.equal(isSyncableSettingKey(key), false, key);
  }
});

test("secret-looking names are dropped by pattern", () => {
  for (const key of [
    "someApiKey",
    "api_key_backup",
    "refreshToken",
    "clientSecret",
    "proxyPassword",
    "awsCredentials",
    "sessionId",
    "cookieJar",
    "authState",
    "oauthProvider",
  ]) {
    assert.equal(isSyncableSettingKey(key), false, key);
  }
});

test("sync state, cloud gates, caches and device-local keys are dropped", () => {
  for (const key of [
    "lastSyncedAt",
    "lastSyncedAt.dictionary",
    "syncCursors.notes",
    "orphanedChatCreates.x",
    "parkedNotes",
    "purgedSpaceIds",
    "noteFeedReplay.v1",
    "noteUpdate404Counts",
    "folderWaitStartedAt",
    "folderPushRefused",
    "teamOnlyPass.lastAt",
    "teamSpacesCapability.probedAt",
    "isSignedIn",
    "isSubscribed",
    "authenticationSkipped",
    "skipAuth",
    "cloudBackupEnabled",
    "insightsSyncEnabled",
    "dataRetentionEnabled",
    "customDictionary",
    "snippets",
    "sharedDictionaryHints",
    "gcalAccounts",
    "mcalAccounts",
    "selectedMicDeviceId",
    "selectedMicDeviceLabel",
    "activeWorkspaceId",
    "githubSyncEnabled",
    "githubSyncRepoUrl",
    "pasteSwapHotkey",
    "dictationKey",
    "meetingKey",
    "_promptsMigrated",
  ]) {
    assert.equal(isSyncableSettingKey(key), false, key);
  }
});

test("account-scoped and device-local keys are dropped", () => {
  // Every key SyncService.clearTeamSpaceSessionState clears on sign-out, plus
  // shared-dictionary state and paths or queues that only mean something here.
  for (const key of [
    "teamSpacesCapability",
    "teamSpacesCapability.probedAt",
    "purgedTeamIds",
    "activeWorkspaceId",
    "activeWorkspaceSource",
    "notesTree.expanded",
    "workspaceListCache",
    "sharedDictionaryCapability",
    "sharedDictionaryAccess",
    "sharedDictionaryPendingArrival",
    "sharedDictionaryWelcomed.acct.ws",
    "noteFilesPath",
    "localSetupPending",
    "retiredModelSwitchesQueue",
    "semanticReindexVersion",
    "onboardingCurrentStep",
  ]) {
    assert.equal(isSyncableSettingKey(key), false, key);
  }
});

test("URL settings carrying credentials are never exported", () => {
  const out = filterSyncableSettings({
    remoteTranscriptionUrl: "https://user:pass@stt.example.com/v1",
    cleanupRemoteUrl: "https://llm.example.com/v1?api_key=sk-x",
    azureEndpoint: "https://x.openai.azure.com/?token=abc",
    openaiCloudBaseUrl: "https://api.example.com/v1",
    meetingRemoteTranscriptionUrl: "http://192.168.1.5:9000/asr?lang=en",
  });
  assert.deepEqual(out, {
    openaiCloudBaseUrl: "https://api.example.com/v1",
    meetingRemoteTranscriptionUrl: "http://192.168.1.5:9000/asr?lang=en",
  });
  assert.equal(isSyncableSettingValue("theme", "dark"), true);
  assert.equal(isSyncableSettingValue("theme", 5), false);
});

test("ordinary preferences are kept", () => {
  for (const key of [
    "theme",
    "uiLanguage",
    "preferredLanguage",
    "toneStyles",
    "customPrompt.cleanup",
    "cleanupEnhanceEnabled",
    "cleanupAppProfiles",
    "transcriptionMode",
    "meetingHotkeyLayoutMode",
    "reasoningModelByProvider",
  ]) {
    assert.equal(isSyncableSettingKey(key), true, key);
  }
});

test("filterSyncableSettings keeps only syncable string values under the size cap", () => {
  const out = filterSyncableSettings({
    theme: "light",
    openaiApiKey: "sk-should-never-leave",
    uiLanguage: 5,
    huge: "x".repeat(300_000),
    toneStyles: "{}",
  });
  assert.deepEqual(out, { theme: "light", toneStyles: "{}" });
  assert.deepEqual(filterSyncableSettings(null), {});
  assert.deepEqual(filterSyncableSettings(["a"]), {});
});
