// Fork-only: which localStorage settings GitHub data sync may export. Pure ES
// module with no imports, so the renderer bridge (Vite) and the main process
// (require of an ES module) share it. The secret lists are copied in on
// purpose; test/helpers/githubDataSync/settingsFilter.test.js asserts they
// still equal config/secretKeys.js and the settings store.

// SECRET_STORE_KEYS_BY_ENV values, which include every BYOK_API_KEYS storeKey.
const SECRET_STORE_KEYS = [
  "openaiApiKey",
  "anthropicApiKey",
  "geminiApiKey",
  "groqApiKey",
  "xaiApiKey",
  "sarvamApiKey",
  "mistralApiKey",
  "openrouterApiKey",
  "tinfoilApiKey",
  "cortiApiKey",
  "deepgramApiKey",
  "assemblyaiApiKey",
  "elevenlabsApiKey",
  "cohereApiKey",
  "noteFormattingCustomApiKey",
  "translationCustomApiKey",
  "dictationAgentCustomApiKey",
  "dictationAgentVisionCustomApiKey",
  "chatAgentCustomApiKey",
  "cortiClientId",
  "cortiClientSecret",
  "customTranscriptionApiKey",
  "selfHostedSttHeaders",
  "cleanupCustomApiKey",
  "bedrockAccessKeyId",
  "bedrockSecretAccessKey",
  "bedrockSessionToken",
  "azureApiKey",
  "vertexApiKey",
  "zoomScribeApiKey",
];

// settingsStore.ts STALE_SECRET_LOCALSTORAGE_KEYS.
export const STALE_SECRET_LOCALSTORAGE_KEYS = [
  "openaiApiKey",
  "anthropicApiKey",
  "geminiApiKey",
  "groqApiKey",
  "xaiApiKey",
  "mistralApiKey",
  "sarvamApiKey",
  "openrouterApiKey",
  "cortiClientId",
  "cortiClientSecret",
  "cortiApiKey",
  "tinfoilApiKey",
  "deepgramApiKey",
  "assemblyaiApiKey",
  "elevenlabsApiKey",
  "cohereApiKey",
  "customTranscriptionApiKey",
  "selfHostedSttHeaders",
  "customReasoningApiKey",
  "cleanupCustomApiKey",
  "noteFormattingCustomApiKey",
  "translationCustomApiKey",
  "dictationAgentCustomApiKey",
  "dictationAgentVisionCustomApiKey",
  "chatAgentCustomApiKey",
  "bedrockAccessKeyId",
  "bedrockSecretAccessKey",
  "bedrockSessionToken",
  "azureApiKey",
  "vertexApiKey",
  "zoomScribeApiKey",
];

export const SECRET_SETTING_KEYS = new Set([
  ...SECRET_STORE_KEYS,
  ...STALE_SECRET_LOCALSTORAGE_KEYS,
]);

const SECRET_PATTERN = /api.?key|token|secret|password|credential|session|cookie|auth/i;

const SYNC_STATE_PREFIXES = [
  "lastSyncedAt",
  "syncCursors.",
  "orphanedChatCreates.",
  "parked",
  "purgedSpaceIds",
  "noteFeedReplay",
  "noteUpdate404Counts",
  "teamOnlyPass.",
  // Account-scoped (SyncService.clearTeamSpaceSessionState clears these on sign-out).
  "teamSpacesCapability",
  "notesTree.",
  "sharedDictionaryWelcomed.",
  "githubSync",
];

const EXCLUDED_KEYS = new Set([
  // Cloud gates (SyncService CAN_SYNC_KEYS) and sign-in state.
  "isSignedIn",
  "cloudBackupEnabled",
  "isSubscribed",
  "insightsSyncEnabled",
  "dataRetentionEnabled",
  "authenticationSkipped",
  "skipAuth",
  // Caches of database rows; the rows themselves are synced.
  "customDictionary",
  "snippets",
  "sharedDictionaryHints",
  // Calendar logins and device-local choices.
  "gcalAccounts",
  "mcalAccounts",
  "selectedMicDeviceId",
  "selectedMicDeviceLabel",
  "activeWorkspaceId",
  // Account-scoped ids and caches another account must never see.
  "activeWorkspaceSource",
  "workspaceListCache",
  "purgedTeamIds",
  "sharedDictionaryCapability",
  "sharedDictionaryAccess",
  "sharedDictionaryPendingArrival",
  // Paths, queues and progress that only mean something on this device.
  "noteFilesPath",
  "localSetupPending",
  "retiredModelSwitchesQueue",
  "semanticReindexVersion",
  "onboardingCurrentStep",
  // Hotkeys depend on the keyboard and OS of each device.
  "dictationKey",
  "meetingKey",
  "voiceAgentKey",
  "translationKey",
  "pasteSwapHotkey",
]);

/** A localStorage value above this size is never exported. */
const MAX_SETTING_VALUE_LENGTH = 200_000;

const URL_KEY = /(Url|BaseUrl|Endpoint)$/;

// A URL with user:pass or a secret-named query parameter (?api_key=, ?token=)
// carries a credential, whatever its key is called.
function urlCarriesCredential(value) {
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return false;
  }
  if (url.username || url.password) return true;
  for (const name of url.searchParams.keys()) {
    if (SECRET_PATTERN.test(name)) return true;
  }
  return false;
}

export function isSyncableSettingKey(key) {
  if (typeof key !== "string" || !key) return false;
  if (key.startsWith("_")) return false;
  if (SECRET_SETTING_KEYS.has(key) || EXCLUDED_KEYS.has(key)) return false;
  if (SECRET_PATTERN.test(key)) return false;
  if (/^folder[A-Z]/.test(key)) return false;
  return !SYNC_STATE_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/** A syncable key whose value is a string under the size cap and, for a URL, holds no credential. */
export function isSyncableSettingValue(key, value) {
  if (!isSyncableSettingKey(key)) return false;
  if (typeof value !== "string" || value.length > MAX_SETTING_VALUE_LENGTH) return false;
  return !(URL_KEY.test(key) && urlCarriesCredential(value));
}

/** Keeps only syncable keys whose value passes isSyncableSettingValue. */
export function filterSyncableSettings(values) {
  const out = {};
  if (!values || typeof values !== "object" || Array.isArray(values)) return out;
  for (const [key, value] of Object.entries(values)) {
    if (isSyncableSettingValue(key, value)) out[key] = value;
  }
  return out;
}
