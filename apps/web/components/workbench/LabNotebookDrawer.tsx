"use client";

import { useState } from "react";
import { BookOpen, Check, Clock, Crosshair, Loader2, X } from "lucide-react";
import { useProjectStore } from "@/lib/stores/useProjectStore";
import { useWorkbenchStore } from "@/lib/stores/useWorkbenchStore";
import { notify } from "@/components/Notification";

function formatTimestampBadge(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return new Date().toISOString();
  const abs = Math.abs(ms);
  const secs = Math.floor(abs / 1000);
  const rem = Math.floor(abs % 1000);
  const mins = Math.floor(secs / 60);
  const s = secs % 60;
  return `T+${String(mins).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(rem).padStart(3, "0")}`;
}

/**
 * Engineering Lab Notebook Drawer.
 *
 * Specialized forensic field-log console bound directly to
 * `useProjectStore.activeProject.notebook_md`. Supports inserting live
 * timeline cursor stamps and currently focused entity references, switching
 * between Markdown Edit and Rendered Readout, and committing in-place via Save.
 */
export function LabNotebookDrawer() {
  const open = useWorkbenchStore((s) => s.notebookDrawerOpen);
  const setOpen = useWorkbenchStore((s) => s.setNotebookDrawerOpen);
  const statusBarVisible = useWorkbenchStore((s) => s.statusBarVisible);
  const activeTimestampMs = useWorkbenchStore((s) => s.activeTimestampMs);
  const selectedEntity = useWorkbenchStore((s) => s.selectedEntity);

  const activeProject = useProjectStore((s) => s.activeProject);
  const isDirty = useProjectStore((s) => s.isDirty);
  const saveState = useProjectStore((s) => s.saveState);
  const updateField = useProjectStore((s) => s.updateField);
  const saveProject = useProjectStore((s) => s.saveProject);

  const [mode, setMode] = useState<"edit" | "preview">("edit");

  if (!open) return null;

  const incidentId = activeProject?.incident_id || null;
  const content = activeProject?.notebook_md ?? "";
  const wordCount = content.trim() ? content.trim().split(/\s+/).length : 0;
  const lineCount = content ? content.split("\n").length : 0;

  const appendSnippet = (snippet: string) => {
    if (!incidentId) return;
    const prefix = content && !content.endsWith("\n") ? "\n" : "";
    updateField("notebook_md", `${content}${prefix}${snippet}\n`);
    setMode("edit");
  };

  const handleSave = async () => {
    if (!incidentId) return;
    const saved = await saveProject();
    if (saved) {
      notify(`Lab Notebook saved (r${saved.revision})`, "success", 2500);
    } else {
      const err = useProjectStore.getState().saveError;
      if (err) notify(err, "error");
    }
  };

  return (
    <aside
      aria-label="Engineering lab notebook"
      data-testid="lab-notebook-drawer"
      style={{
        top: "var(--topbar-height, 54px)",
        bottom: statusBarVisible ? "var(--workbench-statusbar-height, 26px)" : "0px",
      }}
      className="fixed right-0 z-[35] w-full max-w-[420px] bg-[var(--surface-rail,var(--color-canvas-inset))] shadow-[var(--shadow-lg)] flex flex-col font-sans"
    >
      {/* Header */}
      <header className="h-11 px-3.5 bg-[var(--surface-well)] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <BookOpen className="h-4 w-4 text-[var(--color-accent-fg)] shrink-0" />
          <span className="font-mono text-[13px] font-semibold uppercase tracking-[0.06em] text-[var(--color-fg-default)] truncate">
            LAB NOTEBOOK
          </span>
          {incidentId && (
            <span className="font-mono text-[12px] text-[var(--color-fg-subtle)]">
              {incidentId}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={!incidentId || !isDirty || saveState === "saving"}
            className="h-7 px-2.5 rounded-[var(--radius-sm,4px)] bg-[var(--color-accent)] hover:bg-[var(--color-accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed text-[var(--color-fg-on-emphasis)] font-mono text-[12.5px] flex items-center gap-1"
          >
            {saveState === "saving" ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Check className="h-3 w-3" />
            )}
            <span>{isDirty ? "Save" : "Synced"}</span>
          </button>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="Close lab notebook"
            className="p-1 rounded-[3px] text-[var(--color-fg-muted)] hover:text-[var(--color-fg-default)] hover:bg-[var(--surface-tile)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {/* Instrument Insertion & Mode Strip */}
      <div className="px-3.5 py-2.5 bg-[var(--surface-card)] shadow-[var(--elevation-tile)] flex items-center justify-between gap-2 flex-wrap shrink-0">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() =>
              appendSnippet(`- [${formatTimestampBadge(activeTimestampMs)}] Observation: `)
            }
            disabled={!incidentId}
            title="Insert current timeline cursor or UTC timestamp"
            className="h-7 px-2.5 rounded-[var(--radius-sm,4px)] bg-[var(--surface-tile)] hover:bg-[var(--surface-tile-hover)] disabled:opacity-40 font-mono text-[12.5px] text-[var(--color-fg-muted)] hover:text-[var(--color-fg-default)] flex items-center gap-1 transition-colors"
          >
            <Clock className="h-3.5 w-3.5" />
            <span>+ Stamp</span>
          </button>

          <button
            type="button"
            onClick={() =>
              appendSnippet(
                selectedEntity
                  ? `- Ref \`${selectedEntity.type}:${selectedEntity.id}\`${
                      selectedEntity.label ? ` (${selectedEntity.label})` : ""
                    }: `
                  : `- Ref \`${incidentId || "project"}\`: `
              )
            }
            disabled={!incidentId}
            title="Insert currently selected entity reference"
            className="h-7 px-2.5 rounded-[var(--radius-sm,4px)] bg-[var(--surface-tile)] hover:bg-[var(--surface-tile-hover)] disabled:opacity-40 font-mono text-[12.5px] text-[var(--color-fg-muted)] hover:text-[var(--color-fg-default)] flex items-center gap-1 transition-colors"
          >
            <Crosshair className="h-3.5 w-3.5" />
            <span>+ Entity</span>
          </button>
        </div>

        <div
          className="inline-flex rounded-[var(--radius-sm,4px)] bg-[var(--surface-well)] p-0.5 font-mono text-[12.5px]"
          role="group"
          aria-label="Notebook mode"
        >
          <button
            type="button"
            onClick={() => setMode("edit")}
            aria-pressed={mode === "edit"}
            className={`px-2 py-0.5 rounded-[2px] ${
              mode === "edit"
                ? "bg-[var(--surface-tile)] text-[var(--color-fg-default)]"
                : "text-[var(--color-fg-subtle)]"
            }`}
          >
            EDIT
          </button>
          <button
            type="button"
            onClick={() => setMode("preview")}
            aria-pressed={mode === "preview"}
            className={`px-2 py-0.5 rounded-[2px] ${
              mode === "preview"
                ? "bg-[var(--surface-tile)] text-[var(--color-fg-default)]"
                : "text-[var(--color-fg-subtle)]"
            }`}
          >
            READ
          </button>
        </div>
      </div>

      {/* Editor / Readout Canvas */}
      <div className="flex-1 min-h-0 flex flex-col bg-[var(--surface-well)]">
        {!incidentId ? (
          <div className="p-8 text-center text-xs text-[var(--color-fg-muted)]">
            Open a project to record forensic investigation notes.
          </div>
        ) : mode === "edit" ? (
          <textarea
            value={content}
            onChange={(e) => updateField("notebook_md", e.target.value)}
            placeholder={`# Investigation Log — ${incidentId}\n\n- Record observed anomalies, hypothesis rulings, and verification outcomes.\n- Notes persist in SQLite and travel inside exported .zip session archives.`}
            aria-label="Lab notebook markdown editor"
            className="flex-1 w-full h-full p-3.5 bg-transparent font-mono text-xs leading-relaxed text-[var(--color-fg-default)] placeholder:text-[var(--color-fg-subtle)] focus:outline-none resize-none"
          />
        ) : (
          <div className="flex-1 overflow-y-auto p-4 space-y-2 text-xs leading-relaxed text-[var(--color-fg-default)]">
            {content.trim() ? (
              content.split("\n").map((line, i) => {
                const trimmed = line.trim();
                if (!trimmed) return <div key={i} className="h-2" />;
                if (trimmed.startsWith("### ")) {
                  return (
                    <h4 key={i} className="text-xs font-semibold text-[var(--color-fg-default)] pt-1">
                      {trimmed.slice(4)}
                    </h4>
                  );
                }
                if (trimmed.startsWith("## ")) {
                  return (
                    <h3
                      key={i}
                      className="text-sm font-semibold text-[var(--color-fg-default)] pt-2 border-b border-[var(--color-border-muted)] pb-1"
                    >
                      {trimmed.slice(3)}
                    </h3>
                  );
                }
                if (trimmed.startsWith("# ")) {
                  return (
                    <h2 key={i} className="text-base font-bold text-[var(--color-fg-default)] pt-1">
                      {trimmed.slice(2)}
                    </h2>
                  );
                }
                if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
                  return (
                    <div key={i} className="flex items-start gap-2 pl-1">
                      <span className="text-[var(--color-accent-fg)] font-mono">›</span>
                      <span className="flex-1 break-words">{trimmed.slice(2)}</span>
                    </div>
                  );
                }
                return (
                  <p key={i} className="text-[var(--color-fg-secondary)] break-words">
                    {line}
                  </p>
                );
              })
            ) : (
              <p className="italic text-[var(--color-fg-subtle)]">
                No notes recorded yet. Switch to EDIT to log observations.
              </p>
            )}
          </div>
        )}
      </div>

      {/* Footer Telemetry */}
      <footer className="px-3.5 py-2 bg-[var(--surface-rail)] font-mono text-[12px] text-[var(--color-fg-subtle)] flex items-center justify-between shrink-0 tabular-nums">
        <span>
          {lineCount} LN · {wordCount} WORDS
        </span>
        <span>{isDirty ? "DRAFT BUFFERED LOCALLY" : "STORED IN PROJECT DB"}</span>
      </footer>
    </aside>
  );
}

export default LabNotebookDrawer;
