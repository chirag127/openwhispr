// Fork-only: splits a one-pass send record back into its prompt sections. The
// engine joins the kept sections with a blank line in order and records each
// one's length, so the offsets rebuild each section's exact text. "context" is
// the context block at the start of the message text, not part of the prompt.
import type { SendRecord } from "../../types/electron";

export interface SendRecordSection {
  name: string;
  text: string;
}

const SEPARATOR = "\n\n";

export function splitSendRecordSections(
  record: Pick<SendRecord, "systemPrompt" | "userText" | "sections">
): SendRecordSection[] {
  const out: SendRecordSection[] = [];
  const prompt = record.systemPrompt ?? "";
  let offset = 0;
  for (const { name, chars } of record.sections ?? []) {
    if (name === "context") {
      out.push({ name, text: (record.userText ?? "").slice(0, chars) });
      continue;
    }
    out.push({ name, text: prompt.slice(offset, offset + chars) });
    offset += chars + SEPARATOR.length;
  }
  return out;
}
