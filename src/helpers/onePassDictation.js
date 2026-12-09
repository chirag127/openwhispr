// Fork-only "Unified dictation" (chirag127 fork): one chat request carries the
// recorded audio, the active window's screenshot and the cleanup, enhance and
// dictionary prompt, and its reply is the text that gets pasted. Pure helpers;
// audioManager wires them. Logs and records here never hold content in logs:
// booleans and sizes only.

export const ONE_PASS_DEFAULT_MODEL = "dictation";
export const ONE_PASS_DEFAULT_EFFORT = "low";
// About 20 MB once base64-encoded, the proxy's audio route ceiling.
export const ONE_PASS_MAX_AUDIO_BYTES = 15 * 1024 * 1024;

// Formats the proxy's input_audio mapper accepts (sap-aic-openai-proxy mapper.ts).
const AUDIO_FORMATS = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/flac": "flac",
  "audio/x-flac": "flac",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/aac": "aac",
};

/** input_audio format for a MIME type ("audio/webm;codecs=opus" -> "webm"), or null. */
export function audioFormatForMime(mime) {
  const base = String(mime || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  return AUDIO_FORMATS[base] ?? null;
}

export function onePassModelFor(settings) {
  const model = typeof settings?.onePassModel === "string" ? settings.onePassModel.trim() : "";
  return model || ONE_PASS_DEFAULT_MODEL;
}

/** "" means Auto (no effort sent), as in the cleanup effort Select. */
export function onePassEffortFor(settings) {
  const effort = settings?.onePassReasoningEffort;
  return typeof effort === "string" ? effort.trim() : ONE_PASS_DEFAULT_EFFORT;
}

/**
 * Why this dictation cannot take the one-pass route, or null when it can.
 * Every gate fails closed. `managedCleanupKind` is the dictationCleanup scope's
 * managed resolution kind ("manual" when the user's own setup applies).
 * @param {{
 *   settings?: Record<string, any> | null,
 *   voiceAgentRequested?: boolean,
 *   translationRequested?: boolean,
 *   managedTranscription?: unknown,
 *   managedCleanupKind?: string,
 *   policy?: { llmProvidersAllowed?: boolean, customProviderAllowed?: boolean, transcriptionProvidersAllowed?: boolean },
 *   streaming?: boolean,
 *   audioBytes?: number,
 * }} [input]
 * @returns {string | null}
 */
export function onePassIneligibleReason({
  settings = null,
  voiceAgentRequested = false,
  translationRequested = false,
  managedTranscription = null,
  managedCleanupKind = "manual",
  policy = {},
  streaming = false,
  audioBytes = 0,
} = {}) {
  const s = settings ?? {};
  if (s.onePassDictation !== true) return "off";
  if (voiceAgentRequested) return "voiceAgent";
  if (translationRequested) return "translation";
  if (managedTranscription) return "managedTranscription";
  if (s.useLocalWhisper) return "localStt";
  if (s.cloudTranscriptionMode === "openwhispr") return "openwhisprStt";
  if (streaming) return "streamingStt";
  if (managedCleanupKind !== "manual") return "managedCleanup";
  if (policy.llmProvidersAllowed === false || policy.customProviderAllowed === false) {
    return "policyLlm";
  }
  if (policy.transcriptionProvidersAllowed === false) return "policyTranscription";
  if (s.cleanupMode !== "providers" || s.cleanupProvider !== "custom") return "cleanupNotCustom";
  if (typeof s.cleanupCloudBaseUrl !== "string" || !s.cleanupCloudBaseUrl.trim()) {
    return "noEndpoint";
  }
  // A blank stored model; a missing key still uses the default.
  if (typeof s.onePassModel === "string" && !s.onePassModel.trim()) return "noModel";
  if (!(audioBytes > 0)) return "noAudio";
  if (audioBytes > ONE_PASS_MAX_AUDIO_BYTES) return "tooLarge";
  return null;
}

export function isOnePassEligible(input) {
  return onePassIneligibleReason(input) === null;
}

/**
 * What to ask main's context capture for at hotkey press: the Also-enhance
 * sources the user picked (when any), plus the target window's screenshot and
 * identity. The screenshot is the active window only (captureTargetWindow).
 * App info and recent dictations follow the one-pass keys (onePassInputAppInfo,
 * onePassRecentDictations: 0 is off, else the count); main still reads the
 * identity for per-app profiles with app info off.
 */
export function onePassCaptureOptions(
  enhanceOptions,
  {
    limits = {},
    screenshotWanted = true,
    screenAllowed = false,
    appInfo = true,
    recentDictations = 0,
  } = {}
) {
  const recent = Number.isFinite(recentDictations) ? Math.max(0, Math.round(recentDictations)) : 0;
  const baseLimits = enhanceOptions?.limits ?? limits;
  const sources = enhanceOptions?.sources ?? {};
  return {
    sources: {
      ...sources,
      screenshot: screenshotWanted === true && screenAllowed === true,
      appInfo: appInfo !== false,
      ...(recent > 0 || "recentDictations" in sources ? { recentDictations: recent > 0 } : {}),
    },
    limits: recent > 0 ? { ...baseLimits, recentCount: recent } : baseLimits,
  };
}

/** Output room for the JSON reply (transcript plus cleaned text) and low-effort reasoning. */
export function onePassMaxTokens(durationSeconds) {
  const seconds = Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 0;
  return Math.min(32768, Math.max(8192, Math.ceil(seconds * 20)));
}

/** Client deadline: a fixed base for upload and first token, plus half the recording. */
export function onePassTimeoutSeconds(durationSeconds) {
  const seconds = Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 0;
  return Math.min(120, 30 + Math.ceil(seconds * 0.5));
}

const asText = (value) => (typeof value === "string" ? value.trim() : "");

/**
 * The model's JSON reply, or null when it is not the contract's JSON. A reply
 * outside the contract may be a meta answer ("I cannot hear any audio"), so it
 * is never pasted: the caller falls back to the two-step path.
 */
export function parseOnePassReply(reply) {
  if (typeof reply !== "string") return null;
  const unfenced = reply
    .trim()
    .replace(/^```[a-z]*\s*/i, "")
    .replace(/\s*```$/, "");
  const start = unfenced.indexOf("{");
  const end = unfenced.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed;
  try {
    parsed = JSON.parse(unfenced.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  if (typeof parsed.transcript !== "string" && typeof parsed.cleaned !== "string") return null;
  const correctedTerms = Array.isArray(parsed.corrected_terms)
    ? parsed.corrected_terms.filter((term) => typeof term === "string" && term.trim())
    : [];
  return {
    transcript: asText(parsed.transcript),
    cleaned: asText(parsed.cleaned),
    correctedTerms,
  };
}

/** Errors the caller turns into a fallback, by code, so logs and status stay content-free. */
export function onePassError(code, message = `One-pass dictation failed: ${code}`) {
  return Object.assign(new Error(message), { code });
}

/** A stable, content-free code for the status line and the send record. */
export function onePassErrorCode(error) {
  if (!error) return null;
  if (typeof error.code === "string" && error.code) return error.code;
  if (typeof error.status === "number") return `HTTP_${error.status}`;
  return error.name === "AbortError" ? "ABORTED" : "ERROR";
}

/**
 * Whether a failed one-pass request may run the two-step path. A cancel, a
 * policy refusal or an account change is final; so is the user turning the
 * fallback off.
 */
export function onePassFallbackAllowed(
  error,
  { cancelled = false, fallbackEnabled = true, isPolicyRefusal = () => false } = {}
) {
  if (cancelled || !fallbackEnabled) return false;
  if (!error) return true;
  if (error.name === "AbortError" || error.status === 499) return false;
  if (error.code === "AUTH_CONTEXT_CHANGED" || error.code === "POLICY_RESTRICTED") return false;
  // The model heard no speech: the recording is kept for a retry, never re-sent.
  if (error.code === "NO_SPEECH_DETECTED") return false;
  return !isPolicyRefusal(error);
}

/**
 * Whether the dictation overlay must stay out of screen captures: the voice
 * assistant's screen context, or Unified dictation with its screenshot on (the
 * screenshot defaults on once the master switch is on).
 */
export function screenContextProtectionWanted(settings) {
  const s = settings ?? {};
  return (
    s.voiceAgentScreenContext === true ||
    (s.onePassDictation === true && s.onePassScreenContext !== false)
  );
}

/** Base64 of a Blob without a data-URL prefix. */
export async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
