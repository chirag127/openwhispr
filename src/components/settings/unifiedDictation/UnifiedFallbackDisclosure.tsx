// Fork-only: wraps an upstream settings subtree so Unified dictation can fold
// it away as "fallback" without remounting it. The children always sit at the
// same tree position, so toggling the switch keeps their download and IPC
// listeners. Switched off, the only DOM difference is one plain wrapper div.
import { useId, useState, type ReactNode } from "react";
import { ChevronDown } from "../../icons";
import { TabPanel } from "../../ui/TabPanel";

interface Props {
  /** Unified dictation is on: show the toggle and collapse the subtree. */
  active: boolean;
  title: string;
  summary?: string;
  /** Controlled open state; uncontrolled when omitted. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Shown above the children only while active (for example the fallback switch). */
  header?: ReactNode;
  children: ReactNode;
  /** Shown below the children only while active. */
  footer?: ReactNode;
}

export function UnifiedFallbackDisclosure({
  active,
  title,
  summary,
  open: controlledOpen,
  onOpenChange,
  header,
  children,
  footer,
}: Props) {
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setLocalOpen(next);
    onOpenChange?.(next);
  };
  const panelId = useId();
  return (
    <div
      className={active ? "rounded-lg border border-border/70 dark:border-border-subtle/70" : ""}
    >
      {active ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen(!open)}
          className="flex w-full items-center gap-2 px-4 py-3 text-start text-xs"
        >
          <span className="flex-1">
            <span className="block font-medium text-foreground">{title}</span>
            {summary && <span className="mt-0.5 block text-muted-foreground">{summary}</span>}
          </span>
          <ChevronDown aria-hidden className={open ? "size-4 rotate-180" : "size-4"} />
        </button>
      ) : null}
      <div id={panelId} className={active ? "px-4 pb-4" : ""}>
        <TabPanel active={!active || open}>
          {active ? header : null}
          {children}
          {active ? footer : null}
        </TabPanel>
      </div>
    </div>
  );
}

/** One line above a tab whose settings Unified dictation now uses as its fallback. */
export function UnifiedFallbackNotice({
  text,
  actionLabel,
  onAction,
}: {
  text: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div
      role="note"
      className="flex flex-wrap items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 px-4 py-3"
    >
      <p className="min-w-0 flex-1 text-xs leading-relaxed text-foreground">{text}</p>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="text-xs font-medium text-primary underline underline-offset-2"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}
