// Fork-only: GitHub data sync. Exports history text and metadata, the
// dictionary, snippets, notes and non-secret settings to a private GitHub
// repository through the system git, and merges what other devices pushed.
// A pass never throws: each one ends in a lastResult with a code. Passes are
// serialized through one queue. Logs carry counts, bytes and codes only.

const fs = require("fs");
const path = require("path");
const CalendarSyncInterval = require("../calendarSyncInterval");
const { createGitRunner, validateRepoUrl, SAFE_COMMIT_CONFIG } = require("./git");
const {
  buildExportFiles,
  buildManifestFile,
  filterExportSettings,
  writeExportFilesAsync,
  writeOneFile,
  readRepoFiles,
} = require("./exportData");
const merge = require("./merge");
const { loadState, saveState } = require("./state");
const { isSyncableSettingValue, filterSyncableSettings } = require("./settingsFilter.js");

const DEFAULT_REPO_URL = "https://github.com/chirag127/openwhispr-data.git";
const FIRST_PASS_DELAY_MS = 20000;
const MAX_BACKOFF_MS = 60 * 60 * 1000;
const STALE_LOCK_MS = 60 * 1000;
const FALLBACK_NAME = "OpenWhispr Sync";
const FALLBACK_EMAIL = "noreply@openwhispr.invalid";
const ENV_UNSAFE_VALUE = /[\r\n\u2028\u2029\0]/;
const KNOWN_CODES = new Set([
  "GIT_MISSING",
  "NOT_CONFIGURED",
  "INVALID_URL",
  "AUTH_FAILED",
  "NETWORK",
  "PUSH_REJECTED",
  "TIMEOUT",
  "IMPORT_FAILED",
  "GIT_FAILED",
  "LOCKED",
]);

function coded(code) {
  return Object.assign(new Error(`GitHub data sync: ${code}`), { code });
}

function clampInterval(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 15;
  return Math.min(1440, Math.max(5, Math.round(n)));
}

function normalizeConfig(input) {
  const c = input && typeof input === "object" ? input : {};
  return {
    enabled: c.enabled !== false,
    repoUrl: typeof c.repoUrl === "string" ? c.repoUrl.trim() : DEFAULT_REPO_URL,
    intervalMinutes: clampInterval(c.intervalMinutes),
    includeNotes: c.includeNotes !== false,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const NO_DELETIONS = Object.freeze({ transcriptions: {}, dictionary: {}, snippets: {} });

function idsOf(local) {
  return {
    transcriptions: local.history.map((r) => r.client_transcription_id),
    dictionary: local.dictionary.map((r) => r.client_dict_id),
    snippets: local.snippets.map((r) => r.client_snippet_id),
  };
}

const noteIdsOf = (notes) =>
  (Array.isArray(notes) ? notes : []).map((r) => r?.client_note_id).filter(Boolean);

const yieldToLoop = () => new Promise((resolve) => setImmediate(resolve));

function iso(ms) {
  return new Date(ms).toISOString();
}

class GitHubDataSyncManager {
  constructor({
    app,
    baseDir,
    databaseManager,
    environmentManager = null,
    nonSecretEnvKeys,
    broadcast = () => {},
    run,
    now = () => Date.now(),
    logger,
    appVersion,
    platform = process.platform,
    allowLocalRemote = false,
    getTranscriptRetentionDays = null,
  } = {}) {
    this.baseDir = baseDir || path.join(app.getPath("userData"), "github-data-sync");
    this.repoDir = path.join(this.baseDir, "repo");
    this.db = databaseManager;
    this.env = environmentManager;
    this.envKeys =
      nonSecretEnvKeys ||
      (environmentManager ? require("../environment").NON_SECRET_ENV_KEYS || [] : []);
    this.broadcast = broadcast;
    this.now = now;
    this.logger = logger || require("../debugLogger");
    this.appVersion = appVersion || app?.getVersion?.() || "unknown";
    this.platform = platform;
    this.allowLocalRemote = allowLocalRemote;
    // 0 keeps transcripts forever. Falls back to the renderer's snapshot.
    this.getTranscriptRetentionDays =
      getTranscriptRetentionDays || (() => Number(this.snapshot?.transcriptRetentionDays) || 0);
    this.git = createGitRunner({ run, cwd: this.repoDir });
    this.state = loadState(this.baseDir);
    this.config = normalizeConfig(this.state.config || {});
    this.snapshot = null;
    this.running = false;
    this.nextRunAt = null;
    this._tail = Promise.resolve();
    this._queued = null;
    this._runner = null;
    this._firstTimer = null;
    this._started = false;
    this._firstPassDone = false;
  }

  configure(input) {
    if (!input || typeof input !== "object") return;
    const previous = this.config;
    this.config = normalizeConfig({ ...previous, ...input });
    this.state.config = this.config;
    this._saveStateSafe();
    if (
      previous.enabled !== this.config.enabled ||
      previous.intervalMinutes !== this.config.intervalMinutes
    ) {
      this._restartRunner();
    }
    this._emitStatus();
  }

  /** The renderer's localStorage, filtered again here before anything is written. */
  setSettingsSnapshot(input) {
    const values =
      input && typeof input === "object" && input.values && typeof input.values === "object"
        ? input.values
        : input;
    this.snapshot = filterSyncableSettings(values);
  }

  getStatus() {
    return {
      enabled: this.config.enabled,
      running: this.running,
      nextRunAt: this.config.enabled ? this.nextRunAt : null,
      lastResult: this.state.lastResult || null,
    };
  }

  start({ initialDelayMs = FIRST_PASS_DELAY_MS } = {}) {
    if (this._started) return;
    this._started = true;
    this._firstTimer = setTimeout(() => {
      this._firstTimer = null;
      this._firstPassDone = true;
      const first = this.config.enabled ? this._enqueue("startup") : Promise.resolve();
      void first.then(() => this._restartRunner());
    }, initialDelayMs);
    this._firstTimer.unref?.();
  }

  stop() {
    this._started = false;
    if (this._firstTimer) clearTimeout(this._firstTimer);
    this._firstTimer = null;
    this._runner?.stop();
    this._runner = null;
    this.nextRunAt = null;
  }

  syncNow({ reason = "manual" } = {}) {
    if (!this.config.enabled) return Promise.resolve(this.getStatus());
    return this._enqueue(reason);
  }

  syncOnQuit() {
    if (!this.config.enabled) return Promise.resolve(this.getStatus());
    return this._enqueue("quit");
  }

  // One queue serializes every pass. A pass already waiting absorbs new requests.
  _enqueue(reason) {
    if (this._queued) return this._queued;
    const run = this._tail.then(() => this._runPass(reason));
    this._queued = run;
    this._tail = run.catch(() => {});
    return run;
  }

  _emitStatus() {
    try {
      this.broadcast("github-sync-status", this.getStatus());
    } catch {}
  }

  _saveStateSafe() {
    try {
      saveState(this.baseDir, this.state);
    } catch (error) {
      this.logger.warn("GitHub data sync state not saved", { code: error?.code }, "github-sync");
    }
  }

  _restartRunner() {
    this._runner?.stop();
    this._runner = null;
    this.nextRunAt = null;
    if (this._started && this._firstPassDone && this.config.enabled) {
      const intervalMs = this.config.intervalMinutes * 60 * 1000;
      const runner = new CalendarSyncInterval(() => this._intervalPass(runner), {
        intervalMs,
        maxIntervalMs: Math.max(intervalMs, MAX_BACKOFF_MS),
        logScope: "github-sync",
      });
      this._runner = runner;
      runner.start();
      this.nextRunAt = this.now() + intervalMs;
    }
    this._emitStatus();
  }

  // Rejects on a failed pass so CalendarSyncInterval backs off.
  async _intervalPass(runner) {
    const status = await this._enqueue("interval");
    setImmediate(() => {
      if (runner !== this._runner) return;
      this.nextRunAt = this.now() + runner._getInterval();
      this._emitStatus();
    });
    if (status.lastResult && !status.lastResult.ok) throw coded(status.lastResult.code);
  }

  async _runPass(reason) {
    this._queued = null;
    const startedAt = this.now();
    this.running = true;
    this._emitStatus();
    let result;
    try {
      result = { ok: true, ...(await this._pass(reason)) };
    } catch (error) {
      const code = KNOWN_CODES.has(error?.code) ? error.code : "GIT_FAILED";
      result = { ok: false, code, imported: 0, exported: 0, commit: null, pushed: false };
      this.logger.warn(
        "GitHub data sync failed",
        { reason, code, exitCode: error?.exitCode ?? null, cause: error?.cause ?? null },
        "github-sync"
      );
    }
    result.at = startedAt;
    result.durationMs = Math.max(0, this.now() - startedAt);
    result.reason = reason;
    this.state.lastResult = result;
    this._saveStateSafe();
    this.running = false;
    if (result.ok && reason === "manual") this._runner?.notifySuccess();
    if (result.ok) {
      this.logger.info(
        "GitHub data sync done",
        {
          reason,
          durationMs: result.durationMs,
          imported: result.imported,
          exported: result.exported,
          bytes: result.bytes,
          pushed: result.pushed,
        },
        "github-sync"
      );
    }
    this._emitStatus();
    return this.getStatus();
  }

  // A lock left by a crashed git is removed after a minute; a fresh one is LOCKED.
  _clearStaleLock() {
    const lock = path.join(this.repoDir, ".git", "index.lock");
    let stat = null;
    try {
      stat = fs.statSync(lock);
    } catch {
      return;
    }
    if (this.now() - stat.mtimeMs < STALE_LOCK_MS) throw coded("LOCKED");
    fs.rmSync(lock, { force: true });
  }

  async _ensureRepo(url) {
    fs.mkdirSync(this.repoDir, { recursive: true });
    if (!fs.existsSync(path.join(this.repoDir, ".git"))) {
      await this.git(["init"]);
      await this.git(["symbolic-ref", "HEAD", "refs/heads/main"]);
      await this.git(["remote", "add", "origin", url]);
    } else {
      const current = await this.git(["remote", "get-url", "origin"], { allowFail: true });
      if (current.code !== 0) await this.git(["remote", "add", "origin", url]);
      else if (current.stdout.trim() !== url) {
        await this.git(["remote", "set-url", "origin", url]);
      }
    }
    // The user's own identity wins; a repo-local fallback only when none is set.
    for (const [key, value] of [
      ["user.name", FALLBACK_NAME],
      ["user.email", FALLBACK_EMAIL],
    ]) {
      const existing = await this.git(["config", key], { allowFail: true });
      if (existing.code !== 0 || !existing.stdout.trim()) {
        await this.git(["config", key, value]);
      }
    }
    this._clearStaleLock();
  }

  // The working copy is generated, so it always restarts from origin/main.
  async _syncToRemote() {
    await this.git(["fetch", "origin"]);
    const remote = await this.git(
      ["rev-parse", "--verify", "--quiet", "refs/remotes/origin/main"],
      {
        allowFail: true,
      }
    );
    const hasRemote = remote.code === 0;
    if (hasRemote) await this.git(["reset", "--hard", "origin/main"]);
    return hasRemote;
  }

  // The account whose rows the export reads now; deletions are only derived
  // when it matches the scope the last export was read under.
  _scopeKey() {
    try {
      const scope = this.db.getAccountScope?.();
      if (!scope) return "default";
      return `acct:${scope.visibleAccountId ?? scope.accountId ?? "none"}`;
    } catch {
      return "default";
    }
  }

  // Deletions this device made since the last pass. An account switch is not
  // one, nor is a retention purge (rows older than the retention cutoff).
  _localDeletions({ before, remote, now, scopeKey }) {
    const empty = { ...NO_DELETIONS, notes: {} };
    if (this.state.exportedScope !== scopeKey) return empty;
    const derived = merge.deriveLocalDeletions({
      exportedIds: this.state.exportedIds,
      localIds: idsOf(before),
      now,
    });
    const cutoff = this._retentionCutoff(now);
    if (cutoff) {
      const createdAt = new Map(
        remote.history.map((row) => [row?.client_transcription_id, row?.created_at])
      );
      for (const id of Object.keys(derived.transcriptions)) {
        const at = merge.toMillis(createdAt.get(id));
        if (at && at < cutoff) delete derived.transcriptions[id];
      }
    }
    derived.notes = Array.isArray(before.notes)
      ? merge.deriveDeletedIds({
          exportedIds: this.state.exportedIds.notes,
          localIds: noteIdsOf(before.notes),
          now,
        })
      : {};
    return derived;
  }

  _retentionCutoff(now) {
    let days = 0;
    try {
      days = Number(this.getTranscriptRetentionDays()) || 0;
    } catch {}
    return days > 0 ? now - days * DAY_MS : 0;
  }

  _readLocal() {
    const db = this.db;
    return {
      history: db.getTranscriptionsForExport() || [],
      dictionary: db.getDictionaryForExport() || [],
      snippets: db.getSnippetsForExport() || [],
      notes: this.config.includeNotes ? db.getNotesForExport() || [] : null,
    };
  }

  _localEnv() {
    const out = {};
    for (const key of this.envKeys) {
      const value = process.env[key];
      if (typeof value === "string" && value && !ENV_UNSAFE_VALUE.test(value)) out[key] = value;
    }
    return out;
  }

  // Imports through the additive DB methods; any failure is IMPORT_FAILED.
  _importRows({ history, dictionary, snippets }) {
    const counts = { history: 0, dictionary: 0, snippets: 0 };
    try {
      if (history.toImport.length) {
        const res = this.db.importTranscriptionsFromSync(history.toImport) || {};
        counts.history = res.imported || 0;
        const added = Array.isArray(res.rows) ? res.rows.slice(-50) : [];
        for (const row of added) this.broadcast("transcription-added", row);
      }
      if (dictionary.toImport.length || dictionary.toUpdate.length) {
        const res =
          this.db.importDictionaryFromSync({
            insert: dictionary.toImport,
            update: dictionary.toUpdate,
          }) || {};
        counts.dictionary = (res.imported || 0) + (res.updated || 0);
        if (counts.dictionary) this.broadcast("dictionary-updated", this.db.getDictionary());
      }
      if (snippets.toImport.length || snippets.toUpdate.length) {
        const res =
          this.db.importSnippetsFromSync({
            insert: snippets.toImport,
            update: snippets.toUpdate,
          }) || {};
        counts.snippets = (res.imported || 0) + (res.updated || 0);
        if (counts.snippets) this.broadcast("snippets-updated", this.db.getSnippets());
      }
    } catch (error) {
      if (error?.code === "IMPORT_FAILED") throw error;
      this.logger.warn("GitHub data sync import failed", { name: error?.name }, "github-sync");
      throw coded("IMPORT_FAILED");
    }
    return counts;
  }

  _applyEnv(toApply) {
    if (!this.env) return 0;
    let applied = 0;
    for (const [key, value] of Object.entries(toApply)) {
      if (!this.envKeys.includes(key) || ENV_UNSAFE_VALUE.test(value)) continue;
      process.env[key] = value;
      applied += 1;
    }
    if (applied) {
      Promise.resolve(this.env.saveAllKeysToEnvFile?.()).catch(() => {});
    }
    return applied;
  }

  async _pass(reason) {
    const url = this.config.repoUrl;
    const urlError = validateRepoUrl(url, { allowLocal: this.allowLocalRemote });
    if (urlError) throw coded(urlError);
    // A missing cwd would also spawn-fail with ENOENT and read as GIT_MISSING.
    fs.mkdirSync(this.baseDir, { recursive: true });
    await this.git(["--version"], { cwd: this.baseDir });
    await this._ensureRepo(url);
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await this._attempt(reason, url);
      } catch (error) {
        lastError = error;
        if (error?.code !== "PUSH_REJECTED") throw error;
      }
    }
    throw lastError;
  }

  async _attempt(_reason, _url) {
    const hasRemote = await this._syncToRemote();
    const remote = readRepoFiles(this.repoDir);
    const now = this.now();
    const before = this._readLocal();
    const scopeKey = this._scopeKey();
    const deletions = this._localDeletions({ before, remote, now, scopeKey });
    const stones = merge.mergeTombstones(remote.tombstones, deletions);
    const noteStones = merge.mergeTombstoneMap(remote.noteTombstones, deletions.notes);
    const history = merge.mergeHistory({
      local: before.history,
      remote: remote.history,
      tombstones: stones.transcriptions,
    });
    const dictionary = merge.mergeDictionary({
      local: before.dictionary,
      remote: remote.dictionary,
      tombstones: stones.dictionary,
    });
    const snippets = merge.mergeSnippets({
      local: before.snippets,
      remote: remote.snippets,
      tombstones: stones.snippets,
    });
    // Rows past this device's retention window are never pulled back in.
    const cutoff = this._retentionCutoff(now);
    if (cutoff) {
      history.toImport = history.toImport.filter((row) => {
        const at = merge.toMillis(row?.created_at) || merge.toMillis(row?.timestamp);
        return !at || at >= cutoff;
      });
    }
    const imported = this._importRows({ history, dictionary, snippets });

    const settings = merge.mergeSettings({
      local: this.snapshot,
      meta: this.state.settingsMeta,
      remote: remote.settings.localStorage,
      deviceId: this.state.deviceId,
      now,
    });
    const toApply = {};
    for (const [key, value] of Object.entries(settings.toApply)) {
      if (isSyncableSettingValue(key, value)) toApply[key] = value;
    }
    if (Object.keys(toApply).length) {
      this.snapshot = { ...(this.snapshot || {}), ...toApply };
      this.broadcast("github-sync-apply-settings", toApply);
    }
    const env = merge.mergeSettings({
      local: this.env ? this._localEnv() : null,
      meta: this.state.envMeta,
      remote: remote.settings.env,
      deviceId: this.state.deviceId,
      now,
    });
    const envApplied = this._applyEnv(env.toApply);
    imported.settings = Object.keys(toApply).length + envApplied;

    // A second full read only when rows were imported; notes are never imported.
    const rowsImported = imported.history + imported.dictionary + imported.snippets;
    const after = rowsImported > 0 ? { ...this._readLocal(), notes: before.notes } : before;
    const mergedNotes = this.config.includeNotes
      ? merge.mergeNotes({ local: after.notes, remote: remote.notes, tombstones: noteStones })
      : null;
    const notes = mergedNotes ? mergedNotes.rows : null;
    const envKeys = this.envKeys.length ? this.envKeys : null;
    const safeSettings = filterExportSettings(
      { localStorage: settings.merged, env: env.merged },
      envKeys
    );
    const data = {
      history: history.rows,
      dictionary: dictionary.rows,
      snippets: snippets.rows,
      notes,
      settings: safeSettings,
      envKeys,
      tombstones: {
        transcriptions: stones.transcriptions,
        dictionary: dictionary.tombstones,
        snippets: snippets.tombstones,
        // A device with notes off keeps the remote's note tombstones as they are.
        notes: mergedNotes ? mergedNotes.tombstones : remote.noteTombstones,
      },
      manifest: remote.manifest,
    };
    const committed = await this._commitExport(data, now);
    const head = await this.git(["rev-parse", "--verify", "--quiet", "HEAD"], { allowFail: true });
    const hasHead = head.code === 0;
    const pushed = committed || (!hasRemote && hasHead);
    if (pushed) await this.git(["push", "-u", "origin", "main"]);

    // Notes off keeps the last exported note ids, so a delete made meanwhile
    // still becomes a tombstone once notes are back on.
    this.state.exportedIds = {
      ...idsOf(after),
      notes: Array.isArray(after.notes) ? noteIdsOf(after.notes) : this.state.exportedIds.notes,
    };
    this.state.exportedScope = scopeKey;
    this.state.settingsMeta = settings.meta;
    this.state.envMeta = env.meta;
    const exported = {
      history: data.history.length,
      dictionary: data.dictionary.length,
      snippets: data.snippets.length,
      notes: Array.isArray(notes) ? notes.length : 0,
      settings:
        Object.keys(safeSettings.localStorage).length + Object.keys(safeSettings.env).length,
    };
    const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
    return {
      imported: sum(imported),
      exported: sum(exported),
      importedByKind: imported,
      exportedByKind: exported,
      commit: hasHead ? head.stdout.trim().slice(0, 12) : null,
      pushed,
      bytes: this._lastBytes || 0,
    };
  }

  // Writes the files; commits only when the tree changed. The manifest's
  // lastSyncAt moves only with a real change, so an idle pass makes no commit.
  async _commitExport(data, now) {
    const deviceId = this.state.deviceId;
    const devices = { ...(data.manifest?.devices || {}) };
    const mine = { appVersion: this.appVersion, platform: this.platform };
    const previous = devices[deviceId];
    devices[deviceId] = { lastSyncAt: previous?.lastSyncAt || iso(now), ...mine };
    const files = buildExportFiles({ ...data, manifest: { devices } });
    await yieldToLoop();
    const preserveNotes = !Array.isArray(data.notes);
    this._lastBytes = (await writeExportFilesAsync(this.repoDir, files, { preserveNotes })).bytes;
    const status = await this.git(["status", "--porcelain"]);
    if (!status.stdout.trim()) return false;
    // Only the manifest changes now; the rest of the tree is already written.
    devices[deviceId] = { lastSyncAt: iso(now), ...mine };
    const manifest = buildManifestFile({ devices });
    this._lastBytes +=
      writeOneFile(this.repoDir, "manifest.json", manifest) -
      Buffer.byteLength(files.get("manifest.json"), "utf8");
    await this.git(["add", "-A"]);
    await this.git([
      ...SAFE_COMMIT_CONFIG,
      "commit",
      "-m",
      `sync: ${deviceId.slice(0, 8)} ${iso(now)}`,
    ]);
    return true;
  }
}

module.exports = { GitHubDataSyncManager, DEFAULT_REPO_URL, normalizeConfig };
