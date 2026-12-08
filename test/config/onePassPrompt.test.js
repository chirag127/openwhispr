const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../src/config/prompts/onePass.ts");

const CLEANUP =
  "Clean up the transcript between <transcript> tags." +
  "\n\nCustom Dictionary (use these exact spellings when they appear in the text): Vite, Defender";

test("the one-pass prompt keeps the cleanup prompt and its dictionary, output format last", async () => {
  const { buildOnePassSystemPrompt, ONE_PASS_OUTPUT_FORMAT } = await load();
  const { systemPrompt, sections } = buildOnePassSystemPrompt({
    cleanupPrompt: CLEANUP,
    enhance: false,
    hasScreenshot: false,
  });
  assert.ok(systemPrompt.startsWith(CLEANUP));
  assert.ok(systemPrompt.includes("Vite, Defender"));
  assert.ok(systemPrompt.endsWith(ONE_PASS_OUTPUT_FORMAT));
  assert.ok(!systemPrompt.includes("ENHANCE:"));
  assert.ok(!systemPrompt.includes("attached image"));
  assert.deepEqual(
    sections.map((s) => s.name),
    ["cleanup", "audio", "output"]
  );
  assert.equal(sections[0].chars, CLEANUP.length);
});

test("Also enhance adds the enhance rules without the corrected-terms trailer", async () => {
  const { buildOnePassSystemPrompt } = await load();
  const { ENHANCE_SYSTEM_SUFFIX } = await import("../../src/config/prompts/enhance.ts");
  const { systemPrompt, sections } = buildOnePassSystemPrompt({
    cleanupPrompt: CLEANUP,
    enhance: true,
    hasScreenshot: true,
    appInstructions: { label: "Outlook", text: "Sign off as Chirag." },
  });
  assert.ok(systemPrompt.includes("ENHANCE: Besides cleaning up"));
  assert.ok(ENHANCE_SYSTEM_SUFFIX.includes("After the text, end with one final line"));
  assert.ok(!systemPrompt.includes("After the text, end with one final line"));
  assert.ok(systemPrompt.includes("Sign off as Chirag."));
  assert.ok(systemPrompt.includes("attached image"));
  assert.deepEqual(
    sections.map((s) => s.name),
    ["cleanup", "enhance", "appInstructions", "audio", "screenshot", "output"]
  );
});

test("section overrides replace their default text; an empty override drops it", async () => {
  const { buildOnePassSystemPrompt, ONE_PASS_AUDIO_RULES, ONE_PASS_OUTPUT_FORMAT } = await load();
  const { systemPrompt, sections } = buildOnePassSystemPrompt({
    cleanupPrompt: CLEANUP,
    enhance: true,
    hasScreenshot: true,
    overrides: { enhance: "MY ENHANCE", audio: "MY AUDIO", screenshot: "" },
  });
  assert.ok(systemPrompt.includes("MY ENHANCE"));
  assert.ok(!systemPrompt.includes("ENHANCE: Besides cleaning up"));
  assert.ok(systemPrompt.includes("MY AUDIO"));
  assert.ok(!systemPrompt.includes(ONE_PASS_AUDIO_RULES));
  assert.ok(!systemPrompt.includes("attached image"));
  assert.ok(systemPrompt.endsWith(ONE_PASS_OUTPUT_FORMAT), "output format stays locked");
  assert.deepEqual(
    sections.map((s) => s.name),
    ["cleanup", "enhance", "audio", "output"]
  );
  const noEnhance = buildOnePassSystemPrompt({
    cleanupPrompt: CLEANUP,
    enhance: false,
    overrides: { enhance: "MY ENHANCE", output: "HACK" },
  });
  assert.ok(!noEnhance.systemPrompt.includes("MY ENHANCE"), "enhance text only with enhance on");
  assert.ok(!noEnhance.systemPrompt.includes("HACK"), "the output format takes no override");
});

test("the user text carries the context block, then the audio pointer", async () => {
  const { buildOnePassUserText } = await load();
  assert.equal(
    buildOnePassUserText(""),
    "The attached audio is the dictation. Reply with the JSON object only."
  );
  const text = buildOnePassUserText("<context>\nwindow\n</context>");
  assert.ok(text.startsWith("<context>\nwindow\n</context>\n\nThe attached audio"));
});
