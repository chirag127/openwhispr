import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  isValidProfileExe,
  normalizeCleanupAppProfiles,
  type CleanupAppEnhanceMode,
  type CleanupAppProfile,
} from "../../config/cleanupAppProfiles";
import { useSettingsStore } from "../../stores/settingsStore";
import { Plus, Trash2 } from "../icons";
import { Button } from "../ui/button";
import { Input, INPUT_CLASS } from "../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsPanel, SettingsPanelRow } from "../ui/SettingsSection";
import { useToast } from "../ui/useToast";
import { cn } from "../lib/utils";

const ENHANCE_OPTIONS: ReadonlyArray<{ value: CleanupAppEnhanceMode; key: string }> = [
  { value: "inherit", key: "enhanceInherit" },
  { value: "on", key: "enhanceOn" },
  { value: "off", key: "enhanceOff" },
];

const copy = "settingsPage.cleanupAppProfiles";

function newProfileId(): string {
  return `profile-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function ProfileEditor({
  profile,
  onChange,
  onRemove,
}: {
  profile: CleanupAppProfile;
  onChange: (next: CleanupAppProfile) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const ids = {
    label: useId(),
    exe: useId(),
    exeHelp: useId(),
    title: useId(),
    enhance: useId(),
    instructions: useId(),
    instructionsHelp: useId(),
  };
  const exeInvalid = !isValidProfileExe(profile.match.exe);
  const setMatch = (match: Partial<CleanupAppProfile["match"]>) =>
    onChange({ ...profile, match: { ...profile.match, ...match } });

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <label htmlFor={ids.label} className="text-xs font-medium text-foreground">
            {t(`${copy}.label`)}
          </label>
          <Input
            id={ids.label}
            className="h-8 text-xs"
            value={profile.label}
            onChange={(event) => onChange({ ...profile, label: event.target.value })}
          />
        </div>
        <div className="space-y-1.5">
          <label htmlFor={ids.exe} className="text-xs font-medium text-foreground">
            {t(`${copy}.exe`)}
          </label>
          <Input
            id={ids.exe}
            dir="ltr"
            className="h-8 text-xs"
            aria-invalid={exeInvalid || undefined}
            aria-describedby={ids.exeHelp}
            value={profile.match.exe}
            onChange={(event) => setMatch({ exe: event.target.value })}
          />
          <p
            id={ids.exeHelp}
            className={cn(
              "text-xs leading-relaxed",
              exeInvalid ? "text-destructive" : "text-muted-foreground/80"
            )}
          >
            {exeInvalid ? t(`${copy}.invalidExe`) : t(`${copy}.exePlaceholderHelp`)}
          </p>
        </div>
        <div className="space-y-1.5">
          <label htmlFor={ids.title} className="text-xs font-medium text-foreground">
            {t(`${copy}.titleIncludes`)}
          </label>
          <Input
            id={ids.title}
            className="h-8 text-xs"
            value={profile.match.titleIncludes ?? ""}
            onChange={(event) => setMatch({ titleIncludes: event.target.value })}
          />
        </div>
        <div className="space-y-1.5">
          <label htmlFor={ids.enhance} className="text-xs font-medium text-foreground">
            {t(`${copy}.enhance`)}
          </label>
          <Select
            value={profile.enhance}
            onValueChange={(value) =>
              onChange({ ...profile, enhance: value as CleanupAppEnhanceMode })
            }
          >
            <SelectTrigger id={ids.enhance} className="h-8 w-full text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ENHANCE_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value} className="text-xs">
                  {t(`${copy}.${option.key}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="space-y-1.5">
        <label htmlFor={ids.instructions} className="text-xs font-medium text-foreground">
          {t(`${copy}.instructions`)}
        </label>
        <textarea
          id={ids.instructions}
          aria-describedby={ids.instructionsHelp}
          className={cn(INPUT_CLASS, "h-auto min-h-20 resize-y text-xs")}
          maxLength={4000}
          value={profile.instructions}
          onChange={(event) => onChange({ ...profile, instructions: event.target.value })}
        />
        <p id={ids.instructionsHelp} className="text-xs text-muted-foreground/80 leading-relaxed">
          {t(`${copy}.instructionsHelp`)}
        </p>
      </div>
      <div className="flex justify-end">
        <Button variant="outline" size="sm" onClick={onRemove}>
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          {t(`${copy}.remove`)}
        </Button>
      </div>
    </div>
  );
}

/** Fork-only: per-app "Also enhance" overrides and instructions. */
export default function CleanupAppProfilesSettings() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const saved = useSettingsStore((state) => state.cleanupAppProfiles);
  const [draft, setDraft] = useState<CleanupAppProfile[]>(() => [...saved]);
  useEffect(() => setDraft([...saved]), [saved]);

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const invalid = draft.some((profile) => !isValidProfileExe(profile.match.exe));

  const save = () => {
    useSettingsStore.getState().setCleanupAppProfiles(normalizeCleanupAppProfiles(draft));
    toast({ title: t(`${copy}.saved`) });
  };

  const add = () =>
    setDraft((list) => [
      ...list,
      { id: newProfileId(), label: "", match: { exe: "" }, enhance: "inherit", instructions: "" },
    ]);

  return (
    <div>
      <div className="mb-3">
        <h3 className="text-xs font-semibold text-foreground tracking-tight">
          {t(`${copy}.title`)}
        </h3>
        <p className="text-xs text-muted-foreground/80 mt-0.5 leading-relaxed">
          {t(`${copy}.description`)}
        </p>
      </div>
      <SettingsPanel className="mb-3">
        {draft.length === 0 ? (
          <SettingsPanelRow>
            <p className="text-xs text-muted-foreground">{t(`${copy}.empty`)}</p>
          </SettingsPanelRow>
        ) : (
          draft.map((profile, index) => (
            <SettingsPanelRow key={profile.id}>
              <ProfileEditor
                profile={profile}
                onChange={(next) =>
                  setDraft((list) => list.map((entry, i) => (i === index ? next : entry)))
                }
                onRemove={() => setDraft((list) => list.filter((_, i) => i !== index))}
              />
            </SettingsPanelRow>
          ))
        )}
      </SettingsPanel>
      <div className="flex items-center justify-between gap-2">
        <Button variant="outline" size="sm" onClick={add}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          {t(`${copy}.add`)}
        </Button>
        <Button size="sm" onClick={save} disabled={!dirty || invalid}>
          {t(`${copy}.save`)}
        </Button>
      </div>
    </div>
  );
}
