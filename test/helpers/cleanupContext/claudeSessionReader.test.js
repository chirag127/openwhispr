const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  encodeProjectDir,
  parseSessionLine,
  readSessionTail,
  listSessions,
  pickSession,
  readSessionCwd,
  readClaudeSession,
  SESSION_RECENT_WINDOW_MS,
} = require("../../../src/helpers/cleanupContext/claudeSessionReader");

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);

function makeProjectsDir(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ow-claude-reader-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function record(type, role, content, extra = {}) {
  return JSON.stringify({
    type,
    isSidechain: false,
    cwd: "C:\\proj",
    timestamp: "2026-12-07T11:00:00.000Z",
    message: { role, content },
    ...extra,
  });
}

function writeSession(dir, project, name, lines, mtimeMs) {
  const projectDir = path.join(dir, project);
  fs.mkdirSync(projectDir, { recursive: true });
  const file = path.join(projectDir, name);
  fs.writeFileSync(file, lines.join("\n") + "\n");
  const seconds = mtimeMs / 1000;
  fs.utimesSync(file, seconds, seconds);
  return file;
}

test("project folders are named the way Claude Code encodes a cwd", () => {
  assert.equal(encodeProjectDir("C:\\ws"), "C--ws");
  assert.equal(
    encodeProjectDir("C:\\Users\\me\\AppData\\Local\\Temp"),
    "C--Users-me-AppData-Local-Temp"
  );
  assert.equal(encodeProjectDir("/home/me/my.repo"), "-home-me-my-repo");
});

test("sidechain, meta, blob and non-message records are skipped", () => {
  assert.equal(
    parseSessionLine(record("user", "user", "side", { isSidechain: true })),
    null,
    "a subagent turn is not the user's conversation"
  );
  assert.equal(parseSessionLine(record("user", "user", "meta", { isMeta: true })), null);
  assert.equal(
    parseSessionLine(record("api-request-blob", "user", [{ type: "text", text: "BLOB" }])),
    null,
    "raw API request copies duplicate the conversation"
  );
  assert.equal(parseSessionLine(JSON.stringify({ type: "queue-operation" })), null);
  assert.equal(parseSessionLine("{not json"), null);
});

test("thinking and tool results are dropped and tool calls become a short marker", () => {
  const message = parseSessionLine(
    record("assistant", "assistant", [
      { type: "thinking", thinking: "SECRET THOUGHT" },
      { type: "text", text: "Let me look." },
      { type: "tool_use", name: "Read", input: { file_path: "x" } },
    ])
  );
  assert.deepEqual(message, {
    role: "assistant",
    text: "Let me look.\n[tool: Read]",
    timestamp: "2026-12-07T11:00:00.000Z",
  });

  assert.equal(
    parseSessionLine(
      record("user", "user", [{ type: "tool_result", tool_use_id: "a", content: "output" }])
    ),
    null,
    "a tool result alone carries no conversation text"
  );
  assert.equal(parseSessionLine(record("user", "user", "Fix the build")).text, "Fix the build");
});

test("a long message is capped", () => {
  const message = parseSessionLine(record("user", "user", "x".repeat(5000)), {
    messageChars: 100,
  });
  assert.equal(message.text.length <= 101, true);
});

test("the tail is read backward in chunks and returned oldest first", async (t) => {
  const dir = makeProjectsDir(t);
  const lines = [];
  for (let i = 0; i < 50; i += 1) {
    lines.push(record(i % 2 ? "assistant" : "user", i % 2 ? "assistant" : "user", `m${i}`));
    // Filler records the reader must walk past without counting.
    lines.push(JSON.stringify({ type: "queue-operation", content: "y".repeat(300) }));
  }
  const file = writeSession(dir, "C--proj", "s.jsonl", lines, NOW);

  const messages = await readSessionTail(file, { maxMessages: 5, chunkSize: 128 });

  assert.deepEqual(
    messages.map((m) => m.text),
    ["m45", "m46", "m47", "m48", "m49"]
  );
});

test("a huge line is skipped rather than buffered without bound", async (t) => {
  const dir = makeProjectsDir(t);
  const file = writeSession(
    dir,
    "C--proj",
    "s.jsonl",
    [
      record("user", "user", "before"),
      record("user", "user", "z".repeat(20000)),
      record("assistant", "assistant", "after"),
    ],
    NOW
  );

  const messages = await readSessionTail(file, {
    maxMessages: 10,
    chunkSize: 256,
    maxLineBytes: 4096,
  });

  assert.deepEqual(
    messages.map((m) => m.text),
    ["before", "after"]
  );
});

test("only top-level session files are listed", async (t) => {
  const dir = makeProjectsDir(t);
  writeSession(dir, "C--proj", "a.jsonl", [record("user", "user", "a")], NOW);
  writeSession(dir, path.join("C--proj", "a", "subagents"), "agent.jsonl", [], NOW);
  fs.writeFileSync(path.join(dir, "C--proj", "notes.txt"), "x");

  const sessions = await listSessions(dir);

  assert.deepEqual(
    sessions.map((s) => [s.project, s.sessionId]),
    [["C--proj", "a"]]
  );
});

test("the session is picked by the cwd hint first, including from a subfolder", () => {
  const sessions = [
    { project: "C--ws", sessionId: "ws-old", mtimeMs: NOW - 1000 },
    { project: "C--ws", sessionId: "ws-new", mtimeMs: NOW - 500 },
    { project: "C--other", sessionId: "other", mtimeMs: NOW - 10 },
  ];

  assert.equal(pickSession(sessions, { cwdHint: "C:\\ws", now: NOW }).sessionId, "ws-new");
  const nested = pickSession(sessions, { cwdHint: path.join("C:\\ws", "repos", "x"), now: NOW });
  if (process.platform === "win32") {
    assert.equal(nested.sessionId, "ws-new");
    assert.equal(nested.matchedBy, "cwd");
  }
  assert.equal(
    pickSession(sessions, { cwdHint: "c:\\WS", now: NOW, platform: "win32" }).sessionId,
    "ws-new",
    "Windows paths compare without case"
  );
});

test("without a cwd match the newest session wins only inside the last 24 h", () => {
  const sessions = [
    { project: "C--a", sessionId: "a", mtimeMs: NOW - SESSION_RECENT_WINDOW_MS - 1 },
    { project: "C--b", sessionId: "b", mtimeMs: NOW - 2000 },
  ];

  const picked = pickSession(sessions, { cwdHint: "D:\\nowhere", now: NOW });
  assert.equal(picked.sessionId, "b");
  assert.equal(picked.matchedBy, "recent");

  assert.equal(pickSession([sessions[0]], { now: NOW }), null);
});

test("a session's cwd is read from the head of the file", async (t) => {
  const dir = makeProjectsDir(t);
  const file = writeSession(
    dir,
    "C--proj",
    "s.jsonl",
    [JSON.stringify({ type: "mode" }), record("user", "user", "hi")],
    NOW
  );

  assert.equal(await readSessionCwd(file), "C:\\proj");
});

test("readClaudeSession returns the matching session's last messages", async (t) => {
  const dir = makeProjectsDir(t);
  writeSession(dir, "C--proj", "old.jsonl", [record("user", "user", "old")], NOW - 5000);
  writeSession(
    dir,
    "C--proj",
    "new.jsonl",
    [
      record("user", "user", "first"),
      record("assistant", "assistant", [{ type: "text", text: "second" }]),
      record("user", "user", "third"),
    ],
    NOW - 1000
  );
  writeSession(dir, "C--elsewhere", "x.jsonl", [record("user", "user", "x")], NOW);

  const session = await readClaudeSession({
    projectsDir: dir,
    cwdHint: "C:\\proj",
    maxMessages: 2,
    now: NOW,
  });

  assert.equal(session.sessionId, "new");
  assert.equal(session.project, "C--proj");
  assert.equal(session.matchedBy, "cwd");
  assert.equal(session.cwd, "C:\\proj");
  assert.deepEqual(
    session.messages.map((m) => [m.role, m.text]),
    [
      ["assistant", "second"],
      ["user", "third"],
    ]
  );
});

test("readClaudeSession returns null when there are no projects", async () => {
  assert.equal(
    await readClaudeSession({
      projectsDir: path.join(os.tmpdir(), "ow-no-such-claude-dir"),
      maxMessages: 5,
      now: NOW,
    }),
    null
  );
  assert.equal(
    await readClaudeSession({ projectsDir: os.tmpdir(), maxMessages: 0, now: NOW }),
    null,
    "a zero budget reads nothing"
  );
});
