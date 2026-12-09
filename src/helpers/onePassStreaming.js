// Fork-only "Unified dictation": whether a personal dictation setup streams.
// A streaming dictation never reaches the one-pass branch, so the settings page
// shows "streamingStt" for it. Pure: these are the branches of
// audioManager.shouldUseStreaming that remain once local, managed and
// OpenWhispr Cloud dictation are ruled out (onePassIneligibleReason checks
// those first). A parity test runs both on the same settings.
import { isOrukeetStreaming, isSelfHostedTranscription } from "./selfHostedTranscription.js";
import {
  isGeminiLiveSelection,
  isOpenAiRealtimeSelection,
  isRegistryStreamingModel,
} from "./dictationStreamingRouting.js";
import { isStreamingOnlySelection } from "./transcriptionRoute.ts";

// Realtime-only providers and the key each streams on (getTranscriptionApiKey).
const STREAMING_ONLY_KEYS = { deepgram: "deepgramApiKey", assemblyai: "assemblyaiApiKey" };

/** @param {Record<string, any> | null | undefined} settings */
export function personalDictationStreams(settings) {
  const s = settings ?? {};
  if (s.useLocalWhisper || s.cloudTranscriptionMode === "openwhispr") return false;
  if (isOrukeetStreaming(s)) return Boolean(s.customTranscriptionApiKey);
  if (isSelfHostedTranscription(s)) return false;
  const byok = s.cloudTranscriptionMode === "byok";
  const provider = s.cloudTranscriptionProvider;
  if (byok && provider === "sarvam") return Boolean(s.sarvamApiKey);
  if (byok && provider === "corti") return Boolean(s.cortiClientId && s.cortiClientSecret);
  if (byok && provider === "zoom") return Boolean(s.zoomScribeApiKey);
  if (provider === "tinfoil") {
    return isRegistryStreamingModel("tinfoil", s.cloudTranscriptionModel) && !!s.tinfoilApiKey;
  }
  if (provider === "gemini") {
    if (!isGeminiLiveSelection(s)) return false;
    return byok ? Boolean(s.geminiApiKey) : Boolean(s.isSignedIn);
  }
  if (byok && isStreamingOnlySelection(provider, s.cloudTranscriptionModel)) {
    return Boolean(s[STREAMING_ONLY_KEYS[provider]]);
  }
  if (isOpenAiRealtimeSelection(s)) {
    return (provider || "openai") === "openai" && byok && Boolean(s.openaiApiKey);
  }
  return false;
}
