const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const modulePath = require.resolve("../../../src/helpers/cleanupContext/registerIpc");
const originalLoad = Module._load;

function loadRegister(t, { windows = [] } = {}) {
  delete require.cache[modulePath];
  t.after(() => delete require.cache[modulePath]);
  Module._load = function loadWithMocks(request, parent, isMain) {
    if (request === "electron") {
      return { BrowserWindow: { getAllWindows: () => windows } };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return require(modulePath);
  } finally {
    Module._load = originalLoad;
  }
}

function fakeIpcMain() {
  const handlers = new Map();
  return {
    handlers,
    handle: (channel, handler) => handlers.set(channel, handler),
  };
}

test("the channel is registered and forwards normalized options", async (t) => {
  const { registerCleanupContextIpc, CHANNEL } = loadRegister(t);
  const ipcMain = fakeIpcMain();
  const seen = [];
  registerCleanupContextIpc({
    ipcMain,
    deps: { selectionManager: {} },
    capture: async (deps, options) => {
      seen.push({ deps, options });
      return { ok: true };
    },
  });

  assert.equal(CHANNEL, "capture-cleanup-context");
  const result = await ipcMain.handlers.get(CHANNEL)({}, { sources: { git: true } });

  assert.deepEqual(result, { ok: true });
  assert.equal(seen[0].options.sources.git, true);
  assert.equal(typeof seen[0].deps.isRestorableTarget, "function");
});

test("a failed capture resolves to null instead of rejecting the renderer", async (t) => {
  const { registerCleanupContextIpc, CHANNEL } = loadRegister(t);
  const ipcMain = fakeIpcMain();
  registerCleanupContextIpc({
    ipcMain,
    deps: {},
    capture: async () => {
      throw new Error("boom");
    },
  });

  assert.equal(await ipcMain.handlers.get(CHANNEL)({}, {}), null);
});

test("OpenWhispr's own windows are not restorable targets", (t) => {
  const handle = Buffer.alloc(8);
  handle.writeBigUInt64LE(0x1a2bn);
  const { createIsRestorableTarget } = loadRegister(t, {
    windows: [{ isDestroyed: () => false, getNativeWindowHandle: () => handle }],
  });
  const isRestorable = createIsRestorableTarget({ ownExeName: "OpenWhispr.exe" });

  assert.equal(isRestorable({ hwnd: "00001A2B", exeName: "notepad.exe" }), true);
  assert.equal(isRestorable({ hwnd: "00009999", exeName: "openwhispr.exe" }), false);
  assert.equal(isRestorable({ hwnd: null, exeName: "x" }), false);
});
