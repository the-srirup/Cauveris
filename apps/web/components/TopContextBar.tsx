"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Tooltip } from "./ui";
import { useShell } from "@/lib/useShell";
import { useActiveIncident } from "@/lib/useIncident";
import { api } from "@/lib/api";
import { useProjectStore } from "@/lib/stores/useProjectStore";
import { useWorkbenchStore } from "@/lib/stores/useWorkbenchStore";
import { notify } from "./Notification";
import {
  Play,
  Square,
  Menu,
  Search,
  FolderOpen,
  Terminal,
  Sun,
  Moon,
  Check,
  FileArchive,
} from "lucide-react";
import { UserMenu } from "./UserMenu";
import { IncidentSwitcher } from "./workspace/IncidentSwitcher";
import { ActivityFeedButton } from "./workspace/ActivityFeedButton";
import { WorkbenchMenuBar } from "./workbench/WorkbenchMenuBar";

/**
 * The console's top engineering bar.
 *
 * Fixed across the entire top width of the page, above both the left sidebar
 * panel and the main investigation body. Owns:
 * - Desktop engineering menu strip (File · Edit · View · Investigation)
 * - In-place Project Save (PATCH -> <50ms, never triggers a download)
 * - Decoupled Archive Export (.zip -> opens SessionExportDialog)
 * - Inline double-click project rename
 * - Smart dirty-only workspace switch guard & conditional beforeunload
 */
export function TopContextBar() {
  const {
    state: shellState,
    addActivity,
    setNavDrawer,
    setCommandPalette,
    setWorkspacePrompt,
    setIncidentContext,
    openInspector,
    closeInspector,
  } = useShell();
  const { incident, incidentId: activeIncidentId } = useActiveIncident();
  const router = useRouter();

  const activeProject = useProjectStore((s) => s.activeProject);
  const isDirty = useProjectStore((s) => s.isDirty);
  const saveState = useProjectStore((s) => s.saveState);
  const revision = useProjectStore((s) => s.revision);
  const loadProject = useProjectStore((s) => s.loadProject);
  const hydrateFromIncident = useProjectStore((s) => s.hydrateFromIncident);
  const updateField = useProjectStore((s) => s.updateField);
  const saveProject = useProjectStore((s) => s.saveProject);

  const setExportDialogOpen = useWorkbenchStore((s) => s.setExportDialogOpen);

  const [isPipelineMutating, setIsPipelineMutating] = useState(false);
  const [isLightTheme, setIsLightTheme] = useState(false);
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const renameInputRef = useRef<HTMLInputElement>(null);

  const incidentId = shellState.incidentContext?.id || activeIncidentId || incident?.id;
  const projectMatchesIncident = Boolean(
    activeProject && incidentId && activeProject.incident_id === incidentId
  );

  const incidentTitle =
    (projectMatchesIncident ? activeProject?.title : null) ||
    shellState.incidentContext?.title ||
    incident?.title ||
    "No Incident Selected";
  const incidentState =
    shellState.incidentContext?.state ||
    incident?.status ||
    (incidentId ? "LOADED" : "STANDBY");
  const activeStage = shellState.incidentContext?.pipelineStage;
  const backendStatus = shellState.incidentContext?.backendStatus || "online";
  const modelProvider = shellState.incidentContext?.modelProvider || "Local Fixtures";
  const isRunning = incidentState === "RUNNING";
  const isSaving = saveState === "saving";

  useEffect(() => {
    if (typeof document !== "undefined") {
      setIsLightTheme(document.documentElement.classList.contains("light"));
    }
  }, []);

  // Keep useProjectStore hydrated when the active incidentId changes
  useEffect(() => {
    if (!incidentId) return;
    const current = useProjectStore.getState().activeProject;
    if (current && current.incident_id === incidentId) return;
    if (incident && incident.id === incidentId) {
      hydrateFromIncident(incident);
    }
    void loadProject(incidentId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incidentId]);

  // Conditional beforeunload guard: ONLY warn if actual unsaved edits exist
  useEffect(() => {
    if (!isDirty) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isDirty]);

  const handleSaveProject = useCallback(
    async (force = false) => {
      if (!incidentId || useProjectStore.getState().saveState === "saving") return;

      const current = useProjectStore.getState().activeProject;
      if (!current || current.incident_id !== incidentId) {
        if (incident && incident.id === incidentId) {
          hydrateFromIncident(incident);
        } else {
          await loadProject(incidentId);
        }
      }

      const saved = await saveProject({ force });
      if (saved) {
        if (shellState.incidentContext) {
          setIncidentContext?.({
            ...shellState.incidentContext,
            title: saved.title,
          });
        }
        addActivity?.({
          type: "system",
          message: `Saved ${incidentId} (r${saved.revision})`,
          dismissible: true,
        });
        notify(`Saved ${incidentId} (r${saved.revision})`, "success", 2500);
        return;
      }

      const nextState = useProjectStore.getState();
      if (nextState.saveState === "conflict") {
        notify("Project was updated elsewhere. Resolve conflict to save.", "warning", {
          duration: 8000,
          action: {
            label: "Overwrite",
            onClick: () => void handleSaveProject(true),
          },
        });
      } else if (nextState.saveError) {
        notify(nextState.saveError, "error");
      }
    },
    [
      incidentId,
      incident,
      hydrateFromIncident,
      loadProject,
      saveProject,
      shellState.incidentContext,
      setIncidentContext,
      addActivity,
    ]
  );

  // Focus inline rename input when entering rename mode
  useEffect(() => {
    if (isRenaming) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [isRenaming]);

  const startInlineRename = () => {
    if (!incidentId) return;
    setRenameDraft(incidentTitle);
    setIsRenaming(true);
  };

  const commitInlineRename = async () => {
    const trimmed = renameDraft.trim();
    setIsRenaming(false);
    if (!incidentId || !trimmed || trimmed === incidentTitle) return;

    const current = useProjectStore.getState().activeProject;
    if (!current || current.incident_id !== incidentId) {
      hydrateFromIncident(
        incident && incident.id === incidentId
          ? incident
          : { id: incidentId, title: incidentTitle }
      );
    }
    updateField("title", trimmed);
    if (shellState.incidentContext) {
      setIncidentContext?.({ ...shellState.incidentContext, title: trimmed });
    }
    await handleSaveProject(false);
  };

  const handleToggleTheme = () => {
    if (typeof document === "undefined") return;
    const nextIsLight = !isLightTheme;
    const nextTheme = nextIsLight ? "light" : "dark";
    const root = document.documentElement;
    if (nextIsLight) {
      root.classList.add("light");
      root.classList.remove("dark");
      root.setAttribute("data-theme", "light");
      root.style.colorScheme = "light";
    } else {
      root.classList.add("dark");
      root.classList.remove("light");
      root.setAttribute("data-theme", "dark");
      root.style.colorScheme = "dark";
    }
    try {
      const raw = localStorage.getItem("cauveris-settings");
      const current = raw ? JSON.parse(raw) : {};
      localStorage.setItem("cauveris-settings", JSON.stringify({ ...current, theme: nextTheme }));
    } catch {
      // Ignore storage failures
    }
    setIsLightTheme(nextIsLight);
  };

  const statusTitle = activeStage
    ? `${incidentState} — stage: ${activeStage}`
    : incidentState;

  const handleGoToWorkspace = () => {
    if (incidentId && isDirty && typeof setWorkspacePrompt === "function") {
      setWorkspacePrompt(true);
    } else {
      router.push("/workspace");
    }
  };

  const handleTogglePipeline = async () => {
    if (!incidentId || isPipelineMutating) return;
    setIsPipelineMutating(true);
    try {
      if (isRunning) {
        await api.cancel(incidentId);
        if (shellState.incidentContext) {
          setIncidentContext?.({ ...shellState.incidentContext, state: "CANCELLED" });
        }
        window.dispatchEvent(
          new CustomEvent("cauveris:pipeline-state", {
            detail: { incidentId, state: "CANCELLED" },
          })
        );
        addActivity?.({
          type: "warning",
          message: `Cancelled investigation pipeline for ${incidentId}`,
          dismissible: true,
        });
        notify("Cancellation signal dispatched.", "info");
      } else {
        await api.reconstruct(incidentId);
        if (shellState.incidentContext) {
          setIncidentContext?.({ ...shellState.incidentContext, state: "RUNNING" });
        }
        window.dispatchEvent(
          new CustomEvent("cauveris:pipeline-state", {
            detail: { incidentId, state: "RUNNING" },
          })
        );
        addActivity?.({
          type: "pipeline",
          message: `Started autonomous pipeline for ${incidentId}`,
          dismissible: true,
        });
        notify("Autonomous pipeline started.", "info");
      }
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Pipeline action failed.", "error");
    } finally {
      setIsPipelineMutating(false);
    }
  };

  const handleToggleConsole = () => {
    if (shellState.inspectorOpen) {
      closeInspector?.();
    } else {
      openInspector?.("evidence", { mode: "evidence" }, shellState.inspectorDockPosition || "bottom");
    }
  };

  return (
    <header
      className="fixed top-0 left-0 right-0 z-[25] h-[var(--topbar-height,54px)] bg-[var(--surface-well,var(--color-canvas-inset))] px-3 sm:px-4 flex items-center justify-between font-sans select-none"
      role="banner"
      aria-label="Incident context and global actions"
    >
      {/* Left: Mobile menu toggle + Brand + Desktop Menu Bar + Project Switcher */}
      <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1 sm:flex-initial" aria-label="Incident identity">
        <button
          onClick={() => setNavDrawer(!shellState.isNavDrawerOpen)}
          className="p-1.5 rounded-[var(--radius-sm,4px)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg-default)] hover:bg-[var(--color-canvas-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] lg:hidden shrink-0"
          aria-label="Toggle navigation menu"
        >
          <Menu className="h-5 w-5" />
        </button>

        {/* Brand Mark */}
        <Tooltip content="Return to Project Studio Hub" position="bottom">
          <button
            type="button"
            onClick={handleGoToWorkspace}
            className="hidden lg:flex items-center gap-2 pr-1.5 rounded-[var(--radius-sm,4px)] hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] shrink-0"
            aria-label="Cauveris Workspace Home"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-accent)] text-[var(--color-fg-on-emphasis)] shadow-[var(--shadow-sm)] ring-1 ring-[var(--color-accent-hover)]/30">
              <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2.2} viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7Z" />
              </svg>
            </span>
            <span className="text-base font-semibold tracking-tight text-[var(--color-fg-default)]">
              Cauveris
            </span>
          </button>
        </Tooltip>

        {/* Desktop Engineering Menu Strip */}
        <WorkbenchMenuBar
          incidentId={incidentId}
          onSaveProject={() => handleSaveProject(false)}
          onStartRename={startInlineRename}
          onOpenWorkspaceHub={handleGoToWorkspace}
          onTogglePipeline={handleTogglePipeline}
          isRunning={isRunning}
        />

        {/* Project Switcher / Inline Rename */}
        <div className="flex items-center gap-2 min-w-0">
          {isRenaming ? (
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-mono text-[var(--color-fg-muted)] shrink-0">
                {incidentId}
              </span>
              <input
                ref={renameInputRef}
                type="text"
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                onBlur={() => void commitInlineRename()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void commitInlineRename();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setIsRenaming(false);
                  }
                }}
                aria-label="Rename active project"
                className="h-8 w-44 sm:w-60 px-2.5 rounded-[var(--radius-sm,4px)] bg-[var(--surface-card,var(--color-canvas-default))] ring-2 ring-[var(--color-accent)]/75 text-xs font-semibold text-[var(--color-fg-default)] focus:outline-none"
              />
            </div>
          ) : (
            <div
              onDoubleClick={startInlineRename}
              title={incidentId ? "Double-click to rename project" : undefined}
              className="flex items-center gap-1.5 min-w-0"
            >
              <IncidentSwitcher
                activeId={incidentId}
                activeTitle={incidentTitle}
                onOpenWorkspaceHub={handleGoToWorkspace}
              />
              {incidentId && isDirty && (
                <span
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[3px] text-[10px] font-mono font-medium bg-[var(--color-attention-muted)] text-[var(--color-attention-fg)] shrink-0"
                  title="Unsaved project edits — click Save to commit"
                  data-testid="dirty-indicator"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-attention-fg)]" />
                  <span className="hidden sm:inline">Unsaved</span>
                </span>
              )}
              {incidentId && !isDirty && saveState === "saved" && (
                <span
                  className="hidden xl:inline-flex items-center gap-1 text-[11px] font-mono text-[var(--color-success-fg)] shrink-0"
                  title={`Saved at revision r${revision}`}
                  data-testid="saved-indicator"
                >
                  <Check className="h-3 w-3" />
                  <span>r{revision}</span>
                </span>
              )}
            </div>
          )}

          {Boolean(incident?.is_demonstration || shellState.incidentContext?.isDemonstration) && (
            <Badge variant="warning" size="sm" className="shrink-0 font-medium">
              SAMPLE DATA
            </Badge>
          )}

          {/* Pipeline status readout */}
          <span title={statusTitle}>
            <Badge
              variant={isRunning ? "primary" : incidentState === "ERROR" ? "danger" : "default"}
              dot
              size="sm"
              className="shrink-0 hidden md:inline-flex"
            >
              {incidentState}
            </Badge>
            {activeStage && <span className="sr-only">{activeStage}</span>}
          </span>
        </div>
      </div>

      {/* Center: Project Search Bar — opens the search & action palette on click */}
      <div className="hidden md:flex items-center flex-1 max-w-md mx-4">
        <button
          type="button"
          onClick={() => setCommandPalette(true)}
          className="w-full h-8.5 flex items-center justify-between px-3 rounded-[var(--radius-sm,4px)] bg-[var(--surface-card,var(--color-canvas-default))] hover:bg-[var(--surface-tile)] shadow-[var(--elevation-tile)] text-xs text-[var(--color-fg-muted)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
          aria-label="Open command palette"
        >
          <span className="flex items-center gap-2 truncate">
            <Search className="h-3.5 w-3.5 text-[var(--color-fg-subtle)] shrink-0" aria-hidden="true" />
            <span>Search evidence, events, hypotheses, or actions...</span>
          </span>
        </button>
      </div>

      {/* Right: Actions, System Status & User Menu */}
      <div className="flex items-center gap-2 shrink-0" aria-label="System status and global actions">
        {/* Live Backend Health Indicator */}
        <Tooltip content={`Backend: ${backendStatus} • Provider: ${modelProvider}`} position="bottom">
          <button
            type="button"
            onClick={() => router.push("/settings")}
            className="hidden xl:inline-flex items-center gap-1.5 h-8.5 px-2.5 rounded-[var(--radius-sm,4px)] text-xs text-[var(--color-fg-muted)] hover:text-[var(--color-fg-default)] hover:bg-[var(--color-canvas-muted)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            aria-label={`System status: ${backendStatus}`}
          >
            <span
              className={`h-2 w-2 rounded-full shrink-0 ${
                backendStatus === "online"
                  ? "bg-[var(--color-success-fg,#3fb950)]"
                  : backendStatus === "degraded"
                    ? "bg-[var(--color-attention-fg,#d29922)]"
                    : "bg-[var(--color-danger-fg,#f85149)]"
              }`}
            />
            <span className="capitalize">{backendStatus}</span>
          </button>
        </Tooltip>

        <div className="hidden sm:block">
          <ActivityFeedButton />
        </div>

        <Tooltip content={isLightTheme ? "Switch to dark theme" : "Switch to light theme"} position="bottom">
          <button
            type="button"
            onClick={handleToggleTheme}
            className="hidden sm:inline-flex items-center justify-center h-8.5 w-8.5 rounded-[var(--radius-sm,4px)] bg-[var(--color-canvas-muted)]/65 dark:bg-[var(--color-canvas-muted)] text-[var(--color-fg-default)] hover:bg-[var(--color-canvas-muted)] dark:hover:bg-[var(--color-border-default)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            aria-label={isLightTheme ? "Switch to dark theme" : "Switch to light theme"}
          >
            {isLightTheme ? (
              <Moon className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Sun className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </Tooltip>

        <Tooltip content={shellState.inspectorOpen ? "Close forensic console" : "Open forensic console"} position="bottom">
          <button
            type="button"
            onClick={handleToggleConsole}
            className={`hidden sm:inline-flex items-center justify-center h-8.5 w-8.5 rounded-[var(--radius-sm,4px)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
              shellState.inspectorOpen
                ? "bg-[var(--color-accent-muted)] text-[var(--color-accent-fg)]"
                : "bg-[var(--color-canvas-muted)]/65 dark:bg-[var(--color-canvas-muted)] text-[var(--color-fg-default)] hover:bg-[var(--color-canvas-muted)] dark:hover:bg-[var(--color-border-default)]"
            }`}
            aria-label="Toggle forensic console"
            aria-pressed={Boolean(shellState.inspectorOpen)}
          >
            <Terminal className="h-4 w-4" aria-hidden="true" />
          </button>
        </Tooltip>

        {/* In-Place Project Save */}
        {incidentId && (
          <Tooltip content={isDirty ? "Save project changes in-place" : "All project changes saved"} position="bottom">
            <Button
              variant={isDirty ? "primary" : "outline"}
              size="sm"
              onClick={() => void handleSaveProject(false)}
              loading={isSaving}
              loadingText="Saving..."
              className="h-8.5 text-xs font-medium"
              leadingIcon={isSaving ? undefined : <Check className="h-3.5 w-3.5" />}
              aria-label="Save project"
            >
              <span className="hidden md:inline">{isDirty ? "Save ●" : "Saved"}</span>
            </Button>
          </Tooltip>
        )}

        {/* Export Portable Archive (.zip) */}
        {incidentId && (
          <Tooltip content="Export portable project archive (.zip)" position="bottom">
            <button
              type="button"
              onClick={() => setExportDialogOpen(true)}
              className="hidden sm:inline-flex items-center justify-center h-8.5 w-8.5 rounded-[var(--radius-sm,4px)] bg-[var(--color-canvas-muted)]/65 dark:bg-[var(--color-canvas-muted)] text-[var(--color-fg-default)] hover:bg-[var(--color-canvas-muted)] dark:hover:bg-[var(--color-border-default)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
              aria-label="Export session archive"
            >
              <FileArchive className="h-4 w-4" aria-hidden="true" />
            </button>
          </Tooltip>
        )}

        <Tooltip content="Return to Project Studio Hub" position="bottom">
          <Button
            variant="outline"
            size="sm"
            onClick={handleGoToWorkspace}
            className="h-8.5 text-xs font-medium"
            leadingIcon={<FolderOpen className="h-3.5 w-3.5" />}
            aria-label="Back to workspace"
          >
            <span className="hidden md:inline">Workspace</span>
          </Button>
        </Tooltip>

        {incidentId && (
          <Tooltip content={isRunning ? "Stop active pipeline" : "Run autonomous reconstruction pipeline"} position="bottom">
            <Button
              variant={isRunning ? "danger" : "primary"}
              size="sm"
              onClick={() => void handleTogglePipeline()}
              loading={isPipelineMutating}
              className="h-8.5 text-xs font-medium"
              leadingIcon={
                isPipelineMutating ? undefined : isRunning ? (
                  <Square className="h-3.5 w-3.5 fill-current" />
                ) : (
                  <Play className="h-3.5 w-3.5 fill-current" />
                )
              }
              aria-label={isRunning ? "Stop investigation pipeline" : "Run investigation pipeline"}
            >
              <span className="hidden sm:inline">{isRunning ? "Stop" : "Run"}</span>
            </Button>
          </Tooltip>
        )}

        <div
          role="progressbar"
          aria-label="Evidence coverage"
          aria-valuenow={shellState.incidentContext?.evidenceCoverage ?? 0}
          aria-valuemin={0}
          aria-valuemax={100}
          className="hidden"
        />

        <span className="sr-only">{modelProvider}</span>
        {shellState.incidentContext?.processingMode && (
          <span className="sr-only">
            {shellState.incidentContext.processingMode.charAt(0).toUpperCase() +
              shellState.incidentContext.processingMode.slice(1)}
          </span>
        )}

        <UserMenu />
      </div>
    </header>
  );
}
