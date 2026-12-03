"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { GitBranch, History, Loader2, Plus, RotateCcw, Trash2, X } from "lucide-react";
import { useProjectStore } from "@/lib/stores/useProjectStore";
import { useWorkbenchStore } from "@/lib/stores/useWorkbenchStore";
import { projectApi, type ProjectCheckpoint } from "@/lib/projectApi";
import { useActiveIncident } from "@/lib/useIncident";
import { notify } from "@/components/Notification";

function formatStamp(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/**
 * Forensic Checkpoint Ledger Drawer.
 *
 * Calibrated snapshot register docked to the right edge of the workbench:
 * lets engineers tag immutable restore points, inspect captured stage/revision
 * state, safely restore (always creating an automatic `pre_restore` safety
 * backup), or branch a historical checkpoint into an independent project.
 */
export function CheckpointDrawer() {
  const router = useRouter();
  const { setIncidentId } = useActiveIncident();

  const open = useWorkbenchStore((s) => s.checkpointDrawerOpen);
  const setOpen = useWorkbenchStore((s) => s.setCheckpointDrawerOpen);
  const statusBarVisible = useWorkbenchStore((s) => s.statusBarVisible);

  const activeProject = useProjectStore((s) => s.activeProject);
  const revision = useProjectStore((s) => s.revision);
  const isDirty = useProjectStore((s) => s.isDirty);
  const checkpoints = useProjectStore((s) => s.checkpoints);
  const isLoading = useProjectStore((s) => s.isLoadingCheckpoints);
  const loadCheckpoints = useProjectStore((s) => s.loadCheckpoints);
  const createCheckpoint = useProjectStore((s) => s.createCheckpoint);
  const restoreCheckpoint = useProjectStore((s) => s.restoreCheckpoint);
  const deleteCheckpoint = useProjectStore((s) => s.deleteCheckpoint);

  const [label, setLabel] = useState("");
  const [notes, setNotes] = useState("");
  const [creating, setCreating] = useState(false);
  const [busyCpId, setBusyCpId] = useState<string | null>(null);

  const incidentId = activeProject?.incident_id || null;

  useEffect(() => {
    if (open && incidentId) {
      void loadCheckpoints(incidentId);
    }
  }, [open, incidentId, loadCheckpoints]);

  if (!open) return null;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanLabel = label.trim();
    if (!cleanLabel || !incidentId || creating) return;
    setCreating(true);
    try {
      const cp = await createCheckpoint(cleanLabel, notes.trim());
      if (cp) {
        setLabel("");
        setNotes("");
        notify(`Checkpoint "${cp.label}" saved (r${cp.revision})`, "success", 3000);
      }
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Could not create checkpoint.", "error");
    } finally {
      setCreating(false);
    }
  };

  const handleRestore = async (cp: ProjectCheckpoint) => {
    if (!incidentId || busyCpId) return;
    setBusyCpId(cp.checkpoint_id);
    try {
      const restored = await restoreCheckpoint(cp.checkpoint_id);
      if (restored) {
        notify(
          `Restored "${cp.label}" (auto pre-restore backup created)`,
          "success",
          4000
        );
      }
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Could not restore checkpoint.", "error");
    } finally {
      setBusyCpId(null);
    }
  };

  const handleBranch = async (cp: ProjectCheckpoint) => {
    if (!incidentId || busyCpId) return;
    setBusyCpId(cp.checkpoint_id);
    try {
      const res = await projectApi.duplicateProject(incidentId, {
        title: `${activeProject?.title || incidentId} · ${cp.label}`,
        from_checkpoint_id: cp.checkpoint_id,
      });
      notify(`Branched checkpoint as ${res.incident_id}`, "success");
      setOpen(false);
      setIncidentId(res.incident_id);
      router.push("/");
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Could not branch checkpoint.", "error");
    } finally {
      setBusyCpId(null);
    }
  };

  const handleDelete = async (cp: ProjectCheckpoint) => {
    if (!incidentId || busyCpId) return;
    setBusyCpId(cp.checkpoint_id);
    try {
      await deleteCheckpoint(cp.checkpoint_id);
      notify(`Deleted checkpoint "${cp.label}"`, "info", 2500);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Could not delete checkpoint.", "error");
    } finally {
      setBusyCpId(null);
    }
  };

  return (
    <aside
      aria-label="Checkpoint history ledger"
      data-testid="checkpoint-drawer"
      style={{
        top: "var(--topbar-height, 54px)",
        bottom: statusBarVisible ? "var(--workbench-statusbar-height, 26px)" : "0px",
      }}
      className="fixed right-0 z-[35] w-full max-w-[390px] bg-[var(--surface-rail,var(--color-canvas-inset))] shadow-[var(--shadow-lg)] flex flex-col font-sans"
    >
      {/* Header */}
      <header className="h-11 px-3.5 bg-[var(--surface-well)] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <History className="h-4 w-4 text-[var(--color-accent-fg)] shrink-0" />
          <span className="font-mono text-[13px] font-semibold uppercase tracking-[0.06em] text-[var(--color-fg-default)] truncate">
            CHECKPOINT LEDGER
          </span>
          {incidentId && (
            <span className="font-mono text-[12px] text-[var(--color-fg-subtle)] tabular-nums">
              {incidentId} · r{revision}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Close checkpoint drawer"
          className="p-1.5 rounded-[var(--radius-sm,4px)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg-default)] hover:bg-[var(--surface-tile)]"
        >
          <X className="h-4 w-4" />
        </button>
      </header>

      {/* Capture New Checkpoint Strip */}
      <form
        onSubmit={handleCreate}
        className="p-3.5 bg-[var(--surface-card)] shadow-[var(--elevation-tile)] space-y-2.5 shrink-0"
      >
        <div className="flex items-center justify-between text-[12px] font-mono text-[var(--color-fg-subtle)]">
          <span className="uppercase tracking-wider">CAPTURE IMMUTABLE SNAPSHOT</span>
          {isDirty && (
            <span className="text-[var(--signal-warning)]">Auto-commits pending edits</span>
          )}
        </div>

        <input
          type="text"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="Checkpoint label (e.g. Pre-patch baseline)"
          aria-label="Checkpoint label"
          disabled={!incidentId || creating}
          className="h-9 w-full rounded-[var(--radius-sm,4px)] bg-[var(--surface-well)] px-3 text-xs text-[var(--color-fg-default)] placeholder:text-[var(--color-fg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
        />

        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={2}
          placeholder="Optional rationale or invariant notes..."
          aria-label="Checkpoint notes"
          disabled={!incidentId || creating}
          className="w-full rounded-[var(--radius-sm,4px)] bg-[var(--surface-well)] px-3 py-2 text-xs text-[var(--color-fg-default)] placeholder:text-[var(--color-fg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)] resize-none"
        />

        <button
          type="submit"
          disabled={!incidentId || !label.trim() || creating}
          className="w-full h-9 rounded-[var(--radius-sm,4px)] bg-[var(--color-accent)] hover:bg-[var(--color-accent-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--color-fg-on-emphasis)] text-xs font-medium flex items-center justify-center gap-1.5 transition-colors"
        >
          {creating ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Plus className="h-3.5 w-3.5" />
          )}
          <span>{creating ? "Capturing..." : "Save Named Checkpoint"}</span>
        </button>
      </form>

      {/* Chronological Ledger */}
      <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2">
        {!incidentId ? (
          <div className="py-12 text-center text-xs text-[var(--color-fg-muted)]">
            Open a project to record and restore checkpoints.
          </div>
        ) : isLoading ? (
          <div className="py-10 flex items-center justify-center gap-2 text-xs text-[var(--color-fg-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Loading checkpoint ledger...</span>
          </div>
        ) : checkpoints.length === 0 ? (
          <div className="py-10 px-4 text-center rounded-[var(--radius-md,6px)] bg-[var(--surface-well)]">
            <p className="text-xs font-medium text-[var(--color-fg-default)]">
              No checkpoints captured yet
            </p>
            <p className="mt-1 text-[11px] text-[var(--color-fg-muted)]">
              Save named snapshots before testing alternate causal hypotheses or editing patches.
            </p>
          </div>
        ) : (
          <ol className="relative ml-2 space-y-3 pl-4">
            <span
              aria-hidden="true"
              className="absolute left-0 top-2 bottom-2 w-px bg-[var(--surface-tile-hover)]"
            />
            {checkpoints.map((cp) => {
              const isBusy = busyCpId === cp.checkpoint_id;
              const snap = cp.snapshot || {};
              const bmCount = Array.isArray(snap.bookmarks) ? snap.bookmarks.length : 0;
              const hasNotebook = Boolean(
                typeof snap.notebook_md === "string" && snap.notebook_md.trim()
              );

              return (
                <li
                  key={cp.checkpoint_id}
                  className="relative rounded-[var(--radius-md,6px)] bg-[var(--surface-card)] shadow-[var(--elevation-tile)] p-2.5 space-y-2"
                >
                  {/* Rail node dot */}
                  <span
                    aria-hidden="true"
                    className={`absolute -left-[20px] top-3.5 h-2 w-2 rounded-full ${
                      cp.kind === "pre_restore"
                        ? "bg-[var(--signal-warning)]"
                        : cp.kind === "auto_stage"
                          ? "bg-[var(--signal-derived)]"
                          : "bg-[var(--signal-verified)]"
                    }`}
                  />

                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-mono text-[10px]">
                        <span className="px-1.5 py-0.5 rounded-[var(--radius-sm,4px)] bg-[var(--surface-well)] text-[var(--color-fg-default)] tabular-nums">
                          r{cp.revision}
                        </span>
                        <span
                          className={`uppercase tracking-wider ${
                            cp.kind === "pre_restore"
                              ? "text-[var(--signal-warning)]"
                              : "text-[var(--color-fg-subtle)]"
                          }`}
                        >
                          {cp.kind === "pre_restore" ? "AUTO-BACKUP" : cp.kind.toUpperCase()}
                        </span>
                        <span className="text-[var(--color-fg-subtle)]">·</span>
                        <span className="text-[var(--color-fg-subtle)] truncate">
                          {cp.pipeline_state}
                        </span>
                      </div>
                      <h3 className="mt-1 text-xs font-semibold text-[var(--color-fg-default)] break-words">
                        {cp.label}
                      </h3>
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleDelete(cp)}
                      disabled={isBusy}
                      title="Delete checkpoint"
                      aria-label={`Delete checkpoint ${cp.label}`}
                      className="p-1 rounded-[3px] text-[var(--color-fg-subtle)] hover:text-[var(--color-danger-fg)] hover:bg-[var(--color-danger-subtle)] disabled:opacity-40"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>

                  {cp.notes && (
                    <p className="text-[11px] leading-snug text-[var(--color-fg-muted)] break-words">
                      {cp.notes}
                    </p>
                  )}

                  <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--color-fg-subtle)]">
                    <span>{formatStamp(cp.created_at)}</span>
                    <span>
                      {bmCount} BM · {hasNotebook ? "NOTES" : "NO NOTES"}
                    </span>
                  </div>

                  <div className="pt-1.5 flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleRestore(cp)}
                      disabled={isBusy}
                      className="flex-1 h-7 px-2 rounded-[var(--radius-sm,4px)] bg-[var(--surface-tile)] hover:bg-[var(--surface-tile-hover)] text-[11px] font-medium text-[var(--color-fg-default)] flex items-center justify-center gap-1 disabled:opacity-40 transition-colors"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>Restore</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleBranch(cp)}
                      disabled={isBusy}
                      className="flex-1 h-7 px-2 rounded-[var(--radius-sm,4px)] bg-[var(--surface-tile)] hover:bg-[var(--surface-tile-hover)] text-[11px] font-medium text-[var(--color-fg-default)] flex items-center justify-center gap-1 disabled:opacity-40 transition-colors"
                    >
                      <GitBranch className="h-3 w-3" />
                      <span>Branch Copy</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>

      {/* Footer note */}
      <footer className="px-3.5 py-2.5 bg-[var(--surface-well)] font-mono text-[12px] text-[var(--color-fg-subtle)] shrink-0">
        Restoring automatically snapshots current state as an AUTO-BACKUP first.
      </footer>
    </aside>
  );
}

export default CheckpointDrawer;
