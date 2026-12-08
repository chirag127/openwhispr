const test = require("node:test");
const assert = require("node:assert/strict");

const {
  resolveCwd,
  extractTitlePaths,
  parseVsCodeFolders,
} = require("../../../src/helpers/cleanupContext/cwdResolver");

function dirs(...paths) {
  const set = new Set(paths.map((p) => p.toLowerCase()));
  return (candidate) => set.has(String(candidate).toLowerCase());
}

test("a Windows path in the title resolves to the nearest existing folder", async () => {
  const resolved = await resolveCwd({
    windowTitle: "C:\\ws\\repos\\app\\index.ts - Notepad",
    exeName: "notepad.exe",
    platform: "win32",
    existsDir: dirs("C:\\ws\\repos\\app"),
  });

  assert.deepEqual(resolved, { path: "C:\\ws\\repos\\app", source: "title" });
});

test("a Git Bash title path is converted to a Windows path", async () => {
  assert.deepEqual(extractTitlePaths("MINGW64:/c/ws/proj", { platform: "win32" }), [
    "C:\\ws\\proj",
  ]);
  const resolved = await resolveCwd({
    windowTitle: "MINGW64:/c/ws/proj",
    platform: "win32",
    existsDir: dirs("C:\\ws\\proj"),
  });
  assert.deepEqual(resolved, { path: "C:\\ws\\proj", source: "title" });
});

test("a home-relative title path expands against the home folder", async () => {
  const resolved = await resolveCwd({
    windowTitle: "me@box: ~/code/proj",
    platform: "linux",
    homeDir: "/home/me",
    existsDir: dirs("/home/me/code/proj"),
  });

  assert.deepEqual(resolved, { path: "/home/me/code/proj", source: "title" });
});

test("the Windows system folder in a cmd.exe title is not a working folder", async () => {
  const resolved = await resolveCwd({
    windowTitle: "C:\\WINDOWS\\system32\\cmd.exe",
    platform: "win32",
    systemRoot: "C:\\WINDOWS",
    existsDir: dirs("C:\\WINDOWS\\system32", "C:\\WINDOWS"),
    knownCwds: ["C:\\ws"],
  });

  assert.deepEqual(resolved, { path: "C:\\ws", source: "session" });
});

test("a drive root or a network path is never used", async () => {
  const resolved = await resolveCwd({
    windowTitle: "C:\\ - Explorer \\\\server\\share\\x",
    platform: "win32",
    existsDir: () => true,
  });
  assert.equal(resolved, null);
});

test("a VS Code title maps its folder name to an open workspace folder", async () => {
  const resolved = await resolveCwd({
    windowTitle: "index.ts - ow-fork-main - Visual Studio Code",
    exeName: "Code.exe",
    platform: "win32",
    vsCodeFolders: ["C:\\y\\other", "C:\\x\\ow-fork-main"],
    existsDir: dirs("C:\\x\\ow-fork-main", "C:\\y\\other"),
  });

  assert.deepEqual(resolved, { path: "C:\\x\\ow-fork-main", source: "vscode" });
});

test("a known project's folder name in the title picks that project", async () => {
  const resolved = await resolveCwd({
    windowTitle: "ow-fork-main",
    exeName: "WindowsTerminal.exe",
    platform: "win32",
    knownCwds: ["C:\\ws", "C:\\Temp\\ow-fork-main"],
    existsDir: () => true,
  });

  assert.deepEqual(resolved, { path: "C:\\Temp\\ow-fork-main", source: "basename" });
});

test("a folder name matches only as a whole word", async () => {
  const resolved = await resolveCwd({
    windowTitle: "wsl - Ubuntu",
    exeName: "WindowsTerminal.exe",
    platform: "win32",
    knownCwds: ["C:\\other\\project", "C:\\ws"],
    existsDir: () => true,
  });

  assert.deepEqual(resolved, { path: "C:\\other\\project", source: "session" });
});

test("without any clue the newest session's folder is used", async () => {
  assert.deepEqual(
    await resolveCwd({ windowTitle: "Claude Code", platform: "win32", knownCwds: ["C:\\ws"] }),
    { path: "C:\\ws", source: "session" }
  );
  assert.equal(await resolveCwd({ windowTitle: "", platform: "win32" }), null);
});

test("a stalled directory stat settles within the timeout and falls back", async () => {
  let checks = 0;
  const started = Date.now();
  const resolved = await resolveCwd({
    windowTitle: "Z:\\slow\\share\\deep\\file.ts - Editor",
    platform: "win32",
    existsTimeoutMs: 40,
    existsDir: () => {
      checks += 1;
      return new Promise(() => {});
    },
    knownCwds: ["C:\\ws"],
  });
  const elapsed = Date.now() - started;
  assert.deepEqual(resolved, { path: "C:\\ws", source: "session" });
  assert.equal(checks, 1, "does not keep climbing ancestors after a timeout");
  assert.ok(elapsed < 500, `settled in ${elapsed} ms`);
});

test("VS Code's storage lists local folders, newest window first", () => {
  const folders = parseVsCodeFolders(
    JSON.stringify({
      windowsState: {
        lastActiveWindow: { folder: "file:///c%3A/ws/repos" },
        openedWindows: [{ folder: "file:///c%3A/a%20b" }],
      },
      backupWorkspaces: {
        folders: [{ folderUri: "file:///c%3A/ws/repos" }, { folderUri: "vscode-remote://wsl/x" }],
      },
    }),
    { platform: "win32" }
  );

  assert.deepEqual(folders, ["C:\\ws\\repos", "C:\\a b"]);
  assert.deepEqual(parseVsCodeFolders("{broken", { platform: "win32" }), []);
});
