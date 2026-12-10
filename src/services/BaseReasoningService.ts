import { getCleanupSystemPrompt } from "../config/prompts";
import { getSettings } from "../stores/settingsStore";
import { resolveCleanupLanguage, type ChineseScriptTarget } from "../utils/chineseScript";
import { getLlmDictionaryWords } from "../utils/snippets";
import type { InferenceScope } from "../config/inferenceScopes";
import type { DictationToneStyle } from "../config/toneStyle";
import type { ScreenContextImage } from "../types/electron";
import type { CleanupAppInstructions, EnhanceContext } from "../config/prompts/enhance";

export interface ReasoningConfig {
  maxTokens?: number;
  temperature?: number;
  contextSize?: number;
  /** Local models: how long to wait for another model's answer before giving up. */
  busyWaitMs?: number;
  systemPrompt?: string;
  /** Request-local cleanup template, without changing cleanup wrapping/sampling/purpose. */
  cleanupPrompt?: string;
  lanUrl?: string;
  baseUrl?: string;
  customApiKey?: string;
  provider?: string;
  disableThinking?: boolean;
  reasoningEffort?: string;
  /** Screenshot attached to voice-agent requests when screen context is on. */
  screenContext?: ScreenContextImage;
  /** Dictation cleanup only: the Tone & Style tone for the app being dictated into. */
  toneStyle?: DictationToneStyle | null;
  /** Suffix-free prompt used when a screenshot-carrying request is retried text-only. */
  textOnlySystemPrompt?: string;
  language?: string;
  cleanupScript?: ChineseScriptTarget;
  requireCompleteOutput?: boolean;
  /** Bundled local server only; callers must validate the decoded response. */
  responseFormat?: { type: "json_object"; schema: Record<string, unknown> };
  /**
   * Local models only: when the prompt leaves less than `maxTokens` of room and
   * the reply fills what is left, fail as CONTEXT_TOO_LARGE instead of
   * returning a reply the context window clipped. With `requireCompleteOutput`,
   * it still lets the allowance shrink to fit, where that flag alone refuses.
   */
  refuseClippedByWindow?: boolean;
  /**
   * Tags the request so a cancel can abort it: `cancelLocalReasoning` for local
   * models, `cancelRequest` (ai/requestCancellation) for the renderer's HTTP routes.
   */
  requestId?: string;
  requiresAgent?: boolean;
  inferenceScope?: InferenceScope;
  /**
   * Fork "Also enhance", dictation cleanup only: the enhance suffix, the
   * `<context>` block and the corrected-terms trailer. Plain data only: some
   * providers send the whole config over IPC, where a function can't go.
   */
  enhance?: boolean;
  enhanceContext?: EnhanceContext;
  /** Fork per-app profile: the user's own instructions for the target app. */
  appInstructions?: CleanupAppInstructions;
  /** Fork: replaces the non-streaming client deadline (an enhanced cleanup is slower). */
  requestTimeoutSeconds?: number;
  /**
   * Fork "Unified dictation": the recording as an OpenAI input_audio part
   * (base64, no prefix). Only the openai provider sends it, on /chat/completions.
   */
  audioInput?: { data: string; format: string };
  /** Fork: caps withRetry attempts (0 = one attempt), so a large upload is not re-sent. */
  maxRetries?: number;
}

export abstract class BaseReasoningService {
  protected isProcessing = false;

  protected getCustomDictionary(): string[] {
    return getLlmDictionaryWords(getSettings(), { includeTriggers: true });
  }

  // Auto must remain auto here: zh-CN/zh-TW instructions make cleanup write its
  // entire response in Chinese before the transcription language is known. See #975.
  protected getPreferredLanguage(): string {
    return resolveCleanupLanguage(getSettings().preferredLanguage);
  }

  protected getUiLanguage(): string {
    return getSettings().uiLanguage || "en";
  }

  protected getSystemPrompt(agentName: string | null, config: ReasoningConfig): string {
    return getCleanupSystemPrompt(
      agentName,
      this.getCustomDictionary(),
      config.language ?? this.getPreferredLanguage(),
      this.getUiLanguage(),
      config.toneStyle,
      config.cleanupScript,
      config.cleanupPrompt,
      { enhance: config.enhance, appInstructions: config.appInstructions }
    );
  }

  protected calculateMaxTokens(
    textLength: number,
    minTokens = 100,
    maxTokens = 2048,
    multiplier = 2
  ): number {
    return Math.max(minTokens, Math.min(textLength * multiplier, maxTokens));
  }

  abstract isAvailable(): Promise<boolean>;

  abstract processText(
    text: string,
    modelId: string,
    agentName?: string | null,
    config?: ReasoningConfig,
    onScriptHandled?: () => void,
    onCorrectedTerms?: (terms: string[], output: string) => void
  ): Promise<string>;
}
