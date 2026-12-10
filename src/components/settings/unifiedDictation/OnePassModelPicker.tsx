// Fork-only: the Unified dictation model and effort. Presets write model and
// effort together; "Custom" takes a free model ID and any effort the endpoint offers.
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { getReasoningEffortCapability } from "../../../models/reasoningEffort";
import { useSettingsStore } from "../../../stores/settingsStore";
import { Input } from "../../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select";
import { SettingsPanel, SettingsPanelRow, SettingsRow } from "../../ui/SettingsSection";
import {
  endpointHost,
  ONE_PASS_PRESET_IDS,
  presetFor,
  presetValues,
  type OnePassPresetId,
} from "./onePassPresets";

const AUTO = "__auto__";
const copy = "settingsPage.unifiedDictation.model";
const itemClass = "text-xs py-1.5 ps-2.5 pe-7 rounded-md";
const triggerClass = "h-8 w-56 shrink-0 text-xs rounded-lg px-2.5 [&>svg]:h-3 [&>svg]:w-3";

export default function OnePassModelPicker({ onOpenCleanup }: { onOpenCleanup?: () => void }) {
  const { t } = useTranslation();
  const modelInputId = useId();
  const s = useSettingsStore(
    useShallow((state) => ({
      model: state.onePassModel,
      effort: state.onePassReasoningEffort,
      baseUrl: state.cleanupCloudBaseUrl,
      cleanupMode: state.cleanupMode,
      cleanupProvider: state.cleanupProvider,
    }))
  );
  const store = useSettingsStore.getState;
  const derived = presetFor(s.model, s.effort);
  const [customOpen, setCustomOpen] = useState(derived === "custom");
  const preset: OnePassPresetId = customOpen ? "custom" : derived;
  const [draft, setDraft] = useState(s.model);
  useEffect(() => setDraft(s.model), [s.model]);
  const isCustomEndpoint = s.cleanupMode === "providers" && s.cleanupProvider === "custom";
  const host = isCustomEndpoint ? endpointHost(s.baseUrl) : "";
  const efforts =
    getReasoningEffortCapability("custom", s.model.trim(), host ? s.baseUrl : null)?.options ?? [];

  const choosePreset = (id: string) => {
    const values = presetValues(id as OnePassPresetId);
    setCustomOpen(values === null);
    if (values) store().setOnePassModelAndEffort(values.model, values.effort);
  };

  return (
    <SettingsPanel>
      <SettingsPanelRow>
        <SettingsRow label={t(`${copy}.preset`)} description={t(`${copy}.presetDescription`)}>
          <Select value={preset} onValueChange={choosePreset}>
            <SelectTrigger className={triggerClass} aria-label={t(`${copy}.preset`)}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ONE_PASS_PRESET_IDS.map((id) => (
                <SelectItem key={id} value={id} className={itemClass}>
                  {t(`${copy}.presets.${id}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingsRow>
      </SettingsPanelRow>
      {preset === "custom" && (
        <SettingsPanelRow>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <label htmlFor={modelInputId} className="text-xs font-medium text-primary">
                {t(`${copy}.modelId`)}
              </label>
              <Input
                id={modelInputId}
                dir="ltr"
                className="h-8 max-w-xs font-mono text-xs"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onBlur={() => {
                  const next = draft.trim();
                  if (next !== s.model) store().setOnePassModel(next);
                }}
              />
              {!s.model.trim() && (
                <p className="text-xs text-amber-solid">{t(`${copy}.modelRequired`)}</p>
              )}
            </div>
            <SettingsRow label={t(`${copy}.effort`)} description={t(`${copy}.effortHint`)}>
              <Select
                value={efforts.includes(s.effort) ? s.effort : AUTO}
                onValueChange={(value) =>
                  store().setOnePassReasoningEffort(value === AUTO ? "" : value)
                }
              >
                <SelectTrigger className={triggerClass} aria-label={t(`${copy}.effort`)}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={AUTO} className={itemClass}>
                    {t("reasoning.effort.auto")}
                  </SelectItem>
                  {efforts.map((effort) => (
                    <SelectItem key={effort} value={effort} className={itemClass}>
                      {t(`reasoning.effort.options.${effort}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingsRow>
          </div>
        </SettingsPanelRow>
      )}
      <SettingsPanelRow>
        <SettingsRow
          label={t(`${copy}.endpointLabel`)}
          description={host ? t(`${copy}.endpoint`, { host }) : t(`${copy}.noEndpoint`)}
        >
          {onOpenCleanup && (
            <button
              type="button"
              onClick={onOpenCleanup}
              className="text-xs font-medium text-brand-solid underline underline-offset-2"
            >
              {t(`${copy}.editEndpoint`)}
            </button>
          )}
        </SettingsRow>
      </SettingsPanelRow>
    </SettingsPanel>
  );
}
