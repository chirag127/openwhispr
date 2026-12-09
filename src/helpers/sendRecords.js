// Fork-only: the local "What was sent" store. One JSON file per one-pass
// dictation under userData/send-records, named by the dictation's client
// transcription id. Only a small screenshot thumbnail is kept, never the full
// image or any key, and nothing here is ever logged beyond counts.
const fs = require("fs");
const path = require("path");

const DEFAULT_MAX_RECORDS = 200;
const MAX_SECTIONS = 32;
const MAX_PROMPT_CHARS = 200_000;
const MAX_THUMB_CHARS = 400_000;
const THUMB_LONG_EDGE = 320;
const DAY_MS = 86_400_000;
const SAFE_ID = /^[A-Za-z0-9-]{1,64}$/;
const STALE_TMP = /^\.[A-Za-z0-9-]{1,64}\.tmp$/;
const OUTCOMES = new Set(["ok", "failed", "fellBack", "cancelled", "noSpeech"]);

const isSafeId = (id) => typeof id === "string" && SAFE_ID.test(id);
const isImageDataUrl = (value) =>
  typeof value === "string" && /^data:image\/(jpeg|png|webp);base64,/.test(value);
const text = (value, max) => (typeof value === "string" ? value.slice(0, max) : "");
const shortText = (value, max = 200) =>
  typeof value === "string" && value.length <= max ? value : null;
const count = (value) => (Number.isInteger(value) && value >= 0 ? value : null);
const ms = (value) => (Number.isFinite(value) && value >= 0 ? Math.round(value) : null);

function cleanTokens(tokens) {
  if (!tokens || typeof tokens !== "object") return null;
  const value = {
    promptTokens: count(tokens.promptTokens),
    completionTokens: count(tokens.completionTokens),
    totalTokens: count(tokens.totalTokens),
  };
  return Object.values(value).every((n) => n === null) ? null : value;
}

function cleanSections(sections) {
  if (!Array.isArray(sections)) return [];
  return sections
    .filter((s) => s && typeof s.name === "string" && s.name.length <= 64)
    .slice(0, MAX_SECTIONS)
    .map((s) => ({ name: s.name, chars: count(s.chars) ?? 0 }));
}

// Long edge down to 320 px, JPEG. Returns null when the image can't be read.
function createThumbnailMaker(nativeImage) {
  return (dataUrl) => {
    try {
      const image = nativeImage.createFromDataURL(dataUrl);
      if (!image || image.isEmpty()) return null;
      const { width, height } = image.getSize();
      const scale = THUMB_LONG_EDGE / Math.max(width, height, 1);
      const small =
        scale < 1
          ? image.resize({
              width: Math.max(1, Math.round(width * scale)),
              height: Math.max(1, Math.round(height * scale)),
              quality: "good",
            })
          : image;
      return `data:image/jpeg;base64,${small.toJPEG(70).toString("base64")}`;
    } catch {
      return null;
    }
  };
}

class SendRecordStore {
  constructor({ dir, maxRecords = DEFAULT_MAX_RECORDS, makeThumbnail = null } = {}) {
    this.dir = dir;
    this.maxRecords = maxRecords;
    this.makeThumbnail = makeThumbnail;
  }

  _file(id) {
    return path.join(this.dir, `${id}.json`);
  }

  _files() {
    try {
      return fs
        .readdirSync(this.dir)
        .filter((f) => f.endsWith(".json") && isSafeId(f.slice(0, -5)));
    } catch {
      return [];
    }
  }

  listIds() {
    return this._files().map((f) => f.slice(0, -5));
  }

  save(input) {
    const id = input?.clientTranscriptionId;
    if (!isSafeId(id)) return { success: false };
    const hasScreenshot = isImageDataUrl(input.screenshotDataUrl);
    let thumb = null;
    if (hasScreenshot && typeof this.makeThumbnail === "function") {
      const made = this.makeThumbnail(input.screenshotDataUrl);
      thumb = isImageDataUrl(made) && made.length <= MAX_THUMB_CHARS ? made : null;
    }
    const record = {
      version: 1,
      clientTranscriptionId: id,
      transcriptionId:
        Number.isInteger(input.transcriptionId) && input.transcriptionId > 0
          ? input.transcriptionId
          : null,
      createdAt: Date.now(),
      model: shortText(input.model),
      effort: shortText(input.effort, 32),
      effortSent: shortText(input.effortSent, 32),
      systemPrompt: text(input.systemPrompt, MAX_PROMPT_CHARS),
      userText: text(input.userText, MAX_PROMPT_CHARS),
      sections: cleanSections(input.sections),
      audioBytes: count(input.audioBytes),
      audioMime: shortText(input.audioMime, 64),
      hasScreenshot,
      screenshotThumb: thumb,
      tokens: cleanTokens(input.tokens),
      timings: {
        captureMs: ms(input.timings?.captureMs),
        requestMs: ms(input.timings?.requestMs),
        totalMs: ms(input.timings?.totalMs),
      },
      outcome: OUTCOMES.has(input.outcome) ? input.outcome : null,
      errorCode: shortText(input.errorCode, 64),
    };
    if (!this._write(id, record)) return { success: false };
    this._enforceCap();
    return { success: true };
  }

  // Through a temp file, which never outlives a failed write.
  _write(id, record) {
    const tmp = path.join(this.dir, `.${id}.tmp`);
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(record));
      fs.renameSync(tmp, this._file(id));
      return true;
    } catch {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {}
      return false;
    }
  }

  // Temp files a crash left: they hold a record's content, so they go too.
  _removeStaleTemps() {
    try {
      for (const f of fs.readdirSync(this.dir)) {
        if (STALE_TMP.test(f)) this._unlink(f);
      }
    } catch {}
  }

  _enforceCap() {
    const files = this._files()
      .map((f) => {
        try {
          return { f, at: fs.statSync(path.join(this.dir, f)).mtimeMs };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.at - a.at);
    for (const { f } of files.slice(this.maxRecords)) this._unlink(f);
  }

  _unlink(file) {
    try {
      fs.unlinkSync(path.join(this.dir, file));
      return true;
    } catch {
      return false;
    }
  }

  get(id) {
    if (!isSafeId(id)) return null;
    try {
      const record = JSON.parse(fs.readFileSync(this._file(id), "utf8"));
      return record && record.clientTranscriptionId === id ? record : null;
    } catch {
      return null;
    }
  }

  has(id) {
    return isSafeId(id) && fs.existsSync(this._file(id));
  }

  delete(id) {
    if (!isSafeId(id)) return { success: false };
    if (!fs.existsSync(this._file(id))) return { success: true, deleted: false };
    const deleted = this._unlink(`${id}.json`);
    return { success: deleted, deleted };
  }

  deleteMany(ids) {
    let deleted = 0;
    for (const id of ids) if (this.delete(id).deleted) deleted++;
    return deleted;
  }

  // Follows the effective audio retention: 0 days keeps nothing to purge here
  // (the caller clears the store when history is off).
  purgeOlderThan(days) {
    if (!Number.isFinite(days) || days <= 0) return 0;
    this._removeStaleTemps();
    const cutoff = Date.now() - days * DAY_MS;
    let purged = 0;
    for (const f of this._files()) {
      try {
        if (fs.statSync(path.join(this.dir, f)).mtimeMs < cutoff && this._unlink(f)) purged++;
      } catch {}
    }
    return purged;
  }

  // The history row is saved after the request, so its id arrives later.
  linkTranscription(id, transcriptionId) {
    if (!Number.isInteger(transcriptionId) || transcriptionId <= 0) return false;
    const record = this.get(id);
    if (!record) return false;
    record.transcriptionId = transcriptionId;
    return this._write(id, record);
  }

  // Linked history row ids, newest record first (the Unified page's "Last request").
  linkedNewestFirst() {
    return this._files()
      .map((f) => {
        try {
          const owner = this._transcriptionIdOf(f);
          return owner === null
            ? null
            : { id: Number(owner), at: fs.statSync(path.join(this.dir, f)).mtimeMs };
        } catch {
          return null;
        }
      })
      .filter((entry) => entry && Number.isInteger(entry.id) && entry.id > 0)
      .sort((a, b) => b.at - a.at)
      .map((entry) => entry.id);
  }

  // Records no history row claimed (a failed save, an account change mid-dictation).
  deleteUnlinked() {
    let deleted = 0;
    for (const f of this._files()) {
      if (this._transcriptionIdOf(f) === null && this._unlink(f)) deleted++;
    }
    return deleted;
  }

  _transcriptionIdOf(file) {
    try {
      const value = JSON.parse(fs.readFileSync(path.join(this.dir, file), "utf8"))?.transcriptionId;
      return value === undefined || value === null ? null : String(value);
    } catch {
      return null;
    }
  }

  // One directory read for many rows (Clear history, retention, one delete).
  deleteForTranscriptionIds(transcriptionIds) {
    const ids = new Set([...transcriptionIds].map(String));
    if (ids.size === 0) return 0;
    let deleted = 0;
    for (const f of this._files()) {
      const owner = this._transcriptionIdOf(f);
      if (owner !== null && ids.has(owner) && this._unlink(f)) deleted++;
    }
    return deleted;
  }

  // Another account's rows keep their records, as their recordings stay.
  clear({ exceptTranscriptionIds = [] } = {}) {
    const except = new Set(exceptTranscriptionIds.map(String));
    this._removeStaleTemps();
    let removed = 0;
    for (const f of this._files()) {
      const owner = except.size > 0 ? this._transcriptionIdOf(f) : null;
      if (owner !== null && except.has(owner)) continue;
      if (this._unlink(f)) removed++;
    }
    return removed;
  }
}

module.exports = { SendRecordStore, createThumbnailMaker, isSafeSendRecordId: isSafeId };
