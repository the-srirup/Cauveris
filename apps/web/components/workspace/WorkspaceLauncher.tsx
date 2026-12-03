"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  Bookmark,
  BookOpen,
  Copy,
  Download,
  Edit2,
  FileArchive,
  FileText,
  FolderOpen,
  History,
  Info,
  LayoutGrid,
  List,
  Loader2,
  MoreHorizontal,
  Pin,
  Play,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api, type Incident } from "@/lib/api";
import { projectApi } from "@/lib/projectApi";
import { exportAndDownloadSession } from "@/lib/sessionDownload";
import { Badge, Button, Dialog } from "@/components/ui";
import { NotificationContainer, notify } from "@/components/Notification";
import { useActiveIncident } from "@/lib/useIncident";
import { WorkspaceShell } from "./WorkspaceShell";

type StudioFilter = "all" | "pinned" | "running" | "samples" | "archived" | "trash";
type ViewMode = "table" | "grid";
type SortMode = "updated_desc" | "created_desc" | "severity_desc" | "title_asc";

const SEVERITY_RANK: Record<string, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

const PIPELINE_STEPS = ["Intake", "Timeline", "Causality", "Sim", "Patch", "Verify"] as const;

function computeStageFill(status?: string): { filled: number; running: boolean; failed: boolean } {
  const s = (status || "").toUpperCase();
  if (s === "SUCCESS" || s === "COMPLETED" || s === "VERIFIED") {
    return { filled: 6, running: false, failed: false };
  }
  if (s === "RUNNING" || s === "IN_PROGRESS") {
    return { filled: 3, running: true, failed: false };
  }
  if (s === "DEGRADED" || s === "PARTIAL") {
    return { filled: 4, running: false, failed: false };
  }
  if (s === "FAILED" || s === "ERROR") {
    return { filled: 2, running: false, failed: true };
  }
  if (s === "OBSERVED" || s === "LOADED" || s === "IDLE") {
    return { filled: 1, running: false, failed: false };
  }
  return { filled: 0, running: false, failed: false };
}

function MiniPipelineStrip({ status }: { status?: string }) {
  const { filled, running, failed } = computeStageFill(status);
  return (
    <div
      className="flex items-center gap-0.5"
      title={`Pipeline status: ${status || "OBSERVED"}`}
      aria-label={`Pipeline status ${status || "OBSERVED"}`}
    >
      {PIPELINE_STEPS.map((step, idx) => {
        const isDone = idx < filled;
        const isActive = running && idx === filled;
        const isFailed = failed && idx === filled;
        return (
          <span
            key={step}
            title={step}
            className={`h-1.5 w-3.5 rounded-[2px] transition-colors ${
              isFailed
                ? "bg-[var(--signal-failure)]"
                : isActive
                  ? "bg-[var(--signal-derived)] animate-pulse"
                  : isDone
                    ? "bg-[var(--signal-verified)]"
                    : "bg-[var(--color-border-muted)]"
            }`}
          />
        );
      })}
    </div>
  );
}

function formatRelativeDate(iso?: string | null): string {
  if (!iso) return "—";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "—";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 86400 * 7) return `${Math.floor(diffSec / 86400)}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/**
 * Project Studio Hub — Engineering Workbench Launcher (`/workspace`).
 *
 * Manages the full lifecycle of all Cauveris projects: create, benchmark,
 * import `.zip` archive (click or full-viewport drag-and-drop), filter by
 * Pinned / Running / Samples / Archived / Trash / Tags, switch Grid vs. Table
 * views, quick-peek metadata, and perform non-destructive CRUD with Undo.
 */
export function WorkspaceLauncher() {
  const router = useRouter();
  const { setIncidentId } = useActiveIncident();
  const sessionFileInputRef = useRef<HTMLInputElement>(null);

  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [trashedIncidents, setTrashedIncidents] = useState<Incident[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isCreatingSample, setIsCreatingSample] = useState(false);
  const [isImportingSession, setIsImportingSession] = useState(false);
  const [isDraggingSession, setIsDraggingSession] = useState(false);
  const [windowDragActive, setWindowDragActive] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Studio filter, search, sort & view state
  const [activeFilter, setActiveFilter] = useState<StudioFilter>("all");
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [severityFilter, setSeverityFilter] = useState<string>("all");
  const [environmentFilter, setEnvironmentFilter] = useState<string>("all");
  const [sortMode, setSortMode] = useState<SortMode>("updated_desc");
  const [viewMode, setViewMode] = useState<ViewMode>("table");

  // Quick-peek inspector & context menus
  const [peekId, setPeekId] = useState<string | null>(null);
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Rename & permanent delete modals
  const [renameTarget, setRenameTarget] = useState<Incident | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [purgeTarget, setPurgeTarget] = useState<Incident | null>(null);

  useEffect(() => {
    try {
      if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
        window.scrollTo(0, 0);
      }
    } catch {
      // Ignore jsdom not-implemented scrollTo
    }
  }, []);

  // Close open row action menu on outside click / Escape
  useEffect(() => {
    if (!menuOpenId) return;
    const onDown = () => setMenuOpenId(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpenId(null);
    };
    window.addEventListener("click", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpenId]);

  const loadProjects = useCallback(async (includeTrash = false) => {
    setIsLoading(true);
    try {
      const result = await api.list();
      setIncidents(result?.incidents ?? []);
      setError(null);
      if (includeTrash) {
        try {
          const trashRes = await api.list({ trashed: true });
          setTrashedIncidents(trashRes?.incidents ?? []);
        } catch {
          setTrashedIncidents([]);
        }
      }
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : "The project inventory could not be loaded."
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProjects(activeFilter === "trash");
  }, [loadProjects, activeFilter]);

  const openIncident = (incidentId: string) => {
    setIncidentId(incidentId);
    router.push("/");
  };

  const loadSample = async () => {
    setIsCreatingSample(true);
    setError(null);
    try {
      const created = await api.create(true);
      openIncident(created.incident_id);
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "The sample benchmark could not be loaded."
      );
      setIsCreatingSample(false);
    }
  };

  const handleSessionFile = useCallback(
    async (file: File | undefined | null) => {
      if (!file) return;
      if (!file.name.toLowerCase().endsWith(".zip")) {
        setError("A session package must be a valid .zip archive exported from Cauveris.");
        return;
      }

      setIsImportingSession(true);
      setError(null);
      try {
        const result = await api.importSession(file);
        notify(`Imported project ${result.incident_id}`, "success");
        openIncident(result.incident_id);
      } catch (err: unknown) {
        setError(
          err instanceof Error ? err.message : "The session package could not be restored."
        );
      } finally {
        setIsImportingSession(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  // Full-viewport .zip drag-and-drop overlay
  useEffect(() => {
    let dragCounter = 0;
    const onDragEnter = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes("Files")) {
        dragCounter += 1;
        setWindowDragActive(true);
      }
    };
    const onDragLeave = () => {
      dragCounter = Math.max(0, dragCounter - 1);
      if (dragCounter === 0) setWindowDragActive(false);
    };
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes("Files")) {
        e.preventDefault();
      }
    };
    const onDrop = (e: DragEvent) => {
      dragCounter = 0;
      setWindowDragActive(false);
      const file = e.dataTransfer?.files?.[0];
      if (file && file.name.toLowerCase().endsWith(".zip")) {
        e.preventDefault();
        void handleSessionFile(file);
      }
    };
    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, [handleSessionFile]);

  // Project CRUD actions
  const handleTogglePin = async (inc: Incident) => {
    setBusyId(inc.id);
    try {
      const nextPinned = !inc.pinned;
      await projectApi.patchProject(inc.id, { pinned: nextPinned });
      setIncidents((prev) =>
        prev.map((item) => (item.id === inc.id ? { ...item, pinned: nextPinned } : item))
      );
      notify(nextPinned ? `Pinned ${inc.id}` : `Unpinned ${inc.id}`, "success", 2500);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Could not update pin state.", "error");
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleArchive = async (inc: Incident) => {
    setBusyId(inc.id);
    try {
      const nextArchived = !inc.archived;
      await projectApi.patchProject(inc.id, { archived: nextArchived });
      setIncidents((prev) =>
        prev.map((item) => (item.id === inc.id ? { ...item, archived: nextArchived } : item))
      );
      notify(nextArchived ? `Archived ${inc.id}` : `Restored ${inc.id} from archive`, "info", {
        action: {
          label: "Undo",
          onClick: async () => {
            await projectApi.patchProject(inc.id, { archived: !nextArchived });
            void loadProjects(false);
          },
        },
      });
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Could not update archive state.", "error");
    } finally {
      setBusyId(null);
    }
  };

  const handleDuplicate = async (inc: Incident) => {
    setBusyId(inc.id);
    try {
      const res = await projectApi.duplicateProject(inc.id, {
        title: `${inc.title} (Copy)`,
      });
      notify(`Duplicated as ${res.incident_id}`, "success");
      await loadProjects(false);
      setPeekId(res.incident_id);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Could not duplicate project.", "error");
    } finally {
      setBusyId(null);
    }
  };

  const handleExportArchive = async (inc: Incident) => {
    setBusyId(inc.id);
    try {
      await exportAndDownloadSession(inc.id, 2);
      notify(`Exported ${inc.id} archive (.zip)`, "success");
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Could not export archive.", "error");
    } finally {
      setBusyId(null);
    }
  };

  const handleTrash = async (inc: Incident) => {
    setBusyId(inc.id);
    try {
      await projectApi.deleteProject(inc.id, false);
      setIncidents((prev) => prev.filter((item) => item.id !== inc.id));
      if (peekId === inc.id) setPeekId(null);
      notify(`Moved ${inc.id} to Trash`, "info", {
        duration: 7000,
        action: {
          label: "Undo",
          onClick: async () => {
            await projectApi.restoreProject(inc.id);
            notify(`Restored ${inc.id} from Trash`, "success", 2500);
            void loadProjects(activeFilter === "trash");
          },
        },
      });
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Could not move project to Trash.", "error");
    } finally {
      setBusyId(null);
    }
  };

  const handleRestoreFromTrash = async (inc: Incident) => {
    setBusyId(inc.id);
    try {
      await projectApi.restoreProject(inc.id);
      setTrashedIncidents((prev) => prev.filter((item) => item.id !== inc.id));
      notify(`Restored ${inc.id} to Active Projects`, "success");
      void loadProjects(true);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Could not restore project.", "error");
    } finally {
      setBusyId(null);
    }
  };

  const handlePermanentDelete = async () => {
    if (!purgeTarget) return;
    const target = purgeTarget;
    setBusyId(target.id);
    try {
      await projectApi.deleteProject(target.id, true);
      setTrashedIncidents((prev) => prev.filter((item) => item.id !== target.id));
      if (peekId === target.id) setPeekId(null);
      notify(`Permanently deleted ${target.id}`, "warning");
      setPurgeTarget(null);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Permanent deletion failed.", "error");
    } finally {
      setBusyId(null);
    }
  };

  const handleCommitRename = async () => {
    if (!renameTarget) return;
    const trimmed = renameValue.trim();
    if (!trimmed || trimmed === renameTarget.title) {
      setRenameTarget(null);
      return;
    }
    setBusyId(renameTarget.id);
    try {
      await projectApi.patchProject(renameTarget.id, { title: trimmed });
      setIncidents((prev) =>
        prev.map((item) => (item.id === renameTarget.id ? { ...item, title: trimmed } : item))
      );
      notify(`Renamed ${renameTarget.id}`, "success", 2500);
      setRenameTarget(null);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : "Could not rename project.", "error");
    } finally {
      setBusyId(null);
    }
  };

  // Counts & tag index
  const activeOnly = useMemo(() => incidents.filter((i) => !i.archived), [incidents]);
  const counts = useMemo(
    () => ({
      all: activeOnly.length,
      pinned: activeOnly.filter((i) => i.pinned).length,
      running: activeOnly.filter((i) =>
        ["RUNNING", "IN_PROGRESS"].includes(String(i.pipeline_state || i.status || "").toUpperCase())
      ).length,
      samples: activeOnly.filter((i) => i.is_demonstration).length,
      archived: incidents.filter((i) => i.archived).length,
      trash: trashedIncidents.length,
    }),
    [activeOnly, incidents, trashedIncidents]
  );

  const allTags = useMemo(() => {
    const tagMap = new Map<string, number>();
    for (const inc of activeOnly) {
      for (const tag of inc.tags || []) {
        tagMap.set(tag, (tagMap.get(tag) || 0) + 1);
      }
    }
    return Array.from(tagMap.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 12);
  }, [activeOnly]);

  // Filtered & sorted inventory (NO 8-item truncation!)
  const visibleProjects = useMemo(() => {
    const base =
      activeFilter === "trash"
        ? trashedIncidents
        : activeFilter === "archived"
          ? incidents.filter((i) => i.archived)
          : activeFilter === "pinned"
            ? activeOnly.filter((i) => i.pinned)
            : activeFilter === "running"
              ? activeOnly.filter((i) =>
                  ["RUNNING", "IN_PROGRESS"].includes(
                    String(i.pipeline_state || i.status || "").toUpperCase()
                  )
                )
              : activeFilter === "samples"
                ? activeOnly.filter((i) => i.is_demonstration)
                : activeOnly;

    const q = searchQuery.trim().toLowerCase();
    const filtered = base.filter((item) => {
      if (selectedTag && !(item.tags || []).some((t) => t.toLowerCase() === selectedTag.toLowerCase())) {
        return false;
      }
      if (severityFilter !== "all" && String(item.severity || "").toLowerCase() !== severityFilter) {
        return false;
      }
      if (
        environmentFilter !== "all" &&
        String(item.environment || "").toLowerCase() !== environmentFilter
      ) {
        return false;
      }
      if (q) {
        const hay = [
          item.id,
          item.title,
          item.description || "",
          item.system_name || "",
          (item.tags || []).join(" "),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sorted = [...filtered];
    sorted.sort((a, b) => {
      if (activeFilter !== "trash" && Boolean(a.pinned) !== Boolean(b.pinned)) {
        return a.pinned ? -1 : 1;
      }
      if (sortMode === "title_asc") {
        return (a.title || "").localeCompare(b.title || "");
      }
      if (sortMode === "severity_desc") {
        const diff =
          (SEVERITY_RANK[String(b.severity || "").toLowerCase()] || 0) -
          (SEVERITY_RANK[String(a.severity || "").toLowerCase()] || 0);
        if (diff !== 0) return diff;
      }
      if (sortMode === "created_desc") {
        return String(b.created_at || "").localeCompare(String(a.created_at || ""));
      }
      return String(b.updated_at || b.created_at || "").localeCompare(
        String(a.updated_at || a.created_at || "")
      );
    });
    return sorted;
  }, [
    activeFilter,
    trashedIncidents,
    incidents,
    activeOnly,
    selectedTag,
    severityFilter,
    environmentFilter,
    searchQuery,
    sortMode,
  ]);

  const peekProject = useMemo(() => {
    if (!peekId) return null;
    return (
      visibleProjects.find((p) => p.id === peekId) ||
      incidents.find((p) => p.id === peekId) ||
      trashedIncidents.find((p) => p.id === peekId) ||
      null
    );
  }, [peekId, visibleProjects, incidents, trashedIncidents]);

  return (
    <WorkspaceShell
      title="Project Studio"
      subtitle="Create, organize, search, and resume engineering investigations."
      contentClassName="flex-1 mx-auto w-full max-w-[1400px] px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6"
    >
      {/* Hidden file input for Session Package import */}
      <input
        ref={sessionFileInputRef}
        type="file"
        accept=".zip,application/zip"
        className="sr-only"
        aria-label="Choose a session package file"
        onChange={(e) => {
          void handleSessionFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />

      {/* Full-Viewport Drag-and-Drop Overlay */}
      {windowDragActive && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--color-canvas)]/85 backdrop-blur-xs pointer-events-none"
          aria-live="polite"
        >
          <div className="rounded-[var(--radius-xl,12px)] border-2 border-dashed border-[var(--color-accent)] bg-[var(--surface-card)] px-10 py-8 text-center shadow-[var(--shadow-lg)]">
            <FileArchive className="mx-auto h-10 w-10 text-[var(--color-accent-fg)]" />
            <p className="mt-3 text-base font-semibold text-[var(--color-fg-default)]">
              Drop .zip session package to import
            </p>
            <p className="mt-1 text-xs text-[var(--color-fg-muted)]">
              Supports cauveris-session/v1 and cauveris-session/v2 verified archives
            </p>
          </div>
        </div>
      )}

      {/* --- Studio Header & 3 Core Entry Cards --- */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--color-fg-default)]">
            Project Studio
          </h1>
          <p className="mt-0.5 text-xs sm:text-sm text-[var(--color-fg-muted)]">
            Open an active investigation, start from an engineering blueprint, or import a verified archive.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium bg-[var(--surface-card)] shadow-[var(--elevation-tile)] text-[var(--color-fg-muted)]">
            <span className="h-2 w-2 rounded-full bg-[var(--signal-verified)]" />
            {counts.all} active {counts.all === 1 ? "project" : "projects"}
          </span>
        </div>
      </div>

      {error && (
        <div
          className="rounded-[var(--radius-md,6px)] border border-[var(--color-danger-muted)] bg-[var(--color-danger-subtle)] px-4 py-3 text-xs text-[var(--color-danger-fg)]"
          role="alert"
        >
          {error}
        </div>
      )}

      {/* Compact 3-Card Launchpad Strip */}
      <section aria-labelledby="workspace-actions-heading" className="grid gap-3 sm:grid-cols-3">
        <h2 id="workspace-actions-heading" className="sr-only">
          Start an Investigation
        </h2>

        {/* Card 1: New Incident */}
        <button
          type="button"
          onClick={() => router.push("/workspace/new")}
          aria-label="New incident"
          className="group flex items-start gap-3.5 rounded-[var(--radius-lg,8px)] bg-[var(--surface-card)] p-4 text-left shadow-[var(--elevation-card)] ring-1 ring-[var(--color-accent)]/25 transition-all hover:bg-[var(--surface-tile)] hover:ring-[var(--color-accent)]/55"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-md,6px)] bg-[var(--color-accent)] text-[var(--color-fg-on-emphasis)]">
            <Plus className="h-4.5 w-4.5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[var(--color-fg-default)] group-hover:text-[var(--color-accent-fg)]">
                New incident
              </h3>
              <ArrowRight className="h-3.5 w-3.5 text-[var(--color-accent-fg)] transition-transform group-hover:translate-x-0.5" />
            </div>
            <p className="mt-0.5 text-xs text-[var(--color-fg-muted)] line-clamp-2">
              Upload an archive, connect Git/PyPI/npm, or start from an engineering template.
            </p>
          </div>
        </button>

        {/* Card 2: Load Sample Benchmark */}
        <button
          type="button"
          onClick={loadSample}
          disabled={isCreatingSample}
          aria-label="Load golden incident"
          className="group flex items-start gap-3.5 rounded-[var(--radius-lg,8px)] bg-[var(--surface-card)] p-4 text-left shadow-[var(--elevation-card)] transition-all hover:bg-[var(--surface-tile)] disabled:opacity-60"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-md,6px)] bg-[var(--surface-tile)] text-[var(--color-fg-default)]">
            {isCreatingSample ? (
              <Loader2 className="h-4.5 w-4.5 animate-spin text-[var(--color-accent)]" />
            ) : (
              <Sparkles className="h-4.5 w-4.5" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[var(--color-fg-default)]">
                Load sample benchmark
              </h3>
              <Badge variant="muted" size="sm">
                Ground Truth
              </Badge>
            </div>
            <p className="mt-0.5 text-xs text-[var(--color-fg-muted)] line-clamp-2">
              Worked warehouse AMR thermal failure with verified causal ground truth.
            </p>
          </div>
        </button>

        {/* Card 3: Resume Saved Session Package */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDraggingSession(true);
          }}
          onDragLeave={() => setIsDraggingSession(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDraggingSession(false);
            void handleSessionFile(e.dataTransfer.files?.[0]);
          }}
          onClick={() => sessionFileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              sessionFileInputRef.current?.click();
            }
          }}
          aria-label="Resume saved session package (.zip)"
          className={`group flex items-start gap-3.5 rounded-[var(--radius-lg,8px)] p-4 text-left shadow-[var(--elevation-card)] cursor-pointer transition-all ${
            isDraggingSession
              ? "ring-2 ring-[var(--color-accent)] bg-[var(--color-accent-subtle)]"
              : "bg-[var(--surface-card)] hover:bg-[var(--surface-tile)]"
          }`}
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-md,6px)] bg-[var(--surface-tile)] text-[var(--color-fg-default)]">
            {isImportingSession ? (
              <Loader2 className="h-4.5 w-4.5 animate-spin text-[var(--color-accent)]" />
            ) : (
              <Upload className="h-4.5 w-4.5" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[var(--color-fg-default)]">
                Resume saved session
              </h3>
              <Badge variant="muted" size="sm">
                .zip
              </Badge>
            </div>
            <p className="mt-0.5 text-xs text-[var(--color-fg-muted)] line-clamp-2">
              {isImportingSession
                ? "Verifying checksums and restoring..."
                : "Drop a cauveris-session v1/v2 archive anywhere or click to browse."}
            </p>
          </div>
        </div>
      </section>

      {/* --- 3-Column Studio Body: Filter Rail | Project Inventory | Quick-Peek --- */}
      <div className="grid grid-cols-1 lg:grid-cols-[210px_minmax(0,1fr)] xl:grid-cols-[210px_minmax(0,1fr)_auto] gap-5 items-start">
        {/* Left Studio Filter Rail */}
        <aside aria-label="Project filters" className="space-y-4">
          <nav className="rounded-[var(--radius-lg,8px)] bg-[var(--surface-card)] p-2 shadow-[var(--elevation-card)] space-y-0.5">
            {(
              [
                { id: "all", label: "All Projects", icon: FolderOpen, count: counts.all },
                { id: "pinned", label: "Pinned", icon: Pin, count: counts.pinned },
                { id: "running", label: "Running", icon: Play, count: counts.running },
                { id: "samples", label: "Benchmarks", icon: Sparkles, count: counts.samples },
                { id: "archived", label: "Archived", icon: Archive, count: counts.archived },
                { id: "trash", label: "Trash", icon: Trash2, count: counts.trash },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = activeFilter === item.id && !selectedTag;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveFilter(item.id);
                    setSelectedTag(null);
                  }}
                  aria-current={active ? "page" : undefined}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-sm,4px)] text-xs font-medium transition-colors ${
                    active
                      ? "bg-[var(--color-accent-subtle)] text-[var(--color-accent-fg)]"
                      : "text-[var(--color-fg-muted)] hover:bg-[var(--surface-tile)] hover:text-[var(--color-fg-default)]"
                  }`}
                >
                  <span className="flex items-center gap-2 truncate">
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  <span className="font-mono text-[11px] text-[var(--color-fg-subtle)]">
                    {item.count}
                  </span>
                </button>
              );
            })}
          </nav>

          {/* Dynamic Tag Filters */}
          {allTags.length > 0 && (
            <div className="rounded-[var(--radius-lg,8px)] bg-[var(--surface-card)] p-3 shadow-[var(--elevation-card)] space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-fg-subtle)] flex items-center gap-1.5">
                  <Tag className="h-3 w-3" />
                  Tags
                </span>
                {selectedTag && (
                  <button
                    type="button"
                    onClick={() => setSelectedTag(null)}
                    className="text-[11px] text-[var(--color-accent-fg)] hover:underline"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {allTags.map(([tag, count]) => {
                  const isSel = selectedTag === tag;
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => {
                        setActiveFilter("all");
                        setSelectedTag(isSel ? null : tag);
                      }}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono transition-colors ${
                        isSel
                          ? "bg-[var(--color-accent)] text-[var(--color-fg-on-emphasis)]"
                          : "bg-[var(--surface-tile)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg-default)]"
                      }`}
                    >
                      <span>{tag}</span>
                      <span className="opacity-70">{count}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </aside>

        {/* Center: Search/Filter Toolbar + Project Table or Grid */}
        <section aria-labelledby="workspace-recent-heading" className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-[var(--radius-lg,8px)] bg-[var(--surface-card)] p-2.5 shadow-[var(--elevation-card)]">
            <div className="flex items-center gap-2 flex-1 min-w-[200px]">
              <h2 id="workspace-recent-heading" className="sr-only">
                Recent Investigations
              </h2>
              <div className="relative flex-1">
                <Search className="h-3.5 w-3.5 text-[var(--color-fg-subtle)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search projects by ID, title, system, or tag..."
                  aria-label="Search projects"
                  className="w-full h-8 pl-8 pr-7 rounded-[var(--radius-sm,4px)] bg-[var(--surface-well)] text-xs text-[var(--color-fg-default)] placeholder:text-[var(--color-fg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    aria-label="Clear project search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--color-fg-subtle)] hover:text-[var(--color-fg-default)]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={severityFilter}
                onChange={(e) => setSeverityFilter(e.target.value)}
                aria-label="Filter by severity"
                className="h-8 px-2 rounded-[var(--radius-sm,4px)] bg-[var(--surface-well)] text-xs text-[var(--color-fg-default)] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
              >
                <option value="all">All severities</option>
                <option value="critical">Critical</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>

              <select
                value={environmentFilter}
                onChange={(e) => setEnvironmentFilter(e.target.value)}
                aria-label="Filter by environment"
                className="h-8 px-2 rounded-[var(--radius-sm,4px)] bg-[var(--surface-well)] text-xs text-[var(--color-fg-default)] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
              >
                <option value="all">All environments</option>
                <option value="warehouse">Warehouse</option>
                <option value="outdoor">Outdoor</option>
                <option value="lab">Lab</option>
                <option value="simulation">Simulation</option>
                <option value="other">Other</option>
              </select>

              <select
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as SortMode)}
                aria-label="Sort projects"
                className="h-8 px-2 rounded-[var(--radius-sm,4px)] bg-[var(--surface-well)] text-xs text-[var(--color-fg-default)] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
              >
                <option value="updated_desc">Last Modified</option>
                <option value="created_desc">Newest Created</option>
                <option value="severity_desc">Highest Severity</option>
                <option value="title_asc">Title A–Z</option>
              </select>

              <div
                className="inline-flex rounded-[var(--radius-sm,4px)] bg-[var(--surface-well)] p-0.5"
                role="group"
                aria-label="View mode"
              >
                <button
                  type="button"
                  onClick={() => setViewMode("table")}
                  aria-label="Table view"
                  aria-pressed={viewMode === "table"}
                  className={`p-1.5 rounded-[3px] transition-colors ${
                    viewMode === "table"
                      ? "bg-[var(--surface-tile)] text-[var(--color-fg-default)]"
                      : "text-[var(--color-fg-subtle)] hover:text-[var(--color-fg-default)]"
                  }`}
                >
                  <List className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("grid")}
                  aria-label="Grid view"
                  aria-pressed={viewMode === "grid"}
                  className={`p-1.5 rounded-[3px] transition-colors ${
                    viewMode === "grid"
                      ? "bg-[var(--surface-tile)] text-[var(--color-fg-default)]"
                      : "text-[var(--color-fg-subtle)] hover:text-[var(--color-fg-default)]"
                  }`}
                >
                  <LayoutGrid className="h-3.5 w-3.5" />
                </button>
              </div>

              <Button
                variant="ghost"
                size="sm"
                onClick={() => void loadProjects(activeFilter === "trash")}
                aria-label="Refresh recent investigations"
              >
                Refresh
              </Button>
            </div>
          </div>

          {/* Inventory Body */}
          <div className="rounded-[var(--radius-xl,10px)] bg-[var(--surface-card)] shadow-[var(--elevation-card)] overflow-visible">
            {isLoading ? (
              <div className="flex items-center justify-center gap-3 px-6 py-16 text-sm text-[var(--color-fg-muted)]">
                <Loader2 className="h-5 w-5 animate-spin text-[var(--color-accent)]" />
                <span>Loading projects...</span>
              </div>
            ) : visibleProjects.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
                <FileText className="h-10 w-10 text-[var(--color-fg-subtle)] stroke-[1.5] mb-2" />
                <p className="text-sm font-medium text-[var(--color-fg-default)]">
                  {activeFilter === "trash"
                    ? "Trash is empty"
                    : searchQuery || selectedTag || severityFilter !== "all" || environmentFilter !== "all"
                      ? "No projects match the current filters"
                      : "No investigations recorded yet"}
                </p>
                <p className="mt-1 text-xs text-[var(--color-fg-muted)] max-w-sm">
                  {activeFilter === "trash"
                    ? "Soft-deleted projects appear here and can be restored with one click."
                    : "Create a new incident from an evidence archive, or launch the sample benchmark above."}
                </p>
              </div>
            ) : viewMode === "table" ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-[var(--surface-rail)] text-[11px] font-semibold uppercase tracking-wider text-[var(--color-fg-subtle)]">
                      <th className="py-2.5 px-3.5">Project</th>
                      <th className="py-2.5 px-2.5 hidden sm:table-cell">Severity</th>
                      <th className="py-2.5 px-2.5 hidden md:table-cell">Pipeline</th>
                      <th className="py-2.5 px-2.5 hidden lg:table-cell">Artifacts</th>
                      <th className="py-2.5 px-2.5 hidden md:table-cell">Modified</th>
                      <th className="py-2.5 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--color-border-muted)]/60">
                    {visibleProjects.map((inc) => {
                      const isPeeked = peekId === inc.id;
                      const isBusy = busyId === inc.id;
                      return (
                        <tr
                          key={inc.id}
                          onClick={() => setPeekId(inc.id)}
                          onDoubleClick={() => {
                            if (activeFilter !== "trash") openIncident(inc.id);
                          }}
                          className={`group cursor-pointer transition-colors ${
                            isPeeked
                              ? "bg-[var(--color-accent-subtle)]"
                              : "hover:bg-[var(--surface-tile)]/70"
                          }`}
                        >
                          <td className="py-2.5 px-3.5 max-w-[320px]">
                            <div className="flex items-start gap-2.5 min-w-0">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (activeFilter !== "trash") void handleTogglePin(inc);
                                }}
                                disabled={activeFilter === "trash" || isBusy}
                                title={inc.pinned ? "Unpin project" : "Pin project"}
                                aria-label={inc.pinned ? `Unpin ${inc.id}` : `Pin ${inc.id}`}
                                className={`mt-0.5 p-0.5 rounded transition-colors ${
                                  inc.pinned
                                    ? "text-[var(--color-accent-fg)]"
                                    : "text-[var(--color-fg-subtle)] opacity-40 group-hover:opacity-100 hover:text-[var(--color-fg-default)]"
                                }`}
                              >
                                <Pin className="h-3.5 w-3.5" />
                              </button>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (activeFilter !== "trash") openIncident(inc.id);
                                    }}
                                    className="truncate text-xs sm:text-sm font-semibold text-[var(--color-fg-default)] hover:text-[var(--color-accent-fg)] text-left"
                                  >
                                    {inc.title}
                                  </button>
                                  {inc.is_demonstration && (
                                    <Badge variant="warning" size="sm">
                                      Sample
                                    </Badge>
                                  )}
                                </div>
                                <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[11px] text-[var(--color-fg-subtle)]">
                                  <span>{inc.id}</span>
                                  {inc.system_name && (
                                    <>
                                      <span>·</span>
                                      <span className="truncate max-w-[140px]">{inc.system_name}</span>
                                    </>
                                  )}
                                  {inc.revision && inc.revision > 1 && (
                                    <>
                                      <span>·</span>
                                      <span>r{inc.revision}</span>
                                    </>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>

                          <td className="py-2.5 px-2.5 hidden sm:table-cell">
                            {inc.severity ? (
                              <Badge
                                variant={
                                  inc.severity === "critical"
                                    ? "danger"
                                    : inc.severity === "high"
                                      ? "warning"
                                      : "default"
                                }
                                size="sm"
                              >
                                {inc.severity}
                              </Badge>
                            ) : (
                              <span className="text-[var(--color-fg-subtle)]">—</span>
                            )}
                          </td>

                          <td className="py-2.5 px-2.5 hidden md:table-cell">
                            <div className="space-y-1">
                              <MiniPipelineStrip status={inc.pipeline_state || inc.status} />
                              <span className="block font-mono text-[10px] uppercase text-[var(--color-fg-subtle)]">
                                {inc.pipeline_state || inc.status || "OBSERVED"}
                              </span>
                            </div>
                          </td>

                          <td className="py-2.5 px-2.5 hidden lg:table-cell font-mono text-[11px] text-[var(--color-fg-muted)]">
                            <div className="flex items-center gap-2.5">
                              <span title="Evidence artifacts">{inc.evidence_count ?? 0} files</span>
                              {(inc.checkpoint_count ?? 0) > 0 && (
                                <span
                                  className="inline-flex items-center gap-0.5 text-[var(--color-accent-fg)]"
                                  title="Saved checkpoints"
                                >
                                  <History className="h-3 w-3" />
                                  {inc.checkpoint_count}
                                </span>
                              )}
                              {inc.notebook_present && (
                                <span title="Lab notebook recorded">
                                  <BookOpen className="h-3 w-3 text-[var(--color-fg-muted)]" />
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="py-2.5 px-2.5 hidden md:table-cell font-mono text-[11px] text-[var(--color-fg-subtle)] whitespace-nowrap">
                            {formatRelativeDate(inc.updated_at || inc.created_at)}
                          </td>

                          <td
                            className="py-2.5 px-3 text-right whitespace-nowrap"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {activeFilter === "trash" ? (
                              <div className="inline-flex items-center gap-1.5">
                                <Button
                                  variant="outline"
                                  size="sm"
                                  disabled={isBusy}
                                  onClick={() => void handleRestoreFromTrash(inc)}
                                  leadingIcon={<RotateCcw className="h-3 w-3" />}
                                >
                                  Restore
                                </Button>
                                <Button
                                  variant="danger"
                                  size="sm"
                                  disabled={isBusy}
                                  onClick={() => setPurgeTarget(inc)}
                                  leadingIcon={<Trash2 className="h-3 w-3" />}
                                >
                                  Purge
                                </Button>
                              </div>
                            ) : (
                              <div className="inline-flex items-center gap-1 relative">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => openIncident(inc.id)}
                                  aria-label={`Open ${inc.id}`}
                                >
                                  Open
                                </Button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setMenuOpenId(menuOpenId === inc.id ? null : inc.id);
                                  }}
                                  aria-label={`Actions for ${inc.id}`}
                                  className="p-1.5 rounded hover:bg-[var(--surface-tile-hover)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg-default)]"
                                >
                                  <MoreHorizontal className="h-4 w-4" />
                                </button>

                                {menuOpenId === inc.id && (
                                  <div
                                    className="dropdown-menu text-left"
                                    role="menu"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <button
                                      type="button"
                                      className="dropdown-item"
                                      onClick={() => {
                                        setMenuOpenId(null);
                                        setRenameTarget(inc);
                                        setRenameValue(inc.title);
                                      }}
                                    >
                                      <Edit2 className="h-3.5 w-3.5" />
                                      <span>Rename…</span>
                                    </button>
                                    <button
                                      type="button"
                                      className="dropdown-item"
                                      onClick={() => {
                                        setMenuOpenId(null);
                                        void handleDuplicate(inc);
                                      }}
                                    >
                                      <Copy className="h-3.5 w-3.5" />
                                      <span>Duplicate</span>
                                    </button>
                                    <button
                                      type="button"
                                      className="dropdown-item"
                                      onClick={() => {
                                        setMenuOpenId(null);
                                        void handleExportArchive(inc);
                                      }}
                                    >
                                      <Download className="h-3.5 w-3.5" />
                                      <span>Export .zip archive</span>
                                    </button>
                                    <button
                                      type="button"
                                      className="dropdown-item"
                                      onClick={() => {
                                        setMenuOpenId(null);
                                        void handleToggleArchive(inc);
                                      }}
                                    >
                                      <Archive className="h-3.5 w-3.5" />
                                      <span>{inc.archived ? "Unarchive" : "Archive"}</span>
                                    </button>
                                    <div className="dropdown-divider" />
                                    <button
                                      type="button"
                                      className="dropdown-item danger"
                                      onClick={() => {
                                        setMenuOpenId(null);
                                        void handleTrash(inc);
                                      }}
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                      <span>Move to Trash</span>
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              /* Grid View */
              <div className="grid gap-3 p-3 sm:grid-cols-2">
                {visibleProjects.map((inc) => {
                  const isPeeked = peekId === inc.id;
                  return (
                    <div
                      key={inc.id}
                      onClick={() => setPeekId(inc.id)}
                      onDoubleClick={() => {
                        if (activeFilter !== "trash") openIncident(inc.id);
                      }}
                      className={`group rounded-[var(--radius-lg,8px)] p-4 cursor-pointer transition-all shadow-[var(--elevation-tile)] ${
                        isPeeked
                          ? "bg-[var(--color-accent-subtle)] ring-1 ring-[var(--color-accent)]"
                          : "bg-[var(--surface-tile)] hover:bg-[var(--surface-tile-hover)]"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 font-mono text-[11px] text-[var(--color-fg-subtle)]">
                            {inc.pinned && <Pin className="h-3 w-3 text-[var(--color-accent-fg)]" />}
                            <span>{inc.id}</span>
                            {inc.environment && <span>· {inc.environment}</span>}
                          </div>
                          <h3 className="mt-1 text-sm font-semibold text-[var(--color-fg-default)] truncate">
                            {inc.title}
                          </h3>
                        </div>
                        {inc.severity && (
                          <Badge
                            variant={
                              inc.severity === "critical"
                                ? "danger"
                                : inc.severity === "high"
                                  ? "warning"
                                  : "default"
                            }
                            size="sm"
                          >
                            {inc.severity}
                          </Badge>
                        )}
                      </div>

                      {inc.description && (
                        <p className="mt-2 text-xs text-[var(--color-fg-muted)] line-clamp-2">
                          {inc.description}
                        </p>
                      )}

                      <div className="mt-3 flex items-center justify-between gap-2 pt-2.5 border-t border-[var(--color-border-muted)]/60">
                        <MiniPipelineStrip status={inc.pipeline_state || inc.status} />
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[11px] text-[var(--color-fg-subtle)]">
                            {formatRelativeDate(inc.updated_at || inc.created_at)}
                          </span>
                          {activeFilter === "trash" ? (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleRestoreFromTrash(inc);
                              }}
                            >
                              Restore
                            </Button>
                          ) : (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                openIncident(inc.id);
                              }}
                            >
                              Open
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Right Collapsible Quick-Peek Inspector */}
        {peekProject && (
          <aside
            aria-label="Project quick-peek inspector"
            className="w-full xl:w-[300px] rounded-[var(--radius-xl,10px)] bg-[var(--surface-card)] p-4 shadow-[var(--elevation-card)] space-y-4"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 font-mono text-[11px] text-[var(--color-fg-subtle)]">
                  <Info className="h-3 w-3" />
                  <span>{peekProject.id}</span>
                  <span>· r{peekProject.revision || 1}</span>
                </div>
                <h3 className="mt-1 text-sm font-semibold text-[var(--color-fg-default)] break-words">
                  {peekProject.title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPeekId(null)}
                aria-label="Close quick-peek"
                className="p-1 rounded text-[var(--color-fg-subtle)] hover:text-[var(--color-fg-default)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {peekProject.description && (
              <p className="text-xs leading-relaxed text-[var(--color-fg-muted)]">
                {peekProject.description}
              </p>
            )}

            <dl className="grid grid-cols-2 gap-2 rounded-[var(--radius-md,6px)] bg-[var(--surface-well)] p-3 text-xs">
              <div>
                <dt className="text-[10px] uppercase text-[var(--color-fg-subtle)]">System</dt>
                <dd className="font-mono text-[var(--color-fg-default)] truncate">
                  {peekProject.system_name || "—"}
                </dd>
              </div>
              <div>
                <dt className="text-[10px] uppercase text-[var(--color-fg-subtle)]">Environment</dt>
                <dd className="capitalize text-[var(--color-fg-default)]">
                  {peekProject.environment || "—"}
                </dd>
              </div>
              <div>
                <dt className="text-[10px] uppercase text-[var(--color-fg-subtle)]">Evidence</dt>
                <dd className="font-mono text-[var(--color-fg-default)]">
                  {peekProject.evidence_count ?? 0} files
                </dd>
              </div>
              <div>
                <dt className="text-[10px] uppercase text-[var(--color-fg-subtle)]">Checkpoints</dt>
                <dd className="font-mono text-[var(--color-fg-default)]">
                  {peekProject.checkpoint_count ?? 0}
                </dd>
              </div>
            </dl>

            <div className="flex items-center gap-3 text-[11px] text-[var(--color-fg-muted)]">
              <span className="inline-flex items-center gap-1">
                <Bookmark className="h-3 w-3" />
                {peekProject.bookmark_count ?? 0} bookmarks
              </span>
              <span className="inline-flex items-center gap-1">
                <BookOpen className="h-3 w-3" />
                {peekProject.notebook_present ? "Notebook saved" : "No notes yet"}
              </span>
            </div>

            {peekProject.tags && peekProject.tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {peekProject.tags.map((tag) => (
                  <Badge key={tag} variant="muted" size="sm">
                    {tag}
                  </Badge>
                ))}
              </div>
            )}

            <div className="pt-2 border-t border-[var(--color-border-muted)] space-y-2">
              {activeFilter === "trash" ? (
                <>
                  <Button
                    variant="primary"
                    size="sm"
                    className="w-full"
                    onClick={() => void handleRestoreFromTrash(peekProject)}
                    leadingIcon={<RotateCcw className="h-3.5 w-3.5" />}
                  >
                    Restore from Trash
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    className="w-full"
                    onClick={() => setPurgeTarget(peekProject)}
                    leadingIcon={<Trash2 className="h-3.5 w-3.5" />}
                  >
                    Delete Permanently…
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    variant="primary"
                    size="sm"
                    className="w-full"
                    onClick={() => openIncident(peekProject.id)}
                    trailingIcon={<ArrowRight className="h-3.5 w-3.5" />}
                  >
                    Open in Workbench
                  </Button>
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void handleDuplicate(peekProject)}
                      leadingIcon={<Copy className="h-3.5 w-3.5" />}
                    >
                      Duplicate
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void handleExportArchive(peekProject)}
                      leadingIcon={<Download className="h-3.5 w-3.5" />}
                    >
                      Export .zip
                    </Button>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="w-full text-[var(--color-danger-fg)]"
                    onClick={() => void handleTrash(peekProject)}
                    leadingIcon={<Trash2 className="h-3.5 w-3.5" />}
                  >
                    Move to Trash
                  </Button>
                </>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Rename Project Dialog */}
      <Dialog
        open={Boolean(renameTarget)}
        onClose={() => setRenameTarget(null)}
        title="Rename project"
        description={renameTarget ? `Update display title for ${renameTarget.id}` : undefined}
        size="sm"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setRenameTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => void handleCommitRename()}
              disabled={!renameValue.trim()}
            >
              Save title
            </Button>
          </>
        }
      >
        <input
          type="text"
          value={renameValue}
          onChange={(e) => setRenameValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void handleCommitRename();
            }
          }}
          aria-label="New project title"
          className="h-9 w-full rounded-[var(--radius-sm,4px)] bg-[var(--surface-well)] px-3 text-sm text-[var(--color-fg-default)] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
          autoFocus
        />
      </Dialog>

      {/* Permanent Purge Confirmation Dialog */}
      <Dialog
        open={Boolean(purgeTarget)}
        onClose={() => setPurgeTarget(null)}
        title="Permanently delete project?"
        description="This immediately removes all evidence files, reports, and checkpoints from disk and cannot be undone."
        size="sm"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setPurgeTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => void handlePermanentDelete()}
              leadingIcon={<Trash2 className="h-3.5 w-3.5" />}
            >
              Delete permanently
            </Button>
          </>
        }
      >
        {purgeTarget && (
          <div className="flex items-start gap-2.5 rounded-[var(--radius-md,6px)] bg-[var(--color-danger-subtle)] p-3 text-xs text-[var(--color-danger-fg)]">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">{purgeTarget.title}</p>
              <p className="font-mono opacity-80">{purgeTarget.id}</p>
            </div>
          </div>
        )}
      </Dialog>

      <NotificationContainer />
    </WorkspaceShell>
  );
}

export default WorkspaceLauncher;
