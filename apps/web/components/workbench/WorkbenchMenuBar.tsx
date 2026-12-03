"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useShell } from "@/lib/useShell";
import { useProjectStore } from "@/lib/stores/useProjectStore";
import {
  useWorkbenchStore,
  type WorkbenchLayoutPreset,
} from "@/lib/stores/useWorkbenchStore";
import { projectApi } from "@/lib/projectApi";
import { api } from "@/lib/api";
import { notify } from "@/components/Notification";
import { FORENSIC_STAGES } from "./PipelineStageRail";

type MenuKey = "file" | "edit" | "view" | "investigation";

interface MenuItem {
  id: string;
  label: string;
  checked?: boolean;
  disabled?: boolean;
  danger?: boolean;
  dividerBefore?: boolean;
  action: () => void | Promise<void>;
}

/**
 * Compact Desktop Engineering Menu Strip (File · Edit · View · Investigation).
 *
 * Pointer-driven native desktop menu bar with hover-switching once open,
 * crisp 1px borders, and zero extraneous chrome.
 */
export function WorkbenchMenuBar({
  incidentId,
  onSaveProject,
  onStartRename,
  onOpenWorkspaceHub,
  onTogglePipeline,
  isRunning,
}: {
  incidentId: string | null | undefined;
  onSaveProject: () => void | Promise<void>;
  onStartRename: () => void;
  onOpenWorkspaceHub: () => void;
  onTogglePipeline: () => void | Promise<void>;
  isRunning: boolean;
}) {
  const router = useRouter();
  const { state: shellState, toggleNavCollapse, openInspector, closeInspector, setCommandPalette } =
    useShell();

  const isDirty = useProjectStore((s) => s.isDirty);
  const undoStackLen = useProjectStore((s) => s.undoStack.length);
  const redoStackLen = useProjectStore((s) => s.redoStack.length);
  const undo = useProjectStore((s) => s.undo);
  const redo = useProjectStore((s) => s.redo);
  const discardChanges = useProjectStore((s) => s.discardChanges);
  const activeProject = useProjectStore((s) => s.activeProject);

  const layoutPreset = useWorkbenchStore((s) => s.layoutPreset);
  const density = useWorkbenchStore((s) => s.density);
  const stageRailVisible = useWorkbenchStore((s) => s.stageRailVisible);
  const statusBarVisible = useWorkbenchStore((s) => s.statusBarVisible);
  const checkpointDrawerOpen = useWorkbenchStore((s) => s.checkpointDrawerOpen);
  const notebookDrawerOpen = useWorkbenchStore((s) => s.notebookDrawerOpen);
  const setLayoutPreset = useWorkbenchStore((s) => s.setLayoutPreset);
  const toggleDensity = useWorkbenchStore((s) => s.toggleDensity);
  const setStageRailVisible = useWorkbenchStore((s) => s.setStageRailVisible);
  const setStatusBarVisible = useWorkbenchStore((s) => s.setStatusBarVisible);
  const setCheckpointDrawerOpen = useWorkbenchStore((s) => s.setCheckpointDrawerOpen);
  const setNotebookDrawerOpen = useWorkbenchStore((s) => s.setNotebookDrawerOpen);
  const setExportDialogOpen = useWorkbenchStore((s) => s.setExportDialogOpen);

  const [openMenu, setOpenMenu] = useState<MenuKey | null>(null);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenu(null);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [openMenu]);

  const handleDuplicate = async () => {
    if (!incidentId) return;
    try {
      const res = await projectApi.duplicateProject(incidentId, {
        title: `${activeProject?.title || incidentId} (Copy)`,
      });
      notify(`Cloned project as ${res.incident_id}`, "success");
      router.push("/workspace");
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Could not clone project.", "error");
    }
  };

  const handleExportReport = async () => {
    if (!incidentId) return;
    try {
      const report = await api.exportReport(incidentId);
      const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${incidentId}-report.json`;
      a.click();
      URL.revokeObjectURL(url);
      notify(`Exported ${incidentId}-report.json`, "success", 2500);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Could not export report.", "error");
    }
  };

  const menus: Record<MenuKey, { label: string; items: MenuItem[] }> = {
    file: {
      label: "File",
      items: [
        {
          id: "new",
          label: "New Project…",
          action: () => router.push("/workspace/new"),
        },
        {
          id: "studio",
          label: "Open Project Studio",
          action: onOpenWorkspaceHub,
        },
        {
          id: "save",
          label: "Save Project",
          disabled: !incidentId,
          dividerBefore: true,
          action: onSaveProject,
        },
        {
          id: "checkpoint",
          label: "Save Named Checkpoint…",
          disabled: !incidentId,
          action: () => setCheckpointDrawerOpen(true),
        },
        {
          id: "duplicate",
          label: "Duplicate / Clone Project",
          disabled: !incidentId,
          action: handleDuplicate,
        },
        {
          id: "export-zip",
          label: "Export Portable Archive (.zip)…",
          disabled: !incidentId,
          dividerBefore: true,
          action: () => setExportDialogOpen(true),
        },
        {
          id: "export-report",
          label: "Export Dossier Report (.json)",
          disabled: !incidentId,
          action: handleExportReport,
        },
      ],
    },
    edit: {
      label: "Edit",
      items: [
        {
          id: "undo",
          label: "Undo Project Edit",
          disabled: undoStackLen === 0,
          action: undo,
        },
        {
          id: "redo",
          label: "Redo Project Edit",
          disabled: redoStackLen === 0,
          action: redo,
        },
        {
          id: "rename",
          label: "Rename Active Project",
          disabled: !incidentId,
          dividerBefore: true,
          action: onStartRename,
        },
        {
          id: "discard",
          label: "Discard Unsaved Changes",
          disabled: !isDirty,
          danger: true,
          dividerBefore: true,
          action: async () => {
            await discardChanges();
            notify("Reverted unsaved project edits.", "info", 2500);
          },
        },
      ],
    },
    view: {
      label: "View",
      items: [
        ...(
          [
            { id: "triage", label: "Layout: Triage" },
            { id: "twin-split", label: "Layout: Twin Split" },
            { id: "forensic", label: "Layout: Forensic" },
            { id: "zen", label: "Layout: Zen Focus" },
          ] as Array<{ id: WorkbenchLayoutPreset; label: string }>
        ).map((preset) => ({
          id: `preset-${preset.id}`,
          label: preset.label,
          checked: layoutPreset === preset.id,
          action: () => setLayoutPreset(preset.id),
        })),
        {
          id: "density",
          label: `Density: ${density === "compact" ? "Compact" : "Comfortable"}`,
          dividerBefore: true,
          action: toggleDensity,
        },
        {
          id: "sidebar",
          label: shellState.isNavCollapsed ? "Expand Sidebar" : "Collapse Sidebar",
          dividerBefore: true,
          action: toggleNavCollapse,
        },
        {
          id: "stagerail",
          label: "Pipeline Sequence Rail",
          checked: stageRailVisible,
          action: () => setStageRailVisible(!stageRailVisible),
        },
        {
          id: "statusbar",
          label: "Instrument Status Bar",
          checked: statusBarVisible,
          action: () => setStatusBarVisible(!statusBarVisible),
        },
        {
          id: "console",
          label: "Forensic Console",
          checked: Boolean(shellState.inspectorOpen),
          action: () => {
            if (shellState.inspectorOpen) {
              closeInspector?.();
            } else {
              openInspector?.(
                "evidence",
                { mode: "evidence" },
                shellState.inspectorDockPosition || "bottom"
              );
            }
          },
        },
        {
          id: "notebook",
          label: "Engineering Lab Notebook",
          checked: notebookDrawerOpen,
          dividerBefore: true,
          action: () => setNotebookDrawerOpen(!notebookDrawerOpen),
        },
        {
          id: "checkpoints",
          label: "Checkpoint History",
          checked: checkpointDrawerOpen,
          action: () => setCheckpointDrawerOpen(!checkpointDrawerOpen),
        },
      ],
    },
    investigation: {
      label: "Investigation",
      items: [
        {
          id: "run-toggle",
          label: isRunning ? "Stop Reconstruction Pipeline" : "Run Autonomous Pipeline",
          disabled: !incidentId,
          action: onTogglePipeline,
        },
        {
          id: "search",
          label: "Search Project & Commands…",
          dividerBefore: true,
          action: () => setCommandPalette(true),
        },
        ...FORENSIC_STAGES.map((stage, i) => ({
          id: `stage-${stage.key}`,
          label: `${stage.index} · ${stage.label}`,
          dividerBefore: i === 0,
          action: () => router.push(stage.href),
        })),
        {
          id: "diagnostics",
          label: "System Status & Provider Health",
          dividerBefore: true,
          action: () => router.push("/settings"),
        },
      ],
    },
  };

  return (
    <div
      ref={barRef}
      className="hidden xl:flex items-center gap-0.5 ml-1"
      role="menubar"
      aria-label="Workbench menu"
    >
      {(Object.keys(menus) as MenuKey[]).map((key) => {
        const menu = menus[key];
        const isOpen = openMenu === key;
        return (
          <div key={key} className="relative">
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={isOpen}
              onClick={() => setOpenMenu(isOpen ? null : key)}
              onMouseEnter={() => {
                if (openMenu && openMenu !== key) setOpenMenu(key);
              }}
              className={`h-8 px-2.5 rounded-[var(--radius-sm,4px)] text-[13.5px] font-medium transition-colors ${
                isOpen
                  ? "bg-[var(--surface-tile)] text-[var(--color-fg-default)]"
                  : "text-[var(--color-fg-muted)] hover:bg-[var(--surface-tile)]/70 hover:text-[var(--color-fg-default)]"
              }`}
            >
              {menu.label}
            </button>

            {isOpen && (
              <div
                role="menu"
                className="absolute left-0 top-full mt-1.5 min-w-[228px] rounded-[var(--radius-lg,8px)] bg-[var(--surface-rail,var(--color-canvas-inset))] p-1.5 shadow-[var(--shadow-lg),inset_0_1px_0_rgba(255,255,255,0.06)] z-[var(--z-dropdown,30)]"
              >
                {menu.items.map((item) => (
                  <div key={item.id}>
                    {item.dividerBefore && (
                      <div className="my-1 h-px bg-[var(--color-border-muted)]" role="separator" />
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      disabled={item.disabled}
                      onClick={() => {
                        setOpenMenu(null);
                        void item.action();
                      }}
                      className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-[var(--radius-sm,4px)] text-left text-[13.5px] transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                        item.danger
                          ? "text-[var(--color-danger-fg)] hover:bg-[var(--color-danger-muted)]"
                          : "text-[var(--color-fg-default)] hover:bg-[var(--surface-tile)]"
                      }`}
                    >
                      <span
                        className="w-3 text-center font-mono text-[12px] text-[var(--color-accent-fg)] shrink-0"
                        aria-hidden="true"
                      >
                        {item.checked ? "✓" : ""}
                      </span>
                      <span className="truncate">{item.label}</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export default WorkbenchMenuBar;
