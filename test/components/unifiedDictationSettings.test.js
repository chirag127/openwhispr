// Fork-only "Unified dictation" page (Settings > AI Models > Unified dictation):
// switched off it is only its switch row; switched on it shows the status,
// model (with the test-audio slot), inputs, prompt and fallback groups. The
// Speech to Text > Dictation tab keeps one stable tree around upstream's subtree.
const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { renderToStaticMarkup } = require("react-dom/server");
const { mountSettingsPanel } = require("../lib/settingsPanelHarness");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");
const { installInteractiveDom, findElement } = require("../lib/interactiveDom");

const copy = "settingsPage.unifiedDictation";
const marker = React.createElement("div", { "data-upstream": "stt" }, "upstream");
const FOLD = "/components/settings/unifiedDictation/UnifiedFallbackDisclosure.tsx";
const mount = (t, { secrets = {}, electronAPI = {}, props = {} } = {}) =>
  mountSettingsPanel(t, {
    module: "/components/settings/UnifiedDictationSettings.tsx",
    props: { onOpenSpeechToText() {}, onOpenCleanup() {}, ...props },
    secrets,
    electronAPI,
    policy: { status: "unmanaged", policy: null },
  });

async function parts(panel) {
  const load = (file) => panel.vite.ssrLoadModule(`/components/settings/unifiedDictation/${file}`);
  return {
    Picker: (await load("OnePassModelPicker.tsx")).default,
    TestAudio: (await load("OnePassTestAudio.tsx")).default,
    Inputs: (await load("OnePassInputsPanel.tsx")).default,
    Editor: (await load("SectionedPromptEditor.tsx")).default,
    Status: (await load("OnePassStatus.tsx")).default,
    Disclosure: (await load("UnifiedFallbackDisclosure.tsx")).UnifiedFallbackDisclosure,
  };
}
const ofType = (panel, type) => panel.find((node) => node.type === type);
const switchRow = (panel) =>
  panel.find((node) => node.props?.ariaLabel === `${copy}.switch.label`)[0];

test("switched off: only the switch row; switching on shows every group", async (t) => {
  const protection = [];
  const panel = await mount(t, {
    secrets: { onePassDictation: false },
    electronAPI: { setScreenContextEnabled: async (value) => protection.push(value) },
  });
  const groups = await parts(panel);
  assert.equal(switchRow(panel).props.checked, false);
  for (const type of Object.values(groups)) assert.equal(ofType(panel, type).length, 0);

  await React.act(async () => switchRow(panel).props.onChange(true));
  assert.equal(panel.state().onePassDictation, true);
  assert.deepEqual(protection, [true], "screenshot on by default: the overlay stays out of it");
  for (const type of Object.values(groups)) assert.equal(ofType(panel, type).length, 1);
  assert.equal(ofType(panel, groups.Disclosure)[0].props.active, true);
  // Every switch on the page names itself.
  for (const node of panel.find(
    (n) => typeof n.props?.onChange === "function" && "checked" in n.props
  ))
    assert.ok(node.props.ariaLabel, "switch without a label");
});

test("Fix leads to Speech to Text for STT reasons and to Clean up for the rest", async (t) => {
  const opened = [];
  const panel = await mount(t, {
    props: {
      onOpenSpeechToText: () => opened.push("stt"),
      onOpenCleanup: () => opened.push("cleanup"),
    },
  });
  const { Status } = await parts(panel);
  assert.equal(panel.state().onePassDictation, true, "default on in this fork");
  await React.act(async () => ofType(panel, Status)[0].props.onFix({ kind: "speechToText" }));
  await React.act(async () => ofType(panel, Status)[0].props.onFix({ kind: "cleanup" }));
  assert.deepEqual(opened, ["stt", "cleanup"]);
  const enhance = panel.find((n) => n.props?.ariaLabel === `${copy}.prompt.alsoEnhance.label`)[0];
  await React.act(async () => enhance.props.onChange(false));
  assert.equal(panel.state().cleanupEnhanceEnabled, false);

  const presets = await panel.vite.ssrLoadModule(
    "/components/settings/unifiedDictation/onePassPresets.ts"
  );
  for (const { id, model, effort } of presets.ONE_PASS_PRESETS)
    assert.equal(presets.presetFor(model, effort), id);
  assert.equal(presets.presetFor("my-model", "low"), "custom");
  assert.equal(presets.endpointHost("http://127.0.0.1:8787/v1"), "127.0.0.1:8787");
  for (const reason of ["openwhisprStt", "streamingStt", "managedTranscription", "localStt"])
    assert.deepEqual(presets.fixTargetFor(reason), { kind: "speechToText" });
  assert.deepEqual(presets.fixTargetFor("cleanupNotCustom"), { kind: "cleanup" });
  assert.equal(presets.fixTargetFor("policyLoading"), null);
  assert.equal(presets.statusReasonKey("weird"), "other");

  const { UnifiedFallbackDisclosure: Fold, UnifiedFallbackTab: Tab } =
    await panel.vite.ssrLoadModule(FOLD);
  const html = (active) =>
    renderToStaticMarkup(React.createElement(Fold, { active, title: "T" }, marker));
  assert.doesNotMatch(html(false), /<button|hidden/, "off: no toggle, nothing hidden");
  assert.match(html(false), /^<div id="[^"]+"><div data-upstream/, "off: one plain wrapper div");
  assert.match(html(true), /aria-expanded="false"/);
  assert.match(html(true), /hidden=""[^>]*><div data-upstream/, "on: subtree mounted, hidden");
  const tab = (active) =>
    renderToStaticMarkup(
      React.createElement(
        Tab,
        { active, noticeText: "NOTICE", openLabel: "OPEN", title: "T" },
        marker
      )
    );
  assert.doesNotMatch(tab(false), /role="note"|NOTICE/);
  assert.match(tab(true), /role="note"[\s\S]*NOTICE/);
});

test("Last request: collapsed inspector of the newest record, and Keep a local copy", async (t) => {
  let latest = null;
  const panel = await mountSettingsPanel(t, {
    module: "/components/settings/unifiedDictation/OnePassLastRequest.tsx",
    props: {},
    secrets: { onePassKeepSendRecords: true },
    electronAPI: { getLatestSendRecordId: async () => latest },
    policy: { status: "unmanaged", policy: null },
  });
  const keep = () => panel.find((n) => n.props?.ariaLabel === `${copy}.lastRequest.keepLocal`)[0];
  assert.equal(keep().props.checked, true);
  await React.act(async () => keep().props.onChange(false));
  assert.equal(panel.state().onePassKeepSendRecords, false);

  const toggle = () => panel.find((n) => n.type === "button" && "aria-expanded" in n.props)[0];
  assert.equal(toggle().props["aria-expanded"], false, "collapsed by default");
  const { default: Inspector } = await panel.vite.ssrLoadModule(
    "/components/history/SendRecordInspector.tsx"
  );
  await React.act(async () => toggle().props.onClick());
  await React.act(async () => new Promise((resolve) => setImmediate(resolve)));
  assert.ok(
    panel.find((n) => n.props?.children === `${copy}.lastRequest.empty`).length === 1,
    "no record yet"
  );
  assert.equal(panel.find((n) => n.type === Inspector).length, 0);

  latest = 42;
  await React.act(async () => toggle().props.onClick());
  await React.act(async () => toggle().props.onClick());
  await React.act(async () => new Promise((resolve) => setImmediate(resolve)));
  const inspector = panel.find((n) => n.type === Inspector)[0];
  assert.ok(inspector, "the newest record's inspector");
  assert.equal(inspector.props.transcriptionId, 42);
});

test("the fallback's cleanup editor names every switch", async (t) => {
  for (const [name, settings] of [
    ["custom", { cleanupMode: "providers", cleanupProvider: "custom", cleanupModel: "m" }],
    ["local", { cleanupMode: "local", cleanupProvider: "qwen", cleanupModel: "qwen3-4b" }],
  ]) {
    await t.test(name, async (st) => {
      const panel = await mountSettingsPanel(st, {
        module: "/components/settings/InferenceConfigEditor.tsx",
        props: { scope: "dictationCleanup" },
        secrets: { ...settings, useCleanupModel: true },
        policy: { status: "unmanaged", policy: null },
      });
      const switches = panel.find(
        (n) => typeof n.props?.onChange === "function" && "checked" in n.props
      );
      assert.ok(switches.length >= 1, `${name}: a switch is shown`);
      for (const node of switches) assert.ok(node.props.ariaLabel, `${name}: unlabeled switch`);
    });
  }
});

test("SettingsPage wires the Unified page, its Fix to Speech to Text and the notices", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const page = fs.readFileSync(
    path.join(__dirname, "../../src/components/SettingsPage.tsx"),
    "utf8"
  );
  const llms = fs.readFileSync(
    path.join(__dirname, "../../src/components/settings/LlmsSection.tsx"),
    "utf8"
  );
  assert.match(
    page,
    /case "dictationModel":\s*return \(\s*<UnifiedDictationSettings\s+onOpenSpeechToText=\{openSttFallback\}\s+onOpenCleanup=\{openDictationCleanup\}/
  );
  assert.match(
    page,
    /const openSttFallback = useCallback\(\(\) => \{\s*setSttFallbackOpen\(true\);\s*onNavigateToSection\?\.\("speechToText", "dictation"\);/
  );
  assert.match(
    page,
    /<UnifiedFallbackTab[\s\S]{0,400}noticeText=\{t\("settingsPage\.unifiedDictation\.managedNotice\.stt"\)\}[\s\S]{0,400}open=\{sttFallbackOpen\}/
  );
  assert.match(page, /onNavigateToSection\?\.\("dictationModel"\)/);
  assert.match(page, /<LlmsKeepAlive[^>]*onOpenUnified=\{openUnifiedDictation\}/);
  assert.match(llms, /managedNotice\.cleanup"\)\}[\s\S]{0,200}onAction=\{onOpenUnified\}/);
});

test("the Dictation tab keeps upstream's subtree mounted; folded, its checks wait", async (t) => {
  let root = null;
  t.after(() => root && React.act(async () => root.unmount()));
  installBrowserGlobals(t, { window: {} });
  const vite = await createRendererServer(t, { cachePrefix: "openwhispr-unified-fold-test-" });
  const { UnifiedFallbackTab } = await vite.ssrLoadModule(FOLD);
  const { usePanelVisible } = await vite.ssrLoadModule("/components/ui/usePanelVisible.ts");
  const container = installInteractiveDom(t);
  root = createRoot(container);
  const log = { mounts: 0, unmounts: 0, visible: null };
  function Probe() {
    log.visible = usePanelVisible();
    React.useEffect(() => {
      log.mounts += 1;
      return () => {
        log.unmounts += 1;
      };
    }, []);
    return React.createElement("div", null, "probe");
  }
  let openedUnified = 0;
  const props = {
    noticeText: "NOTICE",
    openLabel: "OPEN",
    onOpenUnified: () => {
      openedUnified += 1;
    },
    title: "T",
  };
  const render = (active, open = false) =>
    React.act(async () =>
      root.render(
        React.createElement(
          UnifiedFallbackTab,
          { ...props, active, open },
          React.createElement(Probe)
        )
      )
    );
  const note = () =>
    findElement(container, (el) => el.tagName === "DIV" && el.getAttribute("role") === "note");
  const openBtn = () =>
    findElement(container, (el) => el.tagName === "BUTTON" && el.textContent === "OPEN");
  const toggle = () =>
    findElement(
      container,
      (el) => el.tagName === "BUTTON" && el.getAttribute("aria-controls") !== null
    );

  await render(false);
  assert.equal(log.visible, true);
  assert.equal(note(), null);
  assert.equal(toggle(), null);
  await render(true);
  assert.ok(note(), "on: the notice shows");
  await React.act(async () =>
    openBtn().dispatchEvent({ type: "click", bubbles: true, button: 0, preventDefault() {} })
  );
  assert.equal(openedUnified, 1, "notice action navigates to Unified dictation");
  assert.equal(toggle().getAttribute("aria-expanded"), "false");
  assert.equal(log.visible, false, "folded: usePanelVisible() is false inside");
  await render(true, true);
  assert.equal(log.visible, true);
  await render(false);
  assert.equal(log.visible, true);
  assert.deepEqual([log.mounts, log.unmounts], [1, 0], "never remounted");
});
