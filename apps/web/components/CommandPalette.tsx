"use client";

import { useState, useEffect, useCallback, useMemo, type ReactNode, useRef } from "react";
import {
  X,
  ChevronRight,
  Search,
  Zap,
  Database,
  GitBranch,
  FlaskConical,
  Wrench,
  Eye,
  FileText,
  RotateCcw,
  Download,
  AlertTriangle,
  Plus,
  Upload,
  Play,
  Square,
  ExternalLink,
  Clock,
  Loader2,
} from "lucide-react";
import { Tooltip } from "./ui";
import { useShell } from "@/lib/useShell";
import { useActiveIncident } from "@/lib/useIncident";
import { api } from "@/lib/api";
import { projectApi, type ProjectSearchHit } from "@/lib/projectApi";
import { useWorkbenchStore } from "@/lib/stores/useWorkbenchStore";
import { useRouter } from "next/navigation";

interface Command {
  id: string;
  label: string;
  description: string;
  category: "incident" | "investigation" | "views" | "export" | "demo";
  action: () => void | Promise<void>;
  disabled?: boolean;
  icon?: ReactNode;
}

const CATEGORIES: { key: Command["category"]; label: string; icon: ReactNode }[] = [
  { key: "incident", label: "Incident", icon: <Database className="h-3.5 w-3.5" /> },
  { key: "investigation", label: "Investigation", icon: <Play className="h-3.5 w-3.5" /> },
  { key: "views", label: "Views", icon: <ExternalLink className="h-3.5 w-3.5" /> },
  { key: "export", label: "Export", icon: <Download className="h-3.5 w-3.5" /> },
  { key: "demo", label: "Demo", icon: <RotateCcw className="h-3.5 w-3.5" /> },
];

const HIT_KIND_LABELS: Record<string, string> = {
  artifact: "ARTIFACT",
  event: "EVENT",
  hypothesis: "HYPOTHESIS",
  patch: "PATCH",
  bookmark: "BOOKMARK",
  notebook: "NOTEBOOK",
};

function getHitIcon(kind: string): ReactNode {
  switch (kind) {
    case "artifact":
      return <Database className="h-3.5 w-3.5" />;
    case "event":
    case "bookmark":
      return <Clock className="h-3.5 w-3.5" />;
    case "hypothesis":
      return <GitBranch className="h-3.5 w-3.5" />;
    case "patch":
      return <Wrench className="h-3.5 w-3.5" />;
    case "notebook":
      return <FileText className="h-3.5 w-3.5" />;
    default:
      return <Search className="h-3.5 w-3.5" />;
  }
}

export function CommandPalette() {
  const { state, setCommandPalette, toggleNavCollapse, openInspector } = useShell();
  const { incident, incidentId: activeIncidentId } = useActiveIncident();
  const setNotebookDrawerOpen = useWorkbenchStore((s) => s.setNotebookDrawerOpen);
  const setActiveTimestampMs = useWorkbenchStore((s) => s.setActiveTimestampMs);
  const setSelectedEntity = useWorkbenchStore((s) => s.setSelectedEntity);
  const router = useRouter();

  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [isMounted, setIsMounted] = useState(false);
  const [projectHits, setProjectHits] = useState<ProjectSearchHit[]>([]);
  const [isSearchingProject, setIsSearchingProject] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const incidentId = state.incidentContext?.id || activeIncidentId || incident?.id || null;

  useEffect(() => {
    setIsMounted(true);
    setQuery("");
    setSelectedIndex(0);
    setProjectHits([]);
    searchInputRef.current?.focus();
  }, [state.commandPaletteOpen]);

  // Live debounced project-wide search (artifacts, events, hypotheses, patches, bookmarks, notebook)
  useEffect(() => {
    if (!state.commandPaletteOpen || !incidentId) {
      setProjectHits([]);
      setIsSearchingProject(false);
      return;
    }
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setProjectHits([]);
      setIsSearchingProject(false);
      return;
    }

    const controller = new AbortController();
    setIsSearchingProject(true);
    const timer = setTimeout(() => {
      projectApi
        .searchProject(incidentId, trimmed, { limit: 12, signal: controller.signal })
        .then((res) => {
          if (!controller.signal.aborted) {
            setProjectHits(res?.hits ?? []);
            setIsSearchingProject(false);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setProjectHits([]);
            setIsSearchingProject(false);
          }
        });
    }, 180);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [state.commandPaletteOpen, incidentId, query]);

  const handleOpenHit = useCallback(
    (hit: ProjectSearchHit) => {
      if (hit.kind === "notebook") {
        setNotebookDrawerOpen(true);
        setCommandPalette(false);
        return;
      }

      if (hit.kind === "bookmark" || hit.kind === "event") {
        const ts = hit.metadata?.timestamp_ms ?? hit.metadata?.timestamp;
        if (typeof ts === "number" && Number.isFinite(ts)) {
          setActiveTimestampMs(ts);
        }
        setSelectedEntity({ type: "event", id: hit.id, label: hit.title });
      } else if (hit.kind === "artifact") {
        const relPath = String(hit.metadata?.relative_path || hit.title);
        setSelectedEntity({ type: "artifact", id: relPath, label: relPath });
        openInspector?.(
          "evidence",
          {
            mode: "evidence",
            evidenceId: relPath,
            evidenceData: {
              id: relPath,
              name: relPath,
              path: relPath,
              relative_path: relPath,
            },
          },
          state.inspectorDockPosition || "bottom"
        );
      } else if (hit.kind === "hypothesis") {
        setSelectedEntity({ type: "hypothesis", id: hit.id, label: hit.title });
      } else if (hit.kind === "patch") {
        setSelectedEntity({ type: "patch", id: hit.id, label: hit.title });
      }

      if (hit.route) {
        router.push(hit.route);
      }
      setCommandPalette(false);
    },
    [
      router,
      setCommandPalette,
      setNotebookDrawerOpen,
      setActiveTimestampMs,
      setSelectedEntity,
      openInspector,
      state.inspectorDockPosition,
    ]
  );

  // Build baseline commands
  const commands = useMemo<Command[]>(
    () => [
      {
        id: "create-incident",
        label: "New Incident…",
        description: "Open the wizard to create an incident",
        category: "incident",
        icon: <Plus className="h-3.5 w-3.5" />,
        action: () => {
          router.push("/workspace/new");
          setCommandPalette(false);
        },
      },
      {
        id: "load-golden",
        label: "Open Sample Benchmark…",
        description: "Open the workspace launcher to load the sample benchmark",
        category: "incident",
        icon: <Download className="h-3.5 w-3.5" />,
        action: () => {
          router.push("/workspace");
          setCommandPalette(false);
        },
      },
      {
        id: "upload-evidence",
        label: "Upload Evidence Bundle…",
        description: "Open the wizard on the archive step",
        category: "incident",
        icon: <Upload className="h-3.5 w-3.5" />,
        action: () => {
          router.push("/workspace/new?mode=upload");
          setCommandPalette(false);
        },
      },

      // Investigation
      {
        id: "start-investigation",
        label: "Start Investigation",
        description: "Begin autonomous pipeline reconstruction",
        category: "investigation",
        icon: <Play className="h-3.5 w-3.5" />,
        action: async () => {
          if (!incident) return;
          try {
            await api.reconstruct(incident.id);
            router.push("/reality-rewind");
          } catch (error) {
            console.error("Failed to start investigation:", error);
          }
          setCommandPalette(false);
        },
        disabled: !incident,
      },
      {
        id: "cancel-investigation",
        label: "Cancel Investigation",
        description: "Stop the currently running pipeline",
        category: "investigation",
        icon: <Square className="h-3.5 w-3.5" />,
        action: async () => {
          if (!incident) return;
          try {
            await api.cancel(incident.id);
          } catch (error) {
            console.error("Failed to cancel investigation:", error);
          }
          setCommandPalette(false);
        },
        disabled: !incident,
      },

      // Views
      {
        id: "toggle-sidebar",
        label: state.isNavCollapsed ? "Expand Sidebar" : "Collapse Sidebar",
        description: "Toggle left navigation sidebar between expanded and collapsed",
        category: "views",
        icon: <ChevronRight className="h-3.5 w-3.5" />,
        action: () => {
          toggleNavCollapse();
          setCommandPalette(false);
        },
      },
      {
        id: "open-timeline",
        label: "Open Timeline",
        description: "View event timeline in Reality Rewind",
        category: "views",
        icon: <Clock className="h-3.5 w-3.5" />,
        action: () => {
          router.push("/reality-rewind");
          setCommandPalette(false);
        },
      },
      {
        id: "open-graph",
        label: "Open Graph",
        description: "View causal graph in Causal Constellation",
        category: "views",
        icon: <GitBranch className="h-3.5 w-3.5" />,
        action: () => {
          router.push("/causal-constellation");
          setCommandPalette(false);
        },
      },
      {
        id: "open-reconstruction",
        label: "Open Reconstruction",
        description: "View holographic reconstruction",
        category: "views",
        icon: <Eye className="h-3.5 w-3.5" />,
        action: () => {
          router.push("/holographic-reconstruction");
          setCommandPalette(false);
        },
      },
      {
        id: "open-ghost-lab",
        label: "Open Ghost Lab",
        description: "Run simulation experiments",
        category: "views",
        icon: <FlaskConical className="h-3.5 w-3.5" />,
        action: () => {
          router.push("/ghost-lab");
          setCommandPalette(false);
        },
      },
      {
        id: "verify-patch",
        label: "Verify Patch",
        description: "Review patch candidates in Patch Forge",
        category: "views",
        icon: <Wrench className="h-3.5 w-3.5" />,
        action: () => {
          router.push("/patch-forge");
          setCommandPalette(false);
        },
      },

      // Export
      {
        id: "export-report",
        label: "Export Report",
        description: "Download investigation report as JSON",
        category: "export",
        icon: <FileText className="h-3.5 w-3.5" />,
        action: async () => {
          if (!incident) return;
          try {
            const report = await api.exportReport(incident.id);
            const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `${incident.id}-report.json`;
            a.click();
            URL.revokeObjectURL(url);
          } catch (error) {
            console.error("Failed to export report:", error);
          }
          setCommandPalette(false);
        },
        disabled: !incident,
      },

      // Demo
      {
        id: "reset-demo",
        label: "Reset Demo Environment",
        description: "Clear all demo data and reset to initial state",
        category: "demo",
        icon: <AlertTriangle className="h-3.5 w-3.5" />,
        action: async () => {
          if (confirm("Reset demo environment? This will clear all demo data.")) {
            try {
              await api.resetDemo();
              window.location.reload();
            } catch (error) {
              console.error("Failed to reset demo:", error);
            }
          }
          setCommandPalette(false);
        },
      },
    ],
    [incident, router, setCommandPalette, state.isNavCollapsed, toggleNavCollapse]
  );

  // Filter commands by query
  const filteredCommands = useMemo(() => {
    if (!query.trim()) return commands;
    const q = query.toLowerCase();
    return commands.filter(
      (cmd) =>
        cmd.label.toLowerCase().includes(q) ||
        cmd.description.toLowerCase().includes(q) ||
        cmd.category.toLowerCase().includes(q)
    );
  }, [commands, query]);

  const groupedCommands = useMemo(() => {
    const groups: Record<Command["category"], Command[]> = {
      incident: [],
      investigation: [],
      views: [],
      export: [],
      demo: [],
    };
    filteredCommands.forEach((cmd) => groups[cmd.category].push(cmd));
    return groups;
  }, [filteredCommands]);

  const totalSelectable = projectHits.length + filteredCommands.length;

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Escape") {
        setCommandPalette(false);
        return;
      }
      if (totalSelectable === 0) return;

      switch (e.key) {
        case "ArrowDown":
          e.preventDefault();
          setSelectedIndex((prev) => (prev + 1) % totalSelectable);
          break;
        case "ArrowUp":
          e.preventDefault();
          setSelectedIndex((prev) => (prev - 1 + totalSelectable) % totalSelectable);
          break;
        case "Enter":
          e.preventDefault();
          if (selectedIndex < projectHits.length) {
            handleOpenHit(projectHits[selectedIndex]);
          } else {
            const cmd = filteredCommands[selectedIndex - projectHits.length];
            if (cmd && !cmd.disabled) {
              void cmd.action();
            }
          }
          break;
      }
    },
    [totalSelectable, selectedIndex, projectHits, filteredCommands, handleOpenHit, setCommandPalette]
  );

  if (!state.commandPaletteOpen || !isMounted) return null;

  return (
    <div
      className="fixed inset-0 z-[var(--z-palette)] flex items-start justify-center pt-16 bg-[var(--color-canvas)]/80 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) setCommandPalette(false);
      }}
      onKeyDown={handleKeyDown}
      role="dialog"
      aria-modal="true"
      aria-label="Command Palette"
    >
      <div className="w-full max-w-2xl rounded-[4px] border border-[var(--color-border-default)] bg-[var(--surface-rail,var(--color-canvas-inset))] shadow-[var(--shadow-lg)] overflow-hidden flex flex-col">
        {/* Header */}
        <header className="flex items-center gap-3 px-3.5 py-2.5 border-b border-[var(--color-border-default)] bg-[var(--surface-well)]">
          <div className="flex h-7 w-7 items-center justify-center rounded-[3px] border border-[var(--color-border-default)] bg-[var(--surface-card)] text-[var(--color-accent-fg)]">
            <Zap className="h-4 w-4" />
          </div>
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--color-fg-muted)] pointer-events-none" />
            <input
              ref={searchInputRef}
              id="command-palette-search"
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setSelectedIndex(0);
              }}
              placeholder="Type a command or search project artifacts, events, hypotheses…"
              className="w-full h-9 pl-9 pr-8 bg-[var(--surface-card)] border border-[var(--color-border-default)] rounded-[3px] text-xs font-mono text-[var(--color-fg-default)] placeholder:text-[var(--color-fg-subtle)] focus:outline-none focus:border-[var(--color-accent-fg)]"
              autoFocus
            />
            {isSearchingProject && (
              <Loader2 className="absolute right-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 animate-spin text-[var(--color-accent-fg)]" />
            )}
          </div>
          <Tooltip content="Close" position="left">
            <button
              type="button"
              onClick={() => setCommandPalette(false)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-[3px] text-[var(--color-fg-muted)] hover:text-[var(--color-fg-default)] hover:bg-[var(--surface-tile)] transition-colors"
              aria-label="Close command palette"
            >
              <X className="h-4 w-4" />
            </button>
          </Tooltip>
        </header>

        {/* Results */}
        <div
          className="flex-1 overflow-y-auto max-h-[60vh] min-h-[200px]"
          role="listbox"
          aria-label="Commands and project search results"
        >
          {totalSelectable === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 px-6 gap-2 text-center text-[var(--color-fg-muted)]">
              <Search className="h-7 w-7 text-[var(--color-fg-muted)]/50" />
              <span className="text-xs">No commands match &ldquo;{query}&rdquo;</span>
              <span className="text-[11px] text-[var(--color-fg-subtle)]">
                Try searching an artifact filename, error token, hypothesis, or action
              </span>
            </div>
          ) : (
            <>
              {/* Live Project Search Hits */}
              {projectHits.length > 0 && (
                <div>
                  <div className="px-3.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--color-accent-fg)] bg-[var(--surface-well)] border-b border-[var(--color-border-default)] flex items-center justify-between">
                    <span>PROJECT MATCHES ({incidentId})</span>
                    <span>{projectHits.length} HIT{projectHits.length === 1 ? "" : "S"}</span>
                  </div>
                  {projectHits.map((hit, idx) => {
                    const isSelected = idx === selectedIndex;
                    return (
                      <div
                        key={`${hit.kind}-${hit.id}-${idx}`}
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => handleOpenHit(hit)}
                        onMouseEnter={() => setSelectedIndex(idx)}
                        className={`flex items-center gap-3 px-3.5 py-2 text-xs cursor-pointer border-b border-[var(--color-border-muted)] transition-colors ${
                          isSelected ? "bg-[var(--surface-tile)]" : "hover:bg-[var(--surface-tile)]/60"
                        }`}
                      >
                        <div className="flex h-7 w-7 items-center justify-center rounded-[3px] border border-[var(--color-border-muted)] bg-[var(--surface-well)] text-[var(--color-accent-fg)] shrink-0">
                          {getHitIcon(hit.kind)}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[9.5px] px-1 py-0.5 rounded-[2px] bg-[var(--surface-well)] border border-[var(--color-border-muted)] text-[var(--color-fg-subtle)]">
                              {HIT_KIND_LABELS[hit.kind] || hit.kind.toUpperCase()}
                            </span>
                            <span className="font-medium text-[var(--color-fg-default)] truncate">
                              {hit.title}
                            </span>
                          </div>
                          {hit.snippet && (
                            <p className="mt-0.5 font-mono text-[11px] text-[var(--color-fg-muted)] truncate">
                              {hit.snippet}
                            </p>
                          )}
                        </div>
                        {isSelected && <ChevronRight className="h-3.5 w-3.5 text-[var(--color-accent-fg)] shrink-0" />}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Grouped Workbench Commands */}
              {CATEGORIES.map(({ key, label, icon }) => {
                const items = groupedCommands[key];
                if (!items.length) return null;
                return (
                  <div key={key}>
                    <div
                      className="px-3.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--color-fg-subtle)] bg-[var(--surface-well)]/70 border-b border-[var(--color-border-default)]"
                      aria-hidden="true"
                    >
                      <span className="flex items-center gap-1.5">
                        {icon} {label}
                      </span>
                    </div>
                    {items.map((cmd) => {
                      const globalIndex = projectHits.length + filteredCommands.indexOf(cmd);
                      const isSelected = globalIndex === selectedIndex;
                      return (
                        <div
                          key={cmd.id}
                          className={`
                            flex items-center gap-3 px-3.5 py-2 text-xs
                            hover:bg-[var(--surface-tile)]/60 transition-colors cursor-pointer
                            border-b border-[var(--color-border-muted)] last:border-0
                            ${isSelected ? "bg-[var(--surface-tile)]" : ""}
                            ${cmd.disabled ? "opacity-45 cursor-not-allowed" : ""}
                          `}
                          role="option"
                          aria-selected={isSelected}
                          aria-disabled={cmd.disabled}
                          onClick={() => !cmd.disabled && cmd.action()}
                          onMouseEnter={() => setSelectedIndex(globalIndex)}
                        >
                          <div className="flex h-7 w-7 items-center justify-center rounded-[3px] border border-[var(--color-border-muted)] bg-[var(--surface-well)] text-[var(--color-fg-muted)] shrink-0">
                            {cmd.icon || <Zap className="h-3.5 w-3.5" />}
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="font-medium text-[var(--color-fg-default)] truncate">
                              {cmd.label}
                            </div>
                            <div className="text-[11px] text-[var(--color-fg-muted)] truncate">
                              {cmd.description}
                            </div>
                          </div>
                          {isSelected && (
                            <ChevronRight className="h-3.5 w-3.5 text-[var(--color-accent-fg)] shrink-0" />
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </>
          )}
        </div>

        {/* Footer */}
        <footer className="flex items-center justify-between px-3.5 py-1.5 border-t border-[var(--color-border-default)] bg-[var(--surface-well)] font-mono text-[10.5px] text-[var(--color-fg-muted)]">
          <span>↑↓ Navigate • Enter Execute • Esc Close</span>
          <span>
            {projectHits.length > 0 ? `${projectHits.length} project hits · ` : ""}
            {filteredCommands.length} command{filteredCommands.length !== 1 ? "s" : ""}
          </span>
        </footer>
      </div>
    </div>
  );
}
