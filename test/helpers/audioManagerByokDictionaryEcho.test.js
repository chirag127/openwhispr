const test = require("node:test");
const assert = require("node:assert/strict");
const { loadAudioManager } = require("./harness/audioManager");

// Fork (2026-12-07 incident): Groq whisper-large-v3-turbo answered a 1.9 s clip
// with four of the prompt's hint terms. No echo guard fits a short whole-text
// echo of a long prompt, so a list-shaped transcript is re-asked without the
// prompt, and the retry decides, as the local whisper.cpp path already does.

const DICTIONARY = [
  "OpenWhispr",
  "Electron",
  "Vite",
  "Playwright",
  "renderer",
  "Tailscale",
  "Traefik",
  "submodule",
  "Defender",
  "Sonar",
  "Gemini",
  "Hydrogen",
];

function stubFetch(t, { prompted, promptFree }) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (endpoint, init) => {
    const hasPrompt = init.body.has("prompt");
    calls.push({ hasPrompt, signal: init.signal });
    const reply = hasPrompt ? prompted : promptFree;
    if (reply instanceof Error) throw reply;
    const body = typeof reply === "function" ? await reply() : reply;
    return {
      ok: true,
      status: 200,
      type: "basic",
      headers: { get: () => "application/json" },
      text: async () => JSON.stringify(typeof body === "string" ? { text: body } : body),
    };
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  return calls;
}

test("BYOK Groq dictation re-asks without the prompt when the transcript lists hint terms", async (t) => {
  const { setSettings, createManager } = await loadAudioManager(t, {
    cachePrefix: "openwhispr-byok-dictionary-echo-test-",
    settingsKey: "__byokDictionaryEchoSettings",
  });
  setSettings({
    useLocalWhisper: false,
    allowLocalFallback: false,
    cloudTranscriptionProvider: "groq",
    customDictionary: DICTIONARY,
    snippets: [],
  });
  const audioBlob = new Blob([new ArrayBuffer(8)], { type: "audio/webm" });
  const makeManager = (overrides = {}) =>
    createManager({
      getEffectiveSttLanguage: () => "auto",
      getTranscriptionModel: () => "whisper-large-v3-turbo",
      getTranscriptionEndpoint: () => "https://api.groq.com/openai/v1/audio/transcriptions",
      getAPIKey: async () => "k",
      getKeyterms: () => [],
      shouldStreamTranscription: () => false,
      processTranscription: async (text) => text,
      isReasoningAvailable: async () => false,
      ...overrides,
    });

  await t.test("the prompt-free retry replaces the echo", async (t) => {
    const calls = stubFetch(t, {
      prompted: " Defender, Sonar, submodule, Pag.",
      promptFree: " Page.",
    });
    const result = await makeManager().processWithOpenAIAPI(audioBlob, {});
    assert.equal(result.rawText, "Page.");
    assert.equal(calls.length, 2);
    assert.equal(calls[0].hasPrompt, true);
    assert.equal(calls[1].hasPrompt, false);
  });

  await t.test("an empty retry discards the recording as an echo", async (t) => {
    stubFetch(t, { prompted: " Defender, Sonar, submodule, Pag.", promptFree: "" });
    await assert.rejects(makeManager().processWithOpenAIAPI(audioBlob, {}), {
      code: "DICTIONARY_ECHO",
    });
  });

  await t.test("real dictation of the terms keeps the original spelling", async (t) => {
    const calls = stubFetch(t, {
      prompted: "Electron, Vite, Playwright.",
      promptFree: "Electron, Vite, Playwright.",
    });
    const result = await makeManager().processWithOpenAIAPI(audioBlob, {});
    assert.equal(result.rawText, "Electron, Vite, Playwright.");
    assert.equal(calls.length, 2);
  });

  await t.test("a plain sentence makes one request", async (t) => {
    const calls = stubFetch(t, { prompted: "Please rebase the branch today.", promptFree: "x" });
    const result = await makeManager().processWithOpenAIAPI(audioBlob, {});
    assert.equal(result.rawText, "Please rebase the branch today.");
    assert.equal(calls.length, 1);
  });

  await t.test("a failed retry keeps the initial text", async (t) => {
    stubFetch(t, {
      prompted: "Electron, Vite, Playwright.",
      promptFree: new TypeError("Failed to fetch"),
    });
    const result = await makeManager().processWithOpenAIAPI(audioBlob, {});
    assert.equal(result.rawText, "Electron, Vite, Playwright.");
  });

  await t.test("a cancel during the retry propagates", async (t) => {
    let cancelled = false;
    stubFetch(t, {
      prompted: " Defender, Sonar, submodule, Pag.",
      promptFree: async () => {
        cancelled = true;
        return " Page.";
      },
    });
    await assert.rejects(
      makeManager().processWithOpenAIAPI(audioBlob, {}, () => cancelled),
      (error) => error.code !== "DICTIONARY_ECHO" && !("rawText" in error)
    );
  });
});
