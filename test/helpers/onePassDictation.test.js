const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../src/helpers/onePassDictation.js");

// The user's setup: BYOK Groq STT (the fallback), Clean up on the proxy.
const USER_SETTINGS = {
  onePassDictation: true,
  useLocalWhisper: false,
  cloudTranscriptionMode: "byok",
  cloudTranscriptionProvider: "groq",
  cleanupMode: "providers",
  cleanupProvider: "custom",
  cleanupCloudBaseUrl: "http://127.0.0.1:8787/v1",
};
const eligible = (overrides = {}, settings = {}) => ({
  settings: { ...USER_SETTINGS, ...settings },
  audioBytes: 30_000,
  ...overrides,
});

test("the user's setup is eligible", async () => {
  const { isOnePassEligible, onePassIneligibleReason } = await load();
  assert.equal(onePassIneligibleReason(eligible()), null);
  assert.equal(isOnePassEligible(eligible()), true);
});

test("each gate names its reason", async () => {
  const { onePassIneligibleReason, ONE_PASS_MAX_AUDIO_BYTES } = await load();
  const reason = (overrides, settings) => onePassIneligibleReason(eligible(overrides, settings));
  assert.equal(reason({}, { onePassDictation: false }), "off");
  assert.equal(reason({}, { onePassDictation: undefined }), "off");
  assert.equal(reason({ voiceAgentRequested: true }), "voiceAgent");
  assert.equal(reason({ translationRequested: true }), "translation");
  assert.equal(reason({ managedTranscription: { kind: "managed" } }), "managedTranscription");
  assert.equal(reason({}, { useLocalWhisper: true }), "localStt");
  assert.equal(reason({}, { cloudTranscriptionMode: "openwhispr" }), "openwhisprStt");
  assert.equal(reason({ streaming: true }), "streamingStt");
  assert.equal(reason({ managedCleanupKind: "managed" }), "managedCleanup");
  assert.equal(reason({ managedCleanupKind: "error" }), "managedCleanup");
  assert.equal(reason({ policy: { llmProvidersAllowed: false } }), "policyLlm");
  assert.equal(reason({ policy: { customProviderAllowed: false } }), "policyLlm");
  assert.equal(reason({ policy: { transcriptionProvidersAllowed: false } }), "policyTranscription");
  assert.equal(reason({}, { cleanupProvider: "gemini" }), "cleanupNotCustom");
  assert.equal(reason({}, { cleanupProvider: "anthropic" }), "cleanupNotCustom");
  assert.equal(reason({}, { cleanupMode: "openwhispr" }), "cleanupNotCustom");
  assert.equal(reason({}, { cleanupCloudBaseUrl: "  " }), "noEndpoint");
  assert.equal(reason({}, { onePassModel: "  " }), "noModel");
  assert.equal(reason({}, { onePassModel: undefined }), null, "a missing key uses the default");
  assert.equal(reason({ audioBytes: 0 }), "noAudio");
  assert.equal(reason({ audioBytes: ONE_PASS_MAX_AUDIO_BYTES + 1 }), "tooLarge");
});

test("model and effort default to the dictation alias at low effort", async () => {
  const { onePassModelFor, onePassEffortFor } = await load();
  assert.equal(onePassModelFor({}), "dictation");
  assert.equal(onePassModelFor({ onePassModel: "  " }), "dictation");
  assert.equal(onePassModelFor({ onePassModel: " gemini-4-neon " }), "gemini-4-neon");
  assert.equal(onePassEffortFor({}), "low");
  assert.equal(onePassEffortFor({ onePassReasoningEffort: "medium" }), "medium");
  assert.equal(onePassEffortFor({ onePassReasoningEffort: "" }), "", "empty means Auto");
});

test("audioFormatForMime maps recorder MIME types to input_audio formats", async () => {
  const { audioFormatForMime } = await load();
  assert.equal(audioFormatForMime("audio/webm;codecs=opus"), "webm");
  assert.equal(audioFormatForMime("audio/wav"), "wav");
  assert.equal(audioFormatForMime("audio/mpeg"), "mp3");
  assert.equal(audioFormatForMime("audio/ogg; codecs=opus"), "ogg");
  assert.equal(audioFormatForMime("video/x-matroska"), null);
  assert.equal(audioFormatForMime(""), null);
});

test("token room and deadline grow with the recording, within bounds", async () => {
  const { onePassMaxTokens, onePassTimeoutSeconds } = await load();
  assert.equal(onePassMaxTokens(0), 8192);
  assert.equal(onePassMaxTokens(undefined), 8192);
  assert.ok(onePassMaxTokens(900) > onePassMaxTokens(60));
  assert.equal(onePassMaxTokens(100_000), 32768);
  assert.equal(onePassTimeoutSeconds(0), 30);
  assert.equal(onePassTimeoutSeconds(20), 40);
  assert.equal(onePassTimeoutSeconds(10_000), 120);
});

test("parseOnePassReply reads the JSON contract, fenced or not", async () => {
  const { parseOnePassReply } = await load();
  assert.deepEqual(
    parseOnePassReply(
      '{"transcript":" um hello world ","cleaned":"Hello world.","corrected_terms":["Vite",3]}'
    ),
    { transcript: "um hello world", cleaned: "Hello world.", correctedTerms: ["Vite"] }
  );
  assert.deepEqual(parseOnePassReply('```json\n{"transcript":"a","cleaned":"A."}\n```'), {
    transcript: "a",
    cleaned: "A.",
    correctedTerms: [],
  });
  assert.deepEqual(parseOnePassReply('{"transcript":"","cleaned":""}'), {
    transcript: "",
    cleaned: "",
    correctedTerms: [],
  });
});

test("parseOnePassReply refuses anything outside the contract", async () => {
  const { parseOnePassReply } = await load();
  assert.equal(parseOnePassReply("I cannot hear any audio in this request."), null);
  assert.equal(parseOnePassReply('{"answer":"hi"}'), null);
  assert.equal(parseOnePassReply("[1,2]"), null);
  assert.equal(parseOnePassReply('{"transcript": "cut off'), null);
  assert.equal(parseOnePassReply(undefined), null);
});

test("a cancel, a policy refusal or an account change never falls back", async () => {
  const { onePassFallbackAllowed, onePassError } = await load();
  const http = (status) => Object.assign(new Error("x"), { status });
  assert.equal(onePassFallbackAllowed(http(500)), true);
  assert.equal(onePassFallbackAllowed(onePassError("LLM_REQUEST_TIMEOUT")), true);
  assert.equal(onePassFallbackAllowed(onePassError("ONE_PASS_BAD_REPLY")), true);
  assert.equal(onePassFallbackAllowed(http(500), { cancelled: true }), false);
  assert.equal(onePassFallbackAllowed(http(500), { fallbackEnabled: false }), false);
  assert.equal(onePassFallbackAllowed(http(499)), false);
  assert.equal(onePassFallbackAllowed(new DOMException("x", "AbortError")), false);
  assert.equal(onePassFallbackAllowed(onePassError("AUTH_CONTEXT_CHANGED")), false);
  assert.equal(onePassFallbackAllowed(onePassError("POLICY_RESTRICTED")), false);
  assert.equal(onePassFallbackAllowed(onePassError("NO_SPEECH_DETECTED")), false);
  assert.equal(
    onePassFallbackAllowed(http(403), { isPolicyRefusal: (e) => e.status === 403 }),
    false
  );
});

test("onePassErrorCode is content-free", async () => {
  const { onePassErrorCode } = await load();
  assert.equal(onePassErrorCode(Object.assign(new Error("secret text"), { code: "X_Y" })), "X_Y");
  assert.equal(
    onePassErrorCode(Object.assign(new Error("secret text"), { status: 400 })),
    "HTTP_400"
  );
  assert.equal(onePassErrorCode(new Error("secret text")), "ERROR");
  assert.equal(onePassErrorCode(null), null);
});

test("onePassCaptureOptions asks for the active window and its identity", async () => {
  const { onePassCaptureOptions } = await load();
  const limits = { recentCount: 10 };
  const off = { screenshot: false, appInfo: false, cursorText: false };
  assert.deepEqual(
    onePassCaptureOptions(null, { limits, screenshotWanted: true, screenAllowed: true }),
    { sources: { screenshot: true, appInfo: true }, limits }
  );
  assert.deepEqual(
    onePassCaptureOptions(
      { sources: { ...off, cursorText: true }, limits },
      { limits, screenshotWanted: true, screenAllowed: false }
    ),
    { sources: { ...off, cursorText: true, appInfo: true }, limits },
    "policy keeps the screenshot off and the enhance sources stay"
  );
  assert.equal(
    onePassCaptureOptions(null, { limits, screenshotWanted: false, screenAllowed: true }).sources
      .screenshot,
    false
  );
});

test("onePassCaptureOptions follows the one-pass app info and recent dictations keys", async () => {
  const { onePassCaptureOptions } = await load();
  const limits = { recentCount: 10, historyCount: 20 };
  const enhance = { sources: { appInfo: true, recentDictations: true, cursorText: true }, limits };
  const off = onePassCaptureOptions(enhance, {
    screenshotWanted: false,
    appInfo: false,
    recentDictations: 0,
  });
  assert.equal(off.sources.appInfo, false);
  assert.equal(off.sources.recentDictations, false);
  assert.equal(off.sources.cursorText, true, "shared Also-enhance sources stay");
  const on = onePassCaptureOptions(null, { limits, appInfo: true, recentDictations: 3 });
  assert.equal(on.sources.appInfo, true);
  assert.equal(on.sources.recentDictations, true);
  assert.deepEqual(on.limits, { recentCount: 3, historyCount: 20 });
  assert.equal(limits.recentCount, 10, "the caller's limits are not mutated");
});

test("content protection follows the assistant or the one-pass screenshot", async () => {
  const { screenContextProtectionWanted: wanted } = await load();
  assert.equal(wanted({}), false);
  assert.equal(wanted({ voiceAgentScreenContext: true }), true);
  assert.equal(wanted({ onePassDictation: true }), true, "screenshot defaults on");
  assert.equal(wanted({ onePassDictation: true, onePassScreenContext: false }), false);
  assert.equal(wanted({ onePassDictation: false, onePassScreenContext: true }), false);
});

test("blobToBase64 encodes the bytes without a prefix", async () => {
  const { blobToBase64 } = await load();
  const blob = new Blob([new Uint8Array([104, 105, 0, 255])]);
  assert.equal(await blobToBase64(blob), Buffer.from([104, 105, 0, 255]).toString("base64"));
});
