// Fork-only "Unified dictation" copy: every key the settings page reads exists
// in every locale, with the placeholders its caller passes, and is translated.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const LOCALES = path.join(__dirname, "../../src/locales");
const LANGUAGES = ["ar", "de", "en", "es", "fr", "it", "ja", "pt", "ru", "zh-CN", "zh-TW"];
const ROOT = "settingsPage.unifiedDictation";
const INPUTS = [
  "audio",
  "screenshot",
  "appInfo",
  "recent",
  "cursorText",
  "claudeSession",
  "terminal",
  "git",
];
const REASONS = [
  "localStt",
  "openwhisprStt",
  "streamingStt",
  "managedTranscription",
  "policyTranscription",
  "managedCleanup",
  "policyLlm",
  "cleanupNotCustom",
  "noEndpoint",
  "policyLoading",
  "noModel",
  "other",
];

// key -> placeholders the caller passes
const REQUIRED = new Map([
  ...[
    "switch.label",
    "switch.description",
    "status.active",
    "status.fix",
    ...REASONS.map((reason) => `status.inactive.${reason}`),
    "model.title",
    "model.preset",
    "model.presetDescription",
    ...["default", "hydrogenMedium", "neonLow", "neonMedium", "custom"].map(
      (id) => `model.presets.${id}`
    ),
    "model.modelId",
    "model.modelRequired",
    "model.effort",
    "model.effortHint",
    "model.endpointLabel",
    "model.noEndpoint",
    "model.editEndpoint",
    "model.testAudio",
    "model.testAudioRunning",
    "model.testAudioOk",
    "model.testAudioDescription",
    "inputs.title",
    "inputs.description",
    ...INPUTS.flatMap((id) => [`inputs.${id}.label`, `inputs.${id}.description`]),
    "inputs.audio.always",
    "inputs.recent.off",
    "inputs.unsupported",
    "inputs.sentNowhere",
    "prompt.title",
    "prompt.description",
    "prompt.alsoEnhance.label",
    "prompt.alsoEnhance.description",
    ...["rules", "enhance", "audio", "screenshot", "outputFormat"].map(
      (id) => `prompt.sections.${id}`
    ),
    "prompt.resetSection",
    "prompt.inherited",
    "prompt.enhanceOff",
    "prompt.locked",
    "prompt.generated",
    "lastRequest.title",
    "lastRequest.empty",
    "lastRequest.keepLocal",
    "lastRequest.keepLocalDescription",
    "fallback.title",
    "fallback.summary",
    "fallback.auto",
    "fallback.autoDescription",
    "fallback.cleanupNote",
    "fallback.editCleanup",
    "fallback.editStt",
    "fallback.cleanupTitle",
    "fallback.cleanupDescription",
    "managedNotice.cleanup",
    "managedNotice.stt",
    "managedNotice.open",
  ].map((key) => [key, []]),
  ["status.fellBack", ["code", "time"]],
  ["status.failed", ["code", "time"]],
  ["model.endpoint", ["host"]],
  ["model.testAudioFailed", ["error"]],
  ["inputs.sentTo", ["host"]],
]);

const load = (lang) =>
  JSON.parse(fs.readFileSync(path.join(LOCALES, lang, "translation.json"), "utf8"));
const lookup = (tree, key) =>
  `${ROOT}.${key}`
    .split(".")
    .reduce((node, part) => (node && typeof node === "object" ? node[part] : undefined), tree);
const placeholders = (value) =>
  [...new Set([...value.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]))].sort();

test("every Unified dictation key is a non-empty string with its placeholders", () => {
  const problems = [];
  for (const lang of LANGUAGES) {
    const tree = load(lang);
    for (const [key, expected] of REQUIRED) {
      const value = lookup(tree, key);
      if (typeof value !== "string" || !value.trim()) {
        problems.push(`${lang}: ${key} missing`);
        continue;
      }
      if (placeholders(value).join() !== [...expected].sort().join()) {
        problems.push(`${lang}: ${key} has {{${placeholders(value).join(", ")}}}`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test("the sidebar entry reuses each locale's switch wording and has a translated description", () => {
  const en = load("en").settingsModal.sections.dictationModel;
  const problems = [];
  for (const lang of LANGUAGES) {
    const tree = load(lang);
    const entry = tree.settingsModal?.sections?.dictationModel;
    if (!entry?.label?.trim() || !entry?.description?.trim()) {
      problems.push(`${lang}: settingsModal.sections.dictationModel missing`);
      continue;
    }
    if (entry.label !== lookup(tree, "switch.label")) problems.push(`${lang}: label differs`);
    if (lang !== "en" && entry.description === en.description) problems.push(`${lang}: English`);
  }
  assert.deepEqual(problems, []);
});

test("Unified dictation copy is translated in every other locale", () => {
  const en = load("en");
  const untranslated = [];
  for (const lang of LANGUAGES.filter((l) => l !== "en")) {
    const tree = load(lang);
    for (const key of REQUIRED.keys()) {
      if (lookup(tree, key) === lookup(en, key)) untranslated.push(`${lang}: ${key}`);
    }
  }
  assert.deepEqual(untranslated, []);
});
