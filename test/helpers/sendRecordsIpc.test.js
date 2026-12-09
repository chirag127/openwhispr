// Fork-only: the "What was sent" IPC. Only the dictation window saves, only the
// control panel reads or deletes, and a record goes with its history row.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const handlersModulePath = require.resolve("../../src/helpers/ipcHandlers");
const originalLoad = Module._load;
const handlers = new Map();
const root = fs.mkdtempSync(path.join(os.tmpdir(), "openwhispr-send-records-ipc-"));

const electronStub = {
  app: {
    getPath: () => root,
    getName: () => "test",
    getVersion: () => "0.0.0",
    isPackaged: false,
    on: () => {},
    requestSingleInstanceLock: () => true,
  },
  ipcMain: {
    handle: (channel, handler) => handlers.set(channel, handler),
    on: () => {},
    removeHandler: () => {},
  },
  net: { fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }) },
  BrowserWindow: class BrowserWindow {
    static getAllWindows() {
      return [];
    }
    static fromWebContents() {
      return null;
    }
  },
  shell: {},
  dialog: {},
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 0, height: 0 } }) },
  systemPreferences: { getMediaAccessStatus: () => "granted" },
  session: { fromPartition: () => ({}) },
  clipboard: {},
  nativeImage: {},
  globalShortcut: {},
  utilityProcess: {},
  MessageChannelMain: class {},
};

Module._load = function loadWithElectronStub(request, parent, isMain) {
  if (request === "electron") return electronStub;
  if (parent?.filename === handlersModulePath && request === "./debugLogger") {
    return new Proxy({}, { get: () => () => {} });
  }
  if (parent?.filename === handlersModulePath && request === "./windowBroadcast") {
    return { broadcastToWindows: () => {} };
  }
  return originalLoad.call(this, request, parent, isMain);
};

function anything() {
  return new Proxy(function () {}, {
    get: (_target, property) => {
      if (property === Symbol.toPrimitive || property === "toString") return () => "";
      if (property === "then") return undefined;
      return anything();
    },
    apply: () => anything(),
  });
}

const { SendRecordStore } = require("../../src/helpers/sendRecords");
const store = new SendRecordStore({ dir: path.join(root, "send-records") });
const dictation = { id: "dictation" };
const panel = { id: "panel" };
const stranger = { id: "stranger" };
const rows = new Map([
  [11, { id: 11, client_transcription_id: "client-11", has_audio: 1 }],
  [12, { id: 12, client_transcription_id: "client-12", has_audio: 0 }],
]);
const target = {
  windowManager: {
    mainWindow: { webContents: dictation, isDestroyed: () => false },
    controlPanelWindow: { webContents: panel, isDestroyed: () => false },
  },
  _retentionSettings: {
    audioRetentionDays: 30,
    transcriptRetentionDays: 0,
    dataRetentionEnabled: true,
  },
  _retentionSettingsSynced: true,
  _sendRecords: () => store,
  audioStorageManager: {
    deleteAudio: () => ({ success: true }),
    deleteAudioForTranscriptions: () => ({ deleted: 0 }),
    deleteAllAudio: () => ({ deleted: 0, failedIds: [], failed: false }),
    cleanupExpiredAudio: () => ({ deleted: 0, kept: 0 }),
  },
  databaseManager: {
    getTranscriptionById: (id) => rows.get(id) ?? null,
    getTranscriptionByClientId: () => null,
    deleteTranscription: (id) => ({ success: rows.has(id), id }),
    clearTranscriptions: () => ({ success: true, cleared: 1, ids: [11] }),
    deleteTranscriptionsExpiredBefore: () => ({ ids: [12], analyticsPurged: 0 }),
    getOtherAccountTranscriptionIds: () => [12],
    getTranscriptionIdsWithAudio: () => [],
    clearAudioFlags: () => {},
    updateTranscriptionAudio: () => {},
    saveTranscription: (_text, _raw, options) => {
      const row = [...rows.values()].find(
        (r) => r.client_transcription_id === options?.clientTranscriptionId
      );
      return row ? { success: true, transcription: { id: row.id } } : { success: false };
    },
  },
};
let Ctor;

test.before(() => {
  delete require.cache[handlersModulePath];
  const IPCHandlers = require(handlersModulePath);
  Ctor = IPCHandlers.default || IPCHandlers;
  target.deleteTranscriptionInternal = Ctor.prototype.deleteTranscriptionInternal;
  target._deleteSendRecordsFor = Ctor.prototype._deleteSendRecordsFor;
  Ctor.prototype.setupHandlers.call(
    new Proxy(target, {
      get: (value, property) => (property in value ? value[property] : anything()),
    })
  );
});

test.after(() => {
  Module._load = originalLoad;
  fs.rmSync(root, { recursive: true, force: true });
});

const call = (channel, sender, ...args) => handlers.get(channel)({ sender }, ...args);
const record = (clientTranscriptionId) => ({
  clientTranscriptionId,
  model: "dictation",
  effort: "low",
  systemPrompt: "RULES",
  hasAudio: true,
  audioBytes: 10,
  outcome: "ok",
});

test("only the dictation window saves, and only while history is kept", async () => {
  store.clear();
  assert.equal((await call("send-record-save", stranger, record("client-11"))).success, false);
  assert.equal((await call("send-record-save", panel, record("client-11"))).success, false);
  assert.deepEqual(store.listIds(), []);

  target._retentionSettings.dataRetentionEnabled = false;
  assert.equal((await call("send-record-save", dictation, record("client-11"))).success, false);
  target._retentionSettings.dataRetentionEnabled = true;
  target._retentionSettings.audioRetentionDays = 0;
  assert.equal((await call("send-record-save", dictation, record("client-11"))).success, false);
  target._retentionSettings.audioRetentionDays = 30;
  assert.deepEqual(store.listIds(), []);

  assert.equal((await call("send-record-save", dictation, record("client-11"))).success, true);
  assert.deepEqual(store.listIds(), ["client-11"]);
});

test("saving the history row links its record; the panel reads it by row id", async () => {
  store.clear();
  await call("send-record-save", dictation, record("client-11"));
  await call("db-save-transcription", dictation, "text", "raw", {
    clientTranscriptionId: "client-11",
  });
  assert.equal(store.get("client-11").transcriptionId, 11);

  const read = await call("send-record-get", panel, 11);
  assert.equal(read.model, "dictation");
  assert.equal(read.systemPrompt, "RULES");
  assert.equal(read.hasStoredAudio, true);
  assert.equal(await call("send-record-get", panel, 11, { exists: true }), true);
  assert.equal(await call("send-record-get", panel, 12, { exists: true }), false);
  assert.equal(await call("send-record-get", panel, 12), null);
  assert.equal(await call("send-record-get", panel, 99), null, "a row out of scope reads nothing");
  assert.equal(await call("send-record-get", stranger, 11), null);
  assert.equal(await call("send-record-get", dictation, 11, { exists: true }), false);
});

test("the panel deletes a record; nobody else can", async () => {
  store.clear();
  await call("send-record-save", dictation, record("client-11"));
  assert.equal((await call("send-record-delete", stranger, 11)).success, false);
  assert.ok(store.has("client-11"));
  assert.deepEqual(await call("send-record-delete", panel, 11), { success: true, deleted: true });
  assert.equal(store.has("client-11"), false);
});

const self = () =>
  new Proxy(target, {
    get: (value, property) => (property in value ? value[property] : anything()),
  });
const linked = (clientId, rowId) => {
  store.save(record(clientId));
  store.linkTranscription(clientId, rowId);
};

test("deleting a history row deletes its record", async () => {
  store.clear();
  linked("client-11", 11);
  linked("client-12", 12);
  await call("db-delete-transcription", panel, 11);
  assert.deepEqual(store.listIds(), ["client-12"]);
});

test("Clear history and Clear history audio delete only this account's records", async () => {
  store.clear();
  linked("client-11", 11);
  linked("client-12", 12);
  await call("db-clear-transcriptions", panel);
  assert.deepEqual(store.listIds(), ["client-12"]);

  linked("client-11", 11);
  store.save(record("unlinked"));
  await call("delete-all-audio", panel);
  assert.deepEqual(store.listIds(), ["client-12"], "another account's record stays");
});

test("retention removes expired rows' records and follows the audio period", () => {
  store.clear();
  linked("client-11", 11);
  linked("client-12", 12);
  target._retentionSettings = {
    audioRetentionDays: 30,
    transcriptRetentionDays: 7,
    dataRetentionEnabled: true,
  };
  Ctor.prototype._runRetentionCleanup.call(self());
  assert.deepEqual(store.listIds(), ["client-11"], "the expired row's record goes");

  const old = new Date(Date.now() - 40 * 86_400_000);
  fs.utimesSync(path.join(root, "send-records", "client-11.json"), old, old);
  target._retentionSettings.transcriptRetentionDays = 0;
  Ctor.prototype._runRetentionCleanup.call(self());
  assert.deepEqual(store.listIds(), []);

  linked("client-11", 11);
  target._retentionSettings.dataRetentionEnabled = false;
  Ctor.prototype._runRetentionCleanup.call(self());
  assert.deepEqual(store.listIds(), [], "history off keeps no records");
  target._retentionSettings = {
    audioRetentionDays: 30,
    transcriptRetentionDays: 0,
    dataRetentionEnabled: true,
  };
});

test("Clear history also removes records no row ever claimed", async () => {
  store.clear();
  linked("client-11", 11);
  linked("client-12", 12);
  store.save(record("orphan"));
  await call("db-clear-transcriptions", panel);
  assert.deepEqual(store.listIds(), ["client-12"]);
});

test("deleting one recording deletes its record", async () => {
  store.clear();
  linked("client-11", 11);
  linked("client-12", 12);
  assert.equal((await call("delete-transcription-audio", panel, 11)).success, true);
  assert.deepEqual(store.listIds(), ["client-12"]);
});

test("the panel finds the newest record of a row it can see", async () => {
  store.clear();
  const at = (clientId, msAgo) => {
    const when = new Date(Date.now() - msAgo);
    fs.utimesSync(path.join(root, "send-records", `${clientId}.json`), when, when);
  };
  linked("client-11", 11);
  at("client-11", 120_000);
  linked("client-12", 12);
  at("client-12", 60_000);
  linked("client-99", 99);
  store.save(record("unlinked"));
  assert.equal(await call("send-record-latest", panel), 12, "row 99 is out of scope");
  assert.equal(await call("send-record-latest", stranger), null);
  assert.equal(await call("send-record-latest", dictation), null);
  store.clear();
  assert.equal(await call("send-record-latest", panel), null);
});

const handlersSource = () => fs.readFileSync(handlersModulePath, "utf8");

test("account data deletion and the CLI's recording delete remove the records too", () => {
  const account = handlersSource().match(
    /"delete-account-data",([\s\S]*?)deleteAudioForTranscriptions\(result\.deletedTranscriptionIds\);\s*this\._deleteSendRecordsFor\(result\.deletedTranscriptionIds/
  );
  assert.ok(account, "delete-account-data deletes the deleted rows' records");
  const cli = fs.readFileSync(require.resolve("../../src/helpers/cliBridge"), "utf8");
  assert.match(cli, /deleteAudio\(id\);[\s\S]{0,300}ipc\._deleteSendRecordsFor(\?\.)?\(\[id\]\)/);
});

// cleanup-app can't run outside Electron; pin that Reset app removes the folder.
test("Reset app removes the send records folder", () => {
  const source = fs.readFileSync(handlersModulePath, "utf8");
  const cleanup = source.match(
    /ipcMain\.handle\("cleanup-app", async \(event, expectedGeneration\) => \{([\s\S]*?)ipcMain\.handle\("update-hotkey"/
  );
  assert.ok(cleanup, "cleanup-app handler is present");
  assert.ok(cleanup[1].includes('"send-records"'), "Reset app removes userData/send-records");
});
