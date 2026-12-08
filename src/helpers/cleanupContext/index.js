// Gathers the context the "Also enhance" cleanup sends with a dictation: a
// screenshot of the target window, the text around the caret, the app's
// identity, recent dictations, the matching Claude Code session, the
// terminal's last lines, older history and the git state of the folder behind
// the target. Each source has its own switch and timeout, and one overall
// deadline returns whatever finished. Logs carry booleans, sizes and times only.
const os = require("os");
const path = require("path");
const debugLogger = require("../debugLogger");
const { readUiaContext } = require("./windowsUiaContext");
const { listSessions, readKnownCwds, readClaudeSession } = require("./claudeSessionReader");
const { resolveCwd, readVsCodeFolders } = require("./cwdResolver");
const { readGitState } = require("./gitState");
const { readTranscriptionContext } = require("./historyContext");

const CONTEXT_DEADLINE_MS = 3500;
const IDENTITY_TIMEOUT_MS = 1500;

const SOURCE_NAMES = [
  "screenshot",
  "cursorText",
  "appInfo",
  "recentDictations",
  "claudeSession",
  "terminal",
  "history",
  "git",
];

const LIMIT_RANGES = {
  claudeMessages: { fallback: 40, min: 0, max: 500 },
  terminalLines: { fallback: 400, min: 0, max: 5000 },
  historyCount: { fallback: 20, min: 0, max: 200 },
  recentCount: { fallback: 10, min: 0, max: 50 },
  recentMinutes: { fallback: 60, min: 1, max: 1440 },
  surroundingChars: { fallback: 4000, min: 0, max: 50000 },
  gitCommits: { fallback: 10, min: 0, max: 50 },
};

const DEFAULT_TIMEOUTS = {
  screenshot: 3000,
  uia: 3500,
  sessions: 1500,
  cwd: 2000,
  claudeSession: 2500,
  git: 3000,
  transcriptions: 1500,
};

const DEFAULT_GATHERERS = {
  readUiaContext,
  listSessions,
  readKnownCwds,
  readVsCodeFolders,
  readClaudeSession,
  readGitState,
  readTranscriptionContext,
};

/** Renderer input, untrusted: a source is on only when strictly true; limits are clamped. */
function normalizeCleanupContextOptions(raw) {
  const rawSources = raw && typeof raw === "object" ? raw.sources : null;
  const rawLimits = raw && typeof raw === "object" ? raw.limits : null;
  const sources = {};
  for (const name of SOURCE_NAMES) sources[name] = rawSources?.[name] === true;
  const limits = {};
  for (const [name, { fallback, min, max }] of Object.entries(LIMIT_RANGES)) {
    const value = rawLimits?.[name];
    limits[name] =
      typeof value === "number" && Number.isFinite(value)
        ? Math.max(min, Math.min(max, Math.floor(value)))
        : fallback;
  }
  return { sources, limits };
}

const TIMED_OUT = Symbol("timedOut");

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** A gatherer's way of saying "nothing to send, and why" without failing. */
function skip(reason) {
  return { __skip: reason };
}

function textSize(...values) {
  return values.reduce((sum, value) => sum + (typeof value === "string" ? value.length : 0), 0);
}

function isPolicyAllowed(policy) {
  return policy === true || policy?.allowed === true;
}

async function captureCleanupContext(deps = {}, rawOptions = {}) {
  const startedAt = Date.now();
  const { sources, limits } = normalizeCleanupContextOptions(rawOptions);
  const logger = deps.logger ?? debugLogger;
  const platform = deps.platform ?? process.platform;
  const homeDir = deps.homeDir ?? os.homedir();
  const now = (deps.now ?? Date.now)();
  const gatherers = { ...DEFAULT_GATHERERS, ...deps.gatherers };
  const timeouts = { ...DEFAULT_TIMEOUTS, ...deps.timeouts };
  const deadlineMs = deps.deadlineMs ?? CONTEXT_DEADLINE_MS;
  const projectsDir =
    deps.claudeProjectsDir ??
    (process.env.CLAUDE_CONFIG_DIR
      ? path.join(process.env.CLAUDE_CONFIG_DIR, "projects")
      : path.join(homeDir, ".claude", "projects"));

  const bundle = {
    capturedAt: now,
    app: null,
    includeAppInfo: sources.appInfo,
    screenshot: null,
    selectedText: null,
    textBeforeCursor: null,
    textAfterCursor: null,
    terminalTail: null,
    cwd: null,
    git: null,
    claudeSession: null,
    recentDictations: [],
    history: [],
    sourceStatus: {},
  };
  const status = bundle.sourceStatus;
  const pending = new Set();
  let closed = false;

  // Results that land after the deadline never touch the returned bundle.
  const track = (name, timeoutMs, work) => {
    pending.add(name);
    const begun = Date.now();
    const task = withTimeout(Promise.resolve().then(work), timeoutMs).then(
      (result) => {
        if (closed) return;
        pending.delete(name);
        const ms = Date.now() - begun;
        if (result === TIMED_OUT) {
          status[name] = { ok: false, reason: "timeout", timedOut: true, ms };
        } else if (result && typeof result === "object" && "__skip" in result) {
          status[name] = { ok: false, reason: result.__skip, ms: 0 };
        } else {
          const { apply, size, ok = true, reason, timedOut } = result || {};
          if (ok) apply?.();
          status[name] = {
            ok,
            ms,
            ...(typeof size === "number" ? { size } : {}),
            ...(reason ? { reason } : {}),
            ...(timedOut ? { timedOut: true } : {}),
          };
        }
      },
      (error) => {
        if (closed) return;
        pending.delete(name);
        status[name] = { ok: false, reason: "error", ms: Date.now() - begun };
        logger.debug?.(
          "Cleanup context source failed",
          { source: name, errorName: error?.name || "Error" },
          "cleanupContext"
        );
      }
    );
    return task;
  };

  // The identity is read even with every source off: per-app profiles match on it.
  const identityPromise = withTimeout(
    Promise.resolve().then(() => deps.selectionManager?.getTargetIdentity?.() ?? null),
    IDENTITY_TIMEOUT_MS
  )
    .then((identity) => (identity && identity !== TIMED_OUT ? identity : null))
    .catch(() => null);

  const tasks = [
    identityPromise.then((identity) => {
      if (closed || !identity) return;
      bundle.app = {
        exeName: identity.exeName ?? null,
        windowClass: identity.windowClass ?? null,
        windowTitle: identity.windowTitle ?? null,
        isTerminal: identity.isTerminal === true,
      };
    }),
  ];

  if (sources.appInfo) {
    tasks.push(
      track("appInfo", IDENTITY_TIMEOUT_MS + 100, async () => {
        const identity = await identityPromise;
        if (!identity) return skip("no-target");
        return { size: textSize(identity.exeName, identity.windowTitle) };
      })
    );
  }

  if (sources.screenshot) {
    tasks.push(
      track("screenshot", timeouts.screenshot, async () => {
        const policy = await deps.getScreenContextPolicy?.();
        if (!isPolicyAllowed(policy)) return skip("policy");
        const identity = await identityPromise;
        if (!identity) return skip("no-target");
        if (!identity.hwnd) return skip("no-window");
        if (deps.isRestorableTarget && !deps.isRestorableTarget(identity)) {
          return skip("own-window");
        }
        const image = await deps.screenContextCapture?.captureTargetWindow?.({
          hwnd: identity.hwnd,
        });
        if (!image?.data) return { ok: false, reason: "no-image" };
        return { size: image.data.length, apply: () => (bundle.screenshot = image) };
      })
    );
  }

  const wantsTerminal = sources.terminal;
  let uiaPromise = null;
  const readUia = () => {
    uiaPromise ??= identityPromise.then((identity) =>
      withTimeout(
        Promise.resolve().then(() =>
          gatherers.readUiaContext({
            platform,
            ...(deps.run ? { run: deps.run } : {}),
            surroundingChars: limits.surroundingChars,
            terminalLines: limits.terminalLines,
            wantCursorText: sources.cursorText,
            wantTerminal: wantsTerminal && identity?.isTerminal === true,
            isTerminal: identity?.isTerminal === true,
          })
        ),
        timeouts.uia
      )
    );
    return uiaPromise;
  };
  const uiaFailure = (result) => {
    if (result === TIMED_OUT) return { ok: false, reason: "timeout", timedOut: true };
    if (result?.isPassword) return skip("password");
    if (!result || !("ok" in result)) return skip("unsupported");
    if (!result.ok) {
      return {
        ok: false,
        reason: result.reason || "unavailable",
        ...(result.reason === "timeout" ? { timedOut: true } : {}),
      };
    }
    return null;
  };

  if (sources.cursorText) {
    tasks.push(
      track("cursorText", timeouts.uia + 100, async () => {
        const identity = await identityPromise;
        if (!identity) return skip("no-target");
        const result = await readUia();
        const failure = uiaFailure(result);
        if (failure) return failure;
        // A terminal's tail already holds the line the caret is on.
        const dropSurrounding = identity.isTerminal === true && wantsTerminal;
        return {
          size: textSize(result.selectedText, result.before, result.after),
          apply: () => {
            bundle.selectedText = result.selectedText ?? null;
            bundle.textBeforeCursor = dropSurrounding ? null : (result.before ?? null);
            bundle.textAfterCursor = dropSurrounding ? null : (result.after ?? null);
          },
        };
      })
    );
  }

  if (sources.terminal) {
    tasks.push(
      track("terminal", timeouts.uia + 100, async () => {
        const identity = await identityPromise;
        if (!identity) return skip("no-target");
        if (identity.isTerminal !== true) return skip("not-terminal");
        if (!(limits.terminalLines > 0)) return skip("zero-limit");
        const result = await readUia();
        const failure = uiaFailure(result);
        if (failure) return failure;
        if (!result.terminalTail) return { ok: false, reason: "empty" };
        return {
          size: result.terminalTail.length,
          apply: () => (bundle.terminalTail = result.terminalTail),
        };
      })
    );
  }

  if (sources.claudeSession || sources.git) {
    const sessionsPromise = withTimeout(
      Promise.resolve().then(() => gatherers.listSessions(projectsDir)),
      timeouts.sessions
    )
      .then((list) => (Array.isArray(list) ? list : []))
      .catch(() => []);

    const cwdPromise = withTimeout(
      Promise.all([
        identityPromise,
        sessionsPromise.then((list) => gatherers.readKnownCwds(list, { platform })),
        Promise.resolve().then(() => gatherers.readVsCodeFolders({ platform, homeDir })),
      ]).then(async ([identity, knownCwds, vsCodeFolders]) => ({
        identity,
        cwd: await resolveCwd({
          windowTitle: identity?.windowTitle || "",
          exeName: identity?.exeName || "",
          platform,
          homeDir,
          existsDir: deps.existsDir,
          vsCodeFolders: Array.isArray(vsCodeFolders) ? vsCodeFolders : [],
          knownCwds: Array.isArray(knownCwds) ? knownCwds : [],
        }),
      })),
      timeouts.cwd
    )
      .then((result) => {
        if (result === TIMED_OUT) return { identity: null, cwd: null };
        if (!closed && result.cwd) bundle.cwd = result.cwd;
        return result;
      })
      .catch(() => ({ identity: null, cwd: null }));

    if (sources.claudeSession) {
      tasks.push(
        track("claudeSession", timeouts.cwd + timeouts.claudeSession, async () => {
          if (!(limits.claudeMessages > 0)) return skip("zero-limit");
          const [{ cwd }, sessions] = await Promise.all([cwdPromise, sessionsPromise]);
          // Only a folder the target itself pointed at is a hint; the newest
          // session's folder is what the reader falls back to anyway.
          const cwdHint = cwd && cwd.source !== "session" ? cwd.path : null;
          const session = await gatherers.readClaudeSession({
            projectsDir,
            cwdHint,
            maxMessages: limits.claudeMessages,
            now,
            platform,
            sessions,
          });
          if (!session || !Array.isArray(session.messages) || session.messages.length === 0) {
            return skip("no-session");
          }
          return {
            size: textSize(...session.messages.map((message) => message.text)),
            apply: () => (bundle.claudeSession = session),
          };
        })
      );
    }

    if (sources.git) {
      tasks.push(
        track("git", timeouts.cwd + timeouts.git, async () => {
          const { identity, cwd } = await cwdPromise;
          // The newest session's folder is a guess that fits a terminal; for
          // any other app it would describe a repository the user is not in.
          if (!cwd || (cwd.source === "session" && identity?.isTerminal !== true)) {
            return skip("no-cwd");
          }
          const state = await gatherers.readGitState(cwd.path, { commits: limits.gitCommits });
          if (!state) return skip("not-repo");
          return {
            size: state.changedFiles?.length ?? 0,
            apply: () => (bundle.git = state),
          };
        })
      );
    }
  }

  if (sources.recentDictations || sources.history) {
    let transcriptionsPromise = null;
    const readTranscriptions = () => {
      transcriptionsPromise ??= Promise.resolve().then(() => {
        if (!deps.databaseManager?.getTranscriptions) throw new Error("unavailable");
        return gatherers.readTranscriptionContext(deps.databaseManager, {
          recentCount: sources.recentDictations ? limits.recentCount : 0,
          recentMinutes: limits.recentMinutes,
          historyCount: sources.history ? limits.historyCount : 0,
          now,
        });
      });
      return transcriptionsPromise;
    };
    if (sources.recentDictations) {
      tasks.push(
        track("recentDictations", timeouts.transcriptions, async () => {
          const { recentDictations } = await readTranscriptions();
          return {
            size: recentDictations.length,
            apply: () => (bundle.recentDictations = recentDictations),
          };
        })
      );
    }
    if (sources.history) {
      tasks.push(
        track("history", timeouts.transcriptions, async () => {
          const { history } = await readTranscriptions();
          return { size: history.length, apply: () => (bundle.history = history) };
        })
      );
    }
  }

  let deadlineTimer;
  await Promise.race([
    Promise.all(tasks),
    new Promise((resolve) => {
      deadlineTimer = setTimeout(resolve, deadlineMs);
    }),
  ]);
  clearTimeout(deadlineTimer);
  closed = true;
  const elapsed = Date.now() - startedAt;
  for (const name of pending) {
    status[name] = { ok: false, reason: "timeout", timedOut: true, ms: elapsed };
  }

  const summary = {};
  for (const [name, entry] of Object.entries(status)) {
    summary[name] = {
      ok: entry.ok,
      ms: entry.ms,
      ...(typeof entry.size === "number" ? { size: entry.size } : {}),
      ...(entry.reason ? { reason: entry.reason } : {}),
      ...(entry.timedOut ? { timedOut: true } : {}),
    };
  }
  logger.debug?.(
    "Cleanup context captured",
    {
      ms: elapsed,
      hasTarget: !!bundle.app,
      isTerminal: bundle.app?.isTerminal === true,
      cwdSource: bundle.cwd?.source ?? null,
      sources: summary,
    },
    "cleanupContext"
  );
  return bundle;
}

module.exports = {
  CONTEXT_DEADLINE_MS,
  SOURCE_NAMES,
  LIMIT_RANGES,
  normalizeCleanupContextOptions,
  captureCleanupContext,
};
