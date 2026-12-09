// Fork-only: "Test with audio" for Unified dictation. One request with a 1 s
// silent WAV as input_audio shows whether the model and endpoint take audio
// (TestConnectionButton tests text only). States carry an icon and text, never
// color alone; a result that lands after unmount is dropped.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { onePassEffortFor, onePassModelFor } from "../../../helpers/onePassDictation.js";
import { onePassTestAudioRequest, testAudioErrorText } from "../../../helpers/onePassTestAudio.js";
import ReasoningService from "../../../services/ReasoningService";
import { useSettingsStore } from "../../../stores/settingsStore";
import { AlertTriangle, CheckCircle2, Loader2 } from "../../icons";
import { Button } from "../../ui/button";
import { statusReasonKey } from "./onePassPresets";
import { useOnePassReason } from "./useOnePassReason";

const copy = "settingsPage.unifiedDictation";

type TestState =
  | { phase: "idle" }
  | { phase: "testing" }
  | { phase: "ok" }
  | { phase: "error"; text: string; isKey: boolean };

export default function OnePassTestAudio() {
  const { t } = useTranslation();
  // The same reason the status line shows; the test's own WAV is the recording.
  const reason = useOnePassReason();
  const [state, setState] = useState<TestState>({ phase: "idle" });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // A result answers for one model, effort and endpoint; any change needs a new test.
  const testKey = useSettingsStore(
    (s) =>
      `${onePassModelFor(s)}|${onePassEffortFor(s)}|${s.cleanupCloudBaseUrl ?? ""}|${reason ?? ""}`
  );
  useEffect(() => {
    setState((current) => (current.phase === "testing" ? current : { phase: "idle" }));
  }, [testKey]);

  const testing = state.phase === "testing";

  const run = async () => {
    if (reason || testing) return;
    setState({ phase: "testing" });
    const { text, model, config } = onePassTestAudioRequest(useSettingsStore.getState());
    try {
      await ReasoningService.processText(text, model, null, config);
      if (mounted.current) setState({ phase: "ok" });
    } catch (error) {
      if (mounted.current) setState({ phase: "error", ...testAudioErrorText(error) });
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!!reason || testing}
          onClick={run}
        >
          {testing && <Loader2 aria-hidden className="size-3.5 animate-spin" />}
          {t(testing ? `${copy}.model.testAudioRunning` : `${copy}.model.testAudio`)}
        </Button>
        <div role="status" aria-live="polite" className="min-w-0 flex-1 text-xs">
          {state.phase === "ok" && (
            <p className="flex items-start gap-2 leading-relaxed text-foreground">
              <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
              <span>{t(`${copy}.model.testAudioOk`)}</span>
            </p>
          )}
          {state.phase === "error" && (
            <p className="flex items-start gap-2 leading-relaxed text-foreground">
              <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
              <span className="min-w-0 break-words">
                {t(`${copy}.model.testAudioFailed`, {
                  error: state.isKey ? t(state.text) : state.text,
                })}
              </span>
            </p>
          )}
        </div>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {reason
          ? t(`${copy}.status.inactive.${statusReasonKey(reason)}`)
          : t(`${copy}.model.testAudioDescription`)}
      </p>
    </div>
  );
}
