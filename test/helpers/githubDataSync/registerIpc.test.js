const test = require("node:test");
const assert = require("node:assert/strict");

const { registerGitHubDataSyncIpc } = require("../../../src/helpers/githubDataSync/registerIpc.js");

function fakeIpcMain() {
  const on = new Map();
  const handle = new Map();
  return {
    on: (channel, fn) => on.set(channel, fn),
    removeListener: (channel, fn) => on.get(channel) === fn && on.delete(channel),
    handle: (channel, fn) => handle.set(channel, fn),
    removeHandler: (channel) => handle.delete(channel),
    onMap: on,
    handleMap: handle,
  };
}

function fakeManager() {
  const calls = [];
  return {
    calls,
    configure: (c) => calls.push(["configure", c]),
    setSettingsSnapshot: (s) => calls.push(["snapshot", s]),
    syncNow: async (o) => {
      calls.push(["syncNow", o]);
      return { running: false, lastResult: null };
    },
    getStatus: () => ({ running: false, enabled: true, lastResult: null, nextRunAt: null }),
  };
}

test("registers the four sync channels and disposes them", async () => {
  const ipcMain = fakeIpcMain();
  const manager = fakeManager();
  const dispose = registerGitHubDataSyncIpc({ ipcMain, manager });
  assert.deepEqual([...ipcMain.onMap.keys()].sort(), [
    "github-sync-configure",
    "github-sync-settings-snapshot",
  ]);
  assert.deepEqual([...ipcMain.handleMap.keys()].sort(), [
    "github-sync-get-status",
    "github-sync-now",
  ]);
  ipcMain.onMap.get("github-sync-configure")({}, { enabled: true, repoUrl: "x" });
  ipcMain.onMap.get("github-sync-settings-snapshot")({}, { theme: "light" });
  await ipcMain.handleMap.get("github-sync-now")({});
  const status = await ipcMain.handleMap.get("github-sync-get-status")({});
  assert.equal(status.enabled, true);
  assert.deepEqual(
    manager.calls.map((c) => c[0]),
    ["configure", "snapshot", "syncNow"]
  );
  assert.deepEqual(manager.calls[2][1], { reason: "manual" });
  dispose();
  assert.equal(ipcMain.onMap.size, 0);
  assert.equal(ipcMain.handleMap.size, 0);
});

test("a throwing manager never throws into IPC", async () => {
  const ipcMain = fakeIpcMain();
  const manager = fakeManager();
  manager.configure = () => {
    throw new Error("boom");
  };
  manager.syncNow = async () => {
    throw new Error("boom");
  };
  registerGitHubDataSyncIpc({ ipcMain, manager, logger: { warn() {} } });
  assert.doesNotThrow(() => ipcMain.onMap.get("github-sync-configure")({}, {}));
  const status = await ipcMain.handleMap.get("github-sync-now")({});
  assert.equal(status.running, false);
});
