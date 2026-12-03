"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, ArrowLeftRight, Check, FileArchive } from "lucide-react";
import { Button, Dialog } from "@/components/ui";
import { useShell } from "@/lib/useShell";
import { useActiveIncident } from "@/lib/useIncident";
import { useProjectStore } from "@/lib/stores/useProjectStore";
import { useWorkbenchStore } from "@/lib/stores/useWorkbenchStore";
import { notify } from "@/components/Notification";

const FIELD_LABELS: Record<string, string> = {
  title: "Project title",
  description: "Description",
  system_name: "System name",
  severity: "Severity",
  category: "Category",
  environment: "Environment",
  tags: "Tags",
  notebook_md: "Lab notebook",
  bookmarks: "Timeline bookmarks",
  layout: "Workbench layout",
  sim_params: "Simulation parameters",
  selected_hyp_id: "Selected hypothesis",
  selected_patch_id: "Selected patch",
  pinned: "Pinned state",
  archived: "Archive state",
};

/**
 * Dirty-aware confirmation prompt shown before leaving an active project when
 * unsaved in-place edits exist. Clean projects switch instantaneously with zero
 * modal interruption.
 */
export function SwitchWorkspaceDialog() {
  const router = useRouter();
  const { state, setWorkspacePrompt, setIncidentContext, closeInspector } = useShell();
  const { incidentId, incident, setIncidentId } = useActiveIncident();
  const activeProject = useProjectStore((s) => s.activeProject);
  const dirtyFields = useProjectStore((s) => s.dirtyFields);
  const saveProject = useProjectStore((s) => s.saveProject);
  const discardChanges = useProjectStore((s) => s.discardChanges);
  const clearProject = useProjectStore((s) => s.clearProject);
  const setExportDialogOpen = useWorkbenchStore((s) => s.setExportDialogOpen);

  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = Boolean(state.workspacePromptOpen);
  const activeId = incidentId || state.incidentContext?.id || incident?.id || null;
  const activeTitle =
    activeProject?.title || state.incidentContext?.title || incident?.title || activeId || "Current Project";

  useEffect(() => {
    if (!open) {
      setError(null);
      setIsSaving(false);
    }
  }, [open]);

  const navigateToWorkspace = () => {
    closeInspector?.();
    clearProject();
    setIncidentContext(null);
    setIncidentId(null);
    setWorkspacePrompt(false);
    router.push("/workspace");
  };

  const handleSaveAndSwitch = async () => {
    if (!activeId) {
      navigateToWorkspace();
      return;
    }

    setIsSaving(true);
    setError(null);
    try {
      const saved = await saveProject();
      if (!saved) {
        const errMsg =
          useProjectStore.getState().saveError ||
          "Could not save changes. Resolve the error or discard changes before switching.";
        setError(errMsg);
        return;
      }
      notify(`Saved ${activeId} (r${saved.revision})`, "success", 2500);
      navigateToWorkspace();
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : "Project changes could not be saved. You can retry or discard changes."
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleDiscardAndSwitch = async () => {
    await discardChanges();
    navigateToWorkspace();
  };

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!isSaving) setWorkspacePrompt(false);
      }}
      title="Save unsaved changes before switching?"
      description="Your project has local edits that have not been committed yet."
      size="md"
      footer={
        <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setWorkspacePrompt(false)}
            disabled={isSaving}
          >
            Cancel
          </Button>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleDiscardAndSwitch()}
              disabled={isSaving}
              leadingIcon={<ArrowLeftRight className="h-3.5 w-3.5" />}
            >
              Discard &amp; switch
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => void handleSaveAndSwitch()}
              disabled={isSaving}
              loading={isSaving}
              loadingText="Saving..."
              leadingIcon={isSaving ? undefined : <Check className="h-3.5 w-3.5" />}
            >
              Save &amp; switch
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {activeId && (
          <div className="rounded-[var(--radius-md,6px)] bg-[var(--surface-tile,var(--color-canvas-subtle))] px-3.5 py-2.5 shadow-[var(--elevation-tile)]">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-fg-subtle)]">
              Active Project
            </p>
            <div className="mt-1 flex items-center gap-2 min-w-0">
              <span className="font-mono text-xs font-medium text-[var(--color-fg-muted)] shrink-0">
                {activeId}
              </span>
              <span className="text-xs text-[var(--color-border-default)]">•</span>
              <span className="truncate text-sm font-medium text-[var(--color-fg-default)]">
                {activeTitle}
              </span>
            </div>
          </div>
        )}

        {dirtyFields.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-fg-subtle)]">
              Modified fields
            </p>
            <div className="flex flex-wrap gap-1.5">
              {dirtyFields.map((field) => (
                <span
                  key={field}
                  className="px-2 py-0.5 rounded text-[11px] font-mono bg-[var(--color-attention-muted)] text-[var(--color-attention-fg)]"
                >
                  {FIELD_LABELS[field] || field}
                </span>
              ))}
            </div>
          </div>
        )}

        <p className="text-xs leading-relaxed text-[var(--color-fg-muted)]">
          Saving commits your edits directly to the Cauveris Project Store in under 50ms — no file
          download required.
        </p>

        <button
          type="button"
          onClick={() => {
            setWorkspacePrompt(false);
            setExportDialogOpen(true);
          }}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--color-accent-fg)] hover:underline"
        >
          <FileArchive className="h-3.5 w-3.5" />
          <span>Need a portable .zip backup instead? Open Export Archive…</span>
        </button>

        {error && (
          <div
            className="flex items-start gap-2 rounded-[var(--radius-md,6px)] border border-[var(--color-danger-muted)] bg-[var(--color-danger-subtle)] p-3 text-xs text-[var(--color-danger-fg)]"
            role="alert"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <div className="break-words">
              <p className="font-medium">Save failed</p>
              <p className="mt-0.5 text-[var(--color-fg-muted)]">{error}</p>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}

export default SwitchWorkspaceDialog;
