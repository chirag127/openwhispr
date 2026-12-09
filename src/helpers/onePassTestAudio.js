// Fork-only "Unified dictation": the "Test with audio" check. One request with
// a 1 s silent WAV as input_audio shows whether the model and endpoint accept
// audio. Pure helpers; nothing here logs, and the WAV is silence, never a recording.
import { onePassEffortFor, onePassModelFor } from "./onePassDictation.js";

const SAMPLE_RATE = 16000;
const SECONDS = 1;
const BYTES_PER_SAMPLE = 2;
const HEADER_BYTES = 44;
const MAX_ERROR_CHARS = 300;

const TEST_TEXT =
  "The attached audio is a one-second connection test. Reply with the JSON object only.";
const TEST_SYSTEM_PROMPT =
  'This is a connection test. The attached audio is one second of silence. Reply with one JSON object and nothing else, with no code fence: {"transcript": "", "cleaned": "", "corrected_terms": []}.';

/** 1 s of 16 kHz mono 16-bit PCM silence in a RIFF/WAVE container. */
export function silentWavBytes() {
  const dataBytes = SAMPLE_RATE * SECONDS * BYTES_PER_SAMPLE;
  const bytes = new Uint8Array(HEADER_BYTES + dataBytes);
  const view = new DataView(bytes.buffer);
  const ascii = (offset, text) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * BYTES_PER_SAMPLE, true);
  view.setUint16(32, BYTES_PER_SAMPLE, true);
  view.setUint16(34, 8 * BYTES_PER_SAMPLE, true);
  ascii(36, "data");
  view.setUint32(40, dataBytes, true);
  return bytes;
}

/** Base64 without a data-URL prefix. */
export function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function silentWavBase64() {
  return bytesToBase64(silentWavBytes());
}

/**
 * The processText arguments for the test: one attempt, a short deadline.
 * @param {Record<string, any> | null | undefined} settings
 * @returns {{ text: string, model: string, config: import("../services/BaseReasoningService").ReasoningConfig }}
 */
export function onePassTestAudioRequest(settings) {
  return {
    text: TEST_TEXT,
    model: onePassModelFor(settings),
    config: {
      systemPrompt: TEST_SYSTEM_PROMPT,
      audioInput: { data: silentWavBase64(), format: "wav" },
      inferenceScope: "dictationCleanup",
      temperature: 0,
      disableThinking: false,
      reasoningEffort: onePassEffortFor(settings) || undefined,
      // As the dictation request does, so the effort parameters match it.
      requireCompleteOutput: true,
      maxRetries: 0,
      requestTimeoutSeconds: 30,
      maxTokens: 2048,
    },
  };
}

// Dictation cleanup errors carry an i18n key as their message.
const I18N_KEY = /^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9_]+){2,}$/;

/** What the failed state shows: the provider's message, else a code. */
export function testAudioErrorText(error) {
  const message = typeof error?.message === "string" ? error.message.trim() : "";
  if (message) {
    return { text: message.slice(0, MAX_ERROR_CHARS), isKey: I18N_KEY.test(message) };
  }
  if (typeof error?.code === "string" && error.code) return { text: error.code, isKey: false };
  if (typeof error?.status === "number") return { text: `HTTP_${error.status}`, isKey: false };
  return { text: "ERROR", isKey: false };
}
