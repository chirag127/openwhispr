// Registers the "capture-cleanup-context" channel. The renderer asks at
// hotkey press with the enabled sources and limits; the main process gathers
// everything and returns one bundle. A failed capture resolves to null so
// dictation never waits on an error.
const path = require("path");
const { BrowserWindow } = require("electron");
const debugLogger = require("../debugLogger");
const { isRestorablePasteTarget } = require("../windowsPasteTarget");
const { captureCleanupContext, normalizeCleanupContextOptions } = require("./index");

const CHANNEL = "capture-cleanup-context";

/** Same rule as the paste path: OpenWhispr's own surfaces are never a target to photograph. */
function createIsRestorableTarget({ ownExeName = path.basename(process.execPath) } = {}) {
  return (identity) => {
    if (!identity?.hwnd) return false;
    return isRestorablePasteTarget({
      target: { id: identity.hwnd, exeName: identity.exeName },
      ownExeName,
      ownWindowHandles: BrowserWindow.getAllWindows()
        .filter((win) => !win.isDestroyed())
        .map((win) => win.getNativeWindowHandle()),
    });
  };
}

function registerCleanupContextIpc({ ipcMain, deps = {}, capture = captureCleanupContext }) {
  const isRestorableTarget = deps.isRestorableTarget ?? createIsRestorableTarget();
  ipcMain.handle(CHANNEL, async (_event, rawOptions) => {
    try {
      return await capture(
        { ...deps, isRestorableTarget },
        normalizeCleanupContextOptions(rawOptions)
      );
    } catch (error) {
      debugLogger.warn(
        "Cleanup context capture failed",
        { errorName: error?.name || "Error" },
        "cleanupContext"
      );
      return null;
    }
  });
}

module.exports = { CHANNEL, createIsRestorableTarget, registerCleanupContextIpc };
