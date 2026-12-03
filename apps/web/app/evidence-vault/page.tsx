"use client";

import { useState, useEffect, useMemo, useCallback } from "react";
import {
  Button,
  Badge,
  PageHeader,
} from "@/components/ui";
import {
  api,
  Incident,
  IncidentReport,
  IncidentSystemModel,
  TemporalAnalysis,
  ArtifactPreviewResponse,
} from "@/lib/api";
import { notify } from "@/components/Notification";
import { useActiveIncident } from "@/lib/useIncident";
import { useShell } from "@/lib/useShell";
import type { InspectorData } from "@/lib/useShell";
import { useWorkbenchStore } from "@/lib/stores/useWorkbenchStore";
import { AuthGate } from "@/components/AuthGate";
import {
  Search,
  Download,
  FileText,
  Terminal,
  RefreshCw,
  Shield,
  AlertTriangle,
  CheckCircle2,
} from "lucide-react";
import { DataErrorBoundary } from "@/components/ErrorBoundary";
import { CodePreview } from "@/components/CodePreview";
import { asArray, safeJsonStringify, toText } from "@/lib/safeText";
import {
  SignalTag,
  TraceValue,
  EvidenceRow,
} from "@/design-system";

interface VaultItem {
  id: string;
  artifactId?: string;
  name: string;
  type: "evidence" | "hypothesis" | "experiment" | "patch" | "report";
  status: string;
  description: string;
  size?: number | string;
  sizeBytes?: number;
  recordCount?: number;
  parserName?: string;
  parseStatus?: "PARSED" | "PARTIAL" | "UNPARSED" | "UNKNOWN" | "ERROR";
  checksum?: string;
  fullChecksum?: string;
  path?: string;
  priority?: number;
  provenance?: string;
  warnings?: string[];
  rawPayload?: any;
}

interface ArtifactReference {
  kind: "hypothesis" | "experiment" | "patch" | "verification";
  id: string;
  label: string;
  detail: string;
  status: string;
}

export default function EvidenceVault() {
  return (
    <AuthGate redirect="/evidence-vault" loadingLabel="Loading Evidence Vault...">
      <DataErrorBoundary>
        <EvidenceVaultContent />
      </DataErrorBoundary>
    </AuthGate>
  );
}

function decodeHtmlEntities(escaped: string): string {
  return escaped
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function normalizeParseStatus(
  status?: string
): "PARSED" | "PARTIAL" | "UNPARSED" | "UNKNOWN" | "ERROR" {
  const s = (status || "").toUpperCase();
  if (s === "PARSED" || s === "OBSERVED" || s === "CONFIRMED" || s === "VERIFIED" || s === "COMPLETED") {
    return "PARSED";
  }
  if (s === "BINARY" || s === "ENCRYPTED") return "UNKNOWN";
  if (s === "ERROR" || s === "FAILED" || s === "REJECTED") return "ERROR";
  if (s === "UNPARSED" || s === "PENDING") return "UNPARSED";
  return "PARTIAL";
}

function EvidenceVaultContent() {
  const { incidentId, judgeMode, engineerMode } = useActiveIncident();
  const { openInspector, setIncidentContext, state: shellState } = useShell();
  const setSelectedEntity = useWorkbenchStore((s) => s.setSelectedEntity);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [incident, setIncident] = useState<Incident | null>(null);
  const [report, setReport] = useState<IncidentReport | null>(null);
  const [systemModel, setSystemModel] = useState<IncidentSystemModel | null>(null);
  const [temporalAnalysis, setTemporalAnalysis] = useState<TemporalAnalysis | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [selectedItem, setSelectedItem] = useState<VaultItem | null>(null);
  const [previewTab, setPreviewTab] = useState<
    "parsed" | "raw" | "signals" | "references" | "warnings"
  >("parsed");

  // Real disk preview state fetched from GET /api/v1/incidents/{id}/artifacts/{path}/preview
  const [artifactPreview, setArtifactPreview] = useState<ArtifactPreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const loadVaultData = useCallback(async (id: string) => {
    setLoading(true);
    try {
      const [inc, rep, model, ta] = await Promise.all([
        typeof api.get === "function" ? api.get(id).catch(() => null) : Promise.resolve(null),
        typeof api.getReport === "function" ? api.getReport(id).catch(() => null) : Promise.resolve(null),
        typeof api.getSystemModel === "function"
          ? api.getSystemModel(id).catch(() => null)
          : Promise.resolve(null),
        typeof api.getTemporalAnalysis === "function"
          ? api.getTemporalAnalysis(id).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (inc) setIncident(inc);
      if (rep) setReport(rep);
      setSystemModel(model);
      setTemporalAnalysis(ta);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (incidentId) {
      loadVaultData(incidentId);
    }
  }, [incidentId, loadVaultData]);

  useEffect(() => {
    if (incidentId) {
      setIncidentContext({
        id: incidentId,
        title: incident?.title || "Evidence Vault",
        state: incident ? "ACTIVE" : "IDLE",
        pipelineStage: "EVIDENCE_VAULT",
        evidenceCoverage:
          incident && incident.required_evidence_count
            ? Math.min(
                100,
                Math.round(
                  ((incident.evidence_count || 0) / incident.required_evidence_count) * 100
                )
              )
            : incident?.evidence_count
              ? 100
              : 0,
        modelProvider: shellState?.incidentContext?.modelProvider || "Nebius Token Factory",
        backendStatus: "online",
        processingMode: judgeMode ? "judge" : engineerMode ? "engineer" : "autonomous",
        isDemonstration: false,
      });
    } else {
      setIncidentContext(null);
    }
  }, [incidentId, incident, judgeMode, engineerMode, setIncidentContext]);

  // Build indexed vault items strictly from real backend data (inventory + evidence + report)
  const allItems: VaultItem[] = useMemo(() => {
    const items: VaultItem[] = [];
    const priorityOrder = [
      "manifest.yaml",
      "config/",
      "deployments/",
      "traces/",
      "source/",
      "logs/",
      "metrics/",
      "recordings/",
    ];

    // Map backend artifact_inventory by relative_path for exact parser/record/warning fidelity
    const inventoryByPath = new Map<string, any>();
    for (const inv of asArray<any>(incident?.artifact_inventory)) {
      if (inv && inv.relative_path) {
        inventoryByPath.set(String(inv.relative_path), inv);
      }
    }

    const seenPaths = new Set<string>();
    if (incident?.evidence_items) {
      incident.evidence_items.forEach((ev) => {
        seenPaths.add(ev.file_path);
        const inv = inventoryByPath.get(ev.file_path);
        const warnings = [
          ...asArray<string>(ev.validation_errors),
          ...asArray<string>(inv?.warnings),
        ];
        items.push({
          id: `ev-${ev.file_path}`,
          artifactId: inv?.artifact_id || ev.file_path,
          name: ev.file_path,
          type: "evidence",
          status: inv?.parse_status || ev.status || "OBSERVED",
          description: `Evidence artifact (${ev.file_type || inv?.classification || "file"})${
            ev.is_required ? " • REQUIRED" : ""
          }`,
          size: ev.size_bytes
            ? `${(ev.size_bytes / 1024).toFixed(1)} KB`
            : inv?.size_bytes
              ? `${(inv.size_bytes / 1024).toFixed(1)} KB`
              : undefined,
          sizeBytes: ev.size_bytes ?? inv?.size_bytes ?? 0,
          recordCount:
            typeof inv?.record_count === "number" ? inv.record_count : undefined,
          parserName: inv?.parser_name || ev.file_type || "Unassigned",
          parseStatus: normalizeParseStatus(inv?.parse_status || ev.status),
          checksum: ev.checksum_sha256
            ? `${ev.checksum_sha256.slice(0, 16)}…`
            : inv?.checksum_sha256
              ? `${String(inv.checksum_sha256).slice(0, 16)}…`
              : undefined,
          fullChecksum: ev.checksum_sha256 || inv?.checksum_sha256,
          path: ev.file_path,
          priority: priorityOrder.findIndex((p) => ev.file_path.startsWith(p)),
          provenance: "OBSERVED",
          warnings: warnings.length > 0 ? warnings : undefined,
          rawPayload: { evidence_item: ev, inventory_record: inv ?? null },
        });
      });
    }

    // Include any additional artifacts discovered in artifact_inventory not already listed
    for (const inv of asArray<any>(incident?.artifact_inventory)) {
      const relPath = inv?.relative_path;
      if (!relPath || seenPaths.has(relPath)) continue;
      seenPaths.add(relPath);
      const warnings = asArray<string>(inv?.warnings);
      items.push({
        id: `inv-${inv.artifact_id || relPath}`,
        artifactId: inv.artifact_id || relPath,
        name: relPath,
        type: "evidence",
        status: inv.parse_status || "OBSERVED",
        description: `Discovered bundle artifact (${inv.classification || inv.file_type || "file"})`,
        size: inv.size_bytes ? `${(inv.size_bytes / 1024).toFixed(1)} KB` : undefined,
        sizeBytes: inv.size_bytes ?? 0,
        recordCount: typeof inv.record_count === "number" ? inv.record_count : undefined,
        parserName: inv.parser_name || inv.file_type || "Inventory Scanner",
        parseStatus: normalizeParseStatus(inv.parse_status),
        checksum: inv.checksum_sha256
          ? `${String(inv.checksum_sha256).slice(0, 16)}…`
          : undefined,
        fullChecksum: inv.checksum_sha256,
        path: relPath,
        priority: priorityOrder.findIndex((p) => relPath.startsWith(p)),
        provenance: "OBSERVED",
        warnings: warnings.length > 0 ? warnings : undefined,
        rawPayload: inv,
      });
    }

    if (report?.hypotheses) {
      report.hypotheses.forEach((hyp, idx) => {
        items.push({
          id: hyp.hypothesis_id || hyp.id || `hyp-${idx}`,
          name: hyp.title || hyp.hypothesis_id || hyp.id,
          type: "hypothesis",
          status: hyp.status || "PENDING",
          description: hyp.causal_claim || hyp.description || "Causal hypothesis",
          path: `hypotheses/${hyp.hypothesis_id || hyp.id}`,
          priority: idx,
          provenance: "INFERRED",
          parserName: "Hypothesis Generator",
          parseStatus: normalizeParseStatus(hyp.status),
          warnings:
            hyp.missing_evidence && hyp.missing_evidence.length > 0
              ? hyp.missing_evidence.map((m) => `Missing evidence: ${m}`)
              : undefined,
          rawPayload: hyp,
        });
      });
    }

    if (report?.experiments) {
      report.experiments.forEach((exp, idx) => {
        items.push({
          id: exp.experiment_id || exp.id || `exp-${idx}`,
          name: exp.name || exp.experiment_id || exp.id,
          type: "experiment",
          status: exp.status || "PENDING",
          description: exp.intervention || exp.conclusion || "Digital twin simulation",
          path: `experiments/${exp.experiment_id || exp.id}`,
          priority: idx,
          provenance: "SIMULATED",
          parserName: "Digital Twin Runner",
          parseStatus: normalizeParseStatus(exp.status),
          rawPayload: exp,
        });
      });
    }

    if (report?.patch_candidates) {
      report.patch_candidates.forEach((patch, idx) => {
        items.push({
          id: patch.candidate_id || patch.id || `patch-${idx}`,
          name: patch.title || patch.candidate_id || patch.id,
          type: "patch",
          status: patch.verified ? "VERIFIED" : "REJECTED",
          description: patch.rationale || "Synthesized repair candidate",
          path: asArray<string>(patch.affected_files).join(", ") || "patch",
          priority: idx,
          provenance: patch.verified ? "VERIFIED" : "DERIVED",
          parserName: "Patch Forge",
          parseStatus: patch.verified ? "PARSED" : "PARTIAL",
          rawPayload: patch,
        });
      });
    }

    if (report) {
      items.push({
        id: `report-${incidentId}`,
        name: `Incident Report: ${report.title || incidentId}`,
        type: "report",
        status: report.status || "COMPLETED",
        description: report.description || "Comprehensive investigation report with provenance",
        path: `report/${incidentId}/incident_report.json`,
        priority: 99,
        provenance: "CALIBRATED",
        parserName: "Report Generator",
        parseStatus: "PARSED",
        rawPayload: report,
      });
    }

    return items;
  }, [incident, report, incidentId]);

  // Set initial selected item
  useEffect(() => {
    if (!selectedItem && allItems.length > 0) {
      setSelectedItem(allItems[0]);
    }
  }, [allItems, selectedItem]);

  // Fetch real secret-redacted disk preview when viewing Raw tab for an evidence artifact
  useEffect(() => {
    if (
      previewTab !== "raw" ||
      !selectedItem ||
      selectedItem.type !== "evidence" ||
      !incidentId ||
      typeof api.getArtifactPreview !== "function"
    ) {
      setArtifactPreview(null);
      setPreviewError(null);
      return;
    }

    const target = selectedItem.artifactId || selectedItem.path;
    if (!target) return;

    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);
    api
      .getArtifactPreview(incidentId, target)
      .then((res) => {
        if (!cancelled) setArtifactPreview(res);
      })
      .catch((err: any) => {
        if (!cancelled) {
          setArtifactPreview(null);
          setPreviewError(err?.message || "Disk preview unavailable for this artifact");
        }
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [previewTab, selectedItem, incidentId]);

  // Compute REAL cross-pipeline references for the selected artifact
  const selectedItemReferences: ArtifactReference[] = useMemo(() => {
    if (!selectedItem || !report) return [];
    const refs: ArtifactReference[] = [];
    const needles = [
      selectedItem.path,
      selectedItem.name,
      selectedItem.artifactId,
      selectedItem.id,
    ]
      .filter(Boolean)
      .map((s) => String(s).toLowerCase());

    const matchesAny = (haystack: string) => {
      const low = haystack.toLowerCase();
      return needles.some((n) => n.length > 2 && (low.includes(n) || n.includes(low)));
    };

    for (const h of asArray<any>(report.hypotheses)) {
      const supporting = [
        ...asArray<string>(h.supporting_artifact_ids),
        ...asArray<string>(h.supporting_evidence_ids),
      ];
      const contradicting = [
        ...asArray<string>(h.contradicting_artifact_ids),
        ...asArray<string>(h.contradicting_evidence_ids),
      ];
      const links = asArray<any>(h.evidence_links).map((l) => String(l?.artifact_id || ""));
      const allIds = [...supporting, ...contradicting, ...links];

      if (
        selectedItem.id === (h.hypothesis_id || h.id) ||
        allIds.some((id) => matchesAny(id)) ||
        (selectedItem.path && matchesAny(`${h.causal_claim || ""} ${h.intervention || ""}`))
      ) {
        const isContra = contradicting.some((id) => matchesAny(id));
        refs.push({
          kind: "hypothesis",
          id: h.hypothesis_id || h.id,
          label: `Hypothesis ${h.hypothesis_id || h.id}: ${h.title}`,
          detail: isContra ? "Contradicting evidence link" : "Supporting causal evidence",
          status: h.status || "EVALUATED",
        });
      }
    }

    for (const exp of asArray<any>(report.experiments)) {
      const expArts = [
        exp.logs_artifact_id,
        exp.metrics_artifact_id,
        exp.replay_artifact_id,
        exp.intervention,
      ]
        .filter(Boolean)
        .map(String);
      if (
        selectedItem.id === (exp.experiment_id || exp.id) ||
        expArts.some((a) => matchesAny(a))
      ) {
        refs.push({
          kind: "experiment",
          id: exp.experiment_id || exp.id,
          label: `Digital Twin Branch: ${exp.name || exp.experiment_id}`,
          detail: exp.intervention || exp.conclusion || "Simulated intervention",
          status: exp.status || "RECORDED",
        });
      }
    }

    for (const patch of asArray<any>(report.patch_candidates)) {
      const files = asArray<string>(patch.affected_files);
      if (
        selectedItem.id === (patch.candidate_id || patch.id) ||
        files.some((f) => matchesAny(f))
      ) {
        refs.push({
          kind: "patch",
          id: patch.candidate_id || patch.id,
          label: `Patch Candidate: ${patch.title || patch.candidate_id}`,
          detail: `Modifies ${files.join(", ") || "target config"}`,
          status: patch.verified ? "VERIFIED" : "REJECTED",
        });
      }
    }

    for (const vr of asArray<any>(report.verification_reports)) {
      if (
        selectedItem.type === "patch" &&
        vr.patch_candidate_id &&
        selectedItem.id === vr.patch_candidate_id
      ) {
        refs.push({
          kind: "verification",
          id: vr.patch_candidate_id,
          label: `9-Point Verification Report (${vr.patch_candidate_id})`,
          detail: vr.message || "Invariant gate verification",
          status: vr.verified ? "PASSED" : "FAILED",
        });
      }
    }

    return refs;
  }, [selectedItem, report]);

  // Compute REAL calibrated signals from systemModel + temporalAnalysis
  const realSignals = useMemo(() => {
    const rows: Array<{
      name: string;
      value: string;
      source: string;
      fromEvidence: boolean;
    }> = [];

    if (systemModel?.parameters) {
      for (const [k, v] of Object.entries(systemModel.parameters)) {
        if (typeof v !== "number" || !Number.isFinite(v)) continue;
        const src = systemModel.parameter_sources?.[k] || systemModel.model_status;
        const fromEv = Boolean(systemModel.parameters_from_evidence?.[k]);
        // When an evidence file is selected, highlight signals sourced from it first
        rows.push({
          name: k,
          value: Number.isInteger(v) ? String(v) : v.toFixed(3),
          source: src,
          fromEvidence: fromEv,
        });
      }
    }

    if (systemModel?.budget) {
      const budgetSources = systemModel.budget.sources ?? {};
      if (typeof systemModel.budget.freshness_budget_ms === "number") {
        const src = budgetSources.freshness_budget_ms || "incident budget";
        rows.push({
          name: "freshness_budget_ms",
          value: `${systemModel.budget.freshness_budget_ms} ms`,
          source: src,
          fromEvidence: src !== "default" && src !== "incident budget",
        });
      }
      if (typeof systemModel.budget.control_deadline_ms === "number") {
        const src = budgetSources.control_deadline_ms || "incident budget";
        rows.push({
          name: "control_deadline_ms",
          value: `${systemModel.budget.control_deadline_ms} ms`,
          source: src,
          fromEvidence: src !== "default" && src !== "incident budget",
        });
      }
    }

    if (typeof temporalAnalysis?.confidence_score === "number") {
      rows.push({
        name: "temporal_confidence_score",
        value: `${(temporalAnalysis.confidence_score * 100).toFixed(1)}%`,
        source: "TemporalAnalyzer",
        fromEvidence: true,
      });
    }

    // Prioritize signals whose source string matches the selected file path
    const selPath = (selectedItem?.path || "").toLowerCase();
    if (selPath) {
      rows.sort((a, b) => {
        const am = a.source.toLowerCase().includes(selPath) ? 1 : 0;
        const bm = b.source.toLowerCase().includes(selPath) ? 1 : 0;
        return bm - am;
      });
    }

    return rows;
  }, [systemModel, temporalAnalysis, selectedItem]);

  // Track which paths actually appear in any hypothesis/patch/experiment
  const referencedPaths = useMemo(() => {
    const set = new Set<string>();
    if (!report) return set;
    for (const h of asArray<any>(report.hypotheses)) {
      for (const id of [
        ...asArray<string>(h.supporting_artifact_ids),
        ...asArray<string>(h.supporting_evidence_ids),
      ]) {
        set.add(String(id));
      }
    }
    for (const p of asArray<any>(report.patch_candidates)) {
      for (const f of asArray<string>(p.affected_files)) {
        set.add(String(f));
      }
    }
    return set;
  }, [report]);

  const filteredItems = useMemo(() => {
    return allItems.filter((item) => {
      const matchesSearch =
        searchQuery === "" ||
        item.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.description.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.id.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (item.fullChecksum?.toLowerCase().includes(searchQuery.toLowerCase()) ?? false);

      const matchesType = typeFilter === "all" || item.type === typeFilter;
      const matchesStatus = statusFilter === "all" || item.status === statusFilter;

      return matchesSearch && matchesType && matchesStatus;
    });
  }, [allItems, searchQuery, typeFilter, statusFilter]);

  const countsByType = useMemo(() => {
    const counts = {
      evidence: 0,
      hypothesis: 0,
      experiment: 0,
      patch: 0,
      report: 0,
      verifiedPatches: 0,
    };
    allItems.forEach((i) => {
      if (i.type in counts) counts[i.type as keyof typeof counts]++;
      if (i.type === "patch" && i.status === "VERIFIED") counts.verifiedPatches++;
    });
    return counts;
  }, [allItems]);

  const handleDownloadReport = async () => {
    if (!incidentId) return;
    setLoading(true);
    setError(null);
    try {
      notify("Downloading comprehensive incident report...", "info");
      const reportData = await api.getReport(incidentId);
      const reportStr = JSON.stringify(reportData, null, 2);
      const blob = new Blob([reportStr], { type: "application/json" });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `cauveris-report-${incidentId.slice(0, 8)}.json`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
      notify("Incident report downloaded successfully!", "success");
    } catch (e: any) {
      setError(e.message);
      notify(e.message || "Failed to download report", "error");
    } finally {
      setLoading(false);
    }
  };

  const handleDownloadPatchPackage = async () => {
    if (!incidentId) return;
    setLoading(true);
    setError(null);
    try {
      notify("Downloading verified patch package ZIP...", "info");
      const blob = await api.downloadPatchPackage(incidentId);
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `cauveris-patch-package-${incidentId.slice(0, 8)}.zip`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
      notify("Patch package downloaded!", "success");
    } catch (e: any) {
      setError(e.message);
      notify(e.message || "Failed to download patch package", "error");
    } finally {
      setLoading(false);
    }
  };

  const handleDownloadPatchScript = async () => {
    if (!incidentId) return;
    setLoading(true);
    setError(null);
    try {
      notify("Generating standalone executable patch installer...", "info");
      const text = await api.exportPatch(incidentId, "installer");
      const blob = new Blob([text as string], { type: "text/x-python" });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `apply_patch_${incidentId.slice(0, 8)}.py`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
      notify("Zero-dependency patch script (apply_patch.py) downloaded!", "success");
    } catch (e: any) {
      setError(e.message);
      notify(e.message || "Failed to download patch script", "error");
    } finally {
      setLoading(false);
    }
  };

  const handleOpenArtifactInspector = (item: VaultItem) => {
    setSelectedItem(item);
    setSelectedEntity({
      type: item.type === "hypothesis" ? "hypothesis" : item.type === "patch" ? "patch" : "artifact",
      id: item.id,
      label: item.name,
    });

    if (item.type === "evidence") {
      const evidenceItem = incident?.evidence_items?.find(
        (e) => `ev-${e.file_path}` === item.id
      );
      const data: InspectorData = {
        mode: "evidence",
        evidenceId: item.id,
        evidenceData: {
          name: item.name,
          type: evidenceItem?.file_type || item.parserName || "Unknown",
          path: item.path,
          size: item.sizeBytes,
          checksum: item.fullChecksum,
          status: item.status,
          is_required: evidenceItem?.is_required,
          record_count: item.recordCount,
        },
      };
      openInspector("evidence", data);
    } else if (item.type === "hypothesis") {
      const hyp = report?.hypotheses?.find(
        (h) => `hyp-${h.hypothesis_id || h.id}` === item.id || h.id === item.id || h.hypothesis_id === item.id
      );
      const data: InspectorData = {
        mode: "hypothesis",
        hypothesisId: item.id,
        hypothesisData: {
          ...hyp,
          type: "Causal Claim",
          confidence:
            hyp?.confidence !== undefined
              ? hyp.confidence > 1
                ? hyp.confidence
                : Math.round(hyp.confidence * 100)
              : undefined,
        },
      };
      openInspector("hypothesis", data);
    } else if (item.type === "experiment") {
      const exp = report?.experiments?.find(
        (e) => `exp-${e.experiment_id || e.id}` === item.id || e.id === item.id || e.experiment_id === item.id
      );
      const data: InspectorData = {
        mode: "experiment",
        experimentId: item.id,
        experimentData: {
          ...exp,
          type: "Digital Twin Simulation",
          confidence:
            exp?.reproduction_rate !== undefined
              ? Math.round((1 - exp.reproduction_rate) * 100)
              : undefined,
        },
      };
      openInspector("experiment", data);
    } else if (item.type === "patch") {
      const patch = report?.patch_candidates?.find(
        (p) => `patch-${p.candidate_id || p.id}` === item.id || p.id === item.id || p.candidate_id === item.id
      );
      const data: InspectorData = {
        mode: "patch",
        patchId: item.id,
        patchData: {
          ...patch,
          type: "Code Fix",
          confidence: patch?.score ? patch.score * 100 : undefined,
        },
      };
      openInspector("patch", data);
    } else if (item.type === "report") {
      const data: InspectorData = {
        mode: "patch",
        patchId: item.id,
        patchData: {
          title: item.name,
          type: "Investigation Report",
          status: item.status,
          description: item.description,
          path: item.path,
        },
      };
      openInspector("patch", data);
    }
  };

  const focusClass =
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]";

  return (
    <div className="w-full space-y-5">
      <PageHeader
        title="Evidence"
        ariaLabel="Evidence Vault"
        subtitle="Provenance-linked artifact repository, redacted disk preview & calibrated signal index"
        breadcrumbs={[{ label: "Overview", href: "/" }, { label: "Evidence" }]}
        badge={
          <div className="flex items-center gap-2">
            <Badge tone="neutral" size="sm">
              OBSERVED
            </Badge>
            <Badge tone="info" size="sm">
              {allItems.length} Artifacts Indexed
            </Badge>
          </div>
        }
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              variant="outline"
              size="sm"
              onClick={() => incidentId && loadVaultData(incidentId)}
              disabled={loading || !incidentId}
              leadingIcon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />}
              className={focusClass}
            >
              Refresh
            </Button>

            <Button
              variant="outline"
              size="sm"
              onClick={handleDownloadReport}
              disabled={loading || !incidentId}
              leadingIcon={<Download className="w-3.5 h-3.5" />}
              className={focusClass}
            >
              Export Report
            </Button>

            <Button
              variant="outline"
              size="sm"
              onClick={handleDownloadPatchPackage}
              disabled={loading || !incidentId || countsByType.verifiedPatches === 0}
              leadingIcon={<Download className="w-3.5 h-3.5" />}
              className={focusClass}
            >
              Download Patch Package
            </Button>

            <Button
              variant="ghost"
              size="sm"
              onClick={handleDownloadPatchScript}
              disabled={loading || !incidentId || countsByType.verifiedPatches === 0}
              leadingIcon={<FileText className="w-3.5 h-3.5" />}
              className={focusClass}
            >
              apply_patch.py
            </Button>
          </div>
        }
      />

      {error && (
        <div className="p-3 bg-zinc-900 border border-zinc-700 rounded-[var(--radius-lg,8px)] flex items-center justify-between text-xs text-zinc-300">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className={`text-xs uppercase font-bold text-zinc-400 hover:text-white ${focusClass}`}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Traceable Telemetry & Inventory Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <TraceValue
          label="Indexed Evidence Items"
          value={incident?.evidence_count ?? countsByType.evidence}
          unit={
            incident?.missing_required_evidence?.length
              ? `(${incident.missing_required_evidence.length} missing req)`
              : "artifacts"
          }
          provenance="OBSERVED"
          source="Artifact Ingestion Layer"
        />
        <TraceValue
          label="Causal Hypotheses Synthesized"
          value={countsByType.hypothesis}
          unit="claims"
          provenance="INFERRED"
          source={systemModel ? `Model: ${systemModel.model_status}` : "Mechanism Detectors"}
        />
        <TraceValue
          label="Verified Reversible Patches"
          value={countsByType.verifiedPatches}
          unit={`of ${countsByType.patch} candidates`}
          provenance="VERIFIED"
          source="9-Point Verification Engine"
        />
      </div>

      {/* FORENSIC ARTIFACT WORKBENCH */}
      <div className="grid grid-cols-12 gap-3 min-h-[580px]">
        {/* Left Navigator (Col 5) */}
        <div className="col-span-12 lg:col-span-5 flex flex-col border border-[var(--color-border-default,#d9e0e7)] bg-[var(--color-canvas-default,#ffffff)] rounded-[var(--radius-lg,8px)]">
          <div className="p-2.5 border-b border-[var(--color-border-default,#d9e0e7)] bg-[var(--color-canvas-subtle,#f8f9fa)] space-y-2">
            <div className="relative flex items-center">
              <Search className="w-3.5 h-3.5 text-[var(--color-fg-subtle,#7b8794)] absolute left-2.5 pointer-events-none" />
              <input
                type="text"
                placeholder="Search artifacts, files, checksums..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-8 pr-3 py-1.5 bg-[var(--color-canvas-subtle,#f8f9fa)] border border-[var(--color-border-default,#d9e0e7)] rounded-[var(--radius-lg,8px)] text-xs font-mono text-[var(--color-fg-default,#1f2933)] placeholder:text-[var(--color-fg-subtle,#7b8794)] focus:outline-none focus:border-zinc-400"
              />
            </div>

            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <div>
                <label htmlFor="filter-artifact-type" className="sr-only">
                  Filter by artifact type
                </label>
                <select
                  id="filter-artifact-type"
                  aria-label="Filter by artifact type"
                  value={typeFilter}
                  onChange={(e) => setTypeFilter(e.target.value)}
                  className={`w-full p-1.5 bg-[var(--color-canvas-subtle,#f8f9fa)] border border-[var(--color-border-default,#d9e0e7)] rounded-[var(--radius-lg,8px)] text-xs font-mono text-[var(--color-fg-muted,#5f6b76)] focus:outline-none focus:border-zinc-400 ${focusClass}`}
                >
                  <option value="all">All Types ({allItems.length})</option>
                  <option value="evidence">Evidence Files ({countsByType.evidence})</option>
                  <option value="hypothesis">Hypotheses ({countsByType.hypothesis})</option>
                  <option value="experiment">Experiments ({countsByType.experiment})</option>
                  <option value="patch">Patches ({countsByType.patch})</option>
                  <option value="report">Reports ({countsByType.report})</option>
                </select>
              </div>

              <div>
                <label htmlFor="filter-status" className="sr-only">
                  Filter by status
                </label>
                <select
                  id="filter-status"
                  aria-label="Filter by status"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className={`w-full p-1.5 bg-[var(--color-canvas-subtle,#f8f9fa)] border border-[var(--color-border-default,#d9e0e7)] rounded-[var(--radius-lg,8px)] text-xs font-mono text-[var(--color-fg-muted,#5f6b76)] focus:outline-none focus:border-zinc-400 ${focusClass}`}
                >
                  <option value="all">All Statuses</option>
                  <option value="OBSERVED">OBSERVED</option>
                  <option value="PARSED">PARSED</option>
                  <option value="VERIFIED">VERIFIED</option>
                  <option value="REJECTED">REJECTED</option>
                  <option value="PENDING">PENDING</option>
                  <option value="CONFIRMED">CONFIRMED</option>
                </select>
              </div>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-[var(--divider,#27272a)]/40 max-h-[500px]">
            {filteredItems.length === 0 ? (
              <div className="p-6 text-center text-xs text-[var(--color-fg-subtle,#7b8794)] italic">
                No artifacts match current search and facet criteria.
              </div>
            ) : (
              filteredItems.map((item) => {
                const contributes =
                  item.type !== "evidence" ||
                  Boolean(
                    item.path &&
                      Array.from(referencedPaths).some(
                        (r) => r.includes(item.path!) || item.path!.includes(r)
                      )
                  );
                return (
                  <EvidenceRow
                    key={item.id}
                    artifact={{
                      id: item.id,
                      path: item.name,
                      type: item.type,
                      sizeBytes: item.sizeBytes ?? 0,
                      recordCount: item.recordCount,
                      parser: item.parserName || "Unassigned",
                      parseStatus: item.parseStatus || "PARTIAL",
                      contributesToDiagnosis: contributes,
                      isEditable:
                        item.name.endsWith(".yaml") ||
                        item.name.endsWith(".toml") ||
                        item.name.endsWith(".json") ||
                        item.name.endsWith(".cfg"),
                      provenance: item.provenance || "OBSERVED",
                      warnings: item.warnings,
                    }}
                    selected={selectedItem?.id === item.id}
                    onSelect={() => handleOpenArtifactInspector(item)}
                  />
                );
              })
            )}
          </div>

          <div className="p-2 border-t border-[var(--color-border-default,#d9e0e7)] bg-[var(--color-canvas-subtle,#f8f9fa)] text-[10.5px] text-[var(--color-fg-subtle,#7b8794)] flex justify-between">
            <span>
              Showing {filteredItems.length} of {allItems.length}
            </span>
            <span>Real inventory &amp; redacted disk preview</span>
          </div>
        </div>

        {/* Right Forensic Preview Workspace (Col 7) */}
        <div className="col-span-12 lg:col-span-7 flex flex-col border border-[var(--color-border-default,#d9e0e7)] bg-[var(--color-canvas-default,#ffffff)] rounded-[var(--radius-lg,8px)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-default,#d9e0e7)] bg-[var(--color-canvas-subtle,#f8f9fa)] px-3 py-2">
            <div className="flex items-center gap-2 min-w-0">
              <FileText className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
              <span className="font-bold text-xs text-[var(--color-fg-default,#1f2933)] truncate">
                {selectedItem?.name || "No artifact selected"}
              </span>
              {selectedItem?.provenance && (
                <SignalTag signal={selectedItem.provenance} size="xs" geometry="instrument-box" />
              )}
            </div>

            <div className="flex items-center gap-2">
              {selectedItem && (
                <button
                  type="button"
                  onClick={() => handleOpenArtifactInspector(selectedItem)}
                  className={`flex items-center gap-1.5 px-2 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-cyan-400 hover:text-cyan-300 hover:bg-zinc-800 text-[11px] font-mono transition-colors ${focusClass}`}
                  title="Open interactive inspector drawer"
                >
                  <Terminal className="w-3 h-3" />
                  <span>Inspect</span>
                </button>
              )}

              <div className="flex items-center border border-[var(--color-border-default,#d9e0e7)] rounded-[var(--radius-lg,8px)] bg-[var(--color-canvas-subtle,#f8f9fa)] text-[10.5px]">
                {(["parsed", "raw", "signals", "references", "warnings"] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setPreviewTab(tab)}
                    className={`px-2 py-0.5 capitalize transition-colors ${focusClass} ${
                      previewTab === tab
                        ? "bg-[var(--color-canvas-inset)] text-[var(--color-fg-default)] font-bold"
                        : "text-[var(--color-fg-subtle,#7b8794)] hover:text-[var(--color-fg-default,#1f2933)]"
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex-1 p-4 bg-[var(--color-canvas-inset,#f8f9fa)] dark:bg-[#0d1117] overflow-x-auto text-xs leading-relaxed">
            {previewTab === "parsed" && (
              <div className="space-y-3 font-mono">
                <div className="text-[11px] text-[var(--color-fg-subtle,#7b8794)] pb-2 border-b border-[var(--color-border-default,#d9e0e7)]">
                  PARSED FORENSIC METADATA
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <div>
                    <span className="text-[var(--color-fg-subtle,#7b8794)]">Path: </span>
                    <span className="text-[var(--color-fg-default)] break-all">
                      {toText(selectedItem?.path || selectedItem?.name, "—")}
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--color-fg-subtle,#7b8794)]">Type / Parser: </span>
                    <span className="text-[var(--color-fg-default)] uppercase">
                      {toText(selectedItem?.type, "—")} · {toText(selectedItem?.parserName, "—")}
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--color-fg-subtle,#7b8794)]">Status: </span>
                    <span className="text-[var(--color-fg-default)] font-bold">
                      {toText(selectedItem?.status, "—")}
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--color-fg-subtle,#7b8794)]">SHA-256: </span>
                    <span
                      className="text-zinc-400 font-mono break-all"
                      title={selectedItem?.fullChecksum}
                    >
                      {selectedItem?.checksum || "Not recorded"}
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--color-fg-subtle,#7b8794)]">Size: </span>
                    <span className="text-[var(--color-fg-default)]">
                      {selectedItem?.size || (selectedItem?.sizeBytes ? `${selectedItem.sizeBytes} B` : "—")}
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--color-fg-subtle,#7b8794)]">Parsed Records: </span>
                    <span className="text-[var(--color-fg-default)]">
                      {typeof selectedItem?.recordCount === "number"
                        ? selectedItem.recordCount
                        : "—"}
                    </span>
                  </div>
                </div>

                <div className="mt-4 pt-3 border-t border-[var(--color-border-default,#d9e0e7)]">
                  <div className="text-[11px] text-[var(--color-fg-subtle,#7b8794)] mb-1">
                    DESCRIPTION &amp; AUDIT RECORD
                  </div>
                  <p className="text-xs text-[var(--color-fg-muted,#5f6b76)] font-sans">
                    {toText(
                      selectedItem?.description,
                      "Select an artifact to inspect its ingestion metadata."
                    )}
                  </p>
                </div>
              </div>
            )}

            {previewTab === "raw" && (
              <div className="space-y-2">
                {selectedItem?.type === "evidence" ? (
                  previewLoading ? (
                    <div className="py-8 text-center font-mono text-xs text-[var(--color-fg-muted)]">
                      Loading redacted artifact preview from backend bundle...
                    </div>
                  ) : artifactPreview?.preview_available && artifactPreview.preview !== undefined ? (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[var(--color-fg-muted)] pb-1 border-b border-[var(--color-border-default)]">
                        <span>
                          Live Disk Preview: <strong>{artifactPreview.relative_path}</strong>
                        </span>
                        <span className="flex items-center gap-2">
                          {artifactPreview.redaction_count ? (
                            <span className="text-amber-300 flex items-center gap-1">
                              <Shield className="w-3 h-3" />
                              {artifactPreview.redaction_count} secret(s) redacted
                            </span>
                          ) : (
                            <span>0 secrets redacted</span>
                          )}
                          {artifactPreview.truncated && (
                            <span className="text-amber-300">(truncated at 64 KB)</span>
                          )}
                        </span>
                      </div>
                      <CodePreview
                        mode="source"
                        source={decodeHtmlEntities(artifactPreview.preview)}
                        fileName={toText(selectedItem.name, "artifact.txt")}
                        emptyMessage="Artifact file is empty."
                        className="text-xs max-h-[46vh]"
                      />
                    </>
                  ) : (
                    <div className="space-y-2">
                      <div className="p-2.5 rounded border border-amber-500/30 bg-amber-500/5 text-[11px] font-mono text-amber-300">
                        {artifactPreview?.reason ||
                          previewError ||
                          "Live disk file preview unavailable; showing indexed inventory record."}
                      </div>
                      <CodePreview
                        mode="source"
                        source={
                          safeJsonStringify(selectedItem.rawPayload ?? selectedItem, 2, null) ??
                          toText(selectedItem)
                        }
                        fileName={toText(selectedItem.name, "artifact.json")}
                        emptyMessage="Artifact payload is empty."
                        className="text-xs max-h-[40vh]"
                      />
                    </div>
                  )
                ) : (
                  <CodePreview
                    mode="source"
                    source={
                      safeJsonStringify(selectedItem?.rawPayload ?? selectedItem, 2, null) ??
                      toText(selectedItem)
                    }
                    fileName={toText(selectedItem?.name, "artifact.json")}
                    emptyMessage="Artifact payload is empty."
                    className="text-xs max-h-[46vh]"
                  />
                )}
              </div>
            )}

            {previewTab === "signals" && (
              <div className="space-y-2 font-mono text-xs">
                <div className="flex items-center justify-between text-[11px] text-[var(--color-fg-subtle,#7b8794)] pb-1 border-b border-[var(--color-border-default,#d9e0e7)]">
                  <span>CALIBRATED INCIDENT SIGNALS &amp; PARAMETERS</span>
                  {systemModel?.model_status && (
                    <span className="uppercase text-sky-300">{systemModel.model_status}</span>
                  )}
                </div>
                {realSignals.length === 0 ? (
                  <div className="py-6 text-center text-[var(--color-fg-muted)] font-sans">
                    No calibrated system-model signals available for this incident yet. Run the
                    investigation pipeline to extract parameters from telemetry.
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-[44vh] overflow-y-auto pr-1">
                    {realSignals.map((sig, idx) => (
                      <div
                        key={`${sig.name}-${idx}`}
                        className="p-2 rounded border border-[var(--color-border-default,#d9e0e7)] bg-[var(--color-canvas-subtle,#f8f9fa)] flex flex-wrap items-center justify-between gap-2"
                      >
                        <div>
                          <span className="text-sky-300 font-semibold">{sig.name}</span>
                          <span className="text-[var(--color-fg-muted)]"> = </span>
                          <span className="text-[var(--color-fg-default)] font-bold">
                            {sig.value}
                          </span>
                        </div>
                        <div className="text-[10px] text-[var(--color-fg-muted)] flex items-center gap-2">
                          <span>source: {sig.source}</span>
                          <Badge tone={sig.fromEvidence ? "success" : "amber"} size="sm">
                            {sig.fromEvidence ? "MEASURED" : "DECLARED"}
                          </Badge>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {previewTab === "references" && (
              <div className="space-y-2 font-mono text-xs">
                <div className="text-[11px] text-[var(--color-fg-subtle,#7b8794)] pb-1 border-b border-[var(--color-border-default,#d9e0e7)]">
                  DERIVED PIPELINE CROSS-REFERENCES ({selectedItemReferences.length})
                </div>
                {selectedItemReferences.length === 0 ? (
                  <div className="py-6 text-center text-[var(--color-fg-muted)] font-sans">
                    No hypotheses, digital-twin runs, or patches currently reference this artifact
                    directly.
                  </div>
                ) : (
                  <div className="space-y-2 max-h-[44vh] overflow-y-auto pr-1">
                    {selectedItemReferences.map((ref, idx) => (
                      <div
                        key={`${ref.kind}-${ref.id}-${idx}`}
                        className="p-2.5 rounded border border-[var(--color-border-default)] bg-[var(--color-canvas-subtle)] space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[var(--color-fg-default)]">
                            {ref.label}
                          </span>
                          <Badge
                            tone={
                              ref.status === "VERIFIED" ||
                              ref.status === "CONFIRMED" ||
                              ref.status === "PASSED"
                                ? "success"
                                : ref.status === "REJECTED" || ref.status === "FAILED"
                                  ? "danger"
                                  : "secondary"
                            }
                            size="sm"
                          >
                            {ref.status}
                          </Badge>
                        </div>
                        <div className="text-[11px] font-sans text-[var(--color-fg-muted)]">
                          {ref.detail}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {previewTab === "warnings" && (
              <div className="space-y-2 text-xs font-mono">
                {(() => {
                  const itemWarnings = asArray<unknown>(selectedItem?.warnings).map((w) =>
                    toText(w)
                  );
                  const missingReq = asArray<string>(incident?.missing_required_evidence);
                  if (itemWarnings.length === 0 && missingReq.length === 0) {
                    return (
                      <div className="p-3 rounded border border-emerald-500/30 bg-emerald-500/5 text-emerald-300 flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        <span>0 ingestion warnings or missing required evidence items.</span>
                      </div>
                    );
                  }
                  return (
                    <>
                      {itemWarnings.map((w, idx) => (
                        <div
                          key={`w-${idx}`}
                          className="p-2.5 rounded border border-amber-500/30 bg-amber-500/5 text-amber-200 flex items-start gap-2"
                        >
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>{w}</span>
                        </div>
                      ))}
                      {missingReq.length > 0 && (
                        <div className="p-2.5 rounded border border-red-500/30 bg-red-500/5 text-red-200 space-y-1">
                          <div className="font-bold">Incident Missing Required Evidence:</div>
                          <div>{missingReq.join(", ")}</div>
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
