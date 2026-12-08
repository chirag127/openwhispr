// Guesses the working folder behind the dictation target, for the git state
// and the Claude Code session pick. Order: a path in the window title, the
// VS Code workspace folder the title names, a known project's folder name in
// the title, then the newest Claude Code session's folder.
const fs = require("fs");
const os = require("os");
const path = require("path");

const VS_CODE_EXE = /^(code|code - insiders|cursor|windsurf|vscodium|codium)(\.exe)?$/i;
const TITLE_SEPARATORS = [" - ", " — ", " – ", " | "];

function pathModule(platform) {
  return platform === "win32" ? path.win32 : path.posix;
}

// Async on purpose: a sync stat of a path on an unreachable mapped network
// drive blocks the main event loop until the redirector gives up, and no
// setTimeout-based deadline can fire meanwhile.
async function defaultExistsDir(candidate) {
  try {
    return (await fs.promises.stat(candidate)).isDirectory();
  } catch {
    return false;
  }
}

// Each check settles within this; a timed-out stat stops climbing that path so
// an unreachable mapped network drive doesn't multiply the wait per ancestor.
const EXISTS_CHECK_TIMEOUT_MS = 400;
const CHECK_TIMED_OUT = Symbol("check-timed-out");

async function checkDir(existsDir, candidate, timeoutMs) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve()
        .then(() => existsDir(candidate))
        .then(Boolean),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(CHECK_TIMED_OUT), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function cutAtSeparator(text) {
  let end = text.length;
  for (const separator of [...TITLE_SEPARATORS, "\\\\"]) {
    const index = text.indexOf(separator);
    if (index !== -1 && index < end) end = index;
  }
  return text.slice(0, end);
}

/** Path-looking pieces of a window title, normalized for the platform. */
function extractTitlePaths(title, { platform = process.platform, homeDir = os.homedir() } = {}) {
  const text = String(title || "");
  if (!text) return [];
  const p = pathModule(platform);
  const found = [];

  if (platform === "win32") {
    for (const match of text.matchAll(/(?<![A-Za-z])[A-Za-z]:\\[^\r\n"<>|?*:]*/g)) {
      const cut = cutAtSeparator(match[0]).replace(/[\s\\]+$/, "");
      if (cut.length > 2) found.push(p.normalize(cut[0].toUpperCase() + cut.slice(1)));
    }
    // Git Bash (MSYS) titles: "MINGW64:/c/ws/proj".
    for (const match of text.matchAll(/(?:^|[\s:])\/([a-zA-Z])\/([^\s:*?"<>|]*)/g)) {
      const rest = match[2].replace(/\/+$/, "");
      if (rest) found.push(p.normalize(`${match[1].toUpperCase()}:\\${rest.replace(/\//g, "\\")}`));
    }
  } else {
    for (const match of text.matchAll(/(?:^|[\s:])(\/[^\s:*?"<>|]+)/g)) {
      found.push(p.normalize(match[1]));
    }
  }

  if (homeDir) {
    for (const match of text.matchAll(/(?:^|[\s:])~([/\\][^\s:*?"<>|]*)?/g)) {
      const rest = (match[1] || "").replace(/^[/\\]+/, "");
      if (rest) found.push(p.join(homeDir, ...rest.split(/[/\\]+/)));
    }
  }
  return [...new Set(found)];
}

function isUnderSystemRoot(candidate, systemRoot) {
  if (!systemRoot) return false;
  const lower = candidate.toLowerCase();
  const root = systemRoot.toLowerCase().replace(/\\+$/, "");
  return lower === root || lower.startsWith(`${root}\\`);
}

/** The candidate or its nearest existing ancestor, never a drive root or the Windows folder. */
async function nearestExistingDir(candidate, { platform, existsDir, systemRoot, timeoutMs }) {
  const p = pathModule(platform);
  let current = candidate;
  for (let i = 0; i < 64; i += 1) {
    const parent = p.dirname(current);
    if (parent === current) return null;
    if (platform === "win32" && isUnderSystemRoot(current, systemRoot)) return null;
    const found = await checkDir(existsDir, current, timeoutMs);
    if (found === CHECK_TIMED_OUT) return null;
    if (found) return current;
    current = parent;
  }
  return null;
}

function titleSegments(title) {
  let segments = [String(title || "").replace(/^[●•*]\s*/, "")];
  for (const separator of TITLE_SEPARATORS) {
    segments = segments.flatMap((segment) => segment.split(separator));
  }
  return segments.map((segment) => segment.trim()).filter(Boolean);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsWord(haystack, word) {
  if (!word) return false;
  return new RegExp(`(^|[^A-Za-z0-9_.-])${escapeRegExp(word)}($|[^A-Za-z0-9_.-])`, "i").test(
    haystack
  );
}

async function resolveCwd({
  windowTitle = "",
  exeName = "",
  platform = process.platform,
  homeDir = os.homedir(),
  systemRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows",
  existsDir = defaultExistsDir,
  existsTimeoutMs = EXISTS_CHECK_TIMEOUT_MS,
  vsCodeFolders = [],
  knownCwds = [],
} = {}) {
  const p = pathModule(platform);
  const title = String(windowTitle || "");

  for (const candidate of extractTitlePaths(title, { platform, homeDir })) {
    const dir = await nearestExistingDir(candidate, {
      platform,
      existsDir,
      systemRoot,
      timeoutMs: existsTimeoutMs,
    });
    if (dir) return { path: dir, source: "title" };
  }

  const isVsCode = VS_CODE_EXE.test(String(exeName || "")) || /Visual Studio Code$/.test(title);
  if (isVsCode && vsCodeFolders.length > 0) {
    const segments = titleSegments(title).map((segment) => segment.toLowerCase());
    for (const folder of vsCodeFolders) {
      if (segments.includes(p.basename(folder).toLowerCase())) {
        return { path: folder, source: "vscode" };
      }
    }
  }

  for (const cwd of knownCwds) {
    if (containsWord(title, p.basename(cwd))) return { path: cwd, source: "basename" };
  }

  return knownCwds[0] ? { path: knownCwds[0], source: "session" } : null;
}

function fileUriToPath(uri, platform) {
  const match = /^file:\/\/([^/]*)(\/.*)$/i.exec(String(uri || ""));
  // A host means a network share; remote URIs (WSL, SSH) are not local folders.
  if (!match || match[1]) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(match[2]);
  } catch {
    return null;
  }
  if (platform !== "win32") return path.posix.normalize(decoded);
  const drive = /^\/([a-zA-Z]):(\/.*)?$/.exec(decoded);
  if (!drive) return null;
  return path.win32.normalize(
    `${drive[1].toUpperCase()}:${(drive[2] || "\\").replace(/\//g, "\\")}`
  );
}

/** Local folders open in VS Code, newest window first, from its storage.json. */
function parseVsCodeFolders(json, { platform = process.platform } = {}) {
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    return [];
  }
  const uris = [
    data?.windowsState?.lastActiveWindow?.folder,
    ...(Array.isArray(data?.windowsState?.openedWindows)
      ? data.windowsState.openedWindows.map((window) => window?.folder)
      : []),
    ...(Array.isArray(data?.backupWorkspaces?.folders)
      ? data.backupWorkspaces.folders.map((folder) => folder?.folderUri)
      : []),
  ];
  const seen = new Set();
  const folders = [];
  for (const uri of uris) {
    if (typeof uri !== "string") continue;
    const folder = fileUriToPath(uri, platform);
    if (!folder) continue;
    const key = platform === "linux" ? folder : folder.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    folders.push(folder);
  }
  return folders;
}

function vsCodeStoragePath(platform, homeDir, appData) {
  if (platform === "win32") {
    const base = appData || process.env.APPDATA || path.join(homeDir, "AppData", "Roaming");
    return path.join(base, "Code", "User", "globalStorage", "storage.json");
  }
  if (platform === "darwin") {
    return path.join(
      homeDir,
      "Library",
      "Application Support",
      "Code",
      "User",
      "globalStorage",
      "storage.json"
    );
  }
  return path.join(homeDir, ".config", "Code", "User", "globalStorage", "storage.json");
}

async function readVsCodeFolders({
  platform = process.platform,
  homeDir = os.homedir(),
  appData = null,
} = {}) {
  try {
    const json = await fs.promises.readFile(vsCodeStoragePath(platform, homeDir, appData), "utf8");
    return parseVsCodeFolders(json, { platform });
  } catch {
    return [];
  }
}

module.exports = {
  VS_CODE_EXE,
  extractTitlePaths,
  resolveCwd,
  parseVsCodeFolders,
  readVsCodeFolders,
};
