const test = require("node:test");
const assert = require("node:assert/strict");

const SelectionManager = require("../../../src/helpers/selectionManager");

function makeManager(platform = "win32", extra = {}) {
  return new SelectionManager({
    clipboardManager: {
      isTerminalSignature: (signature) => /windowsterminal|cascadia/i.test(signature || ""),
      ...extra,
    },
    textEditMonitor: {},
    platform,
  });
}

test("the Windows target's identity carries its handle, names and title", async () => {
  const manager = makeManager();
  const target = {
    kind: "win-hwnd",
    id: "00001A2B",
    exeName: "WindowsTerminal.exe",
    windowClass: "CASCADIA_HOSTING_WINDOW_CLASS",
    isTerminal: false,
  };
  manager.lastTarget = target;
  manager._targetTitles.set(target, "PowerShell");

  assert.deepEqual(await manager.getTargetIdentity(), {
    hwnd: "00001A2B",
    exeName: "WindowsTerminal.exe",
    windowClass: "CASCADIA_HOSTING_WINDOW_CLASS",
    windowTitle: "PowerShell",
    isTerminal: true,
  });
});

test("the identity waits for an in-flight probe", async () => {
  const manager = makeManager();
  manager._probeTarget = async () => ({ kind: "win-hwnd", id: "2", exeName: "code.exe" });
  void manager.captureTarget({ force: true });

  const identity = await manager.getTargetIdentity();
  assert.equal(identity.hwnd, "2");
  assert.equal(identity.windowTitle, null);
  assert.equal(identity.isTerminal, false);
});

test("no target gives null", async () => {
  assert.equal(await makeManager().getTargetIdentity(), null);
});

test("macOS reads the identity from the app context, without a handle", async () => {
  const manager = new SelectionManager({
    clipboardManager: { isTerminalSignature: (s) => /iterm/i.test(s || "") },
    textEditMonitor: {
      lastTargetPid: 7,
      getAppContext: async () => ({
        appName: "iTerm2",
        bundleId: "com.googlecode.iterm2",
        windowTitle: "zsh",
      }),
    },
    platform: "darwin",
  });

  assert.deepEqual(await manager.getTargetIdentity(), {
    hwnd: null,
    exeName: "iTerm2 com.googlecode.iterm2",
    windowClass: null,
    windowTitle: "zsh",
    isTerminal: true,
  });
});
