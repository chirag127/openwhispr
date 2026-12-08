// Fork-only per-app cleanup profiles (chirag127 fork). Each profile matches the
// app being dictated into by its executable name (and optionally a window
// title fragment), overrides "Also enhance", and adds the user's own
// instructions to the cleanup prompt.
import {
  enhanceContextFromBundle,
  type CleanupAppInstructions,
  type EnhanceContext,
} from "./prompts/enhance";

export type CleanupAppEnhanceMode = "inherit" | "on" | "off";

export interface CleanupAppProfile {
  id: string;
  label: string;
  match: { exe: string; titleIncludes?: string };
  enhance: CleanupAppEnhanceMode;
  instructions: string;
}

interface CleanupTargetIdentity {
  exeName?: string | null;
  windowTitle?: string | null;
}

export const MAX_APP_INSTRUCTIONS_CHARS = 4000;
const MAX_LABEL_CHARS = 80;
const MAX_EXE_CHARS = 260;
const MAX_TITLE_FRAGMENT_CHARS = 240;
const MAX_PROFILES = 100;
const ENHANCE_MODES: readonly CleanupAppEnhanceMode[] = ["inherit", "on", "off"];

// Seeds live in memory only: the store falls back to them while the key is unset.
export const DEFAULT_CLEANUP_APP_PROFILES: readonly CleanupAppProfile[] = Object.freeze([
  {
    id: "seed-windows-terminal",
    label: "Windows Terminal",
    match: { exe: "windowsterminal.exe" },
    enhance: "inherit",
    instructions: "",
  },
  {
    id: "seed-vscode",
    label: "VS Code",
    match: { exe: "code.exe" },
    enhance: "inherit",
    instructions: "",
  },
  {
    id: "seed-outlook-new",
    label: "Outlook",
    match: { exe: "olk.exe" },
    enhance: "inherit",
    instructions: "",
  },
  {
    id: "seed-outlook-classic",
    label: "Outlook (classic)",
    match: { exe: "outlook.exe" },
    enhance: "inherit",
    instructions: "",
  },
] satisfies CleanupAppProfile[]);

/** A bare program file name such as `code.exe`; no folders. */
export function isValidProfileExe(exe: unknown): boolean {
  if (typeof exe !== "string") return false;
  const trimmed = exe.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_EXE_CHARS && !/[\\/]/.test(trimmed);
}

const exeBaseName = (exe: string) => exe.trim().split(/[\\/]/).pop()?.toLowerCase() ?? "";

let generatedIdCounter = 0;
function freshId(taken: Set<string>): string {
  let id: string;
  do {
    generatedIdCounter += 1;
    id =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `profile-${Date.now().toString(36)}-${generatedIdCounter}`;
  } while (taken.has(id));
  return id;
}

/** Repairs a stored list (array or JSON string); anything unusable is dropped. */
export function normalizeCleanupAppProfiles(value: unknown): CleanupAppProfile[] {
  let list: unknown = value;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const taken = new Set<string>();
  const profiles: CleanupAppProfile[] = [];
  for (const entry of list) {
    if (profiles.length >= MAX_PROFILES) break;
    if (!entry || typeof entry !== "object") continue;
    const raw = entry as Record<string, unknown>;
    const match = (raw.match && typeof raw.match === "object" ? raw.match : {}) as Record<
      string,
      unknown
    >;
    if (!isValidProfileExe(match.exe)) continue;
    const exe = (match.exe as string).trim().toLowerCase();
    const titleIncludes =
      typeof match.titleIncludes === "string"
        ? match.titleIncludes.trim().slice(0, MAX_TITLE_FRAGMENT_CHARS)
        : "";
    const rawId = typeof raw.id === "string" ? raw.id.trim() : "";
    const id = rawId && !taken.has(rawId) ? rawId : freshId(taken);
    taken.add(id);
    const label =
      (typeof raw.label === "string" ? raw.label.trim().slice(0, MAX_LABEL_CHARS) : "") || exe;
    const enhance = ENHANCE_MODES.includes(raw.enhance as CleanupAppEnhanceMode)
      ? (raw.enhance as CleanupAppEnhanceMode)
      : "inherit";
    const instructions =
      typeof raw.instructions === "string"
        ? raw.instructions.slice(0, MAX_APP_INSTRUCTIONS_CHARS)
        : "";
    profiles.push({
      id,
      label,
      match: titleIncludes ? { exe, titleIncludes } : { exe },
      enhance,
      instructions,
    });
  }
  return profiles;
}

/** An exe plus title match beats an exe-only match; otherwise list order wins. */
export function matchCleanupAppProfile(
  profiles: readonly CleanupAppProfile[],
  identity: CleanupTargetIdentity | null | undefined
): CleanupAppProfile | null {
  const exe = identity?.exeName ? exeBaseName(identity.exeName) : "";
  if (!exe) return null;
  const title = (identity?.windowTitle ?? "").toLowerCase();
  let exeOnly: CleanupAppProfile | null = null;
  for (const profile of profiles) {
    if (profile.match.exe !== exe) continue;
    const fragment = profile.match.titleIncludes?.toLowerCase();
    if (fragment) {
      if (title.includes(fragment)) return profile;
    } else if (!exeOnly) {
      exeOnly = profile;
    }
  }
  return exeOnly;
}

export function resolveCleanupEnhance({
  globalEnabled,
  profile,
}: {
  globalEnabled: boolean;
  profile: CleanupAppProfile | null | undefined;
}): { enhance: boolean; appInstructions?: CleanupAppInstructions } {
  const enhance =
    profile?.enhance === "on" ? true : profile?.enhance === "off" ? false : !!globalEnabled;
  const text = profile?.instructions?.trim();
  return text ? { enhance, appInstructions: { label: profile!.label, text } } : { enhance };
}

/** Whether a dictation needs its context captured: some app could have enhance on. */
export function couldEnhance(
  globalEnabled: boolean,
  profiles: readonly CleanupAppProfile[]
): boolean {
  return !!globalEnabled || profiles.some((profile) => profile.enhance === "on");
}

// Fork "Also enhance" settings with their in-memory defaults. The store may
// not hold these keys yet (or an older one may lack them), so every reader
// goes through here and nothing is written back.
export const CLEANUP_CONTEXT_SOURCE_KEYS = Object.freeze({
  screenshot: "cleanupContextScreenshot",
  cursorText: "cleanupContextCursorText",
  appInfo: "cleanupContextAppInfo",
  recentDictations: "cleanupContextRecentDictations",
  claudeSession: "cleanupContextClaudeSession",
  terminal: "cleanupContextTerminal",
  history: "cleanupContextHistory",
  git: "cleanupContextGit",
} as const);

export type CleanupContextSource = keyof typeof CLEANUP_CONTEXT_SOURCE_KEYS;

export const CLEANUP_CONTEXT_LIMIT_KEYS = Object.freeze({
  claudeMessages: { key: "cleanupContextClaudeMessages", fallback: 40, min: 0, max: 500 },
  terminalLines: { key: "cleanupContextTerminalLines", fallback: 400, min: 0, max: 5000 },
  historyCount: { key: "cleanupContextHistoryCount", fallback: 20, min: 0, max: 200 },
  recentCount: { key: "cleanupContextRecentCount", fallback: 10, min: 0, max: 50 },
  recentMinutes: { key: "cleanupContextRecentMinutes", fallback: 60, min: 1, max: 1440 },
  surroundingChars: {
    key: "cleanupContextSurroundingChars",
    fallback: 4000,
    min: 0,
    max: 50000,
  },
  gitCommits: { key: "cleanupContextGitCommits", fallback: 10, min: 0, max: 50 },
} as const);

export type CleanupContextLimit = keyof typeof CLEANUP_CONTEXT_LIMIT_KEYS;

export interface CleanupEnhanceSettings {
  enabled: boolean;
  timeoutSeconds: number;
  maxTokens: number;
  autoLearnTerms: boolean;
  pasteSwapNotice: boolean;
  sources: Record<CleanupContextSource, boolean>;
  limits: Record<CleanupContextLimit, number>;
  profiles: CleanupAppProfile[];
}

const bool = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const number = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(number)));
}

export function readCleanupEnhanceSettings(
  settings: Record<string, unknown> | null | undefined
): CleanupEnhanceSettings {
  const s = settings ?? {};
  const sources = {} as Record<CleanupContextSource, boolean>;
  for (const [name, key] of Object.entries(CLEANUP_CONTEXT_SOURCE_KEYS)) {
    sources[name as CleanupContextSource] = bool(s[key], true);
  }
  const limits = {} as Record<CleanupContextLimit, number>;
  for (const [name, { key, fallback, min, max }] of Object.entries(CLEANUP_CONTEXT_LIMIT_KEYS)) {
    limits[name as CleanupContextLimit] = clampNumber(s[key], fallback, min, max);
  }
  const storedProfiles = s.cleanupAppProfiles;
  return {
    enabled: bool(s.cleanupEnhanceEnabled, true),
    timeoutSeconds: clampNumber(s.cleanupEnhanceTimeoutSeconds, 120, 30, 600),
    maxTokens: clampNumber(s.cleanupEnhanceMaxTokens, 16384, 1024, 64000),
    autoLearnTerms: bool(s.cleanupAutoLearnTerms, true),
    pasteSwapNotice: bool(s.cleanupPasteSwapNotice, true),
    sources,
    limits,
    profiles:
      storedProfiles === undefined || storedProfiles === null
        ? [...DEFAULT_CLEANUP_APP_PROFILES]
        : normalizeCleanupAppProfiles(storedProfiles),
  };
}

/**
 * What to ask main for at hotkey press, or null when no app could get enhance
 * or instructions. With enhance impossible but instructions present, only the
 * identity is read (every source off): profiles match on it.
 */
export function cleanupContextCaptureOptions(
  settings: CleanupEnhanceSettings,
  { screenContextAllowed }: { screenContextAllowed: boolean }
): {
  sources: Record<CleanupContextSource, boolean>;
  limits: Record<CleanupContextLimit, number>;
} | null {
  if (couldEnhance(settings.enabled, settings.profiles)) {
    return {
      sources: {
        ...settings.sources,
        screenshot: settings.sources.screenshot && screenContextAllowed,
      },
      limits: { ...settings.limits },
    };
  }
  if (!settings.profiles.some((profile) => profile.instructions.trim())) return null;
  const sources = {} as Record<CleanupContextSource, boolean>;
  for (const name of Object.keys(CLEANUP_CONTEXT_SOURCE_KEYS)) {
    sources[name as CleanupContextSource] = false;
  }
  return { sources, limits: { ...settings.limits } };
}

interface CleanupContextBundleLike {
  app?: {
    exeName?: string | null;
    windowTitle?: string | null;
    isTerminal?: boolean;
  } | null;
  includeAppInfo?: boolean;
  screenshot?: { mediaType?: string; data?: string } | null;
  [key: string]: unknown;
}

export interface CleanupEnhanceRequestConfig {
  enhance?: boolean;
  enhanceContext?: EnhanceContext;
  appInstructions?: CleanupAppInstructions;
  requestTimeoutSeconds?: number;
  maxTokens?: number;
  screenContext?: { mediaType: string; data: string };
}

/**
 * The fork fields of one cleanup request. `captured` says this dictation asked
 * main for context at hotkey press (a retried or re-run transcription has no
 * target, so it gets none). When enhance ends up off for the target app, the
 * bundle is dropped and only the app's instructions remain.
 */
export function buildCleanupEnhanceConfig({
  enhanceSettings,
  captured,
  bundle,
  imageAllowed,
  applyMaxTokens = true,
}: {
  enhanceSettings: CleanupEnhanceSettings;
  captured: boolean;
  bundle: CleanupContextBundleLike | null | undefined;
  imageAllowed: boolean;
  applyMaxTokens?: boolean;
}): CleanupEnhanceRequestConfig {
  if (!captured) return {};
  const app = bundle?.app ?? null;
  const profile = matchCleanupAppProfile(enhanceSettings.profiles, app);
  const { enhance, appInstructions } = resolveCleanupEnhance({
    globalEnabled: enhanceSettings.enabled,
    profile,
  });
  const config: CleanupEnhanceRequestConfig = appInstructions ? { appInstructions } : {};
  if (!enhance) return config;
  const image = bundle?.screenshot;
  const attach =
    imageAllowed && typeof image?.data === "string" && !!image.data && !!image.mediaType;
  config.enhance = true;
  config.requestTimeoutSeconds = enhanceSettings.timeoutSeconds;
  if (applyMaxTokens) config.maxTokens = enhanceSettings.maxTokens;
  const enhanceContext = enhanceContextFromBundle(
    bundle as Parameters<typeof enhanceContextFromBundle>[0],
    {
      includeApp: bundle?.includeAppInfo !== false && enhanceSettings.sources.appInfo,
      screenshotAttached: attach,
    }
  );
  if (enhanceContext && Object.keys(enhanceContext).length > 0) {
    config.enhanceContext = enhanceContext;
  }
  if (attach) config.screenContext = { mediaType: image!.mediaType!, data: image!.data! };
  return config;
}
