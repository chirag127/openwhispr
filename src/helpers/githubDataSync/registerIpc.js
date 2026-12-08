// Fork-only: IPC for GitHub data sync. Handlers never throw into the renderer;
// a failing manager call is logged by name only and the status is returned.

const CHANNELS = {
  configure: "github-sync-configure",
  snapshot: "github-sync-settings-snapshot",
  now: "github-sync-now",
  status: "github-sync-get-status",
};

function registerGitHubDataSyncIpc({ ipcMain, manager, logger }) {
  const log = logger || require("../debugLogger");
  const warn = (what, error) =>
    log.warn("GitHub data sync IPC failed", { what, name: error?.name }, "github-sync");
  const safeStatus = () => {
    try {
      return manager.getStatus();
    } catch (error) {
      warn("status", error);
      return { enabled: false, running: false, nextRunAt: null, lastResult: null };
    }
  };

  const onConfigure = (_event, config) => {
    try {
      manager.configure(config);
    } catch (error) {
      warn("configure", error);
    }
  };
  const onSnapshot = (_event, snapshot) => {
    try {
      manager.setSettingsSnapshot(snapshot);
    } catch (error) {
      warn("snapshot", error);
    }
  };

  ipcMain.on(CHANNELS.configure, onConfigure);
  ipcMain.on(CHANNELS.snapshot, onSnapshot);
  ipcMain.handle(CHANNELS.now, async () => {
    try {
      return await manager.syncNow({ reason: "manual" });
    } catch (error) {
      warn("now", error);
      return safeStatus();
    }
  });
  ipcMain.handle(CHANNELS.status, () => safeStatus());

  return () => {
    ipcMain.removeListener(CHANNELS.configure, onConfigure);
    ipcMain.removeListener(CHANNELS.snapshot, onSnapshot);
    ipcMain.removeHandler(CHANNELS.now);
    ipcMain.removeHandler(CHANNELS.status);
  };
}

module.exports = { registerGitHubDataSyncIpc, CHANNELS };
