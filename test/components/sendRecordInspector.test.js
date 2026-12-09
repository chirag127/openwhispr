// Fork-only "What was sent": the History row offers it only when a local send
// record exists, and the inline inspector shows its loading, error and record.
const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");
const { installInteractiveDom, findElement } = require("../lib/interactiveDom");

const RECORD = {
  version: 1,
  clientTranscriptionId: "client-1",
  transcriptionId: 1,
  createdAt: 1,
  model: "dictation",
  effort: "low",
  systemPrompt: "RULES TEXT\n\nOUTPUT TEXT",
  userText: "CONTEXT BLOCK\n\nThe attached audio is the dictation.",
  sections: [
    { name: "cleanup", chars: 10 },
    { name: "output", chars: 11 },
    { name: "context", chars: 13 },
  ],
  audioBytes: 2048,
  audioMime: "audio/webm",
  hasScreenshot: true,
  screenshotThumb: "data:image/jpeg;base64,VEhVTUI=",
  tokens: { promptTokens: 900, completionTokens: 40, totalTokens: 940 },
  timings: { captureMs: 12, requestMs: 1500, totalMs: 1530 },
  outcome: "ok",
  errorCode: null,
  hasStoredAudio: false,
};

const row = (overrides = {}) => ({
  id: 1,
  timestamp: "2026-12-08T09:00:00.000Z",
  created_at: "2026-12-08T09:00:00.000Z",
  has_audio: 0,
  audio_duration_ms: 5000,
  provider: null,
  model: null,
  route_kind: null,
  client_transcription_id: "client-1",
  cloud_id: null,
  sync_status: "pending",
  deleted_at: null,
  status: "completed",
  text: "Hello there.",
  raw_text: null,
  error_message: null,
  error_code: null,
  ...overrides,
});

async function setup(t, api) {
  // Registered before the globals' teardown so the root unmounts while
  // window still exists (after hooks run in the order they were added).
  let mounted = null;
  t.after(() => mounted && React.act(async () => mounted.unmount()));
  installBrowserGlobals(t, { window: { electronAPI: api } });
  const vite = await createRendererServer(t, {
    cachePrefix: "openwhispr-send-record-inspector-test-",
    noExternal: ["react-i18next"],
    mockModules: {
      "react-i18next": `
        // Interpolation values ride along, so a test can see what a string names.
        const t = (key, options) => (options ? key + " " + JSON.stringify(options) : key);
        export function useTranslation() { return { t, i18n: { language: "en" } }; }
        export const initReactI18next = { type: "3rdParty", init() {} };
      `,
      "/dropdown-menu": `
        import { createElement } from "react";
        export const DropdownMenu = ({ children }) => children;
        export const DropdownMenuTrigger = ({ children }) => children;
        export const DropdownMenuContent = ({ children }) => createElement("div", null, children);
        export const DropdownMenuItem = ({ children, onSelect, className }) =>
          createElement("button", { className, onClick: onSelect, "data-menu-item": "" }, children);
      `,
    },
  });
  const { default: TranscriptionItem } = await vite.ssrLoadModule(
    "/components/ui/TranscriptionItem.tsx"
  );
  const container = installInteractiveDom(t);
  const root = createRoot(container);
  mounted = root;
  return { TranscriptionItem, container, root };
}

const flush = () => React.act(async () => new Promise((resolve) => setImmediate(resolve)));
const click = (element) =>
  React.act(async () =>
    element.dispatchEvent({ type: "click", bubbles: true, button: 0, preventDefault() {} })
  );
const byText = (container, text) =>
  findElement(container, (el) => el.tagName === "BUTTON" && el.textContent.includes(text));

async function renderRow(t, api, item = row(), props = {}) {
  const ctx = await setup(t, api);
  await React.act(async () =>
    ctx.root.render(
      React.createElement(ctx.TranscriptionItem, {
        item,
        onCopy() {},
        onDelete() {},
        ...props,
      })
    )
  );
  await flush();
  return ctx;
}

const MENU = "controlPanel.history.whatWasSent.menu";

test("the menu item shows only when the row has a send record", async (t) => {
  const asked = [];
  const without = await renderRow(t, {
    getSendRecord: async (id, options) => (asked.push([id, options]), false),
  });
  assert.deepEqual(asked, [[1, { exists: true }]]);
  assert.equal(byText(without.container, MENU), null);
});

test("failed rows never ask for a record", async (t) => {
  const asked = [];
  const ctx = await renderRow(
    t,
    { getSendRecord: async (...args) => (asked.push(args), true) },
    row({ status: "failed", error_code: "OFFLINE", error_message: "x" })
  );
  assert.deepEqual(asked, []);
  assert.equal(byText(ctx.container, MENU), null);
});

test("a row with a record opens the inspector inline with every part", async (t) => {
  const opened = [];
  const ctx = await renderRow(
    t,
    { getSendRecord: async (_id, options) => (options?.exists ? true : RECORD) },
    row(),
    { onOpenSettings: (section) => opened.push(section) }
  );
  await click(byText(ctx.container, MENU));
  await flush();
  const text = ctx.container.textContent;
  for (const part of [
    "dictation",
    "reasoning.effort.options.low",
    "RULES TEXT",
    "The attached audio is the dictation.",
    "whatWasSent.messageText",
    '"prompt":"900"',
    '"completion":"40"',
    '"total":"940"',
    '"request":"1,500 ms"',
    '"capture":"12 ms"',
    "OUTPUT TEXT",
    "CONTEXT BLOCK",
    "whatWasSent.sections.cleanup",
    "whatWasSent.sections.output",
    "whatWasSent.sections.context",
    "whatWasSent.audioNotKept",
    "whatWasSent.tokensValue",
    "whatWasSent.timingsValue",
    "whatWasSent.outcomes.ok",
    "2 KB",
  ]) {
    assert.ok(text.includes(part), `inspector shows ${part}`);
  }
  const img = findElement(ctx.container, (el) => el.tagName === "IMG");
  assert.equal(img.getAttribute("src"), RECORD.screenshotThumb);
  assert.equal(img.getAttribute("alt"), "controlPanel.history.whatWasSent.screenshotAlt");

  await click(byText(ctx.container, "whatWasSent.editPrompt"));
  assert.deepEqual(opened, ["dictationModel"]);
});

test("a load error offers Retry, which loads the record", async (t) => {
  let fail = true;
  const ctx = await renderRow(t, {
    getSendRecord: async (_id, options) => {
      if (options?.exists) return true;
      if (fail) throw new Error("ipc");
      return RECORD;
    },
  });
  await click(byText(ctx.container, MENU));
  await flush();
  assert.ok(ctx.container.textContent.includes("whatWasSent.loadError"));
  const alert = findElement(ctx.container, (el) => el.getAttribute?.("role") === "alert");
  assert.ok(
    findElement(alert, (el) => el.getAttribute?.("data-icon") === "alert-triangle"),
    "the error pairs an icon with its text"
  );
  fail = false;
  await click(byText(ctx.container, "common.retry"));
  await flush();
  assert.ok(ctx.container.textContent.includes("RULES TEXT"));
});

test("deleting the record hides the inspector and the menu item", async (t) => {
  const deleted = [];
  const ctx = await renderRow(t, {
    getSendRecord: async (_id, options) => (options?.exists ? true : RECORD),
    deleteSendRecord: async (id) => (deleted.push(id), { success: true, deleted: true }),
  });
  await click(byText(ctx.container, MENU));
  await flush();
  await click(byText(ctx.container, "whatWasSent.deleteRecord"));
  await flush();
  assert.deepEqual(deleted, [1]);
  assert.ok(!ctx.container.textContent.includes("RULES TEXT"));
  assert.equal(byText(ctx.container, MENU), null);
});

async function inspectorText(t, record) {
  const ctx = await renderRow(t, {
    getSendRecord: async (_id, options) => (options?.exists ? true : record),
  });
  await click(byText(ctx.container, MENU));
  await flush();
  return ctx.container.textContent;
}

test("an effort the endpoint did not get reads as not sent", async (t) => {
  const text = await inspectorText(t, { ...RECORD, effort: "medium", effortSent: null });
  assert.ok(
    text.includes(
      `whatWasSent.effortNotSent ${JSON.stringify({ effort: "reasoning.effort.options.medium" })}`
    )
  );
});

test("a different effort sent names both levels", async (t) => {
  const text = await inspectorText(t, { ...RECORD, effort: "high", effortSent: "medium" });
  assert.ok(
    text.includes(
      `whatWasSent.effortSent ${JSON.stringify({
        effort: "reasoning.effort.options.high",
        sent: "reasoning.effort.options.medium",
      })}`
    )
  );
  assert.ok(!text.includes("whatWasSent.effortNotSent"));
});

test("Auto names the level the body carried", async (t) => {
  const text = await inspectorText(t, { ...RECORD, effort: "", effortSent: "low" });
  assert.ok(
    text.includes(
      `whatWasSent.effortSent ${JSON.stringify({
        effort: "reasoning.effort.auto",
        sent: "reasoning.effort.options.low",
      })}`
    )
  );
});

test("Auto with nothing sent reads as Auto", async (t) => {
  const text = await inspectorText(t, { ...RECORD, effort: "", effortSent: null });
  assert.ok(text.includes("reasoning.effort.auto"));
  assert.ok(!text.includes("whatWasSent.effortNotSent"));
});

test("the effort sent as chosen, or an older record, shows the effort alone", async (t) => {
  for (const effortSent of ["low", undefined]) {
    await t.test(String(effortSent), async (st) => {
      const text = await inspectorText(st, { ...RECORD, effortSent });
      // Intended fork change: the level is localized, not the raw "low".
      assert.ok(text.includes("reasoning.effort.options.low"));
      assert.ok(!text.includes("whatWasSent.effortSent"));
      assert.ok(!text.includes("whatWasSent.effortNotSent"));
    });
  }
});

test("a pending record shows the loader, a missing one the empty line", async (t) => {
  let ctx = await renderRow(t, {
    getSendRecord: (_id, options) =>
      options?.exists ? Promise.resolve(true) : new Promise(() => {}),
  });
  await click(byText(ctx.container, MENU));
  await flush();
  assert.ok(ctx.container.textContent.includes("whatWasSent.loading"));
  await t.test("empty", async (st) => {
    ctx = await renderRow(st, {
      getSendRecord: async (_id, options) => (options?.exists ? true : null),
    });
    await click(byText(ctx.container, MENU));
    await flush();
    assert.ok(ctx.container.textContent.includes("whatWasSent.empty"));
  });
});

test("screenshot lines: thumbnail not kept, or none sent", async (t) => {
  for (const [hasScreenshot, key] of [
    [true, "whatWasSent.screenshotNotKept"],
    [false, "whatWasSent.noScreenshot"],
  ]) {
    await t.test(key, async (st) => {
      const text = await inspectorText(st, { ...RECORD, screenshotThumb: null, hasScreenshot });
      assert.ok(text.includes(key));
    });
  }
});

test("a kept recording plays in a native player", async (t) => {
  const asked = [];
  const ctx = await renderRow(t, {
    getSendRecord: async (_id, options) =>
      options?.exists ? true : { ...RECORD, hasStoredAudio: true },
    getAudioBuffer: async (id) => (asked.push(id), new ArrayBuffer(8)),
  });
  await click(byText(ctx.container, MENU));
  await flush();
  await flush();
  assert.deepEqual(asked, [1]);
  assert.ok(!ctx.container.textContent.includes("whatWasSent.audioNotKept"));
  const audio = findElement(ctx.container, (el) => el.tagName === "AUDIO");
  assert.ok(audio, "an <audio> element");
  assert.equal(audio.getAttribute("aria-label"), "controlPanel.history.whatWasSent.audio");
  assert.ok(audio.getAttribute("src"));
});

test("a fell-back or failed result shows its icon, label and code", async (t) => {
  for (const outcome of ["failed", "fellBack"]) {
    await t.test(outcome, async (st) => {
      const ctx = await renderRow(st, {
        getSendRecord: async (_id, options) =>
          options?.exists ? true : { ...RECORD, outcome, errorCode: "HTTP_500" },
      });
      await click(byText(ctx.container, MENU));
      await flush();
      assert.ok(ctx.container.textContent.includes(`whatWasSent.outcomes.${outcome} (HTTP_500)`));
      assert.ok(
        findElement(ctx.container, (el) => el.getAttribute?.("data-icon") === "alert-triangle")
      );
    });
  }
});

test("a failed delete says so and keeps the record", async (t) => {
  const ctx = await renderRow(t, {
    getSendRecord: async (_id, options) => (options?.exists ? true : RECORD),
    deleteSendRecord: async () => ({ success: false }),
  });
  await click(byText(ctx.container, MENU));
  await flush();
  await click(byText(ctx.container, "whatWasSent.deleteRecord"));
  await flush();
  assert.ok(ctx.container.textContent.includes("whatWasSent.deleteError"));
  assert.ok(ctx.container.textContent.includes("RULES TEXT"));
});

test("sections rebuild exactly from the recorded lengths", async () => {
  const { splitSendRecordSections } =
    await import("../../src/components/history/sendRecordSections.ts");
  assert.deepEqual(splitSendRecordSections(RECORD), [
    { name: "cleanup", text: "RULES TEXT" },
    { name: "output", text: "OUTPUT TEXT" },
    { name: "context", text: "CONTEXT BLOCK" },
  ]);
});
