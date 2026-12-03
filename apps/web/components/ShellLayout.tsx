"use client";

import React, { useEffect, useRef } from "react";
import { useShell } from "@/lib/useShell";
import { useShellLayout } from "@/hooks/useMediaQuery";
import { usePathname } from "next/navigation";
import { AlertTriangle, RotateCcw } from "lucide-react";
import Sidebar from "@/components/Sidebar";
import { TopContextBar } from "@/components/TopContextBar";
import { CommandPalette } from "@/components/CommandPalette";
import { RightInspector } from "@/components/RightInspector";
import { NotificationContainer, notify } from "@/components/Notification";
import { ClientErrorBoundary } from "@/components/ClientErrorBoundary";
import { SwitchWorkspaceDialog } from "@/components/workspace/SwitchWorkspaceDialog";
import { SessionExportDialog } from "@/components/workspace/SessionExportDialog";
import { PipelineStageRail } from "@/components/workbench/PipelineStageRail";
import { WorkbenchStatusBar } from "@/components/workbench/WorkbenchStatusBar";
import { ResizeHandle } from "@/components/workbench/ResizeHandle";
import { CheckpointDrawer } from "@/components/workbench/CheckpointDrawer";
import { LabNotebookDrawer } from "@/components/workbench/LabNotebookDrawer";
import { useProjectStore } from "@/lib/stores/useProjectStore";
import { useWorkbenchStore } from "@/lib/stores/useWorkbenchStore";

export interface ShellLayoutProps {
  children?: React.ReactNode;
}

export function ShellLayout({ children }: ShellLayoutProps) {
  const { state } = useShell();
  const { isSidebarDrawer, isInspectorDrawer } = useShellLayout();
  const { isNavCollapsed, inspectorOpen, inspectorMode, inspectorDockPosition } = state;
  const pathname = usePathname();

  const recoveredDraft = useProjectStore((s) => s.recoveredDraft);
  const saveState = useProjectStore((s) => s.saveState);
  const conflictInfo = useProjectStore((s) => s.conflictInfo);
  const activeProject = useProjectStore((s) => s.activeProject);
  const restoreRecoveredDraft = useProjectStore((s) => s.restoreRecoveredDraft);
  const dismissRecoveredDraft = useProjectStore((s) => s.dismissRecoveredDraft);
  const loadProject = useProjectStore((s) => s.loadProject);
  const saveProject = useProjectStore((s) => s.saveProject);

  const exportDialogOpen = useWorkbenchStore((s) => s.exportDialogOpen);
  const setExportDialogOpen = useWorkbenchStore((s) => s.setExportDialogOpen);
  const density = useWorkbenchStore((s) => s.density);
  const sidebarWidth = useWorkbenchStore((s) => s.sidebarWidth);
  const inspectorWidth = useWorkbenchStore((s) => s.inspectorWidth);
  const statusBarVisible = useWorkbenchStore((s) => s.statusBarVisible);
  const setSidebarWidth = useWorkbenchStore((s) => s.setSidebarWidth);
  const setInspectorWidth = useWorkbenchStore((s) => s.setInspectorWidth);

  const isInspectorVisible = Boolean(inspectorOpen && inspectorMode);
  const isChromeLessRoute = pathname === "/login" || pathname.startsWith("/workspace");

  // Sync persisted density mode to <html data-density="...">
  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-density", density);
    }
  }, [density]);

  const isRightInspector =
    isInspectorVisible && !isInspectorDrawer && inspectorDockPosition === "right";
  const sidebarWidthPx = isSidebarDrawer ? 0 : isNavCollapsed ? 64 : sidebarWidth;
  const inspectorWidthPx = isRightInspector ? inspectorWidth : 0;

  const prevCollapsedRef = useRef(isNavCollapsed);
  const prevInspectorRef = useRef(isRightInspector);
  const resizeTimerRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    if (
      prevCollapsedRef.current !== isNavCollapsed ||
      prevInspectorRef.current !== isRightInspector
    ) {
      prevCollapsedRef.current = isNavCollapsed;
      prevInspectorRef.current = isRightInspector;

      if (resizeTimerRef.current) {
        clearTimeout(resizeTimerRef.current);
      }

      resizeTimerRef.current = setTimeout(() => {
        if (typeof window !== "undefined") {
          window.dispatchEvent(new Event("resize"));
          window.dispatchEvent(
            new CustomEvent("cauveris:layout-resize", {
              detail: { isNavCollapsed, inspectorOpen: isInspectorVisible, inspectorDockPosition },
            })
          );
        }
      }, 200);

      return () => {
        if (resizeTimerRef.current) {
          clearTimeout(resizeTimerRef.current);
        }
      };
    }
  }, [isNavCollapsed, isRightInspector, isInspectorVisible, inspectorDockPosition]);

  const activeIncidentId =
    activeProject?.incident_id || state.incidentContext?.id || null;

  return (
    <>
      {!isChromeLessRoute && <TopContextBar />}

      {/* Main Shell Grid - 3-Zone Dynamic Layout: Sidebar | Main Content | Contextual Inspector */}
      <div
        id="cauveris-shell-grid"
        data-sidebar-collapsed={isNavCollapsed}
        data-inspector-open={isInspectorVisible}
        data-inspector-dock={inspectorDockPosition || "bottom"}
        className={
          isChromeLessRoute
            ? pathname === "/login"
              ? "relative h-full w-full flex items-center justify-center bg-[var(--color-canvas)]"
              : "relative h-full w-full bg-[var(--color-canvas)]"
            : "relative h-full w-full lg:grid lg:grid-rows-[var(--shell-topbar-height)_1fr] transition-[grid-template-columns] duration-150 ease-out motion-reduce:transition-none"
        }
        style={
          isChromeLessRoute
            ? undefined
            : ({
                "--shell-sidebar-current-width": `${sidebarWidthPx}px`,
                "--shell-inspector-current-width": `${inspectorWidthPx}px`,
                "--shell-inspector-width": `${inspectorWidth}px`,
                gridTemplateColumns: `var(--shell-sidebar-current-width) minmax(0, 1fr) var(--shell-inspector-current-width)`,
              } as React.CSSProperties)
        }
      >
        {!isChromeLessRoute && (
          <>
            <div className="lg:col-span-full lg:row-span-1 pointer-events-none" aria-hidden="true" />

            {/* Left Sidebar Column */}
            <div
              id="shell-sidebar-col"
              className="lg:row-start-2 lg:col-start-1 lg:row-span-1 relative transition-[width] duration-150 ease-out motion-reduce:transition-none overflow-visible"
              style={{ width: `${sidebarWidthPx}px` }}
            >
              <Sidebar />
              {!isSidebarDrawer && !isNavCollapsed && (
                <ResizeHandle
                  side="right"
                  currentWidth={sidebarWidth}
                  onResize={setSidebarWidth}
                  onReset={() => setSidebarWidth(240)}
                  ariaLabel="Resize navigation sidebar"
                />
              )}
            </div>

            {/* Main Content Area (6-Stage Pipeline Sequence Rail + Scrollable Forensic Viewport) */}
            <main
              id="main-content"
              className={`relative min-w-0 w-full flex flex-col overflow-y-auto lg:row-start-2 lg:col-start-2 pt-[var(--shell-topbar-height)] lg:pt-0 transition-all duration-150 ease-out motion-reduce:transition-none ${
                statusBarVisible ? "pb-10" : "pb-8"
              }`}
              role="main"
            >
              {/* 36px Forensic Pipeline Sequence Rail */}
              <PipelineStageRail />

              <div className="flex-1 min-w-0 px-4 sm:px-6 lg:px-8 pt-4 lg:pt-5">
                {/* Crash-Recovery Draft Banner */}
                {recoveredDraft && activeIncidentId === recoveredDraft.incidentId && (
                  <div
                    role="status"
                    className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[4px] border border-[var(--color-attention-muted)] bg-[var(--color-attention-subtle)] px-3.5 py-2 text-xs"
                  >
                    <div className="flex items-center gap-2 text-[var(--color-fg-default)]">
                      <RotateCcw className="h-3.5 w-3.5 text-[var(--color-attention-fg)] shrink-0" />
                      <span>
                        Recovered unsaved local draft ({recoveredDraft.dirtyFields.length} modified{" "}
                        {recoveredDraft.dirtyFields.length === 1 ? "field" : "fields"}).
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          restoreRecoveredDraft();
                          notify("Restored unsaved draft — click Save to commit.", "info");
                        }}
                        className="px-2.5 py-1 rounded-[3px] bg-[var(--color-accent)] text-[var(--color-fg-on-emphasis)] font-medium hover:opacity-90"
                      >
                        Restore Draft
                      </button>
                      <button
                        type="button"
                        onClick={() => void dismissRecoveredDraft()}
                        className="px-2 py-1 rounded-[3px] text-[var(--color-fg-muted)] hover:text-[var(--color-fg-default)]"
                      >
                        Discard
                      </button>
                    </div>
                  </div>
                )}

                {/* Optimistic Revision Conflict Banner */}
                {saveState === "conflict" && conflictInfo && (
                  <div
                    role="alert"
                    className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[4px] border border-[var(--color-danger-muted)] bg-[var(--color-danger-subtle)] px-3.5 py-2 text-xs"
                  >
                    <div className="flex items-center gap-2 text-[var(--color-fg-default)]">
                      <AlertTriangle className="h-3.5 w-3.5 text-[var(--color-danger-fg)] shrink-0" />
                      <span>{conflictInfo.message}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (activeIncidentId) void loadProject(activeIncidentId);
                        }}
                        className="px-2.5 py-1 rounded-[3px] border border-[var(--color-border-default)] bg-[var(--color-canvas-default)] text-[var(--color-fg-default)] font-medium hover:bg-[var(--color-canvas-subtle)]"
                      >
                        Reload Latest
                      </button>
                      <button
                        type="button"
                        onClick={() => void saveProject({ force: true })}
                        className="px-2.5 py-1 rounded-[3px] bg-[var(--color-danger-emphasis)] text-[var(--color-fg-on-emphasis)] font-medium hover:opacity-90"
                      >
                        Overwrite Mine
                      </button>
                    </div>
                  </div>
                )}

                <ClientErrorBoundary>{children}</ClientErrorBoundary>
              </div>
            </main>

            {/* Right Inspector Column */}
            <div
              id="shell-inspector-col"
              className="lg:row-start-2 lg:col-start-3 lg:row-span-1 relative transition-[width] duration-200 ease-out motion-reduce:transition-none overflow-visible"
              style={{ width: `${inspectorWidthPx}px` }}
            >
              {isRightInspector && (
                <ResizeHandle
                  side="left"
                  currentWidth={inspectorWidth}
                  onResize={setInspectorWidth}
                  onReset={() => setInspectorWidth(360)}
                  ariaLabel="Resize forensic inspector"
                />
              )}
              <RightInspector />
            </div>
          </>
        )}

        {isChromeLessRoute && (
          <main
            id="main-content"
            className={
              pathname === "/login"
                ? "relative min-w-0 w-full overflow-y-auto flex items-center justify-center min-h-screen p-4"
                : "relative min-w-0 w-full min-h-screen flex flex-col"
            }
            role="main"
          >
            <ClientErrorBoundary>{children}</ClientErrorBoundary>
          </main>
        )}
      </div>

      {/* 26px Calibrated Engineering Instrument Status Bar */}
      {!isChromeLessRoute && <WorkbenchStatusBar />}

      {/* Auxiliary Forensic Drawers (Checkpoints Ledger & Engineering Lab Notebook) */}
      {!isChromeLessRoute && <CheckpointDrawer />}
      {!isChromeLessRoute && <LabNotebookDrawer />}

      {/* Unified Project Search & Command Palette (opened via search bar click) */}
      <CommandPalette />

      {/* Dirty-aware Switch Workspace dialog */}
      {!isChromeLessRoute && <SwitchWorkspaceDialog />}

      {/* Portable Archive Export dialog (.zip / v2) */}
      {!isChromeLessRoute && (
        <SessionExportDialog
          open={exportDialogOpen}
          onClose={() => setExportDialogOpen(false)}
          incidentId={activeIncidentId}
        />
      )}

      {/* Actionable Notifications */}
      <NotificationContainer />
    </>
  );
}

export default ShellLayout;
