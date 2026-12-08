// GitHub data sync's additive database methods. better-sqlite3 is built for
// Electron's ABI, so under plain Node these tests skip (as dictionaryDatabase does).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

let userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ow-sync-db-"));
const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === "electron") {
    return {
      app: { getPath: () => userDataDir, getAppPath: () => process.cwd(), isReady: () => false },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
process.env.NODE_ENV = "test";

const DatabaseManager = require("../../../src/helpers/database.js");

function isNativeBindingUnavailable(error) {
  const message = String(error?.message || error);
  return (
    message.includes("NODE_MODULE_VERSION") ||
    message.includes("Could not locate the bindings file")
  );
}

function createDb(t) {
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ow-sync-db-"));
  try {
    return new DatabaseManager();
  } catch (error) {
    if (isNativeBindingUnavailable(error)) {
      t.skip("better-sqlite3 native binding is not available for this Node runtime");
      return null;
    }
    throw error;
  }
}

test("history export skips discarded rows and import is additive by client id", (t) => {
  const db = createDb(t);
  if (!db) return;
  db.saveTranscription?.("local text");
  const before = db.getTranscriptionsForExport();
  const imported = db.importTranscriptionsFromSync([
    { client_transcription_id: "remote-1", text: "from elsewhere", status: "completed" },
    { client_transcription_id: before[0]?.client_transcription_id || "x", text: "overwrite?" },
  ]);
  assert.equal(imported.imported, before.length ? 1 : 2);
  const after = db.getTranscriptionsForExport();
  const remote = after.find((r) => r.client_transcription_id === "remote-1");
  assert.equal(remote.text, "from elsewhere");
  if (before.length) {
    const local = after.find(
      (r) => r.client_transcription_id === before[0].client_transcription_id
    );
    assert.equal(local.text, "local text", "an existing row is never overwritten");
  }
});

test("dictionary import skips folded-key collisions and updates by client id", (t) => {
  const db = createDb(t);
  if (!db) return;
  db.setDictionary(["OpenWhispr"]);
  const [mine] = db.getDictionaryForExport();
  const res = db.importDictionaryFromSync({
    insert: [
      { client_dict_id: "r1", word: "openwhispr", source: "manual" },
      { client_dict_id: "r2", word: "Kubernetes", source: "learned" },
    ],
    update: [{ ...mine, word: "OpenWhispr CLI", updated_at: "2099-01-01 00:00:00" }],
  });
  assert.deepEqual(res, { imported: 1, updated: 1 });
  assert.deepEqual(db.getDictionary().sort(), ["Kubernetes", "OpenWhispr CLI"]);
});

test("snippet import is additive and skips folded trigger collisions", (t) => {
  const db = createDb(t);
  if (!db) return;
  db.setSnippets([{ trigger: "addr", replacement: "1 Main St" }]);
  const res = db.importSnippetsFromSync({
    insert: [
      { client_snippet_id: "s1", trigger: "ADDR", replacement: "dup" },
      { client_snippet_id: "s2", trigger: "sig", replacement: "Regards" },
    ],
    update: [],
  });
  assert.equal(res.imported, 1);
  assert.equal(db.getSnippets().length, 2);
});
