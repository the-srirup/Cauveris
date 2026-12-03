"use client";

import { useRouter } from "next/navigation";
import { useShell } from "@/lib/useShell";
import { useProjectStore } from "@/lib/stores/useProjectStore";
import {
  useWorkbenchStore,
  type WorkbenchLayoutPreset,
} from "@/lib/stores/useWorkbenchStore";

const PRESET_CYCLE: WorkbenchLayoutPreset[] = ["triage", "twin-split", "forensic", "zen"];

const PRESET_LABELS: Record<WorkbenchLayoutPreset, string> = {
  triage: "TRIAGE",
  "twin-split": "TWIN-SPLIT",
  forensic: "FORENSIC",
  zen: "ZEN",
};

function formatCursorMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "T+—";
  const abs = Math.abs(ms);
  const secs = Math.floor(abs / 1000);
  const rem = Math.floor(abs % 1000);
  const mins = Math.floor(secs / 60);
  const s = secs % 60;
  return `T+${String(mins).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(rem).padStart(3, "0")}`;
}

/**
 * 26px Calibrated Engineering Instrument Status Bar.
 *
 * Anchored along the bottom edge of the workbench shell with hairline 1px
 * dividers and tabular monospace telemetry cells: project revision & dirty LED,
 * checkpoints, bookmarks, lab notebook toggle, active cursor/entity telemetry,
 * layout preset cycler, density toggle, and backend link state.
 */
export function WorkbenchStatusBar() {
  const router = useRouter();
  const { state } = useShell();

  const activeProject = useProjectStore((s) => s.activeProject);
  const isDirty = useProjectStore((s) => s.isDirty);
  const saveState = useProjectStore((s) => s.saveState);
  const revision = useProjectStore((s) => s.revision);

  const statusBarVisible = useWorkbenchStore((s) => s.statusBarVisible);
  const layoutPreset = useWorkbenchStore((s) => s.layoutPreset);
  const density = useWorkbenchStore((s) => s.density);
  const activeTimestampMs = useWorkbenchStore((s) => s.activeTimestampMs);
  const selectedEntity = useWorkbenchStore((s) => s.selectedEntity);
  const setLayoutPreset = useWorkbenchStore((s) => s.setLayoutPreset);
  const toggleDensity = useWorkbenchStore((s) => s.toggleDensity);
  const setCheckpointDrawerOpen = useWorkbenchStore((s) => s.setCheckpointDrawerOpen);
  const setNotebookDrawerOpen = useWorkbenchStore((s) => s.setNotebookDrawerOpen);

  if (!statusBarVisible) return null;

  const incidentId = activeProject?.incident_id || state.incidentContext?.id || null;
  const backendStatus = state.incidentContext?.backendStatus || "online";
  const checkpointCount = activeProject?.checkpoint_count ?? 0;
  const bookmarkCount = activeProject?.bookmarks?.length ?? 0;
  const hasNotes = Boolean(activeProject?.notebook_md?.trim());

  const cyclePreset = () => {
    const idx = PRESET_CYCLE.indexOf(layoutPreset);
    const next = PRESET_CYCLE[(idx + 1) % PRESET_CYCLE.length];
    setLayoutPreset(next);
  };

  return (
    <footer
      className="fixed bottom-0 left-0 right-0 z-[22] h-[var(--workbench-statusbar-height,30px)] bg-[var(--surface-well,var(--color-canvas-inset))] shadow-[0_-2px_8px_rgba(0,0,0,0.18)] text-[12.5px] font-mono text-[var(--color-fg-muted)] flex items-center justify-between select-none"
      role="contentinfo"
      aria-label="Workbench instrument status bar"
      data-testid="workbench-status-bar"
    >
      {/* Left Telemetry Cells */}
      <div className="flex items-center h-full gap-1 min-w-0">
        <div className="flex items-center gap-1.5 h-full px-2.5 text-[var(--color-fg-default)]">
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full shrink-0 ${
              saveState === "conflict" || saveState === "error"
                ? "bg-[var(--signal-failure)]"
                : isDirty
                  ? "bg-[var(--signal-warning)]"
                  : "bg-[var(--signal-verified)]"
            }`}
          />
          <span className="font-medium tabular-nums truncate max-w-[140px]">
            {incidentId ? `${incidentId} · r${revision}` : "NO PROJECT"}
          </span>
          {incidentId && (
            <span
              className={`hidden sm:inline text-[9.5px] tracking-wider ${
                isDirty ? "text-[var(--signal-warning)]" : "text-[var(--color-fg-subtle)]"
              }`}
            >
              {saveState === "saving"
                ? "SAVING"
                : saveState === "conflict"
                  ? "CONFLICT"
                  : isDirty
                    ? "MODIFIED"
                    : "SYNCED"}
            </span>
          )}
        </div>

        {incidentId && (
          <button
            type="button"
            onClick={() => setCheckpointDrawerOpen(true)}
            title="Open Checkpoint History"
            className="hidden sm:flex items-center gap-1 h-full px-2.5 hover:bg-[var(--surface-tile)] hover:text-[var(--color-fg-default)] transition-colors tabular-nums"
          >
            <span>CP:{checkpointCount}</span>
          </button>
        )}

        {incidentId && (
          <button
            type="button"
            onClick={() => router.push("/reality-rewind")}
            title="View Timeline Bookmarks"
            className="hidden md:flex items-center gap-1 h-full px-2.5 hover:bg-[var(--surface-tile)] hover:text-[var(--color-fg-default)] transition-colors tabular-nums"
          >
            <span>BM:{bookmarkCount}</span>
          </button>
        )}

        {incidentId && (
          <button
            type="button"
            onClick={() => setNotebookDrawerOpen(true)}
            title="Open Engineering Lab Notebook"
            className="hidden md:flex items-center gap-1.5 h-full px-2.5 hover:bg-[var(--surface-tile)] hover:text-[var(--color-fg-default)] transition-colors"
          >
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 rounded-[1px] ${
                hasNotes ? "bg-[var(--signal-derived)]" : "bg-[var(--color-fg-subtle)]/50"
              }`}
            />
            <span>NOTES</span>
          </button>
        )}
      </div>

      {/* Center Cursor / Focus Entity Readout */}
      <div className="hidden lg:flex items-center gap-2.5 h-full px-3 text-[var(--color-fg-subtle)] tabular-nums tracking-wider truncate">
        {activeTimestampMs !== null && <span>CURSOR {formatCursorMs(activeTimestampMs)}</span>}
        {selectedEntity && (
          <span className="truncate max-w-[220px] text-[var(--color-fg-muted)]">
            SEL [{selectedEntity.type.toUpperCase()}] {selectedEntity.label || selectedEntity.id}
          </span>
        )}
        {activeTimestampMs === null && !selectedEntity && (
          <span>
            {state.incidentContext?.pipelineStage
              ? `STAGE ${state.incidentContext.pipelineStage}`
              : "CAUVERIS WORKBENCH"}
          </span>
        )}
      </div>

      {/* Right Instrument Controls */}
      <div className="flex items-center h-full gap-1 shrink-0">
        <button
          type="button"
          onClick={cyclePreset}
          title="Cycle workbench layout preset"
          aria-label={`Layout preset: ${PRESET_LABELS[layoutPreset]}`}
          className="hidden sm:flex items-center h-full px-2.5 hover:bg-[var(--surface-tile)] hover:text-[var(--color-fg-default)] transition-colors tracking-wider"
        >
          LAYOUT:{PRESET_LABELS[layoutPreset]}
        </button>

        <button
          type="button"
          onClick={toggleDensity}
          title="Toggle UI density (Compact / Comfortable)"
          aria-label={`UI density: ${density}`}
          className="hidden md:flex items-center h-full px-2.5 hover:bg-[var(--surface-tile)] hover:text-[var(--color-fg-default)] transition-colors uppercase tracking-wider"
        >
          {density}
        </button>

        <button
          type="button"
          onClick={() => router.push("/settings")}
          title={`Backend API: ${backendStatus}`}
          className="flex items-center gap-1.5 h-full px-2.5 hover:bg-[var(--surface-tile)] hover:text-[var(--color-fg-default)] transition-colors uppercase"
        >
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full ${
              backendStatus === "online"
                ? "bg-[var(--signal-verified)]"
                : backendStatus === "degraded"
                  ? "bg-[var(--signal-warning)]"
                  : "bg-[var(--signal-failure)]"
            }`}
          />
          <span>API:{backendStatus}</span>
        </button>
      </div>
    </footer>
  );
}

export default WorkbenchStatusBar;
