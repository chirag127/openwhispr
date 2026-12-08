const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { GitHubDataSyncManager } = require("../../../src/helpers/githubDataSync/index.js");

const silent = { info() {}, warn() {}, error() {}, debug() {} };
const URL_OK = "https://github.com/chirag127/openwhispr-data.git";

function fakeDb(seed = {}) {
  const db = {
    history: [...(seed.history || [])],
    dictionary: [...(seed.dictionary || [])],
    snippets: [...(seed.snippets || [])],
    notes: [...(seed.notes || [])],
    getTranscriptionsForExport: () => db.history.map((r) => ({ ...r })),
    importTranscriptionsFromSync(rows) {
      db.history.push(...rows);
      return { imported: rows.length };
    },
    getDictionaryForExport: () => db.dictionary.map((r) => ({ ...r })),
    importDictionaryFromSync({ insert = [], update = [] }) {
      db.dictionary.push(...insert);
      for (const row of update) {
        const i = db.dictionary.findIndex((d) => d.client_dict_id === row.client_dict_id);
        if (i >= 0) db.dictionary[i] = { ...row };
      }
      return { imported: insert.length, updated: update.length };
    },
    getSnippetsForExport: () => db.snippets.map((r) => ({ ...r })),
    importSnippetsFromSync({ insert = [] }) {
      db.snippets.push(...insert);
      return { imported: insert.length, updated: 0 };
    },
    getNotesForExport: () => db.notes.map((r) => ({ ...r })),
    getDictionary: () => db.dictionary.map((r) => r.word),
    getSnippets: () => db.snippets.map((r) => ({ trigger: r.trigger, replacement: r.replacement })),
  };
  return db;
}

const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });

// Answers git by subcommand; `overrides[name]` may be a function or a queue.
function fakeGit(overrides = {}) {
  const calls = [];
  let active = 0;
  const stats = { maxActive: 0 };
  const run = async (_file, args, options) => {
    calls.push(args.join(" "));
    active += 1;
    stats.maxActive = Math.max(stats.maxActive, active);
    await new Promise((resolve) => setImmediate(resolve));
    active -= 1;
    const key = args[0] === "rev-parse" ? `rev-parse ${args.at(-1)}` : args[0];
    const custom = overrides[key];
    if (Array.isArray(custom) && custom.length) return custom.shift();
    if (typeof custom === "function") return custom(args, options);
    if (args[0] === "init") fs.mkdirSync(path.join(options.cwd, ".git"), { recursive: true });
    if (key === "rev-parse refs/remotes/origin/main") return { code: 1, stdout: "", stderr: "" };
    if (key === "rev-parse HEAD") return ok("0123456789abcdef\n");
    if (args[0] === "status") return ok("?? dictionary.json\n");
    if (args[0] === "config" && args.length === 2) return { code: 1, stdout: "", stderr: "" };
    if (args[0] === "--version") return ok("git version 2.50.0\n");
    return ok();
  };
  return { run, calls, stats };
}

function makeManager(t, { db = fakeDb(), git = fakeGit(), extra = {} } = {}) {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "ow-sync-mgr-"));
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  const broadcasts = [];
  const manager = new GitHubDataSyncManager({
    baseDir,
    databaseManager: db,
    broadcast: (channel, payload) => broadcasts.push({ channel, payload }),
    run: git.run,
    logger: silent,
    appVersion: "1.0.0",
    ...extra,
  });
  manager.configure({ enabled: true, repoUrl: URL_OK, intervalMinutes: 15, includeNotes: true });
  return { manager, db, git, broadcasts, baseDir };
}

test("an empty remote: init, add origin, commit and push -u origin main", async (t) => {
  const db = fakeDb({ dictionary: [{ client_dict_id: "1", word: "Kubernetes", updated_at: "x" }] });
  const { manager, git, broadcasts } = makeManager(t, { db });
  const status = await manager.syncNow({ reason: "manual" });
  assert.equal(status.lastResult.ok, true, JSON.stringify(status.lastResult));
  assert.equal(status.lastResult.pushed, true);
  assert.equal(status.lastResult.reason, "manual");
  const joined = git.calls.join("\n");
  for (const expected of [
    "--version",
    "init",
    `remote add origin ${URL_OK}`,
    "config user.name OpenWhispr Sync",
    "fetch origin",
    "add -A",
    "push -u origin main",
  ]) {
    assert.ok(joined.includes(expected), `missing: ${expected}\n${joined}`);
  }
  assert.ok(
    git.calls.some((c) =>
      c.startsWith("-c commit.gpgsign=false -c core.hooksPath= commit -m sync: ")
    )
  );
  assert.equal(joined.includes("reset --hard"), false, "no remote branch to reset to");
  assert.ok(broadcasts.some((b) => b.channel === "github-sync-status"));
});

test("a missing git binary sets GIT_MISSING and never throws", async (t) => {
  const git = fakeGit({
    "--version": () => {
      throw Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" });
    },
  });
  const { manager } = makeManager(t, { git });
  const status = await manager.syncNow({ reason: "manual" });
  assert.equal(status.lastResult.ok, false);
  assert.equal(status.lastResult.code, "GIT_MISSING");
  assert.equal(status.running, false);
});

test("an invalid or empty URL never runs git", async (t) => {
  const { manager, git } = makeManager(t);
  manager.configure({ enabled: true, repoUrl: "https://tok@github.com/a/b.git" });
  assert.equal((await manager.syncNow({ reason: "manual" })).lastResult.code, "INVALID_URL");
  manager.configure({ enabled: true, repoUrl: "" });
  assert.equal((await manager.syncNow({ reason: "manual" })).lastResult.code, "NOT_CONFIGURED");
  assert.deepEqual(git.calls, []);
});

test("a rejected push pulls again and retries once, then reports PUSH_REJECTED", async (t) => {
  const rejected = { code: 1, stdout: "", stderr: " ! [rejected] main -> main (fetch first)" };
  const once = fakeGit({ push: [rejected, ok()] });
  const first = makeManager(t, { git: once });
  const status = await first.manager.syncNow({ reason: "interval" });
  assert.equal(status.lastResult.ok, true, JSON.stringify(status.lastResult));
  assert.equal(once.calls.filter((c) => c === "fetch origin").length, 2);
  assert.equal(once.calls.filter((c) => c.startsWith("push")).length, 2);

  const always = fakeGit({ push: () => rejected });
  const second = makeManager(t, { git: always });
  const failed = await second.manager.syncNow({ reason: "interval" });
  assert.equal(failed.lastResult.ok, false);
  assert.equal(failed.lastResult.code, "PUSH_REJECTED");
  assert.equal(always.calls.filter((c) => c.startsWith("push")).length, 2);
});

test("passes are serialized: git calls never overlap", async (t) => {
  const git = fakeGit();
  const { manager } = makeManager(t, { git });
  const a = manager.syncNow({ reason: "manual" });
  await new Promise((resolve) => setImmediate(resolve));
  const b = manager.syncNow({ reason: "manual" });
  const c = manager.syncOnQuit();
  assert.equal(b, c, "a waiting pass absorbs later requests");
  await Promise.all([a, b, c]);
  assert.equal(git.stats.maxActive, 1);
  assert.equal(git.calls.filter((x) => x === "--version").length, 2);
});

test("a disabled manager does nothing and reports enabled false", async (t) => {
  const { manager, git } = makeManager(t);
  manager.configure({ enabled: false });
  const status = await manager.syncNow({ reason: "manual" });
  assert.equal(status.enabled, false);
  assert.equal(status.lastResult, null);
  assert.deepEqual(git.calls, []);
});

test("a database error during import is IMPORT_FAILED and pushes nothing", async (t) => {
  const db = fakeDb();
  db.importDictionaryFromSync = () => {
    throw new Error("SQLITE_BUSY");
  };
  const git = fakeGit({
    "rev-parse refs/remotes/origin/main": () => ok("abc\n"),
    reset: (_args, options) => {
      fs.writeFileSync(
        path.join(options.cwd, "dictionary.json"),
        JSON.stringify([{ client_dict_id: "r", word: "Remote", updated_at: "2026-12-01 00:00:00" }])
      );
      return ok();
    },
  });
  const { manager } = makeManager(t, { db, git });
  const status = await manager.syncNow({ reason: "manual" });
  assert.equal(status.lastResult.code, "IMPORT_FAILED");
  assert.equal(
    git.calls.some((c) => c.startsWith("push")),
    false
  );
});

test("integration: two devices share a local bare repository", { timeout: 120000 }, async (t) => {
  const { execFileSync } = require("node:child_process");
  try {
    execFileSync("git", ["--version"], { windowsHide: true });
  } catch {
    t.skip("git is not installed");
    return;
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ow-sync-bare-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bare = path.join(root, "remote.git");
  execFileSync("git", ["init", "--bare", "-b", "main", bare], { windowsHide: true });
  const device = (name, seed) => {
    const db = fakeDb(seed);
    const manager = new GitHubDataSyncManager({
      baseDir: path.join(root, name),
      databaseManager: db,
      logger: silent,
      appVersion: "1.0.0",
      allowLocalRemote: true,
    });
    manager.configure({ enabled: true, repoUrl: bare, includeNotes: false });
    return { db, manager };
  };
  const a = device("a", {
    history: [{ client_transcription_id: "h1", text: "hello", timestamp: "2026-12-01 10:00:00" }],
    dictionary: [{ client_dict_id: "d1", word: "Kubernetes", updated_at: "2026-12-01 10:00:00" }],
  });
  a.manager.setSettingsSnapshot({ values: { theme: "light", openaiApiKey: "sk-never" } });
  const first = await a.manager.syncNow({ reason: "manual" });
  assert.equal(first.lastResult.ok, true, JSON.stringify(first.lastResult));
  assert.equal(first.lastResult.pushed, true);

  const b = device("b", {
    snippets: [
      { client_snippet_id: "s1", trigger: "sig", replacement: "Regards", updated_at: "x" },
    ],
  });
  b.manager.setSettingsSnapshot({ values: { theme: "dark" } });
  const second = await b.manager.syncNow({ reason: "manual" });
  assert.equal(second.lastResult.ok, true, JSON.stringify(second.lastResult));
  assert.deepEqual(
    b.db.history.map((r) => r.client_transcription_id),
    ["h1"]
  );
  assert.deepEqual(
    b.db.dictionary.map((r) => r.word),
    ["Kubernetes"]
  );
  assert.equal(b.db.snippets.length, 1, "local rows are never deleted");

  const third = await a.manager.syncNow({ reason: "manual" });
  assert.equal(third.lastResult.ok, true, JSON.stringify(third.lastResult));
  assert.deepEqual(
    a.db.snippets.map((r) => r.trigger),
    ["sig"]
  );
  assert.equal(third.lastResult.pushed, false, "A already matches the remote after importing");

  const log = execFileSync("git", ["--git-dir", bare, "log", "--format=%s", "main"], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(log.trim().split("\n").length, 2, "A's third pass had nothing new to commit");
  const settings = execFileSync("git", ["--git-dir", bare, "show", "main:settings.json"], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(settings.includes("sk-never"), false);
  assert.equal(
    JSON.parse(settings).localStorage.theme.value,
    "light",
    "remote wins the first sync"
  );

  const idle = await a.manager.syncNow({ reason: "manual" });
  assert.equal(idle.lastResult.ok, true);
  assert.equal(idle.lastResult.pushed, false, "an unchanged dataset makes no commit");
});

const readRepoJson = (manager, rel) =>
  JSON.parse(fs.readFileSync(path.join(manager.repoDir, ...rel.split("/")), "utf8"));
const repoHas = (manager, rel) => fs.existsSync(path.join(manager.repoDir, ...rel.split("/")));
const historyIds = (manager) => {
  const root = path.join(manager.repoDir, "history");
  const ids = [];
  for (const year of fs.existsSync(root) ? fs.readdirSync(root) : []) {
    const dir = path.join(root, year);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const file of fs.readdirSync(dir)) {
      ids.push(
        ...JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")).map(
          (r) => r.client_transcription_id
        )
      );
    }
  }
  return ids.sort();
};

test("an account switch never tombstones the earlier account's rows", async (t) => {
  let account = "acct-a";
  const db = fakeDb({
    history: [
      { client_transcription_id: "h1", text: "one", timestamp: "2026-12-01 10:00:00" },
      { client_transcription_id: "h2", text: "two", timestamp: "2026-12-01 11:00:00" },
    ],
  });
  db.getAccountScope = () => ({ accountId: account, visibleAccountId: account });
  const { manager } = makeManager(t, { db });
  assert.equal((await manager.syncNow({ reason: "manual" })).lastResult.ok, true);
  account = "acct-b";
  db.history = [];
  db.importTranscriptionsFromSync = () => ({ imported: 0 });
  const second = await manager.syncNow({ reason: "manual" });
  assert.equal(second.lastResult.ok, true, JSON.stringify(second.lastResult));
  assert.deepEqual(historyIds(manager), ["h1", "h2"]);
  assert.deepEqual(readRepoJson(manager, "tombstones.json").transcriptions, {});
});

test("a retention purge neither tombstones nor re-imports expired rows", async (t) => {
  const now = Date.parse("2026-12-08T00:00:00Z");
  const db = fakeDb({
    history: [
      {
        client_transcription_id: "old",
        text: "old",
        created_at: "2026-01-01 00:00:00",
        timestamp: "2026-01-01 00:00:00",
      },
      {
        client_transcription_id: "new",
        text: "new",
        created_at: "2026-12-07 00:00:00",
        timestamp: "2026-12-07 00:00:00",
      },
    ],
  });
  const { manager } = makeManager(t, {
    db,
    extra: { now: () => now, getTranscriptRetentionDays: () => 30 },
  });
  assert.equal((await manager.syncNow({ reason: "manual" })).lastResult.ok, true);
  db.history = db.history.filter((r) => r.client_transcription_id !== "old");
  const second = await manager.syncNow({ reason: "manual" });
  assert.equal(second.lastResult.ok, true, JSON.stringify(second.lastResult));
  assert.deepEqual(historyIds(manager), ["new", "old"]);
  assert.deepEqual(readRepoJson(manager, "tombstones.json").transcriptions, {});
  assert.deepEqual(
    db.history.map((r) => r.client_transcription_id),
    ["new"],
    "not re-imported"
  );
});

test("a device with notes off leaves notes.json alone; a deleted note leaves it", async (t) => {
  const db = fakeDb({
    notes: [
      { client_note_id: "n1", title: "Keep", updated_at: "2026-12-01 00:00:00" },
      { client_note_id: "n2", title: "Drop", updated_at: "2026-12-01 00:00:00" },
    ],
  });
  const { manager } = makeManager(t, { db });
  assert.equal((await manager.syncNow({ reason: "manual" })).lastResult.ok, true);
  manager.configure({ includeNotes: false });
  assert.equal((await manager.syncNow({ reason: "manual" })).lastResult.ok, true);
  assert.equal(repoHas(manager, "notes.json"), true, "notes off never deletes notes.json");
  assert.equal(readRepoJson(manager, "notes.json").length, 2);
  manager.configure({ includeNotes: true });
  db.notes = db.notes.filter((n) => n.client_note_id !== "n2");
  assert.equal((await manager.syncNow({ reason: "manual" })).lastResult.ok, true);
  assert.deepEqual(
    readRepoJson(manager, "notes.json").map((n) => n.client_note_id),
    ["n1"]
  );
});

test("secrets already in the repo are never pushed again", async (t) => {
  const { manager } = makeManager(t);
  fs.mkdirSync(manager.repoDir, { recursive: true });
  const entry = (value) => ({ value, updatedAt: "2026-12-01T00:00:00.000Z", deviceId: "x" });
  fs.writeFileSync(
    path.join(manager.repoDir, "settings.json"),
    JSON.stringify({
      schema: 1,
      localStorage: {
        theme: entry("dark"),
        openaiApiKey: entry("sk-leak"),
        cleanupRemoteUrl: entry("https://u:p@llm.example.com/v1"),
      },
      env: { OPENAI_API_KEY: entry("sk-env-leak"), UI_LANGUAGE: entry("de") },
    })
  );
  manager.envKeys = ["UI_LANGUAGE"];
  assert.equal((await manager.syncNow({ reason: "manual" })).lastResult.ok, true);
  const settings = readRepoJson(manager, "settings.json");
  assert.deepEqual(Object.keys(settings.localStorage), ["theme"]);
  assert.deepEqual(Object.keys(settings.env), ["UI_LANGUAGE"]);
});
