// Recent dictations and older raw/cleaned pairs from OpenWhispr's own
// history, read from the transcriptions table of the active account.
const { parseDbTimestamp } = require("../dbTimestamp");

const DEFAULT_ITEM_CHARS = 4000;
const MAX_ROWS = 1000;

function capText(text, maxChars) {
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

function isUsable(row) {
  return (
    row &&
    (row.status === undefined || row.status === null || row.status === "completed") &&
    typeof row.text === "string" &&
    row.text.trim().length > 0
  );
}

/**
 * Recent dictations are the newest rows inside the time window; history is
 * older raw/cleaned pairs, without any dictation already sent as recent.
 * Both are returned oldest first.
 */
function readTranscriptionContext(
  databaseManager,
  {
    recentCount = 10,
    recentMinutes = 60,
    historyCount = 20,
    now = Date.now(),
    itemChars = DEFAULT_ITEM_CHARS,
  } = {}
) {
  const empty = { recentDictations: [], history: [] };
  if (!(recentCount > 0) && !(historyCount > 0)) return empty;

  const limit = Math.min(MAX_ROWS, (Math.max(0, recentCount) + Math.max(0, historyCount)) * 3 + 10);
  const rows = (databaseManager.getTranscriptions(limit) || []).filter(isUsable);

  const windowStart = now - recentMinutes * 60_000;
  const recentRows = [];
  if (recentCount > 0) {
    for (const row of rows) {
      if (recentRows.length >= recentCount) break;
      const at = parseDbTimestamp(row.timestamp)?.getTime();
      if (at === undefined || at < windowStart) break;
      recentRows.push(row);
    }
  }
  const recentIds = new Set(recentRows.map((row) => row.id));

  const historyRows = [];
  if (historyCount > 0) {
    for (const row of rows) {
      if (historyRows.length >= historyCount) break;
      if (recentIds.has(row.id)) continue;
      if (typeof row.raw_text !== "string" || !row.raw_text.trim()) continue;
      historyRows.push(row);
    }
  }

  return {
    recentDictations: recentRows.reverse().map((row) => ({
      id: row.id,
      text: capText(row.text.trim(), itemChars),
      timestamp: row.timestamp ?? null,
    })),
    history: historyRows.reverse().map((row) => ({
      id: row.id,
      raw: capText(row.raw_text.trim(), itemChars),
      cleaned: capText(row.text.trim(), itemChars),
      timestamp: row.timestamp ?? null,
    })),
  };
}

module.exports = { readTranscriptionContext };
