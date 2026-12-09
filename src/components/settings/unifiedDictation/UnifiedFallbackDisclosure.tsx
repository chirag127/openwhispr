// Fork-only: wraps an upstream settings subtree so Unified dictation can fold
// it away as "fallback" without remounting it. The children keep the same tree
// position in both states, so toggling the switch keeps their download and IPC
// listeners. Switched off, the only DOM difference is one plain wrapper div.
import { useId, useState, type ReactNode } from "react";
import { ChevronDown, Info } from "../../icons";
import { PanelVisibleProvider, usePanelVisible } from "../../ui/usePanelVisible";

interface DisclosureProps {
  /** Unified dictation is on: show the toggle and collapse the subtree. */
  active: boolean;
  title: string;
  summary?: string;
  /** Controlled open state; uncontrolled when omitted. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

export function UnifiedFallbackDisclosure({
  active,
  title,
  summary,
  open: controlledOpen,
  onOpenChange,
  children,
}: DisclosureProps) {
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setLocalOpen(next);
    onOpenChange?.(next);
  };
  const panelId = useId();
  const expanded = !active || open;
  // Nested-aware like TabPanel: checks inside a folded subtree wait.
  const shown = usePanelVisible() && expanded;
  return (
    <>
      {active ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen(!open)}
          className="flex w-full items-center gap-2 rounded-lg border border-border/70 px-4 py-3 text-start text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 dark:border-border-subtle/70"
        >
          <span className="flex-1">
            <span className="block font-medium text-foreground">{title}</span>
            {summary && <span className="mt-0.5 block text-muted-foreground">{summary}</span>}
          </span>
          <ChevronDown aria-hidden className={open ? "size-4 rotate-180" : "size-4"} />
        </button>
      ) : null}
      <div id={panelId} hidden={!expanded} className={active ? "mt-4" : undefined}>
        <PanelVisibleProvider value={shown}>{children}</PanelVisibleProvider>
      </div>
    </>
  );
}

/** One line above a tab whose settings Unified dictation now uses as its fallback. */
export function UnifiedFallbackNotice({
  text,
  actionLabel,
  onAction,
  className = "",
}: {
  text: string;
  actionLabel?: string;
  onAction?: () => void;
  className?: string;
}) {
  return (
    <div
      role="note"
      className={`flex flex-wrap items-start gap-3 rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 ${className}`}
    >
      <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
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

/**
 * An upstream tab while Unified dictation may be on: the notice, then the
 * subtree in the fold. One stable tree, so the subtree never remounts.
 */
export function UnifiedFallbackTab({
  active,
  noticeText,
  openLabel,
  onOpenUnified,
  title,
  summary,
  open,
  onOpenChange,
  children,
}: DisclosureProps & { noticeText: string; openLabel: string; onOpenUnified?: () => void }) {
  return (
    <>
      {active ? (
        <UnifiedFallbackNotice
          className="mb-4"
          text={noticeText}
          actionLabel={openLabel}
          onAction={onOpenUnified}
        />
      ) : null}
      <UnifiedFallbackDisclosure
        active={active}
        title={title}
        summary={summary}
        open={open}
        onOpenChange={onOpenChange}
      >
        {children}
      </UnifiedFallbackDisclosure>
    </>
  );
}
