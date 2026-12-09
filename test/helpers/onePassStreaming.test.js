// Fork-only: the settings page's "streams" predicate must agree with
// audioManager.shouldUseStreaming for every personal setup the one-pass branch
// can see (local, managed and OpenWhispr Cloud dictation are ruled out first).
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadAudioManager } = require("./harness/audioManager");

const SETTINGS_KEY = "__onePassStreamingSettings";
const BASE = { useLocalWhisper: false, cloudTranscriptionMode: "byok", isSignedIn: true };
const CASES = {
  groqBatch: {
    cloudTranscriptionProvider: "groq",
    cloudTranscriptionModel: "whisper-large-v3-turbo",
  },
  deepgramKey: {
    cloudTranscriptionProvider: "deepgram",
    cloudTranscriptionModel: "nova-3",
    deepgramApiKey: "k",
  },
  deepgramNoKey: { cloudTranscriptionProvider: "deepgram", cloudTranscriptionModel: "nova-3" },
  assemblyDictation: {
    cloudTranscriptionProvider: "assemblyai",
    cloudTranscriptionModel: "dictation",
    assemblyaiApiKey: "k",
  },
  assemblyStreaming: {
    cloudTranscriptionProvider: "assemblyai",
    cloudTranscriptionModel: "universal-streaming-english",
    assemblyaiApiKey: "k",
  },
  openaiRealtime: {
    cloudTranscriptionProvider: "openai",
    cloudTranscriptionModel: "gpt-4o-mini-transcribe",
    openaiApiKey: "k",
  },
  openaiRealtimeNoKey: {
    cloudTranscriptionProvider: "openai",
    cloudTranscriptionModel: "gpt-4o-mini-transcribe",
  },
  openaiBatch: {
    cloudTranscriptionProvider: "openai",
    cloudTranscriptionModel: "whisper-1",
    openaiApiKey: "k",
  },
  geminiLive: {
    cloudTranscriptionProvider: "gemini",
    cloudTranscriptionModel: "gemini-3.5-transcribe-live",
    geminiApiKey: "k",
  },
  sarvam: { cloudTranscriptionProvider: "sarvam", sarvamApiKey: "k" },
  sarvamNoKey: { cloudTranscriptionProvider: "sarvam" },
  corti: { cloudTranscriptionProvider: "corti", cortiClientId: "id", cortiClientSecret: "s" },
  zoom: { cloudTranscriptionProvider: "zoom", zoomScribeApiKey: "k" },
  tinfoilRealtime: {
    cloudTranscriptionProvider: "tinfoil",
    cloudTranscriptionModel: "voxtral-mini-4b-realtime",
    tinfoilApiKey: "k",
  },
  orukeetCustom: {
    cloudTranscriptionProvider: "custom",
    cloudTranscriptionModel: "orukeet-v0.1.0",
    cloudTranscriptionBaseUrl: "http://h",
    customTranscriptionApiKey: "k",
  },
  selfHosted: {
    cloudTranscriptionProvider: "custom",
    transcriptionMode: "self-hosted",
    remoteTranscriptionUrl: "http://h",
  },
  customBatch: {
    cloudTranscriptionProvider: "custom",
    cloudTranscriptionModel: "whisper",
    cloudTranscriptionBaseUrl: "http://h",
  },
};

test("personalDictationStreams matches shouldUseStreaming on every personal setup", async (t) => {
  const harness = await loadAudioManager(t, {
    cachePrefix: "openwhispr-one-pass-streaming-test-",
    settingsKey: SETTINGS_KEY,
    settings: BASE,
    mockModules: {
      "/services/managedTranscription.ts": `
        export const getManagedTranscriptionResolution = () => undefined;
        export const isManagedTranscriptionActive = () => false;
        export const allowsPersonalDictationCleanup = () => true;
        export const canUseAssemblyAiRewrite = () => false;
      `,
    },
  });
  const { personalDictationStreams } = await harness.vite.ssrLoadModule(
    "/helpers/onePassStreaming.js"
  );
  const manager = harness.createManager({ sttConfig: null, getEffectiveSttLanguage: () => "en" });
  const streams = [];
  for (const [name, overrides] of Object.entries(CASES)) {
    const settings = { ...BASE, ...overrides };
    harness.setSettings(settings);
    const engine = manager.shouldUseStreaming();
    assert.equal(personalDictationStreams(settings), engine, name);
    if (engine) streams.push(name);
  }
  // Guards against a vacuous pass: both sides do stream for these.
  for (const name of ["deepgramKey", "openaiRealtime", "geminiLive", "sarvam", "corti"])
    assert.ok(streams.includes(name), `${name} streams`);
  assert.equal(personalDictationStreams({ ...BASE, useLocalWhisper: true }), false);
  assert.equal(personalDictationStreams({ ...BASE, cloudTranscriptionMode: "openwhispr" }), false);
});
