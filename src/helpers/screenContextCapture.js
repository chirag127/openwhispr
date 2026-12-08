const { screen, desktopCapturer, systemPreferences } = require("electron");
const debugLogger = require("./debugLogger");
const { parseWindowHandle } = require("./windowsPasteTarget");

// Matches OpenAI's 2048px high-detail vision bounding box so small Retina UI
// text stays crisp without sending full 5K buffers.
const MAX_EDGE_PX = 2048;
const ULTRAWIDE_ASPECT_THRESHOLD = 2.0;
const ULTRAWIDE_MAX_CAPTURE_WIDTH_PX = 4096;
const ULTRAWIDE_CROP_PADDING_PX = 64;
const QUALITY_LADDER = [82, 70, 55];
// Keeps the base64 payload (~1.37x) inside the API's 2.8M character limit
// with room for the transcript, prompt and dictionary.
const MAX_ENCODED_BYTES = 1_500_000;
const FALLBACK_EDGE_PX = 1024;

// Wayland routes desktopCapturer through the xdg-desktop-portal picker (a
// dialog per capture) and cursor coordinates are unreliable there, so screen
// context is unsupported on Wayland rather than half-broken.
function isWaylandSession() {
  return (
    process.platform === "linux" &&
    ((process.env.XDG_SESSION_TYPE || "").toLowerCase() === "wayland" ||
      !!process.env.WAYLAND_DISPLAY)
  );
}

// macOS applies a Screen Recording grant only at process launch:
// getMediaAccessStatus flips to "granted" the moment the user toggles System
// Settings, but desktopCapturer keeps returning stale/blank frames until the
// app relaunches. Snapshot the first reading to detect mid-session grants.
let launchStatus = null;

function getAccessStatus() {
  if (isWaylandSession()) return "unsupported";
  if (process.platform === "darwin") {
    const status = systemPreferences.getMediaAccessStatus("screen");
    if (launchStatus === null) launchStatus = status;
    return status;
  }
  return "granted";
}

function getAccessResult() {
  const status = getAccessStatus();
  return {
    granted: status === "granted",
    status,
    supported: status !== "unsupported",
    needsRelaunch:
      process.platform === "darwin" && status === "granted" && launchStatus !== "granted",
  };
}

// Encodes from the same source bitmap at each step, so lowering quality never
// compounds artifacts from an earlier pass.
function encodeWithinBudget(image) {
  for (const quality of QUALITY_LADDER) {
    const encoded = image.toJPEG(quality);
    if (encoded.length <= MAX_ENCODED_BYTES) return encoded;
  }

  const resized = image.resize({ width: FALLBACK_EDGE_PX, quality: "good" });
  const smallest = resized.toJPEG(QUALITY_LADDER.at(-1));
  return smallest.length <= MAX_ENCODED_BYTES ? smallest : null;
}

function isUltrawideWindowFramingCandidate(display, targetBounds) {
  if (!targetBounds || !display?.size || !display?.bounds) return false;
  if (
    !Number.isFinite(targetBounds.x) ||
    !Number.isFinite(targetBounds.y) ||
    !(targetBounds.width > 0) ||
    !(targetBounds.height > 0)
  ) {
    return false;
  }
  const aspect = display.size.width / Math.max(1, display.size.height);
  if (aspect < ULTRAWIDE_ASPECT_THRESHOLD) return false;
  return targetBounds.width < display.bounds.width * 0.75;
}

function computeUltrawideCropRect(displayBounds, targetBounds, actualSize) {
  const pad = ULTRAWIDE_CROP_PADDING_PX;
  const left = Math.max(displayBounds.x, targetBounds.x - pad);
  const top = Math.max(displayBounds.y, targetBounds.y - pad);
  const right = Math.min(
    displayBounds.x + displayBounds.width,
    targetBounds.x + targetBounds.width + pad
  );
  const bottom = Math.min(
    displayBounds.y + displayBounds.height,
    targetBounds.y + targetBounds.height + pad
  );
  if (right <= left || bottom <= top) return null;

  const scaleX = actualSize.width / Math.max(1, displayBounds.width);
  const scaleY = actualSize.height / Math.max(1, displayBounds.height);
  const x = Math.max(
    0,
    Math.min(actualSize.width - 1, Math.floor((left - displayBounds.x) * scaleX))
  );
  const y = Math.max(
    0,
    Math.min(actualSize.height - 1, Math.floor((top - displayBounds.y) * scaleY))
  );
  const width = Math.min(actualSize.width - x, Math.max(1, Math.ceil((right - left) * scaleX)));
  const height = Math.min(actualSize.height - y, Math.max(1, Math.ceil((bottom - top) * scaleY)));
  if (width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

// Photographs the display showing the app being dictated into, given that app's
// window rect; without one it falls back to the display under the cursor, which
// on a multi-monitor desk is often not the screen the user is working on.
// On ultrawide monitors (21:9 / 32:9), crops around the active window so text
// is not crushed by full-width downscaling.
async function captureActiveDisplay(targetBounds = null) {
  const accessStatus = getAccessStatus();
  if (accessStatus !== "granted") {
    debugLogger.warn("Screen context capture skipped", { accessStatus }, "screenContext");
    return null;
  }

  try {
    const display = targetBounds
      ? screen.getDisplayMatching(targetBounds)
      : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const frameUltrawide = isUltrawideWindowFramingCandidate(display, targetBounds);
    const scale = frameUltrawide
      ? Math.min(
          1,
          MAX_EDGE_PX / Math.max(1, display.size.height),
          ULTRAWIDE_MAX_CAPTURE_WIDTH_PX / Math.max(1, display.size.width)
        )
      : Math.min(1, MAX_EDGE_PX / Math.max(display.size.width, display.size.height));
    const thumbnailSize = {
      width: Math.max(1, Math.round(display.size.width * scale)),
      height: Math.max(1, Math.round(display.size.height * scale)),
    };

    const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize });
    // display_id can be empty on some Linux setups — fall back to the first screen.
    const source = sources.find((s) => s.display_id === String(display.id)) || sources[0];
    if (!source || source.thumbnail.isEmpty()) {
      debugLogger.warn("Screen context capture found no screen source", {}, "screenContext");
      return null;
    }

    let image = source.thumbnail;
    if (frameUltrawide && typeof image.crop === "function" && typeof image.getSize === "function") {
      const actualSize = image.getSize();
      const cropRect =
        actualSize?.width > 0 && actualSize?.height > 0
          ? computeUltrawideCropRect(display.bounds, targetBounds, actualSize)
          : null;
      if (cropRect) {
        image = image.crop(cropRect);
        if (Math.max(cropRect.width, cropRect.height) > MAX_EDGE_PX) {
          const postScale = MAX_EDGE_PX / Math.max(cropRect.width, cropRect.height);
          image = image.resize({
            width: Math.max(1, Math.round(cropRect.width * postScale)),
            height: Math.max(1, Math.round(cropRect.height * postScale)),
            quality: "good",
          });
        }
      }
    }

    const encoded = encodeWithinBudget(image);
    if (!encoded) {
      debugLogger.warn("Screen context too large to send", {}, "screenContext");
      return null;
    }

    return { mediaType: "image/jpeg", data: encoded.toString("base64") };
  } catch (error) {
    debugLogger.warn("Screen context capture failed", { error: error.message }, "screenContext");
    return null;
  }
}

// A minimized, cloaked or content-protected window comes back as a black
// frame; sampling a grid of pixels is enough to tell.
const BLACK_CHANNEL_MAX = 8;
const BLACK_SAMPLE_GRID = 32;

function isAllBlack(image) {
  if (typeof image.toBitmap !== "function" || typeof image.getSize !== "function") return false;
  const { width, height } = image.getSize();
  if (!(width > 0) || !(height > 0)) return true;
  const bitmap = image.toBitmap();
  if (!bitmap || bitmap.length < width * height * 4) return false;
  for (let row = 0; row < BLACK_SAMPLE_GRID; row += 1) {
    const y = Math.min(height - 1, Math.floor(((row + 0.5) * height) / BLACK_SAMPLE_GRID));
    for (let column = 0; column < BLACK_SAMPLE_GRID; column += 1) {
      const x = Math.min(width - 1, Math.floor(((column + 0.5) * width) / BLACK_SAMPLE_GRID));
      const offset = (y * width + x) * 4;
      if (
        bitmap[offset] > BLACK_CHANNEL_MAX ||
        bitmap[offset + 1] > BLACK_CHANNEL_MAX ||
        bitmap[offset + 2] > BLACK_CHANNEL_MAX
      ) {
        return false;
      }
    }
  }
  return true;
}

// Photographs only the window being dictated into, matched by its handle
// (desktopCapturer ids are "window:<decimal HWND>:0"; the paste helper prints
// hex). No match, an empty frame or a black one gives null: there is no
// full-display fallback, so other windows never leak into the request.
async function captureTargetWindow({ hwnd } = {}) {
  if (hwnd === undefined || hwnd === null || hwnd === "") return null;
  const wanted = parseWindowHandle(hwnd);
  if (wanted === null) return null;
  const accessStatus = getAccessStatus();
  if (accessStatus !== "granted") {
    debugLogger.warn("Window context capture skipped", { accessStatus }, "screenContext");
    return null;
  }

  try {
    const sources = await desktopCapturer.getSources({
      types: ["window"],
      thumbnailSize: { width: MAX_EDGE_PX, height: MAX_EDGE_PX },
    });
    const source = sources.find((candidate) => {
      const [kind, id] = String(candidate?.id || "").split(":");
      if (kind !== "window" || !/^\d+$/.test(id || "")) return false;
      return BigInt(id) === wanted;
    });
    if (!source || !source.thumbnail || source.thumbnail.isEmpty()) {
      debugLogger.warn(
        "Window context capture found no window",
        { matched: !!source, sourceCount: sources.length },
        "screenContext"
      );
      return null;
    }
    if (isAllBlack(source.thumbnail)) {
      debugLogger.warn("Window context capture got a black frame", {}, "screenContext");
      return null;
    }
    const encoded = encodeWithinBudget(source.thumbnail);
    if (!encoded) {
      debugLogger.warn("Window context too large to send", {}, "screenContext");
      return null;
    }
    return { mediaType: "image/jpeg", data: encoded.toString("base64") };
  } catch (error) {
    debugLogger.warn(
      "Window context capture failed",
      { errorName: error?.name || "Error" },
      "screenContext"
    );
    return null;
  }
}

// There is no askForMediaAccess("screen") on macOS; attempting a capture is
// what registers the app in the Screen Recording TCC list and triggers the
// one-time OS prompt.
async function requestAccess() {
  if (process.platform === "darwin" && getAccessStatus() !== "granted") {
    await desktopCapturer
      .getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } })
      .catch(() => {});
  }
  return getAccessStatus();
}

module.exports = {
  MAX_EDGE_PX,
  getAccessStatus,
  getAccessResult,
  captureActiveDisplay,
  captureTargetWindow,
  requestAccess,
};
