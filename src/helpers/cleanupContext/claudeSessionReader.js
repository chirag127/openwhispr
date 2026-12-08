// Reads the tail of a Claude Code session transcript (~/.claude/projects) so
// the cleanup model can see what the user was just talking about with an
// agent. Read-only: the files are Claude Code's, never written here.
const fs = require("fs");
const path = require("path");

const DEFAULT_CHUNK_BYTES = 64 * 1024;
// A pasted image or a large tool result can make one JSONL line megabytes
// long; such a line is skipped rather than buffered without bound.
const DEFAULT_MAX_LINE_BYTES = 4 * 1024 * 1024;
// Most of a long session is tool traffic, so finding the last N messages can
// mean walking far back; this caps the walk.
const DEFAULT_MAX_SCAN_BYTES = 64 * 1024 * 1024;
const DEFAULT_MESSAGE_CHARS = 4000;
const HEAD_BYTES = 128 * 1024;
// Without a folder match only a session touched today is "the" session.
const SESSION_RECENT_WINDOW_MS = 24 * 60 * 60 * 1000;
const KNOWN_CWD_SESSIONS = 15;

/** Claude Code names a project folder after its cwd with every non-alphanumeric made "-". */
function encodeProjectDir(cwd) {
  return String(cwd || "").replace(/[^a-zA-Z0-9]/g, "-");
}

function capText(text, maxChars) {
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

function contentToText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    if (part.type === "text" && typeof part.text === "string") parts.push(part.text);
    else if (part.type === "tool_use") parts.push(`[tool: ${String(part.name || "unknown")}]`);
    // thinking, tool_result, image and anything else carry no conversation text.
  }
  return parts.join("\n");
}

/** One JSONL record as {role, text, timestamp}, or null when it is not conversation. */
function parseSessionLine(line, { messageChars = DEFAULT_MESSAGE_CHARS } = {}) {
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    return null;
  }
  if (!record || typeof record !== "object") return null;
  if (record.type !== "user" && record.type !== "assistant") return null;
  if (record.isSidechain === true || record.isMeta === true) return null;
  const role = record.message?.role;
  if (role !== "user" && role !== "assistant") return null;
  const text = contentToText(record.message.content).trim();
  if (!text) return null;
  return {
    role,
    text: capText(text, messageChars),
    timestamp: typeof record.timestamp === "string" ? record.timestamp : null,
  };
}

/**
 * The last maxMessages conversation messages, oldest first. Reads backward in
 * chunks, splitting on raw newline bytes so a multi-byte character is never cut.
 */
async function readSessionTail(
  file,
  {
    maxMessages = 40,
    chunkSize = DEFAULT_CHUNK_BYTES,
    maxLineBytes = DEFAULT_MAX_LINE_BYTES,
    maxScanBytes = DEFAULT_MAX_SCAN_BYTES,
    messageChars = DEFAULT_MESSAGE_CHARS,
  } = {}
) {
  if (!(maxMessages > 0)) return [];
  const handle = await fs.promises.open(file, "r");
  const newestFirst = [];
  try {
    const { size } = await handle.stat();
    let position = size;
    let carry = Buffer.alloc(0);
    let skipping = false;
    const take = (lineBuffer) => {
      if (lineBuffer.length === 0) return;
      const message = parseSessionLine(lineBuffer.toString("utf8"), { messageChars });
      if (message) newestFirst.push(message);
    };

    while (position > 0 && newestFirst.length < maxMessages && size - position < maxScanBytes) {
      const length = Math.min(chunkSize, position);
      position -= length;
      const chunk = Buffer.alloc(length);
      await handle.read(chunk, 0, length, position);

      let data = skipping ? chunk : Buffer.concat([chunk, carry]);
      if (skipping) {
        const lastNewline = data.lastIndexOf(0x0a);
        if (lastNewline === -1) continue;
        // Everything after this newline belongs to the oversized line.
        data = data.subarray(0, lastNewline + 1);
        skipping = false;
      }

      let end = data.length;
      let newline = data.lastIndexOf(0x0a, end - 1);
      while (newline !== -1 && newestFirst.length < maxMessages) {
        take(data.subarray(newline + 1, end));
        end = newline;
        newline = end > 0 ? data.lastIndexOf(0x0a, end - 1) : -1;
      }
      carry = Buffer.from(data.subarray(0, end));
      if (carry.length > maxLineBytes) {
        carry = Buffer.alloc(0);
        skipping = true;
      }
    }
    if (position === 0 && !skipping && newestFirst.length < maxMessages) take(carry);
  } finally {
    await handle.close();
  }
  return newestFirst.slice(0, maxMessages).reverse();
}

/** Top-level session files only; subagent transcripts live in subfolders. Newest first. */
async function listSessions(projectsDir) {
  let projects;
  try {
    projects = await fs.promises.readdir(projectsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const sessions = [];
  for (const project of projects) {
    if (!project.isDirectory()) continue;
    const projectDir = path.join(projectsDir, project.name);
    let entries;
    try {
      entries = await fs.promises.readdir(projectDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      const file = path.join(projectDir, entry.name);
      try {
        const stat = await fs.promises.stat(file);
        sessions.push({
          project: project.name,
          sessionId: entry.name.slice(0, -".jsonl".length),
          file,
          mtimeMs: stat.mtimeMs,
        });
      } catch {}
    }
  }
  return sessions.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function pathModule(platform) {
  return platform === "win32" ? path.win32 : path.posix;
}

/** The cwd and each of its ancestors, closest first, as encoded project folder names. */
function encodedAncestors(cwd, platform) {
  const p = pathModule(platform);
  const names = [];
  let current = p.normalize(String(cwd));
  for (let i = 0; i < 64; i += 1) {
    names.push(encodeProjectDir(current));
    const parent = p.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return names;
}

/**
 * The cwd hint's project (or its closest ancestor's) wins, newest session
 * first; otherwise the newest session touched in the last 24 hours.
 */
function pickSession(
  sessions,
  { cwdHint = null, now = Date.now(), platform = process.platform } = {}
) {
  const list = [...(sessions || [])].sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (list.length === 0) return null;
  const fold = (name) => (platform === "linux" ? name : name.toLowerCase());
  if (cwdHint) {
    for (const encoded of encodedAncestors(cwdHint, platform)) {
      const wanted = fold(encoded);
      const match = list.find((session) => fold(session.project) === wanted);
      if (match) return { ...match, matchedBy: "cwd" };
    }
  }
  const recent = list.find((session) => now - session.mtimeMs <= SESSION_RECENT_WINDOW_MS);
  return recent ? { ...recent, matchedBy: "recent" } : null;
}

/** The session's working folder, from the first record in its head that names one. */
async function readSessionCwd(file) {
  let handle;
  try {
    handle = await fs.promises.open(file, "r");
    const buffer = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
    const lines = buffer.subarray(0, bytesRead).toString("utf8").split("\n");
    // The last piece may be a cut line.
    if (bytesRead === HEAD_BYTES) lines.pop();
    for (const line of lines) {
      if (!line.includes('"cwd"')) continue;
      try {
        const cwd = JSON.parse(line)?.cwd;
        if (typeof cwd === "string" && cwd) return cwd;
      } catch {}
    }
    return null;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/** Working folders of the newest sessions, newest first, without repeats. */
async function readKnownCwds(
  sessions,
  { limit = KNOWN_CWD_SESSIONS, platform = process.platform } = {}
) {
  const seen = new Set();
  const cwds = [];
  for (const session of (sessions || []).slice(0, limit)) {
    const cwd = await readSessionCwd(session.file);
    if (!cwd) continue;
    const key = platform === "linux" ? cwd : cwd.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cwds.push(cwd);
  }
  return cwds;
}

async function readClaudeSession({
  projectsDir,
  cwdHint = null,
  maxMessages = 40,
  messageChars = DEFAULT_MESSAGE_CHARS,
  now = Date.now(),
  platform = process.platform,
  sessions = null,
} = {}) {
  if (!(maxMessages > 0)) return null;
  const list = sessions ?? (await listSessions(projectsDir));
  const picked = pickSession(list, { cwdHint, now, platform });
  if (!picked) return null;
  const [messages, cwd] = await Promise.all([
    readSessionTail(picked.file, { maxMessages, messageChars }),
    readSessionCwd(picked.file),
  ]);
  return {
    sessionId: picked.sessionId,
    project: picked.project,
    matchedBy: picked.matchedBy,
    cwd,
    messages,
  };
}

module.exports = {
  SESSION_RECENT_WINDOW_MS,
  encodeProjectDir,
  parseSessionLine,
  readSessionTail,
  listSessions,
  pickSession,
  readSessionCwd,
  readKnownCwds,
  readClaudeSession,
};
