// Fork-only: the Unified dictation prompt, one editable block per section.
// "Rules" inherits the effective Clean up prompt until edited; the output
// format is locked because the engine parses the reply as JSON. Section text
// never passes through t(), so {{...}} in a prompt is not interpolated.
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { getDefaultPromptText } from "../../../config/prompts/index";
import {
  ONE_PASS_AUDIO_RULES,
  ONE_PASS_ENHANCE_RULES,
  ONE_PASS_OUTPUT_FORMAT,
  ONE_PASS_SCREENSHOT_RULE,
} from "../../../config/prompts/onePass";
import { useSettingsStore } from "../../../stores/settingsStore";
import type { OnePassPromptSectionId } from "../../../types/electron";
import { Textarea } from "../../ui/textarea";

const copy = "settingsPage.unifiedDictation.prompt";
const SECTIONS: readonly OnePassPromptSectionId[] = ["rules", "enhance", "audio", "screenshot"];

function SectionBlock({
  id,
  text,
  edited,
  note,
  onSave,
  onReset,
}: {
  id: OnePassPromptSectionId;
  text: string;
  edited: boolean;
  note?: string;
  onSave: (text: string) => void;
  onReset: () => void;
}) {
  const { t } = useTranslation();
  const fieldId = useId();
  const [draft, setDraft] = useState(text);
  useEffect(() => setDraft(text), [text]);
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={fieldId} className="flex-1 text-xs font-medium text-foreground">
          {t(`${copy}.sections.${id}`)}
        </label>
        {edited && (
          <button
            type="button"
            onClick={onReset}
            className="text-xs font-medium text-primary underline underline-offset-2"
          >
            {t(`${copy}.resetSection`)}
          </button>
        )}
      </div>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
      <Textarea
        id={fieldId}
        dir="auto"
        rows={id === "rules" ? 8 : 4}
        className="text-xs font-mono"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft !== text) onSave(draft);
        }}
      />
    </div>
  );
}

export default function SectionedPromptEditor() {
  const { t } = useTranslation();
  const s = useSettingsStore(
    useShallow((state) => ({
      overrides: state.onePassPromptSections,
      customCleanup: state.customPrompts?.cleanup ?? "",
      uiLanguage: state.uiLanguage,
      enhance: state.cleanupEnhanceEnabled,
    }))
  );
  const store = useSettingsStore.getState;
  const defaults: Record<OnePassPromptSectionId, string> = {
    rules: s.customCleanup || getDefaultPromptText("cleanup", s.uiLanguage),
    enhance: ONE_PASS_ENHANCE_RULES,
    audio: ONE_PASS_AUDIO_RULES,
    screenshot: ONE_PASS_SCREENSHOT_RULE,
  };

  return (
    <div className="space-y-4">
      {SECTIONS.map((id) => {
        const override = s.overrides[id];
        const edited = typeof override === "string";
        const note =
          id === "rules" && !edited
            ? t(`${copy}.inherited`)
            : id === "enhance" && !s.enhance
              ? t(`${copy}.enhanceOff`)
              : undefined;
        return (
          <SectionBlock
            key={id}
            id={id}
            text={edited ? override : defaults[id]}
            edited={edited}
            note={note}
            onSave={(text) => store().setOnePassPromptSection(id, text)}
            onReset={() => store().resetOnePassPromptSection(id)}
          />
        );
      })}
      <div className="space-y-1.5">
        <p className="text-xs font-medium text-foreground">{t(`${copy}.sections.outputFormat`)}</p>
        <p className="text-xs text-muted-foreground">{t(`${copy}.locked`)}</p>
        <pre className="whitespace-pre-wrap rounded-lg border border-border/70 bg-muted/40 p-3 font-mono text-xs text-foreground">
          {ONE_PASS_OUTPUT_FORMAT}
        </pre>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">{t(`${copy}.generated`)}</p>
    </div>
  );
}
