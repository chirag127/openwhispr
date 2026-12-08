// Fork-only "Also enhance" through the OpenAI-compatible provider: the
// context block, the screenshot part, the output budget and the deadline.
const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../src/services/ai/inferenceProviders/openai.ts");

const providerContext = {
  getApiKey: async () => "test-key",
  getSystemPrompt: () => "Clean the transcript",
  getCustomDictionary: () => [],
  getPreferredLanguage: () => "en",
  getUiLanguage: () => "en",
  callChatCompletionsApi: async () => {
    throw new Error("Unexpected chat completions delegation");
  },
  calculateMaxTokens: () => 4096,
};

const SCREENSHOT = { mediaType: "image/jpeg", data: "QUJD" };

function installFetch(t, handler) {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = handler;
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function call(base, config) {
  const { openaiProvider } = await load();
  return openaiProvider.call({
    text: "raw transcript",
    model: "anthropic--claude-5.5-opus",
    agentName: null,
    config: { provider: "custom", baseUrl: base, customApiKey: "test-key", ...config },
    ctx: providerContext,
  });
}

test("responses requests carry the context block, the image and the enhance budget", async (t) => {
  const bodies = [];
  installFetch(t, async (input, init = {}) => {
    if ((init.method || "GET") === "GET") return json({}, 404);
    bodies.push(JSON.parse(init.body));
    return json({
      output: [{ type: "message", content: [{ type: "output_text", text: "Done." }] }],
    });
  });

  const text = await call("https://enhance-responses.example/v1", {
    enhance: true,
    enhanceContext: { app: { name: "Code.exe" }, screenshot: "attached" },
    screenContext: SCREENSHOT,
    maxTokens: 16384,
    requestTimeoutSeconds: 120,
  });

  assert.equal(text, "Done.");
  const [body] = bodies;
  assert.equal(body.max_output_tokens, 16384);
  const [, user] = body.input;
  const [textPart, imagePart] = user.content;
  assert.equal(textPart.type, "input_text");
  assert.ok(textPart.text.indexOf("<context>") < textPart.text.indexOf("<transcript>"));
  assert.match(textPart.text, /Code\.exe/);
  assert.deepEqual(imagePart, { type: "input_image", image_url: "data:image/jpeg;base64,QUJD" });
});

test("chat requests carry the image as an image_url data URL", async (t) => {
  const bodies = [];
  installFetch(t, async (input, init = {}) => {
    const url = String(input);
    if ((init.method || "GET") === "GET") return json({}, 404);
    if (url.endsWith("/responses")) return json({ error: { message: "no" } }, 404);
    bodies.push(JSON.parse(init.body));
    return json({ choices: [{ message: { content: "Done." }, finish_reason: "stop" }] });
  });

  await call("https://enhance-chat.example/v1", {
    enhance: true,
    enhanceContext: { selectedText: "sel" },
    screenContext: SCREENSHOT,
    maxTokens: 16384,
  });

  const [body] = bodies;
  const [, user] = body.messages;
  assert.equal(user.content[0].type, "text");
  assert.match(user.content[0].text, /<selected_text>/);
  assert.deepEqual(user.content[1], {
    type: "image_url",
    image_url: { url: "data:image/jpeg;base64,QUJD" },
  });
});

test("the enhance deadline replaces the 30-second cleanup deadline", async (t) => {
  installFetch(t, async (input, init = {}) => {
    if ((init.method || "GET") === "GET") return json({}, 404);
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () =>
        reject(Object.assign(new Error("aborted"), { name: "AbortError" }))
      );
    });
  });

  const started = Date.now();
  await assert.rejects(
    call("https://enhance-deadline.example/v1", {
      enhance: true,
      inferenceScope: "dictationCleanup",
      requestTimeoutSeconds: 0.2,
    }),
    { code: "PROVIDER_TIMEOUT" }
  );
  assert.ok(Date.now() - started < 10_000, "the override, not the 30 s default, ended the wait");
});

test("without enhance the user message is the upstream wrap", async (t) => {
  const bodies = [];
  installFetch(t, async (input, init = {}) => {
    if ((init.method || "GET") === "GET") return json({}, 404);
    bodies.push(JSON.parse(init.body));
    return json({ output: [{ type: "message", content: [{ type: "output_text", text: "Ok." }] }] });
  });

  await call("https://enhance-off.example/v1", { enhanceContext: { selectedText: "sel" } });

  assert.equal(
    bodies[0].input[1].content,
    "<transcript>\nraw transcript\n</transcript>\n\nOutput only the cleaned transcript."
  );
});
