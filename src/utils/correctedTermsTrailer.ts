// Fork-only auto-learn (chirag127 fork). An enhanced cleanup ends with
// <corrected_terms>[...]</corrected_terms>, listing the terms it fixed from
// context. The trailer is always cut before validation and paste.

const TRAILER_OPEN = /<corrected_terms\b/gi;
const MAX_LEARNED_TERMS = 10;
const MAX_TERM_CHARS = 64;
const MAX_TERM_WORDS = 6;

function lastTrailerStart(text: string): number {
  let last = -1;
  for (const match of text.matchAll(TRAILER_OPEN)) last = match.index ?? last;
  return last;
}

function parseTerms(body: string): string[] {
  const close = body.search(/<\/corrected_terms\s*>/i);
  const inner = (close >= 0 ? body.slice(0, close) : body).replace(/^[^>]*>/, "").trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(inner);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const terms: string[] = [];
  for (const item of parsed) {
    if (typeof item === "string") terms.push(item);
    else if (
      item &&
      typeof item === "object" &&
      typeof (item as { term?: unknown }).term === "string"
    ) {
      terms.push((item as { term: string }).term);
    }
  }
  return terms;
}

/** Cuts at the last trailer, also dropping a code fence the trailer left open. */
export function extractCorrectedTerms(text: string): { text: string; terms: string[] } {
  if (typeof text !== "string") return { text: "", terms: [] };
  const start = lastTrailerStart(text);
  if (start < 0) return { text, terms: [] };
  const terms = parseTerms(text.slice(start));
  let kept = text.slice(0, start).replace(/\s+$/, "");
  // A model that fenced the trailer leaves an opening fence behind it.
  const fences = kept.match(/^\s*```/gm)?.length ?? 0;
  if (fences % 2 === 1) {
    kept = kept.replace(/\n?[ \t]*```[^\n]*$/, "").replace(/\s+$/, "");
  }
  return { text: kept, terms };
}

const fold = (value: string) => value.normalize("NFKC").toLowerCase();

/**
 * Terms worth adding to the custom dictionary: short single-line names that the
 * output really contains, that the speech recognizer didn't already produce,
 * and that the dictionary lacks.
 */
export function filterLearnableTerms(
  terms: readonly unknown[],
  {
    output,
    rawText,
    dictionary,
  }: { output: string; rawText: string; dictionary: readonly string[] }
): string[] {
  const outputFolded = fold(output ?? "");
  const rawFolded = fold(rawText ?? "");
  const known = new Set((dictionary ?? []).map((word) => fold(word.trim())));
  const seen = new Set<string>();
  const learnable: string[] = [];
  for (const candidate of terms) {
    if (learnable.length >= MAX_LEARNED_TERMS) break;
    if (typeof candidate !== "string") continue;
    const term = candidate.trim();
    if (!term || term.length > MAX_TERM_CHARS || /[\r\n]/.test(term)) continue;
    if (term.split(/\s+/).length > MAX_TERM_WORDS) continue;
    const folded = fold(term);
    if (seen.has(folded) || known.has(folded)) continue;
    if (!output.includes(term) && !outputFolded.includes(folded)) continue;
    if (rawFolded.includes(folded)) continue;
    seen.add(folded);
    learnable.push(term);
  }
  return learnable;
}
