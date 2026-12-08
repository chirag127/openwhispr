const test = require("node:test");
const assert = require("node:assert/strict");

const {
  captureCleanupContext,
  normalizeCleanupContextOptions,
  CONTEXT_DEADLINE_MS,
} = require("../../../src/helpers/cleanupContext");

const ALL_ON = {
  screenshot: true,
  cursorText: true,
  appInfo: true,
  recentDictations: true,
  claudeSession: true,
  terminal: true,
  history: true,
  git: true,
};

const LIMITS = {
  claudeMessages: 40,
  terminalLines: 400,
  historyCount: 20,
  recentCount: 10,
  recentMinutes: 60,
  surroundingChars: 4000,
  gitCommits: 10,
};

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);
const never = () => new Promise(() => {});

function harness(overrides = {}) {
  const calls = { screenshot: [], uia: [], git: [], claude: [], db: [] };
  const logs = [];
  const logger = {
    debug: (message, meta) => logs.push({ message, meta }),
    info: (message, meta) => logs.push({ message, meta }),
    warn: (message, meta) => logs.push({ message, meta }),
  };
  const identity = overrides.identity ?? {
    hwnd: "00001A2B",
    exeName: "WindowsTerminal.exe",
    windowClass: "CASCADIA_HOSTING_WINDOW_CLASS",
    windowTitle: "SECRET TITLE",
    isTerminal: true,
  };
  const deps = {
    selectionManager: { getTargetIdentity: async () => identity },
    databaseManager: {
      getTranscriptions: (limit) => {
        calls.db.push(limit);
        return [
          {
            id: 2,
            text: "SECRET RECENT",
            raw_text: "secret raw recent",
            status: "completed",
            timestamp: "2026-12-07 11:59:00",
          },
          {
            id: 1,
            text: "SECRET HISTORY",
            raw_text: "secret raw history",
            status: "completed",
            timestamp: "2026-12-06 11:00:00",
          },
        ];
      },
    },
    screenContextCapture: {
      captureTargetWindow: async ({ hwnd }) => {
        calls.screenshot.push(hwnd);
        return { mediaType: "image/jpeg", data: "SECRETSCREENSHOTDATA" };
      },
    },
    getScreenContextPolicy: () => ({ allowed: true }),
    isRestorableTarget: () => true,
    homeDir: "C:\\Users\\me",
    now: () => NOW,
    platform: "win32",
    existsDir: () => false,
    logger,
    gatherers: {
      readUiaContext: async (options) => {
        calls.uia.push(options);
        return {
          ok: true,
          selectedText: "SECRET SELECTION",
          before: "SECRET BEFORE",
          after: "SECRET AFTER",
          terminalTail: options.wantTerminal ? "SECRET TAIL" : undefined,
        };
      },
      listSessions: async () => [{ project: "C--proj", sessionId: "s", mtimeMs: NOW }],
      readKnownCwds: async () => ["C:\\proj"],
      readVsCodeFolders: async () => [],
      readClaudeSession: async (options) => {
        calls.claude.push(options);
        return {
          sessionId: "s",
          project: "C--proj",
          matchedBy: "recent",
          cwd: "C:\\proj",
          messages: [{ role: "user", text: "SECRET SESSION", timestamp: null }],
        };
      },
      readGitState: async (dir, options) => {
        calls.git.push({ dir, options });
        return {
          root: dir,
          branch: "SECRET-BRANCH",
          changedFiles: [{ status: "M", path: "secret.js" }],
          recentCommits: ["SECRET COMMIT"],
        };
      },
      ...overrides.gatherers,
    },
    ...overrides.deps,
  };
  return { deps, calls, logs };
}

function options(sources = ALL_ON, limits = LIMITS) {
  return normalizeCleanupContextOptions({ sources, limits });
}

test("every enabled source lands in the bundle", async () => {
  const { deps, calls } = harness();

  const bundle = await captureCleanupContext(deps, options());

  assert.deepEqual(bundle.app, {
    exeName: "WindowsTerminal.exe",
    windowClass: "CASCADIA_HOSTING_WINDOW_CLASS",
    windowTitle: "SECRET TITLE",
    isTerminal: true,
  });
  assert.equal(bundle.includeAppInfo, true);
  assert.deepEqual(bundle.screenshot, { mediaType: "image/jpeg", data: "SECRETSCREENSHOTDATA" });
  assert.deepEqual(calls.screenshot, ["00001A2B"], "the active window, by handle");
  assert.equal(bundle.selectedText, "SECRET SELECTION");
  assert.equal(bundle.terminalTail, "SECRET TAIL");
  assert.equal(bundle.textBeforeCursor, null, "a terminal's tail already covers the caret");
  assert.deepEqual(bundle.cwd, { path: "C:\\proj", source: "session" });
  assert.equal(bundle.git.branch, "SECRET-BRANCH");
  assert.equal(calls.git[0].options.commits, 10);
  assert.equal(bundle.claudeSession.messages[0].text, "SECRET SESSION");
  assert.equal(calls.claude[0].maxMessages, 40);
  assert.equal(calls.claude[0].cwdHint, null, "a guessed folder is not a cwd hint");
  assert.deepEqual(
    bundle.recentDictations.map((d) => d.text),
    ["SECRET RECENT"]
  );
  assert.deepEqual(
    bundle.history.map((h) => h.cleaned),
    ["SECRET HISTORY"]
  );
  for (const name of Object.keys(ALL_ON)) {
    assert.equal(bundle.sourceStatus[name]?.ok, true, `${name} ok`);
  }
  assert.equal(calls.uia[0].terminalLines, 400);
  assert.equal(calls.uia[0].surroundingChars, 4000);
});

test("a source switched off is never read", async () => {
  const { deps, calls } = harness();

  const bundle = await captureCleanupContext(
    deps,
    options({ ...ALL_ON, screenshot: false, git: false, claudeSession: false, history: false })
  );

  assert.equal(bundle.screenshot, null);
  assert.equal(bundle.git, null);
  assert.equal(bundle.claudeSession, null);
  assert.deepEqual(bundle.history, []);
  assert.deepEqual(calls.screenshot, []);
  assert.deepEqual(calls.git, []);
  assert.deepEqual(calls.claude, []);
  assert.equal(bundle.sourceStatus.screenshot, undefined);
  assert.equal(bundle.recentDictations.length, 1, "recent dictations stay on");
});

test("with every source off only the app identity is read, for profile matching", async () => {
  const { deps, calls } = harness();

  const bundle = await captureCleanupContext(deps, options({}));

  assert.equal(bundle.app.exeName, "WindowsTerminal.exe");
  assert.equal(bundle.includeAppInfo, false, "matched on, but not sent");
  assert.deepEqual(calls.uia, []);
  assert.deepEqual(calls.db, []);
  assert.deepEqual(bundle.sourceStatus, {});
});

test("one slow source times out alone", async () => {
  const { deps } = harness({
    gatherers: { readGitState: never },
    deps: { timeouts: { git: 30 } },
  });

  const bundle = await captureCleanupContext(deps, options());

  assert.equal(bundle.git, null);
  assert.equal(bundle.sourceStatus.git.ok, false);
  assert.equal(bundle.sourceStatus.git.timedOut, true);
  assert.equal(bundle.sourceStatus.claudeSession.ok, true);
  assert.equal(bundle.selectedText, "SECRET SELECTION");
});

test("the overall deadline returns partial results and marks the rest timed out", async () => {
  const { deps } = harness({
    gatherers: { readUiaContext: never, readClaudeSession: never, readGitState: never },
    deps: {
      screenContextCapture: { captureTargetWindow: never },
      deadlineMs: 80,
    },
  });

  const started = Date.now();
  const bundle = await captureCleanupContext(deps, options());
  const elapsed = Date.now() - started;

  assert.ok(elapsed < 1000, `returned in ${elapsed} ms`);
  for (const name of ["screenshot", "cursorText", "terminal", "claudeSession", "git"]) {
    assert.equal(bundle.sourceStatus[name].timedOut, true, `${name} timed out`);
  }
  assert.equal(bundle.sourceStatus.history.ok, true, "finished sources are kept");
  assert.equal(bundle.history.length, 1);
  assert.equal(CONTEXT_DEADLINE_MS, 3500);
});

test("a managed policy that blocks screen context blocks the screenshot", async () => {
  const { deps, calls } = harness({
    deps: { getScreenContextPolicy: async () => ({ allowed: false }) },
  });

  const bundle = await captureCleanupContext(deps, options());

  assert.equal(bundle.screenshot, null);
  assert.deepEqual(calls.screenshot, []);
  assert.deepEqual(bundle.sourceStatus.screenshot, { ok: false, reason: "policy", ms: 0 });
});

test("OpenWhispr's own surfaces are never photographed", async () => {
  const { deps, calls } = harness({ deps: { isRestorableTarget: () => false } });

  const bundle = await captureCleanupContext(deps, options());

  assert.equal(bundle.screenshot, null);
  assert.deepEqual(calls.screenshot, []);
  assert.equal(bundle.sourceStatus.screenshot.reason, "own-window");
});

test("a target without a window handle has no screenshot", async () => {
  const { deps, calls } = harness({
    identity: { hwnd: null, exeName: "x", windowTitle: null, windowClass: null, isTerminal: false },
  });

  const bundle = await captureCleanupContext(deps, options());

  assert.deepEqual(calls.screenshot, []);
  assert.equal(bundle.sourceStatus.screenshot.reason, "no-window");
});

test("a non-terminal target skips the terminal tail and the guessed git folder", async () => {
  const { deps, calls } = harness({
    identity: {
      hwnd: "1",
      exeName: "notepad.exe",
      windowClass: "Notepad",
      windowTitle: "notes.txt - Notepad",
      isTerminal: false,
    },
  });

  const bundle = await captureCleanupContext(deps, options());

  assert.equal(bundle.terminalTail, null);
  assert.equal(bundle.sourceStatus.terminal.reason, "not-terminal");
  assert.equal(calls.uia[0].wantTerminal, false);
  assert.equal(bundle.textBeforeCursor, "SECRET BEFORE");
  assert.equal(bundle.textAfterCursor, "SECRET AFTER");
  assert.equal(bundle.git, null);
  assert.equal(bundle.sourceStatus.git.reason, "no-cwd");
});

test("a password field gives no text and says so", async () => {
  const { deps } = harness({
    gatherers: { readUiaContext: async () => ({ isPassword: true }) },
  });

  const bundle = await captureCleanupContext(deps, options());

  assert.equal(bundle.selectedText, null);
  assert.equal(bundle.terminalTail, null);
  assert.equal(bundle.sourceStatus.cursorText.reason, "password");
});

test("a failing source is reported without its error text", async () => {
  const { deps, logs } = harness({
    gatherers: {
      readGitState: async () => {
        throw new Error("SECRET failure detail");
      },
    },
  });

  const bundle = await captureCleanupContext(deps, options());

  assert.deepEqual(
    { ok: bundle.sourceStatus.git.ok, reason: bundle.sourceStatus.git.reason },
    { ok: false, reason: "error" }
  );
  assert.doesNotMatch(JSON.stringify(logs), /SECRET/);
});

test("logs carry booleans, sizes and times only", async () => {
  const { deps, logs } = harness();

  await captureCleanupContext(deps, options());

  const text = JSON.stringify(logs);
  assert.doesNotMatch(text, /SECRET|secret|C:\\\\proj|WindowsTerminal/);
  const summary = logs.find((entry) => entry.meta?.sources);
  assert.ok(summary, "one summary line");
  assert.equal(typeof summary.meta.sources.screenshot.size, "number");
  assert.equal(typeof summary.meta.ms, "number");
});

test("options from the renderer are clamped and default to off", () => {
  const normalized = normalizeCleanupContextOptions({
    sources: { screenshot: "yes", git: true },
    limits: {
      claudeMessages: 9999,
      terminalLines: -1,
      historyCount: "x",
      recentMinutes: 0,
      surroundingChars: 12.7,
    },
  });

  assert.equal(normalized.sources.screenshot, false);
  assert.equal(normalized.sources.git, true);
  assert.equal(normalized.sources.history, false);
  assert.equal(normalized.limits.claudeMessages, 500);
  assert.equal(normalized.limits.terminalLines, 0);
  assert.equal(normalized.limits.historyCount, 20);
  assert.equal(normalized.limits.recentMinutes, 1);
  assert.equal(normalized.limits.surroundingChars, 12);
  assert.equal(normalized.limits.gitCommits, 10);
  assert.deepEqual(normalizeCleanupContextOptions(null).sources.cursorText, false);
});
