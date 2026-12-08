// Fork-only: whether an enhanced cleanup request carries the target window's
// screenshot, and which provider failures retry it text-only.
const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../src/helpers/dictationRouting.js");

const base = {
  hasScreenshot: true,
  enhance: true,
  screenshotSourceEnabled: true,
  policyAllowed: true,
  isCloudCleanup: false,
  mode: "providers",
  provider: "custom",
  providerImageWired: true,
  modelSupportsVision: false,
};

test("a custom endpoint gets the image without a registry vision entry", async () => {
  const { resolveCleanupImageAllowed } = await load();
  assert.equal(resolveCleanupImageAllowed(base), true);
});

test("registry providers need a vision model", async () => {
  const { resolveCleanupImageAllowed } = await load();
  assert.equal(resolveCleanupImageAllowed({ ...base, provider: "openai" }), false);
  assert.equal(
    resolveCleanupImageAllowed({ ...base, provider: "openai", modelSupportsVision: true }),
    true
  );
});

test("any missing condition drops the image", async () => {
  const { resolveCleanupImageAllowed } = await load();
  for (const change of [
    { hasScreenshot: false },
    { enhance: false },
    { screenshotSourceEnabled: false },
    { policyAllowed: false },
    { isCloudCleanup: true },
    { providerImageWired: false },
    { provider: undefined, providerImageWired: false },
  ]) {
    assert.equal(resolveCleanupImageAllowed({ ...base, ...change }), false, JSON.stringify(change));
  }
});

test("only a rejected request retries text-only, never a timeout", async () => {
  const { isImageRejectionError } = await load();
  assert.equal(isImageRejectionError({ status: 400 }), true);
  assert.equal(isImageRejectionError({ status: 413 }), true);
  assert.equal(isImageRejectionError({ status: 415 }), true);
  assert.equal(isImageRejectionError({ technicalDetails: { status: 400 } }), true);
  assert.equal(isImageRejectionError({ code: "PROVIDER_BAD_REQUEST" }), true);
  assert.equal(isImageRejectionError({ code: "PROVIDER_PAYLOAD_TOO_LARGE" }), true);
  assert.equal(isImageRejectionError({ code: "PROVIDER_UNAVAILABLE" }), false);
  assert.equal(isImageRejectionError({ code: "LLM_REQUEST_TIMEOUT" }), false);
  assert.equal(isImageRejectionError({ code: "PROVIDER_TIMEOUT", status: 400 }), false);
  assert.equal(isImageRejectionError({ code: "PROVIDER_AUTH_FAILED", status: 401 }), false);
  assert.equal(isImageRejectionError({ status: 429 }), false);
  assert.equal(isImageRejectionError(null), false);
});

test("a stale provider in self-hosted or local mode never gets the image", async () => {
  const { resolveCleanupImageAllowed } = await load();
  for (const mode of ["self-hosted", "local", undefined]) {
    assert.equal(resolveCleanupImageAllowed({ ...base, mode }), false, String(mode));
    assert.equal(
      resolveCleanupImageAllowed({ ...base, mode, provider: "openai", modelSupportsVision: true }),
      false,
      String(mode)
    );
  }
});

test("an outage or a context-length 400 is not an image rejection", async () => {
  const { isImageRejectionError } = await load();
  assert.equal(isImageRejectionError({ status: 503 }), false);
  assert.equal(isImageRejectionError({ code: "PROVIDER_UNAVAILABLE", status: 500 }), false);
  for (const text of [
    "This model's maximum context length is 128000 tokens",
    "max_tokens is too large",
    "prompt is too long: 210000 tokens > 200000 maximum",
  ]) {
    assert.equal(isImageRejectionError({ status: 400, message: text }), false, text);
    assert.equal(
      isImageRejectionError({
        code: "PROVIDER_BAD_REQUEST",
        technicalDetails: { status: 400, underlyingError: text },
      }),
      false,
      text
    );
  }
  assert.equal(
    isImageRejectionError({
      code: "PROVIDER_BAD_REQUEST",
      technicalDetails: { status: 400, underlyingError: "image exceeds 5 MB maximum: 6 MB" },
    }),
    true,
    "an image signal wins over a size word"
  );
});
