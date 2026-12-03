"use client";

import { useState, useEffect, useMemo, useRef, type ReactNode } from "react";
import {
  X,
  FileText,
  Shield,
  Link as LinkIcon,
  AlertTriangle,
  Database,
  Zap,
  Search,
  Eye,
  Check,
  Terminal,
  Download,
  Filter,
  LayoutDashboard,
  Loader2,
  AlertCircle,
} from "lucide-react";
import { Tabs, Divider, Badge, Tooltip } from "./ui";
import { useShell } from "@/lib/useShell";
import { useWorkbenchStore } from "@/lib/stores/useWorkbenchStore";
import { useShellLayout } from "@/hooks/useMediaQuery";
import type { InspectorData, InspectorMode } from "@/lib/useShell";
import { asArray, isProbablyBinary, splitLines, toFiniteNumber, toText } from "@/lib/safeText";
import {
  decodePreviewEntities,
  fetchArtifactPreview,
  grepArtifactContent,
} from "@/lib/artifactApi";

interface BufferState {
  status: "idle" | "loading" | "ready" | "binary" | "unavailable" | "error";
  lines: string[];
  lang: string;
  sizeBytes?: number;
  truncated?: boolean;
  redactionCount?: number;
  reason?: string;
}

export function RightInspector() {
  const {
    state: {
      isNavCollapsed,
      inspectorOpen,
      inspectorMode,
      inspectorData,
      inspectorDockPosition,
      incidentContext,
    },
    closeInspector,
    setInspectorDockPosition,
  } = useShell();
  const { isInspectorDrawer, isSidebarDrawer } = useShellLayout();

  // Active tab state - defaults to "buffer" for evidence, "provenance" for others
  const [activeTab, setActiveTab] = useState(() =>
    inspectorMode === "evidence" ? "buffer" : "provenance"
  );
  const [prevMode, setPrevMode] = useState(inspectorMode);

  if (prevMode !== inspectorMode) {
    setPrevMode(inspectorMode);
    setActiveTab(inspectorMode === "evidence" ? "buffer" : "provenance");
  }

  const dockPosition = inspectorDockPosition || "bottom";

  // Draggable height state in pixels (defaults to 440px)
  const [heightPx, setHeightPx] = useState<number>(440);
  const isDraggingRef = useRef(false);
  const startYRef = useRef(0);
  const startHeightRef = useRef(440);

  // In-buffer live grep filter & view preferences
  const [grepQuery, setGrepQuery] = useState("");
  const [lineWrap, setLineWrap] = useState(true);
  const [showLineNumbers, setShowLineNumbers] = useState(true);

  // Copy feedback states
  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedContent, setCopiedContent] = useState(false);

  // CLI command terminal state
  const [cliInput, setCliInput] = useState("");
  const [cliRunning, setCliRunning] = useState(false);
  const [cliLogs, setCliLogs] = useState<
    Array<{ cmd: string; output: string[]; time: string }>
  >([]);

  // Live fetched preview state (never fabricated)
  const [remoteBuffer, setRemoteBuffer] = useState<BufferState | null>(null);

  // Publish inspected subject onto cross-view entity sync bus
  useEffect(() => {
    if (!inspectorOpen || !inspectorMode) return;
    const id = String(
      inspectorData.evidenceId ||
        inspectorData.evidenceData?.path ||
        inspectorData.elementData?.id ||
        inspectorData.hypothesisData?.id ||
        inspectorData.patchData?.id ||
        ""
    );
    const label = String(
      inspectorData.evidenceData?.name ||
        inspectorData.elementData?.name ||
        inspectorData.hypothesisData?.title ||
        inspectorData.patchData?.title ||
        id
    );
    if (!id) return;
    const entityType =
      inspectorMode === "evidence"
        ? "artifact"
        : inspectorMode === "timeline"
          ? "event"
          : inspectorMode === "hypothesis"
            ? "hypothesis"
            : inspectorMode === "patch"
              ? "patch"
              : "node";
    useWorkbenchStore.getState().setSelectedEntity({ type: entityType, id, label });
  }, [inspectorOpen, inspectorMode, inspectorData]);

  const isDrawer = isInspectorDrawer;
  const isBottomDock = dockPosition === "bottom";
  const leftOffsetPx = isDrawer || isSidebarDrawer ? 0 : isNavCollapsed ? 64 : 240;

  // Normalize identity fields strictly from live data (no fabricated defaults)
  const incidentId = incidentContext?.id ?? null;

  const artifactName = toText(
    inspectorData.evidenceData?.name ||
      inspectorData.evidenceData?.path ||
      inspectorData.elementData?.name ||
      inspectorData.patchData?.title ||
      inspectorData.hypothesisData?.title ||
      "",
    ""
  );

  const artifactKey = toText(
    inspectorData.evidenceData?.artifact_id ||
      inspectorData.evidenceData?.relative_path ||
      inspectorData.evidenceData?.path ||
      inspectorData.evidenceId ||
      "",
    ""
  );

  const fileType = toText(
    inspectorData.evidenceData?.type ||
      inspectorData.evidenceData?.file_type ||
      inspectorData.elementData?.type ||
      "",
    ""
  );

  const checksum = toText(
    inspectorData.evidenceData?.checksum ||
      inspectorData.evidenceData?.checksum_sha256 ||
      inspectorData.elementData?.checksum ||
      inspectorData.hypothesisData?.checksum ||
      "",
    ""
  );

  const rawContent = inspectorData.evidenceData?.rawContent;
  const inlinePatchDiff =
    inspectorMode === "patch"
      ? toText(
          inspectorData.patchData?.diff ||
            inspectorData.patchData?.patch_diff ||
            inspectorData.patchData?.unified_diff ||
            "",
          ""
        )
      : "";

  // Fetch real artifact preview from backend whenever an artifact is selected
  // and no inline rawContent was already supplied.
  useEffect(() => {
    if (!inspectorOpen) return;
    if (rawContent != null || inlinePatchDiff) {
      setRemoteBuffer(null);
      return;
    }
    if (!incidentId || !artifactKey) {
      setRemoteBuffer(null);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setRemoteBuffer({
      status: "loading",
      lines: [],
      lang: detectLanguage(artifactName || artifactKey),
    });

    fetchArtifactPreview(incidentId, artifactKey, controller.signal)
      .then((res) => {
        if (cancelled) return;
        if (!res.preview_available) {
          setRemoteBuffer({
            status: res.classification === "binary" ? "binary" : "unavailable",
            lines: [],
            lang: res.classification || "binary",
            sizeBytes: res.size_bytes,
            reason:
              res.reason || "Preview is unavailable for this artifact type.",
          });
          return;
        }
        const decoded = decodePreviewEntities(res.preview ?? "");
        if (isProbablyBinary(decoded)) {
          setRemoteBuffer({
            status: "binary",
            lines: [],
            lang: "binary",
            sizeBytes: res.size_bytes,
            reason: "Binary payload — text preview unavailable.",
          });
          return;
        }
        setRemoteBuffer({
          status: "ready",
          lines: splitLines(decoded),
          lang: detectLanguage(res.relative_path || artifactName || artifactKey),
          sizeBytes: res.size_bytes,
          truncated: res.truncated,
          redactionCount: res.redaction_count,
        });
      })
      .catch((err: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        setRemoteBuffer({
          status: "error",
          lines: [],
          lang: detectLanguage(artifactName || artifactKey),
          reason:
            err instanceof Error
              ? err.message
              : "Could not load artifact preview from backend.",
        });
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [inspectorOpen, incidentId, artifactKey, artifactName, rawContent, inlinePatchDiff]);

  const bufferState = useMemo<BufferState>(() => {
    const lang = detectLanguage(artifactName || artifactKey);
    if (rawContent != null) {
      const text = toText(rawContent, "");
      if (isProbablyBinary(text)) {
        return {
          status: "binary",
          lines: [],
          lang: "binary",
          reason: "Binary content — text preview unavailable for this artifact.",
        };
      }
      return {
        status: "ready",
        lines: splitLines(text),
        lang,
        sizeBytes: text.length,
      };
    }

    if (inlinePatchDiff) {
      return {
        status: "ready",
        lines: splitLines(inlinePatchDiff),
        lang: "diff",
        sizeBytes: inlinePatchDiff.length,
      };
    }

    if (remoteBuffer) {
      return remoteBuffer;
    }

    return {
      status: "unavailable",
      lines: [],
      lang,
      reason: artifactKey
        ? "Select an active incident artifact to stream its verified bytes from the Evidence Store."
        : "No artifact selected. Click an evidence file, event, or patch to inspect its live source buffer.",
    };
  }, [artifactName, artifactKey, rawContent, inlinePatchDiff, remoteBuffer]);

  const filteredLines = useMemo(() => {
    if (!grepQuery.trim()) return bufferState.lines;
    const lower = grepQuery.toLowerCase();
    return bufferState.lines.filter((line) => line.toLowerCase().includes(lower));
  }, [bufferState.lines, grepQuery]);

  // Draggable top edge resize handlers
  const handleResizePointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    isDraggingRef.current = true;
    startYRef.current = e.clientY;
    startHeightRef.current = heightPx;

    const onPointerMove = (ev: PointerEvent) => {
      if (!isDraggingRef.current) return;
      const deltaY = startYRef.current - ev.clientY;
      const minHeight = 220;
      const maxHeight = typeof window !== "undefined" ? window.innerHeight - 80 : 800;
      const newHeight = Math.min(Math.max(startHeightRef.current + deltaY, minHeight), maxHeight);
      setHeightPx(newHeight);
    };

    const onPointerUp = () => {
      isDraggingRef.current = false;
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
  };

  const handleDoubleClickHandle = () => {
    const maxHeight = typeof window !== "undefined" ? window.innerHeight - 90 : 720;
    if (heightPx > maxHeight * 0.7) {
      setHeightPx(440);
    } else {
      setHeightPx(maxHeight);
    }
  };

  if (!inspectorOpen || !inspectorMode) return null;

  const displayName = artifactName || "No artifact selected";
  const displayType = fileType || "UNSPECIFIED";
  const hasBuffer = bufferState.status === "ready" && bufferState.lines.length > 0;
  const reportedSize =
    toFiniteNumber(
      bufferState.sizeBytes ??
        inspectorData.evidenceData?.size ??
        inspectorData.evidenceData?.size_bytes,
      hasBuffer ? bufferState.lines.join("\n").length : 0
    );

  const handleCopyPath = () => {
    if (!artifactName) return;
    navigator.clipboard?.writeText(artifactName);
    setCopiedPath(true);
    setTimeout(() => setCopiedPath(false), 2000);
  };

  const handleCopyContent = () => {
    if (!hasBuffer) return;
    navigator.clipboard?.writeText(bufferState.lines.join("\n"));
    setCopiedContent(true);
    setTimeout(() => setCopiedContent(false), 2000);
  };

  const handleDownload = () => {
    if (!hasBuffer) return;
    const blob = new Blob([bufferState.lines.join("\n")], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = (artifactName.split("/").pop() || "artifact.txt").replace(/[^a-zA-Z0-9._-]/g, "_");
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const runCliCommand = async (command: string) => {
    const trimmed = command.trim();
    if (!trimmed || cliRunning) return;
    const now = new Date().toLocaleTimeString();
    setCliRunning(true);
    setCliInput("");

    let output: string[] = [];
    try {
      if (trimmed === "help" || trimmed === "?") {
        output = [
          "Read-only forensic commands operating strictly on live artifact data:",
          "  cat -n         Show first 30 lines of loaded preview buffer",
          "  head -n <N>    Show first N lines (default 15)",
          "  tail -n <N>    Show last N lines (default 15)",
          "  grep <pattern> Search artifact on server (or loaded buffer)",
          "  sha256sum      Display recorded manifest SHA-256 digest",
          "  stat           Display recorded artifact metadata",
          "  clear          Clear console output",
        ];
      } else if (trimmed === "clear") {
        setCliLogs([]);
        return;
      } else if (trimmed.startsWith("cat")) {
        if (!hasBuffer) {
          output = [bufferState.reason || "No text buffer available for this artifact."];
        } else {
          output = bufferState.lines
            .slice(0, 30)
            .map((l, i) => `${String(i + 1).padStart(4, " ")} | ${l}`);
          if (bufferState.lines.length > 30) {
            output.push(
              `... [${bufferState.lines.length - 30} additional lines in loaded preview; see Source / Buffer tab]`
            );
          }
          if (bufferState.truncated) {
            output.push("[Note: Preview truncated at 64 KB server boundary]");
          }
        }
      } else if (trimmed.startsWith("head")) {
        if (!hasBuffer) {
          output = [bufferState.reason || "No text buffer available for this artifact."];
        } else {
          const nMatch = trimmed.match(/-n\s+(\d+)/);
          const count = Math.min(Math.max(Number(nMatch?.[1] || 15), 1), 100);
          output = bufferState.lines
            .slice(0, count)
            .map((l, i) => `${String(i + 1).padStart(4, " ")} | ${l}`);
        }
      } else if (trimmed.startsWith("tail")) {
        if (!hasBuffer) {
          output = [bufferState.reason || "No text buffer available for this artifact."];
        } else {
          const nMatch = trimmed.match(/-n\s+(\d+)/);
          const count = Math.min(Math.max(Number(nMatch?.[1] || 15), 1), 100);
          const start = Math.max(0, bufferState.lines.length - count);
          output = bufferState.lines
            .slice(start)
            .map((l, i) => `${String(start + i + 1).padStart(4, " ")} | ${l}`);
        }
      } else if (trimmed.startsWith("grep")) {
        const match = trimmed.match(/^grep\s+(?:-i\s+)?["']?(.+?)["']?$/i);
        const query = match ? match[1].trim() : "";
        if (!query) {
          output = ["Usage: grep <pattern>"];
        } else if (incidentId && artifactKey) {
          try {
            const res = await grepArtifactContent(incidentId, artifactKey, {
              pattern: query,
              case_sensitive: false,
              max_matches: 50,
            });
            output = [
              `Server grep "${query}" in ${res.relative_path} (${res.total_lines_scanned} lines scanned) -> ${res.match_count} match(es):`,
              ...res.matches.map((m) => `  L${String(m.line_number).padStart(4, " ")} | ${m.line}`),
              ...(res.truncated ? ["  [Output truncated at server match limit]"] : []),
            ];
          } catch {
            // Fall back to searching the real loaded preview buffer if the server grep endpoint is unavailable
            if (!hasBuffer) {
              output = ["Grep failed: artifact is not available on server and no local buffer is loaded."];
            } else {
              const lower = query.toLowerCase();
              const matches: string[] = [];
              bufferState.lines.forEach((line, idx) => {
                if (line.toLowerCase().includes(lower)) {
                  matches.push(`  L${String(idx + 1).padStart(4, " ")} | ${line}`);
                }
              });
              output = [
                `Preview buffer grep "${query}" -> ${matches.length} match(es)${
                  bufferState.truncated ? " (searched loaded 64 KB preview only)" : ""
                }:`,
                ...matches.slice(0, 50),
              ];
            }
          }
        } else if (hasBuffer) {
          const lower = query.toLowerCase();
          const matches: string[] = [];
          bufferState.lines.forEach((line, idx) => {
            if (line.toLowerCase().includes(lower)) {
              matches.push(`  L${String(idx + 1).padStart(4, " ")} | ${line}`);
            }
          });
          output = [
            `Buffer grep "${query}" -> ${matches.length} match(es):`,
            ...matches.slice(0, 50),
          ];
        } else {
          output = [bufferState.reason || "No artifact loaded to search."];
        }
      } else if (trimmed.startsWith("sha256sum") || trimmed === "checksum") {
        output = checksum
          ? [
              `Artifact  : ${displayName}`,
              `Algorithm : SHA-256`,
              `Digest    : ${checksum}`,
              `Source    : Recorded in incident evidence manifest`,
            ]
          : [
              `Artifact  : ${displayName}`,
              `Digest    : Not recorded on this item`,
            ];
      } else if (trimmed.startsWith("stat")) {
        output = [
          `Path       : ${displayName}`,
          `Type       : ${displayType}`,
          `Size       : ${reportedSize > 0 ? formatBytes(reportedSize) : "Unknown"}`,
          `Lines      : ${hasBuffer ? bufferState.lines.length : "Unavailable"}${
            bufferState.truncated ? " (64 KB preview)" : ""
          }`,
          `Status     : ${toText(inspectorData.evidenceData?.status || inspectorData.elementData?.status, "Unknown")}`,
          `Redactions : ${bufferState.redactionCount ?? 0} secret(s) scrubbed in preview`,
          `Mode       : Read-Only`,
        ];
      } else {
        output = [
          `cauveris-console: unknown command "${trimmed}".`,
          `Available commands: cat -n | head -n 15 | tail -n 15 | grep <pattern> | sha256sum | stat | clear | help`,
        ];
      }

      setCliLogs((prev) => [{ cmd: trimmed, output, time: now }, ...prev.slice(0, 19)]);
    } finally {
      setCliRunning(false);
    }
  };

  return (
    <aside
      className={`
        fixed z-40
        bg-[var(--surface-console-bg)] text-[var(--console-fg-secondary)]
        flex flex-col shadow-2xl font-mono
        transition-transform duration-150 ease-out
        ${
          isBottomDock
            ? `border border-[var(--surface-console-border)] rounded-xl overflow-hidden ${
                inspectorOpen ? "translate-y-0" : "translate-y-full"
              }`
            : `${isDrawer ? "inset-y-0" : "top-0 bottom-0 lg:top-[var(--topbar-height,54px)]"} right-0 border-l border-[var(--surface-console-border)] ${
                isDrawer ? "w-full max-w-[90vw]" : "w-[var(--shell-inspector-width)]"
              } ${inspectorOpen ? "translate-x-0" : "translate-x-full"}`
        }
      `}
      style={
        isBottomDock
          ? {
              height: `${heightPx}px`,
              left: isDrawer || isSidebarDrawer ? "8px" : `calc(${leftOffsetPx}px + 12px)`,
              right: isDrawer || isSidebarDrawer ? "8px" : "12px",
              bottom: "10px",
            }
          : undefined
      }
      role="complementary"
      aria-label={`Inspector: ${inspectorMode}`}
      data-mode={inspectorMode}
      data-context-dock
      data-dock-position={dockPosition}
    >
      {/* DRAGGABLE TOP RESIZE HANDLE BAR */}
      {isBottomDock && (
        <div
          onPointerDown={handleResizePointerDown}
          onDoubleClick={handleDoubleClickHandle}
          className="w-full h-2.5 cursor-row-resize flex items-center justify-center bg-[var(--surface-console-handle)] hover:bg-zinc-800/80 active:bg-zinc-700/40 border-b border-[var(--surface-console-border-subtle)] transition-colors select-none group touch-none shrink-0"
          title="Drag up or down to adjust height (Double-click to toggle maximize)"
          aria-label="Resize command line center height"
        >
          <div className="w-14 h-1 rounded-full bg-zinc-600/70 group-hover:bg-zinc-400 group-active:bg-zinc-300 transition-colors" />
        </div>
      )}

      {/* HEADER BAR */}
      <header className="flex items-center justify-between px-3.5 py-1.5 border-b border-[var(--surface-console-border)] bg-[var(--surface-console-header)] shrink-0 select-none">
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex h-5 w-5 items-center justify-center rounded bg-zinc-800 border border-[var(--surface-console-border)] text-[var(--console-fg-primary)] shrink-0">
            <Terminal className="h-3 w-3" />
          </div>

          <div className="flex items-center gap-1.5 min-w-0 text-xs">
            <span className="text-[var(--console-fg-muted)] font-normal shrink-0">cauveris@inspect:</span>
            <span
              className="font-medium text-[var(--console-fg-primary)] truncate max-w-[240px] sm:max-w-[400px]"
              title={displayName}
            >
              {displayName}
            </span>
          </div>

          <div className="hidden md:flex items-center gap-1.5 shrink-0 ml-1">
            {fileType && (
              <span className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-zinc-800/90 border border-[var(--surface-console-border)] text-[var(--console-fg-secondary)] uppercase">
                {fileType}
              </span>
            )}
            <span className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-zinc-800/90 border border-[var(--surface-console-border)] text-[var(--console-fg-secondary)] flex items-center gap-1">
              <Shield className="h-2.5 w-2.5 text-[var(--console-fg-muted)]" />
              {checksum ? `SHA-256: ${checksum.slice(0, 10)}…` : "SHA-256: UNRECORDED"}
            </span>
            {hasBuffer && (
              <span className="px-1.5 py-0.5 text-[10px] font-mono text-[var(--console-fg-muted)] bg-zinc-800/60 border border-[var(--surface-console-border-subtle)] rounded">
                {bufferState.lines.length} lines • {bufferState.lang.toUpperCase()}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0 text-xs">
          <button
            onClick={handleCopyPath}
            disabled={!artifactName}
            className="px-2 py-0.5 rounded bg-zinc-800/80 hover:bg-zinc-700/80 disabled:opacity-40 disabled:cursor-not-allowed border border-[var(--surface-console-border)] text-[var(--console-fg-secondary)] hover:text-[var(--console-fg-primary)] transition-colors flex items-center gap-1 text-[11px]"
            title="Copy artifact file path"
          >
            {copiedPath ? <Check className="h-3 w-3 text-zinc-200" /> : <LinkIcon className="h-3 w-3 text-[var(--console-fg-muted)]" />}
            <span className="hidden sm:inline">{copiedPath ? "Copied" : "Copy Path"}</span>
          </button>

          <button
            onClick={handleCopyContent}
            disabled={!hasBuffer}
            className="px-2 py-0.5 rounded bg-zinc-800/80 hover:bg-zinc-700/80 disabled:opacity-40 disabled:cursor-not-allowed border border-[var(--surface-console-border)] text-[var(--console-fg-secondary)] hover:text-[var(--console-fg-primary)] transition-colors flex items-center gap-1 text-[11px]"
            title="Copy raw buffer to clipboard"
          >
            {copiedContent ? <Check className="h-3 w-3 text-zinc-200" /> : <FileText className="h-3 w-3 text-[var(--console-fg-muted)]" />}
            <span className="hidden sm:inline">{copiedContent ? "Copied" : "Copy Raw"}</span>
          </button>

          <button
            onClick={handleDownload}
            disabled={!hasBuffer}
            className="px-2 py-0.5 rounded bg-zinc-800/80 hover:bg-zinc-700/80 disabled:opacity-40 disabled:cursor-not-allowed border border-[var(--surface-console-border)] text-[var(--console-fg-secondary)] hover:text-[var(--console-fg-primary)] transition-colors flex items-center gap-1 text-[11px]"
            title="Download loaded preview buffer"
          >
            <Download className="h-3 w-3 text-[var(--console-fg-muted)]" />
            <span className="hidden sm:inline">Download</span>
          </button>

          <button
            onClick={() => setInspectorDockPosition?.(isBottomDock ? "right" : "bottom")}
            className="p-1 rounded bg-zinc-800/80 hover:bg-zinc-700/80 border border-[var(--surface-console-border)] text-[var(--console-fg-muted)] hover:text-[var(--console-fg-primary)] transition-colors"
            title={isBottomDock ? "Dock to right sidebar" : "Dock to bottom command center"}
            aria-label="Toggle inspector dock position"
          >
            <LayoutDashboard className="h-3 w-3" />
          </button>

          <Tooltip content="Close Forensic Console" position="left">
            <button
              onClick={closeInspector}
              className="flex h-5 w-5 items-center justify-center rounded bg-zinc-800/70 hover:bg-zinc-700 border border-[var(--surface-console-border)] text-[var(--console-fg-muted)] hover:text-zinc-100 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-400 ml-0.5"
              aria-label="Close inspector"
            >
              <X className="h-3 w-3" />
            </button>
          </Tooltip>
        </div>
      </header>

      {/* Accessible mode heading */}
      <div className="sr-only">
        <h3>{getModeLabel(inspectorMode)}</h3>
      </div>

      {/* TAB NAVIGATION & VIEWPORT */}
      <div className="flex-1 flex flex-col min-h-0 bg-[var(--surface-console-bg)] overflow-hidden">
        <Tabs
          value={activeTab}
          onValueChange={setActiveTab}
          variant="line"
          size="sm"
          className="flex-1 flex flex-col min-h-0 h-full overflow-hidden"
        >
          <div className="px-3.5 pt-2 pb-0 border-b border-[var(--surface-console-border)] bg-[var(--surface-console-chrome)] flex items-center justify-between gap-3 overflow-x-auto shrink-0 select-none">
            <Tabs.List
              aria-label="Inspector tabs"
              className="flex items-center gap-1 p-0.5 bg-zinc-900/60 rounded-lg border border-[var(--surface-console-border-subtle)]"
            >
              <Tabs.Trigger
                value="buffer"
                icon={<Terminal className="h-3 w-3 text-zinc-400" />}
                className="px-2.5 py-1 text-xs font-mono font-medium rounded-md transition-colors data-[state=active]:bg-zinc-800 data-[state=active]:text-zinc-100 data-[state=active]:shadow-xs text-zinc-400 hover:text-zinc-200"
              >
                Source / Buffer
              </Tabs.Trigger>

              <Tabs.Trigger
                value="cli"
                icon={<Zap className="h-3 w-3 text-zinc-400" />}
                className="px-2.5 py-1 text-xs font-mono font-medium rounded-md transition-colors data-[state=active]:bg-zinc-800 data-[state=active]:text-zinc-100 data-[state=active]:shadow-xs text-zinc-400 hover:text-zinc-200"
              >
                CLI Console
              </Tabs.Trigger>

              <Tabs.Trigger
                value="provenance"
                icon={<FileText className="h-3 w-3 text-zinc-400" />}
                className="px-2.5 py-1 text-xs font-mono font-medium rounded-md transition-colors data-[state=active]:bg-zinc-800 data-[state=active]:text-zinc-100 data-[state=active]:shadow-xs text-zinc-400 hover:text-zinc-200"
              >
                Provenance
              </Tabs.Trigger>

              <Tabs.Trigger
                value="confidence"
                icon={<Shield className="h-3 w-3 text-zinc-400" />}
                className="px-2.5 py-1 text-xs font-mono font-medium rounded-md transition-colors data-[state=active]:bg-zinc-800 data-[state=active]:text-zinc-100 data-[state=active]:shadow-xs text-zinc-400 hover:text-zinc-200"
              >
                Confidence
              </Tabs.Trigger>

              <Tabs.Trigger
                value="related"
                icon={<LinkIcon className="h-3 w-3 text-zinc-400" />}
                className="px-2.5 py-1 text-xs font-mono font-medium rounded-md transition-colors data-[state=active]:bg-zinc-800 data-[state=active]:text-zinc-100 data-[state=active]:shadow-xs text-zinc-400 hover:text-zinc-200"
              >
                Related
              </Tabs.Trigger>

              <Tabs.Trigger
                value="evidence"
                icon={<Database className="h-3 w-3 text-zinc-400" />}
                className="px-2.5 py-1 text-xs font-mono font-medium rounded-md transition-colors data-[state=active]:bg-zinc-800 data-[state=active]:text-zinc-100 data-[state=active]:shadow-xs text-zinc-400 hover:text-zinc-200"
              >
                Evidence
              </Tabs.Trigger>
            </Tabs.List>

            <div className="hidden sm:flex items-center gap-2 text-[10.5px] text-[var(--console-fg-muted)] font-mono">
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-[var(--signal-verified)]" />
              <span>FORENSIC DOCK · READ-ONLY</span>
            </div>
          </div>

          {/* TAB 1: LIVE SOURCE / BUFFER CANVAS */}
          <Tabs.Content
            value="buffer"
            forceMount
            className="flex-1 flex flex-col min-h-0 h-full mt-2.5 overflow-hidden px-3 pb-2"
          >
            <div className="flex-1 flex flex-col min-h-0 h-full border border-[var(--surface-console-border)] rounded-lg bg-[var(--surface-console-well)] overflow-hidden">
              <div className="px-3 py-1.5 border-b border-[var(--surface-console-border-subtle)] bg-[var(--surface-console-toolbar)] flex items-center justify-between gap-3 text-xs shrink-0 flex-wrap">
                <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                  <div className="relative flex items-center flex-1 max-w-sm">
                    <Filter className="w-3.5 h-3.5 text-[var(--console-fg-muted)] absolute left-2.5 pointer-events-none" />
                    <input
                      type="text"
                      placeholder="Filter loaded buffer..."
                      value={grepQuery}
                      onChange={(e) => setGrepQuery(e.target.value)}
                      disabled={!hasBuffer}
                      className="w-full pl-8 pr-7 py-1 bg-zinc-900/90 border border-[var(--surface-console-border)] rounded text-xs font-mono text-[var(--console-fg-primary)] placeholder:text-[var(--console-fg-muted)] focus:outline-none focus:border-zinc-500 disabled:opacity-50"
                    />
                    {grepQuery && (
                      <button
                        onClick={() => setGrepQuery("")}
                        className="absolute right-2 text-zinc-400 hover:text-[var(--console-fg-primary)] text-xs"
                        aria-label="Clear filter"
                      >
                        ×
                      </button>
                    )}
                  </div>
                  {grepQuery && hasBuffer && (
                    <span className="text-[11px] text-[var(--console-fg-muted)] font-mono shrink-0">
                      {filteredLines.length} / {bufferState.lines.length} lines match
                    </span>
                  )}
                  {bufferState.truncated && (
                    <span className="text-[11px] text-[var(--signal-warning)] font-mono shrink-0">
                      Preview capped at 64 KB
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-3 text-[11px] text-[var(--console-fg-muted)]">
                  <label className="flex items-center gap-1.5 cursor-pointer select-none hover:text-[var(--console-fg-primary)]">
                    <input
                      type="checkbox"
                      checked={showLineNumbers}
                      onChange={(e) => setShowLineNumbers(e.target.checked)}
                      className="rounded bg-zinc-900 border-zinc-700 text-zinc-400 focus:ring-0"
                    />
                    <span>Line #</span>
                  </label>

                  <label className="flex items-center gap-1.5 cursor-pointer select-none hover:text-[var(--console-fg-primary)]">
                    <input
                      type="checkbox"
                      checked={lineWrap}
                      onChange={(e) => setLineWrap(e.target.checked)}
                      className="rounded bg-zinc-900 border-zinc-700 text-zinc-400 focus:ring-0"
                    />
                    <span>Wrap</span>
                  </label>
                </div>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3.5 bg-[var(--surface-console-well)] select-text font-mono text-xs leading-relaxed">
                {bufferState.status === "loading" ? (
                  <div className="py-12 flex items-center justify-center gap-2 text-[var(--console-fg-muted)]">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Streaming verified artifact preview...</span>
                  </div>
                ) : bufferState.status === "error" ? (
                  <div className="py-10 px-4 flex flex-col items-center justify-center gap-2 text-center">
                    <AlertCircle className="h-6 w-6 text-[var(--signal-failure)]" />
                    <p className="text-xs text-[var(--console-fg-primary)] font-medium">
                      Could not load artifact buffer
                    </p>
                    <p className="text-[11px] text-[var(--console-fg-muted)] max-w-md">
                      {bufferState.reason}
                    </p>
                  </div>
                ) : bufferState.status === "binary" || bufferState.status === "unavailable" ? (
                  <div className="py-10 px-4 flex flex-col items-center justify-center gap-2 text-center">
                    <FileText className="h-6 w-6 text-[var(--console-fg-muted)]" />
                    <p className="text-xs text-[var(--console-fg-secondary)] font-medium">
                      {bufferState.status === "binary"
                        ? "Binary Artifact"
                        : "Source Buffer Unavailable"}
                    </p>
                    <p className="text-[11px] text-[var(--console-fg-muted)] max-w-md">
                      {bufferState.reason}
                    </p>
                  </div>
                ) : filteredLines.length === 0 ? (
                  <div className="py-12 text-center text-[var(--console-fg-muted)] italic">
                    No lines match &ldquo;{grepQuery}&rdquo;. Clear filter to view full loaded buffer.
                  </div>
                ) : (
                  <div className="w-full space-y-0.5">
                    {filteredLines.map((line, idx) => {
                      const lineNum = idx + 1;
                      const isHighlighted =
                        grepQuery && line.toLowerCase().includes(grepQuery.toLowerCase());
                      const isComment = line.trim().startsWith("#") || line.trim().startsWith("//");
                      const isKeyVal = line.includes("=") || line.includes(":");

                      return (
                        <div
                          key={idx}
                          className={`flex items-start hover:bg-zinc-800/40 py-0.5 px-1 rounded transition-colors ${
                            isHighlighted ? "bg-amber-400/10" : ""
                          }`}
                        >
                          {showLineNumbers && (
                            <span className="w-10 pr-3 text-right select-none text-[var(--console-fg-muted)] border-r border-[var(--surface-console-border-subtle)] text-[11px] tabular-nums shrink-0 font-mono">
                              {lineNum}
                            </span>
                          )}
                          <span
                            className={`pl-3 font-mono text-xs flex-1 min-w-0 ${
                              lineWrap ? "whitespace-pre-wrap break-all" : "whitespace-pre overflow-x-auto"
                            } ${
                              isComment
                                ? "text-[var(--console-fg-muted)] italic"
                                : isKeyVal
                                  ? "text-[var(--console-fg-primary)]"
                                  : "text-[var(--console-fg-secondary)]"
                            }`}
                          >
                            {renderHighlightedText(line, grepQuery)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </Tabs.Content>

          {/* TAB 2: READ-ONLY FORENSIC CLI CONSOLE */}
          <Tabs.Content
            value="cli"
            forceMount
            className="flex-1 flex flex-col min-h-0 h-full mt-2.5 p-3 space-y-2.5 overflow-hidden"
          >
            <div className="flex items-center gap-1.5 flex-wrap text-xs font-mono shrink-0">
              <span className="text-[var(--console-fg-muted)] text-[11px] mr-1">RUN:</span>
              <button
                onClick={() => void runCliCommand("cat -n")}
                className="px-2 py-0.5 rounded bg-zinc-800/70 hover:bg-zinc-700/80 text-[var(--console-fg-secondary)] border border-[var(--surface-console-border)] text-[11px] transition-colors"
              >
                cat -n
              </button>
              <button
                onClick={() => void runCliCommand("head -n 15")}
                className="px-2 py-0.5 rounded bg-zinc-800/70 hover:bg-zinc-700/80 text-[var(--console-fg-secondary)] border border-[var(--surface-console-border)] text-[11px] transition-colors"
              >
                head -n 15
              </button>
              <button
                onClick={() => void runCliCommand("tail -n 15")}
                className="px-2 py-0.5 rounded bg-zinc-800/70 hover:bg-zinc-700/80 text-[var(--console-fg-secondary)] border border-[var(--surface-console-border)] text-[11px] transition-colors"
              >
                tail -n 15
              </button>
              <button
                onClick={() => void runCliCommand("sha256sum")}
                className="px-2 py-0.5 rounded bg-zinc-800/70 hover:bg-zinc-700/80 text-[var(--console-fg-secondary)] border border-[var(--surface-console-border)] text-[11px] transition-colors"
              >
                sha256sum
              </button>
              <button
                onClick={() => void runCliCommand("stat")}
                className="px-2 py-0.5 rounded bg-zinc-800/70 hover:bg-zinc-700/80 text-[var(--console-fg-secondary)] border border-[var(--surface-console-border)] text-[11px] transition-colors"
              >
                stat
              </button>
              <button
                onClick={() => void runCliCommand("help")}
                className="px-2 py-0.5 rounded bg-zinc-800/70 hover:bg-zinc-700/80 text-[var(--console-fg-secondary)] border border-[var(--surface-console-border)] text-[11px] transition-colors"
              >
                help
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain bg-[var(--surface-console-recessed)] border border-[var(--surface-console-border)] rounded-lg p-3 text-xs font-mono space-y-3">
              <div className="text-[var(--console-fg-muted)] pb-2 border-b border-[var(--surface-console-border-subtle)]">
                Cauveris Read-Only Forensic Console. Commands inspect live artifact metadata and verified evidence buffers.
              </div>

              {cliLogs.length === 0 ? (
                <div className="text-[var(--console-fg-muted)] italic py-6 text-center">
                  Run a read-only command above or type <code className="text-[var(--console-fg-secondary)]">grep &lt;pattern&gt;</code> below.
                </div>
              ) : (
                cliLogs.map((log, idx) => (
                  <div key={idx} className="space-y-1">
                    <div className="flex items-center gap-2 text-[var(--console-fg-primary)] font-medium">
                      <span className="text-[var(--console-fg-muted)]">cauveris$</span>
                      <span>{log.cmd}</span>
                      <span className="text-[10px] text-[var(--console-fg-muted)] ml-auto">
                        {log.time}
                      </span>
                    </div>
                    <div className="pl-3 border-l border-[var(--surface-console-border)] text-[var(--console-fg-secondary)] space-y-0.5 whitespace-pre-wrap">
                      {log.output.map((outLine, oIdx) => (
                        <div key={oIdx}>{outLine}</div>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runCliCommand(cliInput);
              }}
              className="flex items-center gap-2 bg-[var(--surface-console-footer)] border border-[var(--surface-console-border)] rounded-lg p-1.5 shrink-0"
            >
              <span className="text-[var(--console-fg-muted)] font-normal text-xs pl-1">
                cauveris:evidence$&nbsp;
              </span>
              <input
                type="text"
                placeholder="Type read-only command (grep <pattern>, cat, head, tail, sha256sum, stat)..."
                value={cliInput}
                onChange={(e) => setCliInput(e.target.value)}
                disabled={cliRunning}
                className="flex-1 bg-transparent text-xs font-mono text-[var(--console-fg-primary)] placeholder:text-[var(--console-fg-muted)] focus:outline-none"
              />
              <button
                type="submit"
                disabled={cliRunning}
                className="px-2.5 py-1 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-[var(--console-fg-primary)] border border-[var(--surface-console-border)] rounded text-xs font-medium transition-colors"
              >
                {cliRunning ? "Running..." : "Execute"}
              </button>
            </form>
          </Tabs.Content>

          {/* TAB 3: PROVENANCE PANEL */}
          <Tabs.Content
            value="provenance"
            forceMount
            className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 space-y-4 mt-2.5"
          >
            <ProvenancePanel data={inspectorData} />
          </Tabs.Content>

          {/* TAB 4: CONFIDENCE PANEL */}
          <Tabs.Content
            value="confidence"
            forceMount
            className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 space-y-4 mt-2.5"
          >
            <ConfidencePanel data={inspectorData} />
          </Tabs.Content>

          {/* TAB 5: RELATED PANEL */}
          <Tabs.Content
            value="related"
            forceMount
            className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 space-y-4 mt-2.5"
          >
            <RelatedPanel data={inspectorData} />
          </Tabs.Content>

          {/* TAB 6: EVIDENCE PANEL */}
          <Tabs.Content
            value="evidence"
            forceMount
            className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 space-y-4 mt-2.5"
          >
            <EvidencePanel data={inspectorData} />
          </Tabs.Content>
        </Tabs>
      </div>

      {/* PERMANENT CONSOLE FOOTER */}
      <footer className="h-7 px-3.5 border-t border-[var(--surface-console-border)] bg-[var(--surface-console-footer)] text-[11px] font-mono text-[var(--console-fg-muted)] flex items-center justify-between shrink-0 select-none">
        <div className="flex items-center gap-2.5">
          <div className="flex items-center gap-1.5">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                bufferState.status === "error"
                  ? "bg-[var(--signal-failure)]"
                  : bufferState.status === "loading"
                    ? "bg-[var(--signal-derived)]"
                    : "bg-[var(--signal-verified)]"
              }`}
            />
            <span className="text-[var(--console-fg-secondary)] font-medium">
              {bufferState.status === "loading"
                ? "LOADING"
                : bufferState.status === "error"
                  ? "PREVIEW ERROR"
                  : "CONSOLE READY"}
            </span>
          </div>
          <span className="text-zinc-600">•</span>
          <span>UTF-8</span>
          <span className="text-zinc-600">•</span>
          <span>{displayType}</span>
          <span className="text-zinc-600">•</span>
          <span>READ-ONLY</span>
        </div>

        <div className="hidden md:flex items-center gap-2 text-[var(--console-fg-muted)]">
          <span>{hasBuffer ? `${bufferState.lines.length} lines` : "No text buffer"}</span>
          {reportedSize > 0 && (
            <>
              <span className="text-zinc-600">|</span>
              <span>{formatBytes(reportedSize)}</span>
            </>
          )}
        </div>

        <div className="flex items-center gap-3 text-[var(--console-fg-muted)]">
          <span className="font-mono text-[10.5px]">
            {checksum ? `SHA-256: ${checksum.slice(0, 14)}…` : "SHA-256: —"}
          </span>
          <span className="text-zinc-600 hidden sm:inline">•</span>
          <span className="text-[10.5px] hidden sm:inline">Esc to close</span>
        </div>
      </footer>
    </aside>
  );
}

/* -------------------------------------------------------------------------- */
/* Helper Highlight Renderer                                                  */
/* -------------------------------------------------------------------------- */
function renderHighlightedText(text: unknown, query: string): ReactNode {
  const str = toText(text, "");
  if (!query.trim()) return str;
  const parts = str.split(new RegExp(`(${escapeRegExp(query)})`, "gi"));
  return (
    <>
      {parts.map((part, i) =>
        part.toLowerCase() === query.toLowerCase() ? (
          <mark
            key={i}
            className="bg-[var(--color-attention-muted)] text-[var(--color-attention-fg)] border-b border-[var(--color-attention-fg)]/60 font-medium px-0.5 rounded-[1px]"
          >
            {part}
          </mark>
        ) : (
          part
        )
      )}
    </>
  );
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/* -------------------------------------------------------------------------- */
/* Provenance Panel (100% live data — zero synthetic lineage or checksums)    */
/* -------------------------------------------------------------------------- */
function ProvenancePanel({ data }: { data: InspectorData }) {
  if (!data.mode) return <EmptyState message="No element selected" />;

  const sourceArtifacts = asArray<any>(data.elementData?.source_artifacts);
  const directEvidence = data.evidenceData
    ? [
        {
          id: data.evidenceData.id || data.evidenceId,
          name: data.evidenceData.name || data.evidenceData.path,
          type: data.evidenceData.type || data.evidenceData.file_type,
          checksum: data.evidenceData.checksum || data.evidenceData.checksum_sha256,
          size: data.evidenceData.size || data.evidenceData.size_bytes,
          timestamp: data.evidenceData.ingested_at,
        },
      ]
    : [];
  const artifactsToRender = sourceArtifacts.length > 0 ? sourceArtifacts : directEvidence;

  const lineageSteps = asArray<any>(
    data.elementData?.lineage ?? data.evidenceData?.lineage ?? data.hypothesisData?.lineage
  );

  const checksums: Array<{ label: string; value: string }> = [];
  const elChecksum = toText(data.elementData?.checksum, "");
  const evChecksum = toText(data.evidenceData?.checksum || data.evidenceData?.checksum_sha256, "");
  const hypChecksum = toText(data.hypothesisData?.checksum, "");
  if (elChecksum) checksums.push({ label: "Element SHA-256", value: elChecksum });
  if (evChecksum && evChecksum !== elChecksum) checksums.push({ label: "SHA-256", value: evChecksum });
  if (hypChecksum && hypChecksum !== elChecksum && hypChecksum !== evChecksum) {
    checksums.push({ label: "Hypothesis SHA-256", value: hypChecksum });
  }

  return (
    <div className="space-y-4">
      <div>
        <h4 className="text-xs font-medium uppercase tracking-wider text-zinc-400 mb-2">
          Source Artifacts
        </h4>
        <div className="space-y-2">
          {artifactsToRender.length > 0 ? (
            artifactsToRender.map((artifact: any, i: number) => (
              <ArtifactRow key={i} artifact={artifact} />
            ))
          ) : (
            <div className="text-xs text-zinc-500 text-center py-4">
              No source artifacts recorded on this item.
            </div>
          )}
        </div>
      </div>

      <Divider />

      <div>
        <h4 className="text-xs font-medium uppercase tracking-wider text-zinc-400 mb-2">
          Lineage
        </h4>
        <div className="space-y-2">
          {lineageSteps.length > 0 ? (
            lineageSteps.map((step: any, i: number) => <LineageStep key={i} step={step} />)
          ) : (
            <div className="text-xs text-zinc-500 text-center py-4">
              No recorded transformation lineage for this item yet.
            </div>
          )}
        </div>
      </div>

      <Divider />

      <div>
        <h4 className="text-xs font-medium uppercase tracking-wider text-zinc-400 mb-2">
          Timestamps
        </h4>
        <div className="space-y-1">
          {data.elementData?.created_at && (
            <KVRow label="Created" value={formatTimestamp(data.elementData.created_at)} />
          )}
          {data.elementData?.updated_at && (
            <KVRow label="Updated" value={formatTimestamp(data.elementData.updated_at)} />
          )}
          {data.elementData?.ingested_at && (
            <KVRow label="Ingested" value={formatTimestamp(data.elementData.ingested_at)} />
          )}
          {data.evidenceData?.ingested_at && (
            <KVRow label="Ingested" value={formatTimestamp(data.evidenceData.ingested_at)} />
          )}
          {!data.elementData?.created_at &&
            !data.elementData?.updated_at &&
            !data.elementData?.ingested_at &&
            !data.evidenceData?.ingested_at && (
              <div className="text-xs text-zinc-500 text-center py-4">
                No timestamps available
              </div>
            )}
        </div>
      </div>

      <Divider />

      <div>
        <h4 className="text-xs font-medium uppercase tracking-wider text-zinc-400 mb-2">
          Checksums
        </h4>
        <div className="space-y-1">
          {checksums.length > 0 ? (
            checksums.map((item, idx) => (
              <KVRow
                key={idx}
                label={item.label}
                value={
                  <code className="font-mono text-xs text-zinc-300 bg-zinc-900 border border-zinc-800 px-1.5 py-0.5 rounded break-all">
                    {item.value}
                  </code>
                }
              />
            ))
          ) : (
            <div className="text-xs text-zinc-500 text-center py-4">
              No checksums recorded for this item.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Confidence Panel (100% live metrics — zero hardcoded 85% / 98.5% defaults) */
/* -------------------------------------------------------------------------- */
function ConfidencePanel({ data }: { data: InspectorData }) {
  if (!data.mode) return <EmptyState message="No element selected" />;

  const rawConfidence =
    data.elementData?.confidence ??
    data.hypothesisData?.confidence ??
    data.evidenceData?.confidence ??
    data.patchData?.confidence;

  const hasConfidence =
    rawConfidence !== undefined &&
    rawConfidence !== null &&
    Number.isFinite(Number(rawConfidence));

  const normalizedConfidence = hasConfidence
    ? Number(rawConfidence) <= 1 && Number(rawConfidence) > 0
      ? Number(rawConfidence) * 100
      : Math.max(0, Math.min(100, Number(rawConfidence)))
    : null;

  const rawUncertainty =
    data.elementData?.uncertainty ?? data.hypothesisData?.uncertainty;
  const hasUncertainty =
    rawUncertainty !== undefined &&
    rawUncertainty !== null &&
    Number.isFinite(Number(rawUncertainty));
  const uncertainty = hasUncertainty ? Number(rawUncertainty) : null;

  const limitations = asArray<unknown>(
    data.elementData?.limitations ??
      data.hypothesisData?.limitations ??
      data.patchData?.limitations
  )
    .map((l) => toText(l, ""))
    .filter(Boolean);

  const validation = data.elementData?.validation ?? data.hypothesisData?.validation;

  if (normalizedConfidence === null && uncertainty === null && limitations.length === 0 && !validation) {
    return (
      <EmptyState message="Confidence and calibration metrics are computed during Causal Verification. Run the investigation pipeline to populate real scores." />
    );
  }

  return (
    <div className="space-y-4">
      {normalizedConfidence !== null && (
        <div>
          <h4 className="text-xs font-medium uppercase tracking-wider text-zinc-400 mb-2">
            Confidence Score
          </h4>
          <div className="flex items-center gap-4">
            <div className="relative flex-shrink-0" style={{ width: 68, height: 68 }}>
              <svg viewBox="0 0 72 72" className="w-full h-full transform -rotate-90">
                <circle
                  cx="36"
                  cy="36"
                  r="32"
                  fill="none"
                  stroke="var(--color-border-default, #27272a)"
                  strokeWidth="4"
                />
                <circle
                  cx="36"
                  cy="36"
                  r="32"
                  fill="none"
                  stroke={getConfidenceColor(normalizedConfidence)}
                  strokeWidth="4"
                  strokeDasharray={201}
                  strokeDashoffset={201 * (1 - normalizedConfidence / 100)}
                  strokeLinecap="round"
                  className="transition-all duration-500"
                />
              </svg>
              <div className="absolute inset-0 flex items-center justify-center">
                <span className="text-lg font-mono font-bold text-zinc-200">
                  {Math.round(normalizedConfidence)}%
                </span>
              </div>
            </div>

            {uncertainty !== null ? (
              <div className="flex-1 space-y-2">
                <div>
                  <div className="flex justify-between text-xs">
                    <span className="text-zinc-400">Lower Bound</span>
                    <span className="font-medium text-zinc-300">
                      {Math.max(0, Math.round((normalizedConfidence - uncertainty) * 100) / 100)}%
                    </span>
                  </div>
                  <div className="h-1 bg-zinc-800 rounded-full overflow-hidden mt-1">
                    <div
                      className="h-full bg-zinc-500"
                      style={{ width: `${Math.max(0, normalizedConfidence - uncertainty)}%` }}
                    />
                  </div>
                </div>
                <div>
                  <div className="flex justify-between text-xs">
                    <span className="text-zinc-400">Upper Bound</span>
                    <span className="font-medium text-zinc-300">
                      {Math.min(100, Math.round((normalizedConfidence + uncertainty) * 100) / 100)}%
                    </span>
                  </div>
                  <div className="h-1 bg-zinc-800 rounded-full overflow-hidden mt-1">
                    <div
                      className="h-full bg-zinc-400"
                      style={{ width: `${Math.min(100, normalizedConfidence + uncertainty)}%` }}
                    />
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-xs text-zinc-400">
                Point estimate reported by pipeline without an uncertainty interval.
              </p>
            )}
          </div>
        </div>
      )}

      {uncertainty !== null && (
        <>
          <Divider />
          <div>
            <h4 className="text-xs font-medium uppercase tracking-wider text-zinc-400 mb-2">
              Uncertainty
            </h4>
            <div className="space-y-2">
              <KVRow label="Uncertainty Range" value={`±${uncertainty.toFixed(2)}%`} />
              {(data.elementData?.uncertainty_method || data.hypothesisData?.uncertainty_method) && (
                <KVRow
                  label="Method"
                  value={toText(
                    data.elementData?.uncertainty_method || data.hypothesisData?.uncertainty_method
                  )}
                />
              )}
            </div>
          </div>
        </>
      )}

      {limitations.length > 0 && (
        <>
          <Divider />
          <div>
            <h4 className="text-xs font-medium uppercase tracking-wider text-zinc-400 mb-2">
              Limitations
            </h4>
            <div className="space-y-2">
              {limitations.map((lim, i) => (
                <LimitationRow key={i} text={lim} />
              ))}
            </div>
          </div>
        </>
      )}

      {validation && typeof validation === "object" && (
        <>
          <Divider />
          <div>
            <h4 className="text-xs font-medium uppercase tracking-wider text-zinc-400 mb-2">
              Validation
            </h4>
            <div className="space-y-1">
              {Object.entries(validation).map(([k, v]) => (
                <KVRow key={k} label={k} value={toText(v, "—")} />
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Related Panel (100% live links — zero hardcoded payments-gateway mocks)    */
/* -------------------------------------------------------------------------- */
function RelatedPanel({ data }: { data: InspectorData }) {
  if (!data.mode) return <EmptyState message="No element selected" />;

  const related = {
    nodes: asArray<any>(data.elementData?.related_nodes),
    edges: asArray<any>(data.elementData?.related_edges),
    hypotheses: asArray<any>(data.elementData?.related_hypotheses),
    experiments: asArray<any>(
      data.hypothesisData?.related_experiments ?? data.elementData?.related_experiments
    ),
    patches: asArray<any>(
      data.hypothesisData?.candidate_patches ?? data.elementData?.candidate_patches
    ),
  };

  const totalCount =
    related.nodes.length +
    related.edges.length +
    related.hypotheses.length +
    related.experiments.length +
    related.patches.length;

  if (totalCount === 0) {
    return (
      <EmptyState message="No related topology nodes, hypotheses, experiments, or patch candidates are linked to this item yet." />
    );
  }

  return (
    <div className="space-y-4">
      {related.nodes.length > 0 && (
        <EntityGroup
          title="Related Nodes"
          count={related.nodes.length}
          icon={<Zap className="h-3.5 w-3.5 text-zinc-400" />}
        >
          {related.nodes.map((node: any, i: number) => (
            <EntityRow key={i} entity={node} type="node" />
          ))}
        </EntityGroup>
      )}

      {related.edges.length > 0 && (
        <>
          <Divider />
          <EntityGroup
            title="Related Edges"
            count={related.edges.length}
            icon={<LinkIcon className="h-3.5 w-3.5 text-zinc-400" />}
          >
            {related.edges.map((edge: any, i: number) => (
              <EntityRow key={i} entity={edge} type="edge" />
            ))}
          </EntityGroup>
        </>
      )}

      {related.hypotheses.length > 0 && (
        <>
          <Divider />
          <EntityGroup
            title="Related Hypotheses"
            count={related.hypotheses.length}
            icon={<Shield className="h-3.5 w-3.5 text-zinc-400" />}
          >
            {related.hypotheses.map((hyp: any, i: number) => (
              <EntityRow key={i} entity={hyp} type="hypothesis" />
            ))}
          </EntityGroup>
        </>
      )}

      {related.experiments.length > 0 && (
        <>
          <Divider />
          <EntityGroup
            title="Related Experiments"
            count={related.experiments.length}
            icon={<Search className="h-3.5 w-3.5 text-zinc-400" />}
          >
            {related.experiments.map((exp: any, i: number) => (
              <EntityRow key={i} entity={exp} type="experiment" />
            ))}
          </EntityGroup>
        </>
      )}

      {related.patches.length > 0 && (
        <>
          <Divider />
          <EntityGroup
            title="Candidate Patches"
            count={related.patches.length}
            icon={<Eye className="h-3.5 w-3.5 text-zinc-400" />}
          >
            {related.patches.map((patch: any, i: number) => (
              <EntityRow key={i} entity={patch} type="patch" />
            ))}
          </EntityGroup>
        </>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Evidence Panel                                                             */
/* -------------------------------------------------------------------------- */
function EvidencePanel({ data }: { data: InspectorData }) {
  if (!data.mode) return <EmptyState message="No element selected" />;

  const supporting = asArray<any>(data.hypothesisData?.supporting_evidence);
  const contradicting = asArray<any>(data.hypothesisData?.contradicting_evidence);
  const evidenceItems = data.evidenceData
    ? [data.evidenceData]
    : asArray<any>(data.elementData?.related_evidence);

  if (supporting.length === 0 && contradicting.length === 0 && evidenceItems.length === 0) {
    return <EmptyState message="No linked evidence items recorded for this selection." />;
  }

  return (
    <div className="space-y-4">
      {supporting.length > 0 && (
        <div>
          <h4 className="text-xs font-medium uppercase tracking-wider text-zinc-400 mb-2 flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--signal-verified)]" />
            Supporting Evidence ({supporting.length})
          </h4>
          <div className="space-y-2">
            {supporting.map((ev: any, i: number) => (
              <EvidenceSubRow key={i} evidence={ev} stance="supporting" />
            ))}
          </div>
        </div>
      )}

      {contradicting.length > 0 && (
        <>
          <Divider />
          <h4 className="text-xs font-medium uppercase tracking-wider text-zinc-400 mb-2 flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--signal-failure)]" />
            Contradicting Evidence ({contradicting.length})
          </h4>
          <div className="space-y-2">
            {contradicting.map((ev: any, i: number) => (
              <EvidenceSubRow key={i} evidence={ev} stance="contradicting" />
            ))}
          </div>
        </>
      )}

      {evidenceItems.length > 0 && (
        <div>
          <h4 className="text-xs font-medium uppercase tracking-wider text-zinc-400 mb-2">
            Evidence Items
          </h4>
          <div className="space-y-2">
            {evidenceItems.map((ev: any, i: number) => (
              <EvidenceSubRow key={i} evidence={ev} stance="neutral" />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Helper Rows                                                                */
/* -------------------------------------------------------------------------- */
function EmptyState({ message }: { message: string }) {
  return (
    <div className="flex flex-col items-center justify-center h-full min-h-[180px] gap-3 text-center px-6">
      <Search className="h-7 w-7 text-zinc-600" />
      <span className="text-zinc-500 text-xs max-w-sm leading-relaxed">{message}</span>
    </div>
  );
}

function ArtifactRow({ artifact }: { artifact: any }) {
  const checksumText = toText(artifact?.checksum, "");
  return (
    <div className="p-2.5 rounded-lg bg-zinc-900/70 border border-zinc-800/80 hover:bg-zinc-800/60 transition-colors">
      <div className="flex items-center justify-between gap-2 mb-1">
        <span className="text-xs font-medium text-zinc-200 truncate">
          {toText(artifact?.name || artifact?.id, "artifact")}
        </span>
        {artifact?.type && (
          <Badge variant="muted" className="text-[10px]">
            {toText(artifact.type)}
          </Badge>
        )}
      </div>
      <div className="flex items-center gap-2 text-[11px] text-zinc-500">
        {checksumText && <span className="font-mono">{checksumText.slice(0, 16)}…</span>}
        {artifact?.size ? <span>{formatBytes(artifact.size)}</span> : null}
        {artifact?.timestamp ? <span>{formatTimestamp(artifact.timestamp)}</span> : null}
      </div>
    </div>
  );
}

function LineageStep({ step }: { step: any }) {
  return (
    <div className="flex items-start gap-2.5 p-2 rounded-lg bg-zinc-900/70 border border-zinc-800/80">
      <div className="flex h-5 w-5 items-center justify-center rounded bg-zinc-800 border border-zinc-700/80 text-zinc-300 text-[10px] font-mono">
        {toText(step?.order, "01")}
      </div>
      <div className="flex-1 min-w-0">
        <div className="text-xs font-medium text-zinc-200 truncate">
          {toText(step?.operation || step?.transform, "step")}
        </div>
        <div className="text-[11px] text-zinc-500 truncate">
          {toText(step?.input, "—")} → {toText(step?.output, "—")}
        </div>
        {step?.timestamp && (
          <div className="text-[10px] text-zinc-600">{formatTimestamp(step.timestamp)}</div>
        )}
      </div>
    </div>
  );
}

function KVRow({ label, value, sub }: { label: string; value: ReactNode; sub?: string }) {
  return (
    <div className="flex items-start justify-between gap-4 py-1 text-xs">
      <div className="flex-1 min-w-0">
        <span className="text-zinc-400">{label}</span>
        {sub && <span className="block text-[11px] text-zinc-500">{sub}</span>}
      </div>
      <div className="text-right font-medium text-zinc-300 flex-shrink-0">{value}</div>
    </div>
  );
}

function LimitationRow({ text }: { text: string }) {
  return (
    <div className="flex items-start gap-2 p-2 rounded-lg bg-zinc-900/70 border border-zinc-800/80">
      <AlertTriangle className="h-3.5 w-3.5 text-[var(--signal-warning)] flex-shrink-0 mt-0.5" />
      <span className="text-xs text-zinc-400">{text}</span>
    </div>
  );
}

function EntityGroup({
  title,
  count,
  icon,
  children,
}: {
  title: string;
  count: number;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <div>
      <h4 className="text-xs font-medium uppercase tracking-wider text-zinc-400 mb-2 flex items-center gap-1.5">
        {icon}
        {title} ({count})
      </h4>
      <div className="space-y-1">{children}</div>
    </div>
  );
}

function EntityRow({ entity, type }: { entity: any; type: string }) {
  return (
    <div className="w-full flex items-center gap-2 p-2 rounded-lg bg-zinc-900/70 border border-zinc-800/80 hover:bg-zinc-800/60 transition-colors text-left text-xs">
      <div className="flex-1 min-w-0">
        <div className="font-medium text-zinc-200 truncate">
          {toText(entity?.label || entity?.title || entity?.id, "entity")}
        </div>
        <div className="text-[10px] text-zinc-500 truncate">{toText(entity?.type, type)}</div>
      </div>
    </div>
  );
}

function EvidenceSubRow({
  evidence,
  stance,
}: {
  evidence: any;
  stance: "supporting" | "contradicting" | "neutral";
}) {
  return (
    <div className="w-full flex items-start gap-2 p-2 rounded-lg bg-zinc-900/70 border border-zinc-800/80 text-left text-xs">
      <div className="flex h-4 w-4 items-center justify-center rounded bg-zinc-800 shrink-0 mt-0.5">
        {stance === "supporting" && <Check className="h-3 w-3 text-emerald-400" />}
        {stance === "contradicting" && <X className="h-3 w-3 text-red-400" />}
        {stance === "neutral" && <div className="h-1.5 w-1.5 rounded-full bg-zinc-400" />}
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="font-medium text-zinc-200 truncate">
            {toText(evidence?.name || evidence?.path || evidence?.id, "evidence")}
          </span>
          {evidence?.type && (
            <Badge variant="muted" className="text-[10px]">
              {toText(evidence.type)}
            </Badge>
          )}
        </div>
        {evidence?.status && (
          <div className="text-[11px] text-zinc-500 truncate">{toText(evidence.status)}</div>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Utilities                                                                  */
/* -------------------------------------------------------------------------- */
function getModeLabel(mode: InspectorMode): string {
  if (!mode) return "Inspector";
  const labels: Record<Exclude<InspectorMode, null>, string> = {
    timeline: "Timeline Event",
    graph: "Graph Element",
    evidence: "Evidence Item",
    hypothesis: "Hypothesis",
    experiment: "Experiment",
    patch: "Patch Candidate",
  };
  return labels[mode] || "Evidence Item";
}

function formatTimestamp(ts: string | number): string {
  const date = new Date(typeof ts === "number" ? ts : Date.parse(ts));
  if (isNaN(date.getTime())) return toText(ts, "—");
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function formatBytes(bytes: unknown): string {
  const n = toFiniteNumber(bytes, 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function getConfidenceColor(confidence: number): string {
  if (confidence >= 80) return "var(--signal-verified, #3fb950)";
  if (confidence >= 60) return "var(--signal-warning, #d29922)";
  return "var(--signal-failure, #f85149)";
}

function detectLanguage(filename: unknown): string {
  const f = toText(filename, "").toLowerCase();
  if (f.endsWith(".py")) return "python";
  if (f.endsWith(".toml")) return "toml";
  if (f.endsWith(".yaml") || f.endsWith(".yml")) return "yaml";
  if (f.endsWith(".json") || f.endsWith(".jsonl")) return "json";
  if (f.endsWith(".sh") || f.endsWith(".bash")) return "bash";
  if (f.endsWith(".log") || f.endsWith(".txt")) return "log";
  if (f.endsWith(".csv")) return "csv";
  if (f.endsWith(".diff") || f.endsWith(".patch")) return "diff";
  return "text";
}
