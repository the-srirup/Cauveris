"use client";

import { useState, useEffect, useMemo, Suspense, useRef, useCallback } from "react";
import { useSearchParams } from "next/navigation";
import {
  Button,
  Badge,
  PageHeader,
  Stat,
  Panel,
  PanelSection,
  PanelStack,
  PanelDivider,
  PanelCard,
} from "@/components/ui";
import { api, ApplyPatchResult, PatchCandidate, VerificationReport } from "@/lib/api";
import { notify } from "@/components/Notification";
import { useActiveIncident } from "@/lib/useIncident";
import { useShell } from "@/lib/useShell";
import type { InspectorData } from "@/lib/useShell";
import { useWorkbenchStore } from "@/lib/stores/useWorkbenchStore";
import { useProjectStore } from "@/lib/stores/useProjectStore";
import { AuthGate } from "@/components/AuthGate";
import { readDeepLink } from "@/holographic";
import { CodePreview } from "@/components/CodePreview";
import { asArray, splitLines, toFiniteNumber, toText } from "@/lib/safeText";
import {
  Check,
  XCircle,
  Wrench,
  Package,
  Download,
  ArrowLeft,
  Loader2,
  RotateCcw,
  ShieldCheck,
  FileCode,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
} from "lucide-react";

interface ParsedDiffLine {
  kind: "context" | "removed" | "added";
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

interface ParsedDiffHunk {
  header: string;
  oldStart: number;
  newStart: number;
  lines: ParsedDiffLine[];
}

interface ParsedDiffFile {
  path: string;
  additions: number;
  deletions: number;
  hunks: ParsedDiffHunk[];
}

function parseUnifiedDiff(rawDiff: string, fallbackFile = "target"): ParsedDiffFile[] {
  const lines = rawDiff.length === 0 ? [] : splitLines(rawDiff);
  if (lines.length === 0) return [];

  const files: ParsedDiffFile[] = [];
  let currentFile: ParsedDiffFile | null = null;
  let currentHunk: ParsedDiffHunk | null = null;
  let oldLn = 0;
  let newLn = 0;

  const ensureFile = (path: string) => {
    const clean = path.replace(/^[ab]\//, "").trim() || fallbackFile;
    if (!currentFile || currentFile.path !== clean) {
      currentFile = { path: clean, additions: 0, deletions: 0, hunks: [] };
      files.push(currentFile);
      currentHunk = null;
    }
    return currentFile;
  };

  for (const line of lines) {
    if (line.startsWith("+++ ")) {
      ensureFile(line.slice(4));
      continue;
    }
    if (line.startsWith("--- ") || line.startsWith("diff --git") || line.startsWith("index ")) {
      continue;
    }
    const hunkMatch = line.match(/^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@(.*)$/);
    if (hunkMatch) {
      const f = currentFile ?? ensureFile(fallbackFile);
      oldLn = parseInt(hunkMatch[1], 10);
      newLn = parseInt(hunkMatch[2], 10);
      currentHunk = {
        header: line,
        oldStart: oldLn,
        newStart: newLn,
        lines: [],
      };
      f.hunks.push(currentHunk);
      continue;
    }
    if (!currentHunk) {
      const f = currentFile ?? ensureFile(fallbackFile);
      oldLn = 1;
      newLn = 1;
      currentHunk = { header: "@@ -1 +1 @@", oldStart: 1, newStart: 1, lines: [] };
      f.hunks.push(currentHunk);
    }

    if (line.startsWith("-") && !line.startsWith("---")) {
      currentHunk.lines.push({
        kind: "removed",
        oldLine: oldLn++,
        newLine: null,
        text: line.slice(1),
      });
      const activeFile = files[files.length - 1];
      if (activeFile) activeFile.deletions += 1;
    } else if (line.startsWith("+") && !line.startsWith("+++")) {
      currentHunk.lines.push({
        kind: "added",
        oldLine: null,
        newLine: newLn++,
        text: line.slice(1),
      });
      const activeFile = files[files.length - 1];
      if (activeFile) activeFile.additions += 1;
    } else if (!line.startsWith("\\ No newline")) {
      currentHunk.lines.push({
        kind: "context",
        oldLine: oldLn++,
        newLine: newLn++,
        text: line.startsWith(" ") ? line.slice(1) : line,
      });
    }
  }

  return files;
}

function getPatchGateResults(
  patch: PatchCandidate,
  rep?: VerificationReport
): Record<number, boolean> {
  return {
    1: Boolean(
      rep?.applies_cleanly ??
        patch.applied_cleanly ??
        (patch as any).applies_cleanly ??
        false
    ),
    2: Boolean(
      rep?.regression_test_fails_before ??
        (patch as any).regression_test_fails_before ??
        false
    ),
    3: Boolean(
      rep?.regression_test_passes_after ?? patch.regression_test_passes_after ?? false
    ),
    4: Boolean(
      rep?.original_failure_not_reproduced ??
        patch.original_failure_not_reproduced ??
        false
    ),
    5: Boolean(rep?.existing_tests_pass ?? patch.existing_tests_pass ?? false),
    6: Boolean(rep?.safety_invariants_pass ?? patch.safety_invariants_pass ?? false),
    7: Boolean(
      rep?.performance_within_budget ?? patch.performance_within_budget ?? false
    ),
    8: Boolean(
      rep?.forbidden_change_scan_passes ?? patch.forbidden_change_scan_passes ?? false
    ),
    9: Boolean(rep?.rollback_test_passes ?? patch.rollback_test_passes ?? false),
  };
}

function countPassedGates(patch: PatchCandidate, rep?: VerificationReport): number {
  const results = getPatchGateResults(patch, rep);
  return Object.values(results).filter(Boolean).length;
}

function PatchForgeContent() {
  const searchParams = useSearchParams();
  const deepLink = readDeepLink(searchParams);
  const { incidentId, setIncidentId, judgeMode, engineerMode } = useActiveIncident();
  const { openInspector, setIncidentContext, state: shellState } = useShell();

  const setSelectedEntity = useWorkbenchStore((s) => s.setSelectedEntity);
  const activeProject = useProjectStore((s) => s.activeProject);
  const updateProjectField = useProjectStore((s) => s.updateField);

  useEffect(() => {
    if (deepLink.incidentId && deepLink.incidentId !== incidentId && typeof setIncidentId === "function") {
      setIncidentId(deepLink.incidentId);
    }
  }, [deepLink.incidentId, incidentId, setIncidentId]);

  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [selectingId, setSelectingId] = useState<string | null>(null);
  const [selectedDeployId, setSelectedDeployId] = useState<string | null>(null);
  const [actionTesting, setActionTesting] = useState<"dry-run" | "rollback" | null>(null);
  const [applyTestResult, setApplyTestResult] = useState<{
    mode: "dry-run" | "rollback";
    result: ApplyPatchResult;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [patches, setPatches] = useState<PatchCandidate[]>([]);
  const [reports, setReports] = useState<VerificationReport[]>([]);

  // Load patches from backend
  const loadPatches = useCallback(async (id: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getPatches(id);
      if (res && res.patch_candidates) {
        setPatches(res.patch_candidates);
        const alreadySelected = res.patch_candidates.find((p: any) => p.is_selected);
        if (alreadySelected) {
          setSelectedDeployId(alreadySelected.candidate_id || alreadySelected.id);
        }
        if (res.verification_reports) {
          setReports(res.verification_reports);
        }
      } else {
        setPatches([]);
        setReports([]);
      }
    } catch (err: any) {
      setError(err?.message || "Failed to load patches");
      setPatches([]);
      setReports([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (incidentId) {
      loadPatches(incidentId);
    }
  }, [incidentId, loadPatches]);

  useEffect(() => {
    if (incidentId) {
      setIncidentContext({
        id: incidentId,
        title: "Patch Forge",
        state: patches.length > 0 ? "ACTIVE" : "IDLE",
        pipelineStage: "PATCH_FORGE",
        evidenceCoverage: patches.length > 0 ? 100 : 0,
        modelProvider: shellState?.incidentContext?.modelProvider || "Nebius Token Factory",
        backendStatus: "online",
        processingMode: judgeMode ? "judge" : engineerMode ? "engineer" : "autonomous",
        isDemonstration: false,
      });
    } else {
      setIncidentContext(null);
    }
  }, [incidentId, patches.length, judgeMode, engineerMode]);

  const activePatches = patches;
  const verifiedCount = activePatches.filter((p) => p.verified).length;
  const [selectedPatch, setSelectedPatch] = useState<PatchCandidate | null>(null);

  useEffect(() => {
    if (activePatches.length > 0 && !selectedPatch) {
      setSelectedPatch(activePatches[0]);
    } else if (activePatches.length === 0) {
      setSelectedPatch(null);
    } else if (selectedPatch) {
      const refreshed = activePatches.find(
        (p) => (p.candidate_id || p.id) === (selectedPatch.candidate_id || selectedPatch.id)
      );
      if (refreshed && refreshed !== selectedPatch) {
        setSelectedPatch(refreshed);
      }
    }
  }, [activePatches, selectedPatch]);

  const reportByPatch = useMemo(() => {
    const map = new Map<string, VerificationReport>();
    for (const r of reports) {
      if (r.patch_candidate_id) {
        map.set(r.patch_candidate_id, r);
      }
    }
    return map;
  }, [reports]);

  // 9-Point Invariant Verification Checklist Definition (no hardcoded incident latencies)
  const INVARIANT_CHECKS = [
    {
      id: 1,
      title: "Applies Cleanly to Target Space",
      description: "Patch applies without conflicts to the target repository state",
    },
    {
      id: 2,
      title: "Regression Test Fails Before Patch",
      description: "A failing test exists that reproduces the original incident",
    },
    {
      id: 3,
      title: "Regression Test Passes After Patch",
      description: "The regression test passes after the patch is applied",
    },
    {
      id: 4,
      title: "Original Failure Not Reproduced (0% fails)",
      description: "The original failure scenario no longer occurs in simulation",
    },
    {
      id: 5,
      title: "Existing System Test Suite Passes",
      description: "All pre-existing tests continue to pass after the patch",
    },
    {
      id: 6,
      title: "Safety Invariant Budget Maintained",
      description:
        "Total end-to-end latency and safety interlocks remain within the incident budget",
    },
    {
      id: 7,
      title: "Performance Within Compute Allocation",
      description: "GPU/CPU utilization stays within allocated thresholds",
    },
    {
      id: 8,
      title: "Forbidden Change Scan Passed",
      description: "No secrets, credentials, or safety bypasses introduced",
    },
    {
      id: 9,
      title: "Reversible Zero-Impact Rollback Confirmed",
      description: "Patch can be cleanly reverted without side effects",
    },
  ];

  // Open inspector for patch candidate + sync with workbench & project stores
  const handleOpenPatchInspector = useCallback(
    (patch: PatchCandidate) => {
      setSelectedPatch(patch);
      const patchKey = patch.candidate_id || patch.id;
      setSelectedEntity({ type: "patch", id: patchKey, label: patch.title || patchKey });
      if (activeProject?.incident_id === incidentId) {
        updateProjectField("selected_patch_id", patchKey);
      }

      const rep = reportByPatch.get(patchKey);
      const passedCount = countPassedGates(patch, rep);
      const data: InspectorData = {
        mode: "patch",
        patchId: patchKey,
        patchData: {
          ...patch,
          type: "Code Fix",
          confidence: toFiniteNumber(patch.score, 0) * 100,
          limitations: patch.verified
            ? [`Cleared ${passedCount}/9 invariant gates in sandbox verification`, "Requires deployment sign-off"]
            : [`Passed only ${passedCount}/9 invariant gates`, "Cannot be safely deployed"],
        },
      };
      openInspector("patch", data);
    },
    [
      setSelectedEntity,
      activeProject?.incident_id,
      incidentId,
      updateProjectField,
      reportByPatch,
      openInspector,
    ]
  );

  // Open deep-linked patch once the list has loaded
  useEffect(() => {
    const wanted = deepLink.patchId;
    if (!wanted || patches.length === 0) return;
    const match = patches.find((p) => (p.candidate_id || p.id) === wanted);
    if (match) handleOpenPatchInspector(match);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLink.patchId, patches]);

  const paneRefs = useRef<(HTMLPreElement | HTMLDivElement | null)[]>([null, null, null]);

  const handleScroll = (index: number, e: React.UIEvent<HTMLPreElement | HTMLDivElement>) => {
    const target = e.currentTarget as HTMLPreElement | HTMLDivElement;
    const { scrollTop, scrollLeft } = target;

    paneRefs.current.forEach((ref: HTMLPreElement | HTMLDivElement | null, i: number) => {
      if (ref && i !== index) {
        ref.scrollTop = scrollTop;
        ref.scrollLeft = scrollLeft;
      }
    });
  };

  // Parsed structured diff for Pane 2
  const parsedDiffFiles = useMemo(() => {
    if (!selectedPatch) return [];
    const raw = toText(selectedPatch.unified_diff ?? selectedPatch.diff, "");
    const fallback = toText(asArray<unknown>(selectedPatch.affected_files)[0], "target");
    return parseUnifiedDiff(raw, fallback);
  }, [selectedPatch]);

  // Generate candidates with real background pipeline polling
  const handleGenerateCandidates = async () => {
    if (!incidentId || generating) return;
    setGenerating(true);
    setError(null);
    try {
      notify(
        "Triggering causal repair synthesis and 9-point invariant verification...",
        "info"
      );
      await api.reconstruct(incidentId).catch((e: any) => {
        if (!/409|already running/i.test(String(e?.message || e))) {
          throw e;
        }
      });

      const deadline = Date.now() + 90_000;
      let latestCount = 0;
      while (Date.now() < deadline) {
        const [patchRes, incRes] = await Promise.all([
          api.getPatches(incidentId).catch(() => null),
          typeof api.get === "function" ? api.get(incidentId).catch(() => null) : Promise.resolve(null),
        ]);
        if (patchRes && Array.isArray(patchRes.patch_candidates)) {
          latestCount = patchRes.patch_candidates.length;
          setPatches(patchRes.patch_candidates);
          if (patchRes.verification_reports) {
            setReports(patchRes.verification_reports);
          }
        }
        const statusUpper = String(incRes?.status || incRes?.pipeline_state || "").toUpperCase();
        if (
          latestCount > 0 ||
          statusUpper === "COMPLETED" ||
          statusUpper === "FAILED" ||
          statusUpper === "ERROR"
        ) {
          break;
        }
        await new Promise((r) => setTimeout(r, 2500));
      }

      await loadPatches(incidentId);
      notify(
        latestCount > 0
          ? `Synthesized ${latestCount} patch candidate(s) and loaded invariant verification results.`
          : "Pipeline completed. Check hypotheses or evidence if no patch candidate was generated.",
        latestCount > 0 ? "success" : "info"
      );
    } catch (e: any) {
      setError(e.message || "Failed to generate candidates");
      notify(e.message || "Failed to generate candidates", "error");
    } finally {
      setGenerating(false);
    }
  };

  // Explicit backend selection of active candidate for repair package deployment
  const handleSelectForDeployment = async (patch: PatchCandidate) => {
    if (!incidentId || typeof api.selectPatchCandidate !== "function") return;
    const candidateId = patch.candidate_id || patch.id;
    setSelectingId(candidateId);
    setError(null);
    try {
      const res = await api.selectPatchCandidate(incidentId, candidateId);
      setSelectedDeployId(res.selected_candidate_id || candidateId);
      if (activeProject?.incident_id === incidentId) {
        updateProjectField("selected_patch_id", candidateId);
      }
      notify(res.message || `Selected ${candidateId} for repair package deployment.`, "success");
    } catch (e: any) {
      setError(e?.message || "Failed to select patch candidate");
      notify(e?.message || "Failed to select patch candidate", "error");
    } finally {
      setSelectingId(null);
    }
  };

  // Real Dry-Run Apply or Rollback Test via POST /api/v1/incidents/{id}/apply-patch
  const handleRunPatchSandboxCheck = async (mode: "dry-run" | "rollback") => {
    if (!incidentId || typeof api.applyPatch !== "function") return;
    setActionTesting(mode);
    setError(null);
    try {
      notify(
        mode === "dry-run"
          ? "Running non-destructive dry-run patch apply check..."
          : "Running reversible rollback verification check...",
        "info"
      );
      const res = await api.applyPatch(
        incidentId,
        ".",
        mode === "dry-run",
        mode === "rollback"
      );
      setApplyTestResult({ mode, result: res });
      notify(
        res.success
          ? mode === "dry-run"
            ? "Dry-run apply succeeded cleanly with zero conflicts."
            : "Rollback check passed cleanly."
          : res.message || `Sandbox ${mode} returned a warning.`,
        res.success ? "success" : "warning"
      );
    } catch (e: any) {
      setError(e?.message || `Failed to run ${mode} check`);
      notify(e?.message || `Failed to run ${mode} check`, "error");
    } finally {
      setActionTesting(null);
    }
  };

  // Create and download real patch package ZIP
  const handleCreatePatchPackage = async () => {
    if (!incidentId) return;
    setLoading(true);
    setError(null);
    try {
      notify("Assembling verified patch package and regression test suite...", "info");
      const result = await api.exportPatch(incidentId, "zip");
      const blob =
        result instanceof Blob
          ? result
          : new Blob([String(result)], { type: "application/zip" });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `cauveris-patch-package-${incidentId.slice(0, 8)}.zip`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
      notify("Patch package ZIP assembled and downloaded.", "success");
    } catch (e: any) {
      setError(e.message);
      notify(e.message || "Failed to create patch package", "error");
    } finally {
      setLoading(false);
    }
  };

  // Download standalone zero-dependency apply_patch.py installer script
  const handleDownloadInstaller = async () => {
    if (!incidentId) return;
    setLoading(true);
    setError(null);
    try {
      notify("Exporting standalone apply_patch.py installer...", "info");
      const text = await api.exportPatch(incidentId, "installer");
      const blob = new Blob([String(text)], { type: "text/x-python" });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `apply_patch_${incidentId.slice(0, 8)}.py`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
      notify("Standalone apply_patch.py downloaded.", "success");
    } catch (e: any) {
      setError(e.message);
      notify(e.message || "Failed to export installer", "error");
    } finally {
      setLoading(false);
    }
  };

  // Download verified patch repair package
  const handleDownloadPatch = async () => {
    if (!incidentId) return;
    setLoading(true);
    setError(null);
    try {
      notify("Preparing download for verified patch package...", "info");
      const blob = await api.downloadPatchPackage(
        incidentId,
        selectedDeployId || selectedPatch?.candidate_id
      );

      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const repairId = selectedDeployId || selectedPatch?.candidate_id;
      const repairSuffix = repairId ? `-${toText(repairId)}` : "";
      a.download = `cauveris-repair-package-${incidentId.slice(0, 8)}${repairSuffix}.zip`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);

      notify("Verified patch package ZIP downloaded successfully!", "success");
    } catch (e: any) {
      setError(e.message);
      notify(e.message || "Failed to download patch", "error");
    } finally {
      setLoading(false);
    }
  };

  const topPatch = useMemo(() => {
    if (activePatches.length === 0) return null;
    return [...activePatches].sort(
      (a, b) => toFiniteNumber(b.score, 0) - toFiniteNumber(a.score, 0)
    )[0];
  }, [activePatches]);

  return (
    <div className="w-full space-y-5">
      {/* Header */}
      <PageHeader
        title="Patch"
        ariaLabel="Patch Forge"
        subtitle="Automated patch candidate synthesis, structured diff audit & 9-point invariant gate verification"
        breadcrumbs={[{ label: "Overview", href: "/" }, { label: "Patch" }]}
        badge={
          <Badge tone={verifiedCount > 0 ? "success" : "secondary"} dot={true}>
            {verifiedCount} Verified {verifiedCount === 1 ? "Patch" : "Patches"} Ready
          </Badge>
        }
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => incidentId && loadPatches(incidentId)}
            disabled={loading || !incidentId}
            aria-label="Refresh patches"
            leadingIcon={
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            }
          >
            Refresh
          </Button>
        }
      />

      {deepLink.componentId && (
        <div
          role="status"
          className="flex flex-wrap items-start gap-3 rounded-[var(--radius-md)] border border-[var(--color-border-default)] bg-[var(--color-canvas-subtle)] px-4 py-3 text-xs"
        >
          <Wrench className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-fg-muted)]" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-[var(--color-fg-default)]">
              Opened for component{" "}
              <span className="font-mono">{deepLink.componentId}</span>
            </p>
            <p className="mt-0.5 leading-relaxed text-[var(--color-fg-muted)]">
              Patch candidates are keyed by the files they touch, not by
              component id. Confirm the target component against{" "}
              <span className="font-mono">affected_files</span> below.
            </p>
          </div>
          <a
            href="/holographic-reconstruction"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--color-border-default)] bg-[var(--color-canvas-inset)] px-2.5 py-1.5 text-xs font-medium text-[var(--color-fg-default)] transition hover:bg-[var(--color-canvas-subtle)]"
          >
            <ArrowLeft className="h-3 w-3" />
            Back to reconstruction
          </a>
        </div>
      )}

      {/* Error Message */}
      {error && (
        <div className="p-4 bg-[var(--color-danger-muted)] border border-[var(--color-danger-muted)]/30 rounded-[var(--radius-md)] text-[var(--color-danger-fg)] text-sm flex items-center justify-between">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-[var(--color-danger-fg)] hover:text-[var(--color-fg-default)] text-xs font-semibold uppercase"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Content */}
      <PanelStack space="md">
        {/* Patch Candidate List */}
        <Panel
          title="Patch Candidate List"
          subtitle={
            activePatches.length > 0
              ? `${activePatches.length} candidates synthesized${
                  verifiedCount > 0 ? ` • ${verifiedCount} verified` : ""
                }`
              : "No candidates generated yet"
          }
        >
          <PanelSection>
            <div className="space-y-3">
              {activePatches.map((patch, idx) => {
                const patchKey = patch.candidate_id || patch.id || String(idx);
                const rep = reportByPatch.get(patchKey);
                const passedGates = countPassedGates(patch, rep);
                const isDeployTarget = selectedDeployId === patchKey;

                return (
                  <PanelCard
                    key={patchKey}
                    title={toText(patch.title || patch.candidate_id, "Untitled candidate")}
                    subtitle={
                      <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--color-fg-muted)]">
                        <span>
                          Score:{" "}
                          <strong className="font-mono text-[var(--color-fg-default)]">
                            {toText(patch.score, "—")}
                          </strong>
                        </span>
                        <span>•</span>
                        <span>
                          Files:{" "}
                          <strong className="font-mono text-[var(--color-fg-default)]">
                            {asArray<string>(patch.affected_files)
                              .map((f) => toText(f))
                              .join(", ") || "—"}
                          </strong>
                        </span>
                        <span>•</span>
                        <span>
                          Lines:{" "}
                          <strong className="font-mono text-[var(--color-fg-default)]">
                            ±{toText(patch.lines_changed, 0)}
                          </strong>
                        </span>
                      </div>
                    }
                    trailing={
                      <div className="flex items-center gap-2">
                        {isDeployTarget && (
                          <Badge tone="info" size="sm">
                            SELECTED
                          </Badge>
                        )}
                        <Badge tone={patch.verified ? "success" : "danger"} dot={true}>
                          {patch.verified ? "VERIFIED" : "REJECTED"}
                        </Badge>
                      </div>
                    }
                    hoverable
                    selected={
                      (selectedPatch?.candidate_id || selectedPatch?.id) === patchKey
                    }
                    onClick={() => handleOpenPatchInspector(patch)}
                  >
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-[var(--color-fg-muted)]">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs px-2 py-0.5 rounded bg-[var(--color-canvas)]/40">
                          {patch.unified_diff || patch.diff
                            ? "Unified Diff Available"
                            : "No Diff Payload"}
                        </span>
                        <span
                          className={`font-mono font-bold ${
                            passedGates === 9
                              ? "text-[var(--color-success-fg)]"
                              : "text-amber-300"
                          }`}
                        >
                          {passedGates}/9 Gates Passed
                        </span>
                      </div>

                      <Button
                        variant={isDeployTarget ? "primary" : "outline"}
                        size="sm"
                        disabled={selectingId === patchKey || !incidentId}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleSelectForDeployment(patch);
                        }}
                        className="h-6 px-2 text-[11px]"
                      >
                        {selectingId === patchKey
                          ? "Selecting..."
                          : isDeployTarget
                            ? "Selected for Deployment"
                            : "Select for Deployment"}
                      </Button>
                    </div>
                  </PanelCard>
                );
              })}
              {activePatches.length === 0 && (
                <div className="p-8 text-center text-[var(--color-fg-muted)]">
                  <span>
                    No patch candidates generated yet. Click &quot;Generate Candidates&quot; to
                    synthesize and verify repairs from the causal investigation.
                  </span>
                </div>
              )}
            </div>
          </PanelSection>
        </Panel>

        <PanelDivider label="Three-Pane Forensic Patch Audit" />

        {/* Three Synchronized Pane Panels */}
        <Panel
          title="Synchronized Patch Review Panes"
          subtitle="Unified Diff • Structured Before/After Mutation Hunks • 9-Point Invariant Verification"
        >
          {selectedPatch ? (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {/* Pane 1: Raw Universal Unified Diff */}
              <PanelSection title="Universal Unified Diff">
                <div className="relative">
                  <span className="text-[10px] uppercase font-bold text-[var(--color-fg-muted)] tracking-wider block mb-2">
                    {toText(
                      asArray<unknown>(selectedPatch.affected_files)[0],
                      "patch.diff"
                    )}
                  </span>
                  <CodePreview
                    ref={(el) => {
                      paneRefs.current[0] = el;
                    }}
                    onScroll={(e) => handleScroll(0, e)}
                    mode="diff"
                    fileName={toText(
                      asArray<unknown>(selectedPatch.affected_files)[0],
                      "patch.diff"
                    )}
                    source={selectedPatch.unified_diff ?? selectedPatch.diff}
                    emptyMessage="No diff available for this candidate."
                    className="p-3 h-96 max-h-96 rounded-[var(--radius-md)] bg-[var(--color-canvas)]/60 border border-[var(--color-border-default)] text-xs text-[var(--color-fg-default)] leading-relaxed"
                  />
                </div>
              </PanelSection>

              {/* Pane 2: Real Structured Before/After Mutation Breakdown */}
              <PanelSection title="Structured Mutation Breakdown (Before vs. After)">
                <div
                  ref={(el) => {
                    paneRefs.current[1] = el;
                  }}
                  onScroll={(e) => handleScroll(1, e)}
                  className="p-3 h-96 max-h-96 rounded-[var(--radius-md)] bg-[var(--color-canvas)]/60 border border-[var(--color-border-default)] text-xs overflow-auto space-y-3"
                >
                  {selectedPatch.rationale && (
                    <div className="p-2.5 rounded bg-[var(--color-canvas-subtle)] border border-[var(--color-border-default)]">
                      <div className="text-[10px] font-mono uppercase text-[var(--color-fg-muted)] mb-0.5">
                        Causal Remediation Rationale
                      </div>
                      <p className="text-xs text-[var(--color-fg-default)] leading-relaxed">
                        {selectedPatch.rationale}
                      </p>
                    </div>
                  )}

                  {parsedDiffFiles.length === 0 ? (
                    <div className="py-8 text-center text-[var(--color-fg-muted)] font-mono text-xs">
                      No structured hunks found in diff payload.
                    </div>
                  ) : (
                    parsedDiffFiles.map((file, fIdx) => (
                      <div
                        key={`${file.path}-${fIdx}`}
                        className="rounded border border-[var(--color-border-default)] overflow-hidden"
                      >
                        <div className="px-2.5 py-1.5 bg-[var(--color-canvas-subtle)] border-b border-[var(--color-border-default)] flex items-center justify-between gap-2 font-mono text-[11px]">
                          <span className="truncate font-semibold text-[var(--color-fg-default)]">
                            {file.path}
                          </span>
                          <span className="shrink-0 flex items-center gap-2">
                            <span className="text-[var(--color-success-fg)]">
                              +{file.additions}
                            </span>
                            <span className="text-[var(--color-danger-fg)]">
                              -{file.deletions}
                            </span>
                            <span className="text-[var(--color-fg-muted)]">
                              {file.hunks.length} hunk{file.hunks.length === 1 ? "" : "s"}
                            </span>
                          </span>
                        </div>

                        <div className="divide-y divide-[var(--color-border-muted)] font-mono text-[11px]">
                          {file.hunks.map((hunk, hIdx) => {
                            const removed = hunk.lines.filter((l) => l.kind === "removed");
                            const added = hunk.lines.filter((l) => l.kind === "added");
                            return (
                              <div key={hIdx} className="p-2 space-y-2">
                                <div className="text-[10px] text-[var(--color-accent-fg)]">
                                  {hunk.header}
                                </div>

                                {removed.length > 0 && (
                                  <div className="space-y-0.5">
                                    <div className="text-[10px] uppercase text-[var(--color-danger-fg)] font-semibold">
                                      Before (Removed)
                                    </div>
                                    {removed.map((l, idx) => (
                                      <div
                                        key={`rem-${idx}`}
                                        className="flex gap-2 px-2 py-0.5 rounded bg-[var(--color-danger-muted)]/15 text-[var(--color-danger-fg)]"
                                      >
                                        <span className="w-8 shrink-0 text-right opacity-60 select-none">
                                          L{l.oldLine}
                                        </span>
                                        <span className="break-all whitespace-pre-wrap">
                                          {l.text}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                )}

                                {added.length > 0 && (
                                  <div className="space-y-0.5">
                                    <div className="text-[10px] uppercase text-[var(--color-success-fg)] font-semibold">
                                      After (Applied)
                                    </div>
                                    {added.map((l, idx) => (
                                      <div
                                        key={`add-${idx}`}
                                        className="flex gap-2 px-2 py-0.5 rounded bg-[var(--color-success-muted)]/15 text-[var(--color-success-fg)]"
                                      >
                                        <span className="w-8 shrink-0 text-right opacity-60 select-none">
                                          L{l.newLine}
                                        </span>
                                        <span className="break-all whitespace-pre-wrap">
                                          {l.text}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </PanelSection>

              {/* Pane 3: Invariants Checklist */}
              <PanelSection title="9-Point Invariant Verification Checklist">
                <div
                  ref={(el) => {
                    paneRefs.current[2] = el;
                  }}
                  onScroll={(e) => handleScroll(2, e)}
                  className="h-96 max-h-96 overflow-auto"
                >
                  {(() => {
                    const rep = reportByPatch.get(
                      selectedPatch.candidate_id || selectedPatch.id
                    );
                    const gateResults = getPatchGateResults(selectedPatch, rep);

                    return (
                      <div className="space-y-3">
                        {rep?.message && (
                          <div className="p-2.5 rounded bg-[var(--color-canvas-subtle)] border border-[var(--color-border-default)] text-xs font-mono text-[var(--color-fg-muted)]">
                            Verifier verdict:{" "}
                            <strong className="text-[var(--color-fg-default)]">
                              {rep.message}
                            </strong>
                          </div>
                        )}
                        {INVARIANT_CHECKS.map((check, i) => {
                          const passed = Boolean(gateResults[check.id]);
                          return (
                            <div
                              key={check.id}
                              className={`flex items-start gap-3 p-3 rounded-[var(--radius-sm)] ${
                                passed
                                  ? "bg-[var(--color-success-muted)]/10 border border-[var(--color-success-muted)]/20"
                                  : "bg-[var(--color-danger-muted)]/10 border border-[var(--color-danger-muted)]/20"
                              }`}
                            >
                              {passed ? (
                                <Check className="h-5 w-5 text-[var(--color-success-fg)] flex-shrink-0 mt-0.5" />
                              ) : (
                                <XCircle className="h-5 w-5 text-[var(--color-danger-fg)] flex-shrink-0 mt-0.5" />
                              )}
                              <div>
                                <div className="font-medium text-sm text-[var(--color-fg-default)]">
                                  {check.title}
                                </div>
                                <div className="text-xs text-[var(--color-fg-muted)] mt-0.5">
                                  {check.description}
                                </div>
                                <div className="flex items-center gap-2 mt-2">
                                  <span
                                    className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                                      passed
                                        ? "text-[var(--color-success-fg)] bg-[var(--color-success-muted)]/20"
                                        : "text-[var(--color-danger-fg)] bg-[var(--color-danger-muted)]/20"
                                    }`}
                                  >
                                    {passed ? "PASS" : "FAIL"}
                                  </span>
                                  <span className="text-xs text-[var(--color-fg-muted)]">
                                    Gate {i + 1} / 9
                                  </span>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                </div>
              </PanelSection>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {[
                "Universal Unified Diff",
                "Structured Mutation Breakdown (Before vs. After)",
                "9-Point Invariant Verification Checklist",
              ].map((paneTitle, i) => (
                <PanelSection key={paneTitle} title={`Pane ${i + 1}: ${paneTitle}`}>
                  <div className="h-96 max-h-96 flex items-center justify-center text-[var(--color-fg-muted)] text-sm">
                    Select a patch candidate to inspect
                  </div>
                </PanelSection>
              ))}
            </div>
          )}
        </Panel>

        <PanelDivider label="Verification Controls & Sandbox Execution" />

        {/* Summary & Actions */}
        <Panel
          title="Verification Controls & Summary"
          subtitle="Candidate statistics, sandbox dry-run/rollback checks, and patch package export"
        >
          <div className="space-y-5">
            {/* Summary Stats (strictly derived from real backend data) */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <Stat
                label="Total Generated"
                value={activePatches.length}
                sub="Synthesized candidates"
                trend="flat"
              />
              <Stat
                label="Verified"
                value={verifiedCount}
                sub="Passed 9/9 gates"
                trend="success"
              />
              <Stat
                label="Rejected"
                value={activePatches.length - verifiedCount}
                sub="Failed safety gates"
                trend="danger"
              />
              <Stat
                label="Top Score"
                value={topPatch ? toText(topPatch.score, "—") : "—"}
                sub={
                  topPatch
                    ? toText(topPatch.candidate_id || topPatch.id, "candidate")
                    : "No candidates"
                }
                trend={topPatch?.verified ? "success" : "flat"}
              />
            </div>

            {/* Sandbox Apply / Rollback Result Readout */}
            {applyTestResult && (
              <div
                className={`p-3 rounded-[var(--radius-md)] border text-xs font-mono flex items-start gap-2.5 ${
                  applyTestResult.result.success
                    ? "bg-[var(--color-success-muted)]/10 border-[var(--color-success-muted)]/30 text-[var(--color-success-fg)]"
                    : "bg-[var(--color-danger-muted)]/10 border-[var(--color-danger-muted)]/30 text-[var(--color-danger-fg)]"
                }`}
              >
                {applyTestResult.result.success ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                )}
                <div className="space-y-0.5">
                  <div className="font-bold uppercase">
                    {applyTestResult.mode === "dry-run"
                      ? "Dry-Run Patch Apply Check"
                      : "Reversible Rollback Verification"}
                    :{" "}
                    {applyTestResult.result.success ? "PASSED" : "FAILED"}
                  </div>
                  <div className="text-[var(--color-fg-default)] font-sans">
                    {applyTestResult.result.message || "Backend completed check."}
                  </div>
                </div>
              </div>
            )}

            {/* Action Buttons */}
            <div className="pt-1">
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={handleGenerateCandidates}
                  disabled={loading || generating || !incidentId}
                  aria-label="Generate new candidates"
                  className="h-8 px-3.5 text-xs font-medium"
                >
                  <Wrench className="h-3.5 w-3.5" />
                  <span>{generating ? "Synthesizing..." : "Generate Candidates"}</span>
                </Button>

                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleRunPatchSandboxCheck("dry-run")}
                  disabled={
                    loading ||
                    actionTesting !== null ||
                    activePatches.length === 0 ||
                    !incidentId
                  }
                  aria-label="Run dry-run apply check"
                  className="h-8 px-3.5 text-xs font-medium"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  <span>
                    {actionTesting === "dry-run" ? "Testing Dry-Run..." : "Dry-Run Apply"}
                  </span>
                </Button>

                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleRunPatchSandboxCheck("rollback")}
                  disabled={
                    loading ||
                    actionTesting !== null ||
                    activePatches.length === 0 ||
                    !incidentId
                  }
                  aria-label="Verify patch rollback"
                  className="h-8 px-3.5 text-xs font-medium"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>
                    {actionTesting === "rollback" ? "Testing Rollback..." : "Verify Rollback"}
                  </span>
                </Button>

                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleCreatePatchPackage}
                  disabled={loading || !incidentId}
                  aria-label="Create patch package"
                  className="h-8 px-3.5 text-xs font-medium"
                >
                  <Package className="h-3.5 w-3.5" />
                  <span>{loading ? "Assembling..." : "Create Package"}</span>
                </Button>

                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleDownloadInstaller}
                  disabled={loading || activePatches.length === 0 || !incidentId}
                  aria-label="Export apply_patch.py installer"
                  className="h-8 px-3.5 text-xs font-medium"
                >
                  <FileCode className="h-3.5 w-3.5" />
                  <span>apply_patch.py</span>
                </Button>

                <Button
                  variant="success"
                  size="sm"
                  onClick={handleDownloadPatch}
                  disabled={loading || !incidentId}
                  aria-label="Download verified patch"
                  className="h-8 px-3.5 text-xs font-medium"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>{loading ? "Downloading..." : "Download Verified Patch"}</span>
                </Button>
              </div>
            </div>

            <div className="p-3 rounded-[var(--radius-lg)] bg-[var(--color-canvas-subtle)]/50 border border-[var(--color-border-default)] text-xs text-[var(--color-fg-muted)] leading-relaxed">
              The verified patch package includes zero-dependency executable{" "}
              <code className="text-[var(--color-accent-fg)] font-mono">apply_patch.py</code>,
              standard universal unified diff{" "}
              <code className="text-[var(--color-accent-fg)] font-mono">fix.patch</code>, safety
              rollback script, and automated reviewer verification checklist.
            </div>
          </div>
        </Panel>
      </PanelStack>
    </div>
  );
}

export default function PatchForge() {
  return (
    <AuthGate redirect="/patch-forge" loadingLabel="Loading Patch Forge...">
      <Suspense
        fallback={
          <div className="min-h-screen flex items-center justify-center bg-[var(--color-canvas)] p-4">
            <Loader2 className="h-8 w-8 animate-spin text-[var(--color-accent-fg)]" />
          </div>
        }
      >
        <PatchForgeContent />
      </Suspense>
    </AuthGate>
  );
}
