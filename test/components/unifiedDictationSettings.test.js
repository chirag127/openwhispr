// Fork-only "Unified dictation" page: switched off it adds only its switch row
// around the unchanged speech-to-text subtree; switched on it shows the model,
// inputs and prompt groups and folds the subtree away as the fallback.
const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { mountSettingsPanel } = require("../lib/settingsPanelHarness");

const copy = "settingsPage.unifiedDictation";
const marker = React.createElement("div", { "data-upstream": "stt" }, "upstream");
const mount = (t, { secrets = {}, electronAPI = {}, props = {} } = {}) =>
  mountSettingsPanel(t, {
    module: "/components/settings/UnifiedDictationSettings.tsx",
    props: { children: marker, onOpenCleanup() {}, ...props },
    secrets,
    electronAPI,
    policy: { status: "unmanaged", policy: null },
  });

async function parts(panel) {
  const load = (file) => panel.vite.ssrLoadModule(`/components/settings/unifiedDictation/${file}`);
  return {
    Picker: (await load("OnePassModelPicker.tsx")).default,
    Inputs: (await load("OnePassInputsPanel.tsx")).default,
    Editor: (await load("SectionedPromptEditor.tsx")).default,
    Status: (await load("OnePassStatus.tsx")).default,
    Disclosure: (await load("UnifiedFallbackDisclosure.tsx")).UnifiedFallbackDisclosure,
  };
}
const ofType = (panel, type) => panel.find((node) => node.type === type);
const switchRow = (panel) =>
  panel.find((node) => node.props?.ariaLabel === `${copy}.switch.label`)[0];

test("switched off: only the switch row, the upstream subtree in an inactive wrapper", async (t) => {
  const protection = [];
  const panel = await mount(t, {
    secrets: { onePassDictation: false },
    electronAPI: { setScreenContextEnabled: async (value) => protection.push(value) },
  });
  const { Picker, Inputs, Editor, Status, Disclosure } = await parts(panel);
  assert.equal(switchRow(panel).props.checked, false);
  for (const type of [Picker, Inputs, Editor, Status]) assert.equal(ofType(panel, type).length, 0);
  const [disclosure] = ofType(panel, Disclosure);
  assert.equal(disclosure.props.active, false);
  assert.equal(disclosure.props.children, marker, "the subtree keeps its place");
  // Every switch on the page names itself.
  for (const node of panel.find(
    (n) => typeof n.props?.onChange === "function" && "checked" in n.props
  ))
    assert.ok(node.props.ariaLabel, "switch without a label");

  await React.act(async () => switchRow(panel).props.onChange(true));
  assert.equal(panel.state().onePassDictation, true);
  assert.deepEqual(protection, [true], "screenshot on by default: the overlay stays out of it");
  assert.equal(ofType(panel, Picker).length, 1);
  assert.equal(ofType(panel, Disclosure)[0].props.children, marker, "same child, no remount");
});

test("switched on: all groups, collapsed fallback, and Fix opens it", async (t) => {
  const opened = [];
  const panel = await mount(t, { props: { onOpenCleanup: () => opened.push("cleanup") } });
  const { Picker, Inputs, Editor, Status, Disclosure } = await parts(panel);
  assert.equal(panel.state().onePassDictation, true, "default on in this fork");
  for (const type of [Picker, Inputs, Editor, Status]) assert.equal(ofType(panel, type).length, 1);
  assert.equal(ofType(panel, Disclosure)[0].props.active, true);
  assert.equal(ofType(panel, Disclosure)[0].props.open, false);
  await React.act(async () => ofType(panel, Status)[0].props.onFix({ kind: "openFallback" }));
  assert.equal(ofType(panel, Disclosure)[0].props.open, true);
  await React.act(async () => ofType(panel, Status)[0].props.onFix({ kind: "cleanup" }));
  assert.deepEqual(opened, ["cleanup"]);
  const enhance = panel.find((n) => n.props?.ariaLabel === `${copy}.prompt.alsoEnhance.label`)[0];
  await React.act(async () => enhance.props.onChange(false));
  assert.equal(panel.state().cleanupEnhanceEnabled, false);

  const { UnifiedFallbackDisclosure: Fold } = await panel.vite.ssrLoadModule(
    "/components/settings/unifiedDictation/UnifiedFallbackDisclosure.tsx"
  );
  const html = (active) =>
    renderToStaticMarkup(React.createElement(Fold, { active, title: "T" }, marker));
  assert.doesNotMatch(html(false), /<button|hidden/, "off: no toggle, nothing hidden");
  assert.match(html(true), /aria-expanded="false"/);
  assert.match(html(true), /<div hidden=""><div data-upstream/, "on: subtree mounted, hidden");

  const presets = await panel.vite.ssrLoadModule(
    "/components/settings/unifiedDictation/onePassPresets.ts"
  );
  for (const { id, model, effort } of presets.ONE_PASS_PRESETS)
    assert.equal(presets.presetFor(model, effort), id);
  assert.equal(presets.presetFor("dictation", "low"), "default");
  assert.equal(presets.presetFor("my-model", "low"), "custom");
  assert.equal(presets.endpointHost("http://127.0.0.1:8787/v1"), "127.0.0.1:8787");
  assert.deepEqual(presets.fixTargetFor("openwhisprStt"), { kind: "openFallback" });
  assert.deepEqual(presets.fixTargetFor("cleanupNotCustom"), { kind: "cleanup" });
  assert.equal(presets.statusReasonKey("weird"), "other");
});
