"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ComponentType } from "react";
import {
  ChevronRight,
  Clock,
  Database,
  Eye,
  FileText,
  GitBranch,
  RotateCcw,
  Shield,
  Wrench,
} from "lucide-react";
import { useShell } from "@/lib/useShell";
import { useProjectStore } from "@/lib/stores/useProjectStore";
import { useWorkbenchStore } from "@/lib/stores/useWorkbenchStore";

export interface StageRailNode {
  index: string;
  key: string;
  label: string;
  href: string;
  matchTokens: string[];
}

export const FORENSIC_STAGES: StageRailNode[] = [
  {
    index: "01",
    key: "intake",
    label: "INTAKE",
    href: "/evidence-vault",
    matchTokens: ["INGEST", "INTAKE", "PARSE", "VALIDATE", "EVIDENCE"],
  },
  {
    index: "02",
    key: "timeline",
    label: "TIMELINE",
    href: "/reality-rewind",
    matchTokens: ["TIMELINE", "TEMPORAL", "CLOCK", "ALIGN"],
  },
  {
    index: "03",
    key: "causality",
    label: "CAUSALITY",
    href: "/causal-constellation",
    matchTokens: ["CAUSAL", "HYPOTHESIS", "GRAPH", "MECHANISM"],
  },
  {
    index: "04",
    key: "twin",
    label: "TWIN",
    href: "/holographic-reconstruction",
    matchTokens: ["TWIN", "HOLOGRAPHIC", "RECONSTRUCT", "SIMULAT"],
  },
  {
    index: "05",
    key: "patch",
    label: "PATCH",
    href: "/patch-forge",
    matchTokens: ["PATCH", "REPAIR", "SYNTH"],
  },
  {
    index: "06",
    key: "verify",
    label: "VERIFY",
    href: "/victory-replay",
    matchTokens: ["VERIFY", "INVARIANT", "REPLAY", "REPORT", "PACKAGE"],
  },
];

const STAGE_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  intake: Database,
  timeline: Clock,
  causality: GitBranch,
  twin: Eye,
  patch: Wrench,
  verify: Shield,
};

type StageLedState = "done" | "active" | "failed" | "idle";

function resolveStageStatuses(
  pipelineState: string,
  activeStageToken?: string | null
): StageLedState[] {
  const normState = (pipelineState || "").toUpperCase();
  const normToken = (activeStageToken || "").toUpperCase();

  if (normState === "SUCCESS" || normState === "COMPLETED" || normState === "VERIFIED") {
    return FORENSIC_STAGES.map(() => "done");
  }

  let activeIdx = -1;
  if (normToken) {
    activeIdx = FORENSIC_STAGES.findIndex((st) =>
      st.matchTokens.some((tok) => normToken.includes(tok))
    );
  }

  if (normState === "RUNNING" || normState === "IN_PROGRESS") {
    const idx = activeIdx >= 0 ? activeIdx : 0;
    return FORENSIC_STAGES.map((_, i) => (i < idx ? "done" : i === idx ? "active" : "idle"));
  }

  if (normState === "FAILED" || normState === "ERROR") {
    const idx = activeIdx >= 0 ? activeIdx : 0;
    return FORENSIC_STAGES.map((_, i) => (i < idx ? "done" : i === idx ? "failed" : "idle"));
  }

  if (normState === "DEGRADED" || normState === "PARTIAL") {
    const idx = activeIdx >= 0 ? activeIdx : 3;
    return FORENSIC_STAGES.map((_, i) => (i <= idx ? "done" : "idle"));
  }

  if (normState === "OBSERVED" || normState === "LOADED" || normState === "IDLE") {
    return FORENSIC_STAGES.map((_, i) => (i === 0 ? "done" : "idle"));
  }

  return FORENSIC_STAGES.map(() => "idle");
}

/**
 * Forensic Causal Pipeline Strip (`PipelineStageRail`).
 *
 * Borderless tonal telemetry rail docked at the top of the investigation body:
 * renders the directed 6-stage causal sequence (Intake -> Timeline -> Causality ->
 * Twin -> Patch -> Verify) inside a recessed tonal channel with directional signal
 * connectors, a live 6-LED execution progress meter, and drawer triggers for the
 * Engineering Lab Notebook and Checkpoint Ledger.
 */
export function PipelineStageRail() {
  const pathname = usePathname();
  const { state } = useShell();
  const activeProject = useProjectStore((s) => s.activeProject);
  const stageRailVisible = useWorkbenchStore((s) => s.stageRailVisible);
  const checkpointDrawerOpen = useWorkbenchStore((s) => s.checkpointDrawerOpen);
  const notebookDrawerOpen = useWorkbenchStore((s) => s.notebookDrawerOpen);
  const setCheckpointDrawerOpen = useWorkbenchStore((s) => s.setCheckpointDrawerOpen);
  const setNotebookDrawerOpen = useWorkbenchStore((s) => s.setNotebookDrawerOpen);

  if (!stageRailVisible) return null;

  const incidentId = activeProject?.incident_id || state.incidentContext?.id;
  if (!incidentId) return null;

  const pipelineState = state.incidentContext?.state || "OBSERVED";
  const activeStageToken = state.incidentContext?.pipelineStage;
  const ledStates = resolveStageStatuses(pipelineState, activeStageToken);
  const completedCount = ledStates.filter((s) => s === "done").length;
  const hasNotes = Boolean(activeProject?.notebook_md?.trim());
  const checkpointCount = activeProject?.checkpoint_count ?? 0;

  return (
    <div
      className="h-[var(--workbench-stagerail-height,48px)] w-full bg-[var(--surface-rail,var(--color-canvas-inset))] shadow-[var(--elevation-tile)] px-3 sm:px-4 flex items-center justify-between gap-2 select-none shrink-0 overflow-x-auto"
      role="navigation"
      aria-label="Forensic pipeline sequence rail"
      data-testid="pipeline-stage-rail"
    >
      {/* Left: Directed 6-Stage Causal Investigation Conduit (Borderless Tonal Channel) */}
      <ol className="flex items-center gap-0.5 rounded-[var(--radius-md,6px)] bg-[var(--surface-well,var(--color-canvas))] p-1 shrink-0">
        {FORENSIC_STAGES.map((stage, idx) => {
          const isCurrentRoute =
            pathname === stage.href || pathname?.startsWith(`${stage.href}/`);
          const led = ledStates[idx];
          const prevLed = idx > 0 ? ledStates[idx - 1] : null;
          const StageIcon = STAGE_ICONS[stage.key] || Database;

          const connectorClass =
            prevLed === "done"
              ? "text-[var(--signal-verified)]/80"
              : prevLed === "active"
                ? "text-[var(--signal-derived)]"
                : "text-[var(--color-fg-subtle)]/45";

          const pillToneClass = isCurrentRoute
            ? "bg-[var(--surface-card)] dark:bg-[var(--surface-tile)] text-[var(--color-fg-default)] font-semibold shadow-[var(--elevation-tile)]"
            : led === "active"
              ? "bg-[var(--color-accent-subtle)] text-[var(--color-accent-fg)] font-medium"
              : led === "failed"
                ? "bg-[var(--color-danger-subtle)] text-[var(--color-danger-fg)] font-medium"
                : led === "done"
                  ? "text-[var(--color-fg-default)] font-medium hover:bg-[var(--surface-card)] dark:hover:bg-[var(--surface-tile)]/75"
                  : "text-[var(--color-fg-muted)] font-medium hover:bg-[var(--surface-card)] dark:hover:bg-[var(--surface-tile)]/60 hover:text-[var(--color-fg-default)]";

          return (
            <li key={stage.key} className="flex items-center">
              {idx > 0 && (
                <ChevronRight
                  aria-hidden="true"
                  className={`h-3.5 w-3.5 shrink-0 transition-colors ${connectorClass}`}
                />
              )}

              <Link
                href={stage.href}
                title={`Stage ${stage.index}: ${stage.label}`}
                aria-current={isCurrentRoute ? "page" : undefined}
                className={`group relative flex items-center gap-1.5 h-[32px] px-2.5 rounded-[var(--radius-sm,4px)] transition-all duration-150 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${pillToneClass}`}
              >
                {/* Domain Icon with Live Telemetry Pip */}
                <span className="relative flex items-center justify-center shrink-0" aria-hidden="true">
                  <StageIcon
                    className={`h-4 w-4 transition-colors ${
                      isCurrentRoute
                        ? "text-[var(--color-accent-fg)]"
                        : led === "active"
                          ? "text-[var(--signal-derived)]"
                          : led === "done"
                            ? "text-[var(--signal-verified)]"
                            : led === "failed"
                              ? "text-[var(--signal-failure)]"
                              : "text-[var(--color-fg-muted)] group-hover:text-[var(--color-fg-default)]"
                    }`}
                  />
                  {led === "active" && (
                    <span className="absolute -top-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-[var(--signal-derived)] animate-ping" />
                  )}
                </span>

                {/* Tabular Numeric Index */}
                <span
                  className={`font-mono text-[13px] tabular-nums ${
                    isCurrentRoute
                      ? "text-[var(--color-accent-fg)]"
                      : "text-[var(--color-fg-muted)]"
                  }`}
                >
                  {stage.index}
                </span>

                {/* Stage Title */}
                <span className="font-sans text-[14px] tracking-[0.02em]">
                  {stage.label}
                </span>

                {/* Current Route Accent Indicator Bar */}
                {isCurrentRoute && (
                  <span
                    className="absolute bottom-0 inset-x-2.5 h-[2px] rounded-full bg-[var(--color-accent-fg)]"
                    aria-hidden="true"
                  />
                )}
              </Link>
            </li>
          );
        })}
      </ol>

      {/* Right: Causal Telemetry Meter & Borderless Auxiliary Drawers */}
      <div className="hidden md:flex items-center gap-2 shrink-0">
        {/* Compact 6-Segment Pipeline Progress Readout */}
        <div
          className="hidden xl:flex items-center gap-2 h-[32px] px-2.5 rounded-[var(--radius-md,6px)] bg-[var(--surface-well,var(--color-canvas))]"
          title={
            activeStageToken
              ? `Pipeline ${pipelineState} · Stage ${activeStageToken}`
              : `Pipeline state: ${pipelineState}`
          }
        >
          <div className="flex items-center gap-1" aria-hidden="true">
            {ledStates.map((led, i) => (
              <span
                key={FORENSIC_STAGES[i].key}
                className={`h-2 w-2.5 rounded-[2px] transition-colors ${
                  led === "done"
                    ? "bg-[var(--signal-verified)]"
                    : led === "active"
                      ? "bg-[var(--signal-derived)] animate-pulse"
                      : led === "failed"
                        ? "bg-[var(--signal-failure)]"
                        : "bg-[var(--divider-strong)]/70 dark:bg-[var(--surface-tile-hover)]"
                }`}
              />
            ))}
          </div>

          <span className="font-mono text-[13px] font-semibold tabular-nums text-[var(--color-fg-default)]">
            {String(completedCount).padStart(2, "0")}/06
          </span>
        </div>

        {/* Notebook Drawer Trigger */}
        <button
          type="button"
          onClick={() => setNotebookDrawerOpen(!notebookDrawerOpen)}
          aria-pressed={notebookDrawerOpen}
          title="Toggle Engineering Lab Notebook"
          className={`h-[32px] px-3 rounded-[var(--radius-sm,4px)] inline-flex items-center gap-1.5 font-sans text-[13.5px] font-medium tracking-[0.02em] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
            notebookDrawerOpen
              ? "bg-[var(--color-accent-subtle)] text-[var(--color-accent-fg)] shadow-[var(--elevation-tile)]"
              : "bg-[var(--surface-card)] dark:bg-[var(--surface-tile)] text-[var(--color-fg-default)] hover:bg-[var(--surface-tile)] dark:hover:bg-[var(--surface-tile-hover)] shadow-[var(--elevation-tile)]"
          }`}
        >
          <FileText className="h-4 w-4 shrink-0 text-[var(--color-fg-muted)]" aria-hidden="true" />
          <span>NOTEBOOK</span>
          {hasNotes && (
            <span
              className="h-2 w-2 rounded-full bg-[var(--signal-derived)] shrink-0"
              aria-hidden="true"
            />
          )}
        </button>

        {/* Checkpoints Drawer Trigger */}
        <button
          type="button"
          onClick={() => setCheckpointDrawerOpen(!checkpointDrawerOpen)}
          aria-pressed={checkpointDrawerOpen}
          title="Toggle Checkpoint History"
          className={`h-[32px] px-3 rounded-[var(--radius-sm,4px)] inline-flex items-center gap-1.5 font-sans text-[13.5px] font-medium tracking-[0.02em] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
            checkpointDrawerOpen
              ? "bg-[var(--color-accent-subtle)] text-[var(--color-accent-fg)] shadow-[var(--elevation-tile)]"
              : "bg-[var(--surface-card)] dark:bg-[var(--surface-tile)] text-[var(--color-fg-default)] hover:bg-[var(--surface-tile)] dark:hover:bg-[var(--surface-tile-hover)] shadow-[var(--elevation-tile)]"
          }`}
        >
          <RotateCcw className="h-4 w-4 shrink-0 text-[var(--color-fg-muted)]" aria-hidden="true" />
          <span>CHECKPOINTS</span>
          {checkpointCount > 0 && (
            <span className="ml-0.5 px-1.5 py-0.5 rounded-full bg-[var(--surface-well)] font-mono text-[12px] leading-none tabular-nums text-[var(--color-fg-default)]">
              {checkpointCount}
            </span>
          )}
        </button>
      </div>
    </div>
  );
}

export default PipelineStageRail;
