const assert = require("node:assert/strict");
const test = require("node:test");
const { renderToStaticMarkup } = require("react-dom/server");
const React = require("react");
const { mountSettingsPanel } = require("../lib/settingsPanelHarness");

async function cards(t, provider, models) {
  const panel = await mountSettingsPanel(t, {
    module: "/components/TranscriptionModelPicker.tsx",
    props: {
      transcriptionContext: "dictation",
      selectedCloudProvider: "openai",
      selectedCloudModel: "whisper-1",
      selectedLocalProvider: provider,
      selectedLocalModel: "",
      onCloudProviderSelect() {},
      onCloudModelSelect() {},
      onLocalModelSelect() {},
      onModeChange() {},
      useLocalWhisper: true,
      mode: "local",
    },
    electronAPI: {
      onWhisperDownloadProgress: () => () => {},
      onParakeetDownloadProgress: () => () => {},
      checkParakeetInstallation: async () => ({ supported: true }),
      listWhisperModels: async () => ({ success: true, models }),
      listParakeetModels: async () => ({ success: true, models }),
    },
    policy: { status: "unmanaged" },
  });
  await panel.wait(0);
  return panel.find((element) => element.props?.modelId);
}

test("downloaded models expose a native selection button without nesting Delete", async (t) => {
  const [card] = await cards(t, "whisper", [{ model: "base", downloaded: true }]);
  const markup = renderToStaticMarkup(card);
  assert.match(markup, /<button[^>]*aria-label="transcription.modelFacts.select"/);
  assert.match(markup, /aria-pressed="false"/);
  const blocked = renderToStaticMarkup(React.cloneElement(card, { policyBlocked: true }));
  assert.match(blocked, /<button[^>]*disabled=""[^>]*aria-label="transcription.modelFacts.select"/);
  assert.match(blocked, /aria-label="common.delete"/);
});

test("unknown installed model never borrows native streaming from its name", async (t) => {
  const [card] = await cards(t, "whisper", [{ model: "unknown-streaming-model", downloaded: true }]);
  const markup = renderToStaticMarkup(card);
  assert.ok(markup.includes("transcription.modelFacts.runtimeUnknown"));
  assert.ok(!markup.includes("transcription.modelFacts.streaming"));
});

for (const [model, expected] of [
  ["parakeet-unified-en-0.6b", "transcription.modelFacts.batch"],
  ["nemotron-speech-streaming-en-0.6b", "transcription.modelFacts.streaming"],
]) {
  test(`${model} describes its actual runtime and unmeasured wait`, async (t) => {
    const elements = await cards(t, "nvidia", [{ model, downloaded: true }]);
    const card = elements.find((element) => element.props.modelId === model);
    assert.ok(card);
    const markup = renderToStaticMarkup(card);
    assert.ok(markup.includes(expected), "runtime facts must distinguish native streaming from buffered preview");
    assert.ok(markup.includes("transcription.modelFacts.waitUnknown"));
  });
}

for (const [provider, model] of [
  ["whisper", "base"],
  ["nvidia", "parakeet-unified-en-0.6b"],
]) {
  test(`${provider} model card displays its catalog description`, async (t) => {
    const elements = await cards(t, provider, [{ model, downloaded: true }]);
    const card = elements.find((element) => element.props.modelId === model);
    assert.ok(card, "the real picker must offer the installed model");
    assert.ok(card.props.description.length > 0);
    const markup = renderToStaticMarkup(card);
    assert.ok(markup.includes(card.props.description), "catalog description is visible, not just passed as a prop");
  });
}
