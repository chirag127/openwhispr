// Fork-only "Unified dictation": the "Test with audio" request helpers.
const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../src/helpers/onePassTestAudio.js");

const ascii = (bytes, start, length) =>
  Buffer.from(bytes.subarray(start, start + length)).toString("ascii");

test("the silent WAV is 1 s of 16 kHz mono 16-bit PCM with a 44-byte header", async () => {
  const { silentWavBytes } = await load();
  const bytes = silentWavBytes();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(bytes.length, 44 + 32000);
  assert.equal(ascii(bytes, 0, 4), "RIFF");
  assert.equal(view.getUint32(4, true), 36 + 32000, "RIFF chunk size");
  assert.equal(ascii(bytes, 8, 4), "WAVE");
  assert.equal(ascii(bytes, 12, 4), "fmt ");
  assert.equal(view.getUint32(16, true), 16, "PCM fmt chunk size");
  assert.equal(view.getUint16(20, true), 1, "PCM format");
  assert.equal(view.getUint16(22, true), 1, "mono");
  assert.equal(view.getUint32(24, true), 16000, "sample rate");
  assert.equal(view.getUint32(28, true), 32000, "byte rate");
  assert.equal(view.getUint16(32, true), 2, "block align");
  assert.equal(view.getUint16(34, true), 16, "bits per sample");
  assert.equal(ascii(bytes, 36, 4), "data");
  assert.equal(view.getUint32(40, true), 32000, "data bytes");
  assert.ok(
    bytes.subarray(44).every((b) => b === 0),
    "silence"
  );
});

test("base64 has no data-URL prefix and round-trips the bytes", async () => {
  const { bytesToBase64, silentWavBase64, silentWavBytes } = await load();
  assert.equal(bytesToBase64(new Uint8Array([104, 105, 0, 255])), "aGkA/w==");
  const encoded = silentWavBase64();
  assert.ok(!encoded.startsWith("data:"));
  assert.deepEqual(new Uint8Array(Buffer.from(encoded, "base64")), silentWavBytes());
});

test("the request is one attempt with wav input_audio and the one-pass model and effort", async () => {
  const { onePassTestAudioRequest, silentWavBase64 } = await load();
  const { text, model, config } = onePassTestAudioRequest({
    onePassModel: " gemini-4-neon ",
    onePassReasoningEffort: "medium",
  });
  assert.equal(typeof text, "string");
  assert.ok(text.length > 0 && text.length < 200);
  assert.equal(model, "gemini-4-neon");
  assert.deepEqual(config.audioInput, { data: silentWavBase64(), format: "wav" });
  assert.match(config.systemPrompt, /"transcript"/);
  assert.equal(config.inferenceScope, "dictationCleanup");
  assert.equal(config.temperature, 0);
  assert.equal(config.disableThinking, false);
  assert.equal(config.requireCompleteOutput, true, "the dictation's effort rules");
  assert.equal(config.reasoningEffort, "medium");
  assert.equal(config.maxRetries, 0);
  assert.equal(config.requestTimeoutSeconds, 30);
  assert.equal(config.maxTokens, 2048);

  const defaults = onePassTestAudioRequest({});
  assert.equal(defaults.model, "dictation");
  assert.equal(defaults.config.reasoningEffort, "low");
  const auto = onePassTestAudioRequest({ onePassReasoningEffort: "" });
  assert.equal(auto.config.reasoningEffort, undefined, "Auto sends no effort");
});

test("the error text is the provider message, else its code", async () => {
  const { testAudioErrorText } = await load();
  assert.deepEqual(testAudioErrorText(new Error("  Model does not accept audio. ")), {
    text: "Model does not accept audio.",
    isKey: false,
  });
  assert.deepEqual(testAudioErrorText(Object.assign(new Error(""), { status: 415 })), {
    text: "HTTP_415",
    isKey: false,
  });
  assert.deepEqual(testAudioErrorText({ code: "LLM_REQUEST_TIMEOUT" }), {
    text: "LLM_REQUEST_TIMEOUT",
    isKey: false,
  });
  assert.deepEqual(testAudioErrorText(null), { text: "ERROR", isKey: false });
  assert.deepEqual(
    testAudioErrorText(new Error("hooks.audioRecording.errorDescriptions.cleanupEmptyReply")),
    { text: "hooks.audioRecording.errorDescriptions.cleanupEmptyReply", isKey: true }
  );
  assert.equal(testAudioErrorText(new Error("x".repeat(1000))).text.length, 300, "bounded");
});
