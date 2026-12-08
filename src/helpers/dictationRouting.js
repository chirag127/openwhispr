export function resolveModeReachability({ mode, provider, model, isCloud, isSelfHosted }) {
  if (mode === "openwhispr") return isCloud;
  if (mode === "self-hosted") return isSelfHosted;

  const hasModel = (model?.trim()?.length ?? 0) > 0;
  if (mode === "local") return hasModel;
  if (mode === "providers" || mode === "enterprise") {
    return !!provider?.trim() && hasModel;
  }
  return false;
}

export function resolveDictationAgentReachability({
  useDictationAgent,
  dictationAgentMode,
  dictationAgentProvider,
  dictationAgentModel,
  isCloudAgent,
  isSelfHostedAgent,
}) {
  if (!useDictationAgent) return false;
  return resolveModeReachability({
    mode: dictationAgentMode,
    provider: dictationAgentProvider,
    model: dictationAgentModel,
    isCloud: isCloudAgent,
    isSelfHosted: isSelfHostedAgent,
  });
}

// Picks which model receives a captured screenshot, or drops it. An
// explicitly configured vision override is trusted without a capability check
// (custom and OpenRouter model ids aren't in the registry); an override that
// is toggled on but never configured inherits the agent's own config, so it
// falls through to the base rules rather than forcing an image onto a
// possibly text-only model. Dropping the image always beats failing the
// dictation.
export function resolveAgentImageTarget({
  hasScreenContext,
  visionOverrideActive,
  visionProviderImageWired,
  baseProviderImageWired,
  isCloudAgent,
  baseModelSupportsVision,
}) {
  if (!hasScreenContext) {
    return { attach: false, useVisionOverride: false };
  }
  if (visionOverrideActive) {
    // Configured but unable to send images: drop rather than quietly
    // redirecting the screenshot to a model the user didn't choose.
    return visionProviderImageWired
      ? { attach: true, useVisionOverride: true }
      : { attach: false, useVisionOverride: false };
  }
  // Cloud defers the vision-model choice to the server's vision chain.
  if (baseProviderImageWired && (isCloudAgent || baseModelSupportsVision)) {
    return { attach: true, useVisionOverride: false };
  }
  return { attach: false, useVisionOverride: false };
}

// Fork-only "Also enhance": whether a cleanup request carries the target
// window's screenshot. A custom OpenAI-compatible endpoint serves model ids the
// registry doesn't know, so the user's own choice to send the screenshot is
// trusted there; a registry provider still needs a vision model. A model that
// rejects the image is retried text-only (isImageRejectionError).
// Only the "providers" mode sends the image: self-hosted and local cleanup run
// text-only clients, and a stale cleanupProvider survives a mode switch.
export function resolveCleanupImageAllowed({
  hasScreenshot,
  enhance,
  screenshotSourceEnabled,
  policyAllowed,
  isCloudCleanup,
  mode,
  provider,
  providerImageWired,
  modelSupportsVision,
}) {
  if (!hasScreenshot || !enhance || !screenshotSourceEnabled || !policyAllowed) return false;
  if (isCloudCleanup || mode !== "providers" || !providerImageWired) return false;
  return provider === "custom" || !!modelSupportsVision;
}

const IMAGE_REJECTION_STATUSES = new Set([400, 413, 415]);
const IMAGE_REJECTION_CODES = new Set(["PROVIDER_BAD_REQUEST", "PROVIDER_PAYLOAD_TOO_LARGE"]);
const NEVER_RETRY_CODES = new Set(["LLM_REQUEST_TIMEOUT", "PROVIDER_TIMEOUT"]);
const IMAGE_SIGNAL = /image|media.?type|vision|multimodal|content.?part|input_image/i;
const TEXT_LIMIT_SIGNAL =
  /context.?(length|window)|max_(output_)?tokens|too many tokens|token limit|prompt is too long|maximum context/i;

function providerErrorText(error) {
  return [error.message, error.technicalDetails?.underlyingError, error.responseBody]
    .filter((part) => typeof part === "string")
    .join(" ");
}

// A request the provider refused (bad request, too large, unsupported media)
// is worth one text-only retry, unless its error names the text's size (context
// length, max_tokens): dropping the image can't fix that. A 5xx is an outage,
// already retried by the request layer. A timeout already spent the user's
// wait, so it is never retried.
export function isImageRejectionError(error) {
  if (!error || typeof error !== "object") return false;
  if (NEVER_RETRY_CODES.has(error.code)) return false;
  const status = error.status ?? error.technicalDetails?.status;
  if (!IMAGE_REJECTION_CODES.has(error.code) && !IMAGE_REJECTION_STATUSES.has(status)) {
    return false;
  }
  const text = providerErrorText(error);
  if (IMAGE_SIGNAL.test(text)) return true;
  return !TEXT_LIMIT_SIGNAL.test(text);
}

// Decides which reasoning path ("agent" | "cleanup" | "skip") a finished
// dictation takes. A recording started via the voice agent hotkey always takes
// the agent path and never falls back to cleanup.
export function resolveDictationTranslationReachability({
  useDictationTranslation,
  translationTargetLanguage,
  translationMode,
  translationProvider,
  translationModel,
  isCloudTranslation,
  isSelfHostedTranslation,
}) {
  if (!useDictationTranslation) return false;
  if (!translationTargetLanguage?.trim()) return false;
  return resolveModeReachability({
    mode: translationMode,
    provider: translationProvider,
    model: translationModel,
    isCloud: isCloudTranslation,
    isSelfHosted: isSelfHostedTranslation,
  });
}

export function resolveModeProvider({ isCloud, mode, provider }) {
  switch (mode) {
    case "openwhispr":
      return isCloud ? "openwhispr" : undefined;
    case "local":
      return "local";
    case "self-hosted":
      return undefined;
    case "providers":
    case "enterprise":
      return provider?.trim() || undefined;
    default:
      return undefined;
  }
}

export function resolveDictationAgentProvider({
  isCloudAgent,
  dictationAgentMode,
  dictationAgentProvider,
}) {
  return resolveModeProvider({
    isCloud: isCloudAgent,
    mode: dictationAgentMode,
    provider: dictationAgentProvider,
  });
}

function resolveModeDisplayProvider(mode, provider) {
  if (mode === "openwhispr") return "openwhispr";
  if (mode === "local") return "local";
  if (mode === "self-hosted") return "self-hosted";
  return provider?.trim() || "none";
}

export function resolveDictationAgentDisplayProvider({
  dictationAgentMode,
  dictationAgentProvider,
}) {
  return resolveModeDisplayProvider(dictationAgentMode, dictationAgentProvider);
}

export function resolveTranslationProviderId({
  isCloudTranslation,
  translationMode,
  translationProvider,
}) {
  return resolveModeProvider({
    isCloud: isCloudTranslation,
    mode: translationMode,
    provider: translationProvider,
  });
}

export function resolveTranslationDisplayProvider({ translationMode, translationProvider }) {
  return resolveModeDisplayProvider(translationMode, translationProvider);
}

// Decides which reasoning path ("translation" | "agent" | "cleanup" | "skip")
// a finished dictation takes. A recording started via the voice assistant
// hotkey always takes the agent path, winning over a stale translation flag.
// Standalone commands stream into the agent window (which resolves the Voice
// Assistant scope itself and reports configuration problems in-conversation),
// so the dictation agent's reachability only gates selection edits — that
// check happens at the selection disposition, not here. Normal dictation only
// runs cleanup (or skips when unconfigured). A translation recording degrades
// to cleanup instead: the transcript is still a useful dictation without the
// translation step.
export function resolveDictationRouteKind({
  cleanupReachable,
  voiceAgentRequested,
  translationRequested,
  translationReachable,
}) {
  if (voiceAgentRequested) {
    return "agent";
  }
  if (translationRequested) {
    if (translationReachable) return "translation";
    return cleanupReachable ? "cleanup" : "skip";
  }
  if (cleanupReachable) {
    return "cleanup";
  }
  return "skip";
}

// Whether text a transcription provider already rewrote (AssemblyAI Dictation)
// stands in for the app's own cleanup, sparing a second model call. The user's
// cleanup prompt and Tone & Style only reach the app's cleanup, so that runs
// when it can; with nothing to run it, the provider's text still beats the raw
// transcript. `providerLlmAllowed` is the org's verdict on a provider-run model:
// a workspace that keeps AI processing on the device gets no cloud rewrite.
export function providerCleanupStandsIn(settings, { cleanupReachable, providerLlmAllowed }) {
  if (!settings.useCleanupModel || !providerLlmAllowed) return false;
  const usesOwnCleanup = !!settings.customPrompts?.cleanup || !!settings.toneStyleEnabled;
  return !(cleanupReachable && usesOwnCleanup);
}

// A dictation skipped while cleanup is switched on goes out raw, which looks like
// a cleanup that changed nothing, so it carries a notice. `shownKey` names the
// broken setup the user was last warned about: the same one warns once, while a
// different mode or provider, or signing out, warns again. Once cleanup is off or
// reachable the warning is forgotten (`forget`), so the next broken setup warns.
// Signed out of OpenWhispr Cloud gets its own message, since the fix is signing in,
// and so does a model the org blocked, since the fix is choosing an approved one.
// The "llm" surface gives it the same friendly cleanup toast as a provider failure.
export function cleanupUnconfiguredNotice(shownKey, { skipped, cleanupReachable, settings }) {
  if (!settings.useCleanupModel || cleanupReachable) return { forget: true, notice: null };
  if (!skipped) return { forget: false, notice: null };
  const signedOut =
    settings.cleanupMode === "openwhispr" &&
    settings.cleanupCloudMode === "openwhispr" &&
    !settings.isSignedIn;
  const policyBlocked = !!settings.policyBlockedLocalScopes?.includes("dictationCleanup");
  const setupKey = [
    signedOut ? "signedOut" : policyBlocked ? "policyBlocked" : "unconfigured",
    settings.cleanupMode || "",
    settings.cleanupProvider || "",
  ].join("\0");
  if (setupKey === shownKey) return { forget: false, notice: null };
  const [message, messageKey] = signedOut
    ? [
        "AI cleanup uses OpenWhispr Cloud, but you're signed out.",
        "hooks.audioRecording.cleanupSignedOut",
      ]
    : policyBlocked
      ? ["Choose a local model your organization has approved.", "models.policy.modelBlocked"]
      : [
          "AI cleanup is on, but no cleanup model is set up.",
          "hooks.audioRecording.cleanupUnconfigured",
        ];
  return {
    forget: false,
    notice: { message, messageKey, surface: "llm", settingsTarget: "llms", setupKey },
  };
}
