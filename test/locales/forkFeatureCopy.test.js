// Fork-only features (Also enhance, cleanup context, per-app profiles, GitHub
// data sync, raw-vs-cleaned swap) need their copy in every locale, with the
// placeholders their callers pass.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const LOCALES = path.join(__dirname, "../../src/locales");
const LANGUAGES = ["ar", "de", "en", "es", "fr", "it", "ja", "pt", "ru", "zh-CN", "zh-TW"];

const SOURCES = [
  "screenshot",
  "cursorText",
  "appInfo",
  "recentDictations",
  "claudeSession",
  "terminal",
  "history",
  "git",
];
const LIMITS = [
  "claudeMessages",
  "terminalLines",
  "historyCount",
  "recentCount",
  "recentMinutes",
  "surroundingChars",
  "gitCommits",
];
const SYNC_ERRORS = [
  "GIT_MISSING",
  "NOT_CONFIGURED",
  "INVALID_URL",
  "AUTH_FAILED",
  "NETWORK",
  "PUSH_REJECTED",
  "TIMEOUT",
  "IMPORT_FAILED",
  "GIT_FAILED",
  "LOCKED",
];

const prefixed = (prefix, names) => names.map((name) => `${prefix}.${name}`);

// key -> placeholders the caller passes (empty: none)
const REQUIRED = new Map([
  ...prefixed("settingsPage.cleanupEnhance", [
    "title",
    "description",
    "enable",
    "enableDescription",
    "timeout",
    "timeoutDescription",
    "maxTokens",
    "autoLearn",
    "autoLearnDescription",
    "pasteSwapNotice",
    "pasteSwapNoticeDescription",
    "pasteSwapHotkey",
    "pasteSwapHotkeyHelp",
    "cloudModeUnsupported",
    "customPromptNote",
  ]).map((key) => [key, []]),
  ...prefixed("settingsPage.cleanupContext", [
    "title",
    "description",
    "privacyNote",
    "policyBlocked",
    "unavailableUntilRestart",
    ...SOURCES.flatMap((source) => [`sources.${source}.label`, `sources.${source}.description`]),
    ...LIMITS.map((limit) => `limits.${limit}`),
  ]).map((key) => [key, []]),
  ...prefixed("settingsPage.cleanupAppProfiles", [
    "title",
    "description",
    "add",
    "remove",
    "label",
    "exe",
    "exePlaceholderHelp",
    "titleIncludes",
    "enhance",
    "enhanceInherit",
    "enhanceOn",
    "enhanceOff",
    "instructions",
    "instructionsHelp",
    "empty",
    "save",
    "saved",
    "invalidExe",
  ]).map((key) => [key, []]),
  ...prefixed("settingsPage.githubSync", [
    "title",
    "description",
    "enable",
    "repoUrl",
    "repoUrlHelp",
    "interval",
    "intervalHelp",
    "includeNotes",
    "syncNow",
    "syncing",
    "lastResult",
    "never",
    "success",
    "unavailableUntilRestart",
    ...SYNC_ERRORS.map((code) => `errors.${code}`),
  ]).map((key) => [key, []]),
  ["settingsPage.githubSync.nextRun", ["time"]],
  ["settingsPage.githubSync.imported", ["total"]],
  ["settingsPage.githubSync.exported", ["total"]],
  ...prefixed("pasteSwap", [
    "titleCleaned",
    "titleEnhanced",
    "pasteRaw",
    "pasteCleaned",
    "copyRaw",
    "copied",
    "swapFailed",
    "notSwappable.multilineTerminal",
    "notSwappable.tooLong",
    "notSwappable.noTarget",
    "notSwappable.unsupportedPlatform",
    "notSwappable.stale",
    "notSwappable.focusChanged",
  ]).map((key) => [key, []]),
  ["pasteSwap.rawPreview", ["text"]],
  ["pasteSwap.hotkeyHint", ["hotkey"]],
  ["notices.cleanupContext.screenshotSkipped", []],
  ["notices.cleanupContext.learnedTerms", ["terms"]],
]);

const load = (lang) =>
  JSON.parse(fs.readFileSync(path.join(LOCALES, lang, "translation.json"), "utf8"));

const lookup = (tree, key) =>
  key
    .split(".")
    .reduce((node, part) => (node && typeof node === "object" ? node[part] : undefined), tree);

const placeholders = (value) =>
  [...new Set([...value.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]))].sort();

test("every fork feature key is a non-empty string with the caller's placeholders in every locale", () => {
  const problems = [];
  for (const lang of LANGUAGES) {
    const tree = load(lang);
    for (const [key, expected] of REQUIRED) {
      const value = lookup(tree, key);
      if (typeof value !== "string" || value.trim() === "") {
        problems.push(`${lang}: ${key} missing`);
        continue;
      }
      const found = placeholders(value);
      if (found.join() !== [...expected].sort().join()) {
        problems.push(
          `${lang}: ${key} has {{${found.join(", ")}}}, expected {{${expected.join(", ")}}}`
        );
      }
    }
  }
  assert.deepEqual(problems, []);
});

test("fork feature copy is translated, not English, in every other locale", () => {
  const en = load("en");
  const untranslated = [];
  for (const lang of LANGUAGES) {
    if (lang === "en") continue;
    const tree = load(lang);
    for (const key of REQUIRED.keys()) {
      const value = lookup(tree, key);
      if (typeof value === "string" && value === lookup(en, key))
        untranslated.push(`${lang}: ${key}`);
    }
  }
  assert.deepEqual(untranslated, []);
});

test("cleanup context copy states that context is sent without redaction", () => {
  const note = load("en").settingsPage?.cleanupContext?.privacyNote ?? "";
  assert.match(note, /as is|without redaction|no redaction/i);
  assert.match(note, /password/i);
});

test("the sync description never promises that audio or API keys are uploaded", () => {
  const description = load("en").settingsPage?.githubSync?.description ?? "";
  assert.match(description, /private/i);
  assert.match(description, /never/i);
  assert.match(description, /audio/i);
  assert.match(description, /API keys/i);
});
