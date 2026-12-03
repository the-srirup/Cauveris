"use client";

import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";
import { Canvas } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import {
  PageHeader,
  Badge,
  Button,
  Divider,
  Select,
  Panel,
  PanelSection,
  PanelStack,
  PanelHeader,
  PanelCard,
  PanelDivider,
} from "@/components/ui";
import {
  GitBranch,
  FlaskConical,
  Wrench,
  RotateCcw,
  Database,
  ArrowRight,
  Clock,
  Layers,
  Box,
  Activity,
  RefreshCw,
  Cpu,
  HardDrive,
  Wifi,
  AlertTriangle,
  Shield,
  Eye,
  CheckCircle2,
} from "lucide-react";
import { useActiveIncident } from "@/lib/useIncident";
import { useShell } from "@/lib/useShell";
import { useWorkbenchStore } from "@/lib/stores/useWorkbenchStore";
import { AuthGate } from "@/components/AuthGate";
import { WebGLGate } from "@/components/WebGLGate";
import { api, type PatchCandidate } from "@/lib/api";
import { asArray, toFiniteNumber, toText } from "@/lib/safeText";

import {
  CausalNode,
  CausalLink,
  TemporalFrame,
  GraphMutation,
  CausalGraph3D,
  HologramVolume,
  TemporalController,
  GhostTrajectories,
  PatchMutations,
  ProvenanceBanner,
  useForceLayout,
  useHolographicReconstruction,
  useCounterfactual,
  VIEW_MODES,
  SCENE_VIEWS,
  QUALITY_TERMS,
  STATUS_TERMS,
  INSTRUMENTATION_TERMS,
  PAGE_TERMS,
  SHELL_CONTEXT,
  COMPONENT_ACTIONS,
  componentDeepLink,
  evidenceCoveragePercent,
  formatObservationWindow,
  TOTAL_BOUNDARY_LAYERS,
  type ViewModeValue,
  type VisualizationMetadata,
  type AnomalyData,
  type AmbiguityRegionData,
  type CounterfactualData,
  type FaultDiagnostics,
  type PropagationPath,
  normalizeNodeType,
  normalizeHealth,
} from "@/holographic";

const INTERVENTION_OPTIONS = [
  { value: "CPU_SCALING", label: "CPU Scaling" },
  { value: "MEMORY_SCALING", label: "Memory Scaling" },
  { value: "RESTART_SERVICE", label: "Restart Service" },
  { value: "ROLLBACK_DEPLOYMENT", label: "Rollback Deployment" },
  { value: "CIRCUIT_BREAKER", label: "Enable Circuit Breaker" },
  { value: "TRAFFIC_REDUCTION", label: "Traffic Shedding" },
  { value: "INCREASE_CACHE", label: "Increase Cache" },
  { value: "NETWORK_CAPACITY", label: "Network Capacity" },
  { value: "SCALE_DEPENDENCY", label: "Scale Dependency" },
];

function mapBulkNodes(bulkNodes: any[]): CausalNode[] {
  return asArray<any>(bulkNodes)
    .filter((n) => n && typeof n === "object")
    .map((n: any, i: number) => ({
      id: toText(n.id, `node-${i}`),
      label: toText(n.name, `node-${i}`),
      name: toText(n.name, `node-${i}`),
      type: normalizeNodeType(n.type),
      position: Array.isArray(n.position)
        ? {
            x: toFiniteNumber(n.position[0], 0),
            y: toFiniteNumber(n.position[1], 0),
            z: toFiniteNumber(n.position[2], 0),
          }
        : { x: 0, y: 0, z: 0 },
      radius: toFiniteNumber(n.size, 10),
      color: toText(n.color, "#8b8b8b"),
      health: normalizeHealth(n.health, 1),
      metrics: n.metrics && typeof n.metrics === "object" ? n.metrics : undefined,
      confidence: toFiniteNumber(n.confidence, 0),
      config_changed: Boolean(n.config_changed),
    }));
}

function mapBulkLinks(bulkEdges: any[]): CausalLink[] {
  return asArray<any>(bulkEdges).map((e: any) => ({
    source: toText(e?.source, ""),
    target: toText(e?.target, ""),
    strength: e?.thickness != null ? Math.min(1, toFiniteNumber(e.thickness, 2) / 4) : 0.5,
    type: e?.type === "network" ? ("network" as const) : ("causes" as const),
    latency_ms: toFiniteNumber(e?.latency_ms, 0),
    source_health: e?.source_health != null ? toFiniteNumber(e.source_health, 1) : undefined,
    target_health: e?.target_health != null ? toFiniteNumber(e.target_health, 1) : undefined,
  }));
}

function collectReachable(start: string, adj: Map<string, string[]>): Set<string> {
  const visited = new Set<string>();
  const queue = [...(adj.get(start) || [])];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (visited.has(cur) || cur === start) continue;
    visited.add(cur);
    for (const nxt of adj.get(cur) || []) {
      if (!visited.has(nxt)) queue.push(nxt);
    }
  }
  return visited;
}

export default function HolographicReconstructionPage() {
  return (
    <AuthGate redirect="/holographic-reconstruction" loadingLabel="Loading Holographic Reconstruction...">
      <HolographicReconstructionContent />
    </AuthGate>
  );
}

function HolographicReconstructionContent() {
  const { incidentId, judgeMode, engineerMode } = useActiveIncident();
  const { setIncidentContext } = useShell();
  const router = useRouter();

  // Cross-view synchronized workbench store
  const activeTimestampMs = useWorkbenchStore((s) => s.activeTimestampMs);
  const setActiveTimestampMs = useWorkbenchStore((s) => s.setActiveTimestampMs);
  const selectedEntity = useWorkbenchStore((s) => s.selectedEntity);
  const setSelectedEntity = useWorkbenchStore((s) => s.setSelectedEntity);

  const [viewMode, setViewMode] = useState<"3d" | "topology" | "timeline">("3d");
  const [showWavefield, setShowWavefield] = useState(false);
  const [showEdgeLatency, setShowEdgeLatency] = useState(false);
  const [fieldMode, setFieldMode] = useState<ViewModeValue>("phase_hue");
  const [displayGain, setDisplayGain] = useState(1.0);
  const [showGhosts, setShowGhosts] = useState(true);
  const [showPatch, setShowPatch] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [activePathIndex, setActivePathIndex] = useState<number | null>(null);
  const [diagnosticsTab, setDiagnosticsTab] = useState<"anomalies" | "blindspots" | "fidelity">("anomalies");

  const [gpuEnabled, setGpuEnabled] = useState(true);
  const [gpuDecayType, setGpuDecayType] = useState<
    "exponential" | "gamma" | "bi_exponential" | "power_law" | "stretched_exponential"
  >("exponential");
  const [gpuNormalization, setGpuNormalization] = useState<"l1" | "l2" | "max">("l1");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [apiData, setApiData] = useState<any>(null);

  const [provenanceMetadata, setProvenanceMetadata] = useState<
    VisualizationMetadata | undefined
  >(undefined);

  const [rawNodes, setRawNodes] = useState<CausalNode[]>([]);
  const [rawLinks, setRawLinks] = useState<CausalLink[]>([]);

  // Real temporal slice state from GET /api/v1/holographic/timeline
  const [temporalFrames, setTemporalFrames] = useState<TemporalFrame[]>([]);
  const [timelineDurationS, setTimelineDurationS] = useState(0);
  const [loadingTimeline, setLoadingTimeline] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);

  // Real backend counterfactual state from GET /api/v1/holographic/counterfactual
  const [interventionType, setInterventionType] = useState<string>("CPU_SCALING");
  const [scaleFactor, setScaleFactor] = useState<number>(2.0);
  const [backendCfResult, setBackendCfResult] = useState<CounterfactualData | null>(null);
  const [backendCfLoading, setBackendCfLoading] = useState(false);
  const [backendCfError, setBackendCfError] = useState<string | null>(null);

  // Real patch preview state from GET /api/v1/incidents/{id}/patches
  const [patchCandidates, setPatchCandidates] = useState<PatchCandidate[]>([]);
  const [patchesLoading, setPatchesLoading] = useState(false);

  const fetchSeqRef = useRef(0);
  const lastPublishedMsRef = useRef<number | null>(null);

  const fetchHolographicData = useCallback(async () => {
    if (!incidentId) return;
    const seq = ++fetchSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const response = await api.getHolographicReconstruction(incidentId, {
        enable_counterfactual: showGhosts,
        enable_anomalies: true,
        enable_multiscale: true,
        use_gpu: gpuEnabled,
        gpu_decay_type: gpuDecayType,
        gpu_normalization: gpuNormalization,
        gpu_time_step_ns: 1000000,
        gpu_max_kernel_time_ns: 10000000000,
      });
      if (seq !== fetchSeqRef.current) return;
      setApiData(response);
      const meta =
        response.metadata && typeof response.metadata === "object"
          ? (response.metadata as VisualizationMetadata)
          : undefined;
      setProvenanceMetadata(meta);
      setRawNodes(mapBulkNodes(response.bulk_nodes));
      setRawLinks(mapBulkLinks(response.bulk_edges));
      if (response.counterfactual && typeof response.counterfactual === "object") {
        setBackendCfResult(response.counterfactual as CounterfactualData);
      } else {
        setBackendCfResult(null);
      }
      setActivePathIndex(null);
      setError(null);
    } catch (err: any) {
      if (seq !== fetchSeqRef.current) return;
      setError(err.message || "Failed to fetch holographic data");
      setApiData(null);
      setProvenanceMetadata(undefined);
      setRawNodes([]);
      setRawLinks([]);
      setBackendCfResult(null);
    } finally {
      if (seq === fetchSeqRef.current) setLoading(false);
    }
  }, [incidentId, gpuEnabled, gpuDecayType, gpuNormalization, showGhosts]);

  // Fetch real evidence-sliced 3D timeline when entering timeline mode
  const fetchTimelineSlices = useCallback(async () => {
    if (!incidentId || typeof api.getHolographicTimeline !== "function") return;
    setLoadingTimeline(true);
    try {
      const res = await api.getHolographicTimeline(incidentId, {
        frames: 8,
        use_gpu: gpuEnabled,
      });
      const frames: TemporalFrame[] = asArray(res?.frames).map((f: any, idx: number) => ({
        stageId: toText(f?.stage_id, `T${idx}`),
        timestamp: toFiniteNumber(f?.timestamp_ns, idx),
        relativeTimeS:
          typeof f?.relative_time_s === "number" ? f.relative_time_s : undefined,
        windowRelativeS: Array.isArray(f?.window_relative_s)
          ? [
              toFiniteNumber(f.window_relative_s[0], 0),
              toFiniteNumber(f.window_relative_s[1], 0),
            ]
          : undefined,
        eventCount: toFiniteNumber(f?.event_count, 0),
        fidelity: toFiniteNumber(f?.fidelity, 0),
        boundaryResidual: toFiniteNumber(f?.boundary_residual, 0),
        status: toText(f?.status, "ok"),
        nodes: mapBulkNodes(f?.nodes),
        links: mapBulkLinks(f?.links),
      }));
      setTemporalFrames(frames);
      setTimelineDurationS(toFiniteNumber(res?.duration_s, 0));
    } catch {
      setTemporalFrames([]);
    } finally {
      setLoadingTimeline(false);
    }
  }, [incidentId, gpuEnabled]);

  useEffect(() => {
    fetchHolographicData();
  }, [fetchHolographicData]);

  useEffect(() => {
    if (viewMode === "timeline" && incidentId) {
      fetchTimelineSlices();
    }
  }, [viewMode, incidentId, fetchTimelineSlices]);

  // Fetch real Patch Forge candidates when Patch Preview is toggled ON
  useEffect(() => {
    if (!showPatch || !incidentId || typeof api.getPatches !== "function") return;
    let cancelled = false;
    setPatchesLoading(true);
    api
      .getPatches(incidentId)
      .then((res) => {
        if (!cancelled) {
          setPatchCandidates(asArray(res?.patch_candidates));
        }
      })
      .catch(() => {
        if (!cancelled) setPatchCandidates([]);
      })
      .finally(() => {
        if (!cancelled) setPatchesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [showPatch, incidentId]);

  // Honest compute backend readout from backend metadata
  const computeBackendLabel = useMemo(() => {
    const used = provenanceMetadata?.compute_backend_used;
    const avail = provenanceMetadata?.gpu_available;
    if (used === "cuda") return "CUDA GPU Active";
    if (used === "cpu_numpy") {
      return gpuEnabled && avail === false
        ? "CPU (NumPy · CUDA unavailable)"
        : "CPU (NumPy)";
    }
    return gpuEnabled ? "Auto (Pending Backend)" : "CPU (NumPy)";
  }, [provenanceMetadata, gpuEnabled]);

  useEffect(() => {
    if (incidentId) {
      setIncidentContext({
        id: incidentId,
        title: SHELL_CONTEXT.title,
        state: "ACTIVE",
        pipelineStage: SHELL_CONTEXT.pipelineStage,
        evidenceCoverage: evidenceCoveragePercent(
          provenanceMetadata?.observed_boundary_layers?.length,
          TOTAL_BOUNDARY_LAYERS
        ),
        modelProvider: computeBackendLabel,
        backendStatus: "online",
        processingMode: judgeMode ? "judge" : engineerMode ? "engineer" : "autonomous",
        isDemonstration: false,
      });
    } else {
      setIncidentContext(null);
    }
  }, [
    incidentId,
    judgeMode,
    engineerMode,
    computeBackendLabel,
    provenanceMetadata,
    setIncidentContext,
  ]);

  // Sync external selected node from workbench bus
  useEffect(() => {
    if (selectedEntity?.type === "node" && selectedEntity.id) {
      if (rawNodes.some((n) => n.id === selectedEntity.id)) {
        setSelectedNodeId(selectedEntity.id);
      }
    }
  }, [selectedEntity, rawNodes]);

  // Follow external Reality Rewind playhead when timeline slices are loaded
  useEffect(() => {
    if (
      viewMode !== "timeline" ||
      temporalFrames.length < 2 ||
      typeof activeTimestampMs !== "number" ||
      activeTimestampMs === lastPublishedMsRef.current
    ) {
      return;
    }
    lastPublishedMsRef.current = activeTimestampMs;
    const targetS = activeTimestampMs / 1000;
    let bestIdx = 0;
    let bestDist = Infinity;
    temporalFrames.forEach((f, idx) => {
      const t = typeof f.relativeTimeS === "number" ? f.relativeTimeS : idx;
      const d = Math.abs(t - targetS);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = idx;
      }
    });
    setCurrentTime(bestIdx / Math.max(1, temporalFrames.length - 1));
  }, [activeTimestampMs, temporalFrames, viewMode]);

  const handleSelectNode = useCallback(
    (id: string | null) => {
      setSelectedNodeId(id);
      if (id) {
        const hit = rawNodes.find((n) => n.id === id);
        setSelectedEntity({ type: "node", id, label: hit?.label || id });
      }
    },
    [rawNodes, setSelectedEntity]
  );

  const handleTimelineScrub = useCallback(
    (nextNorm: number) => {
      setCurrentTime(nextNorm);
      if (temporalFrames.length > 0) {
        const idx = Math.min(
          temporalFrames.length - 1,
          Math.round(nextNorm * (temporalFrames.length - 1))
        );
        const frame = temporalFrames[idx];
        if (typeof frame?.relativeTimeS === "number") {
          const ms = Math.round(frame.relativeTimeS * 1000);
          lastPublishedMsRef.current = ms;
          setActiveTimestampMs(ms);
        }
      }
    },
    [temporalFrames, setActiveTimestampMs]
  );

  const { nodes: layoutNodes, isConverged, restart: restartLayout } = useForceLayout(
    rawNodes,
    rawLinks,
    {
      dagMode: viewMode === "topology" ? "zout" : "none",
      linkDistance: viewMode === "topology" ? 90 : 72,
    }
  );

  // In timeline mode, overlay the active slice's real reconstructed health/metrics onto stable 3D positions
  const activeSceneNodes = useMemo(() => {
    if (viewMode !== "timeline" || temporalFrames.length === 0) {
      return layoutNodes;
    }
    const idx = Math.min(
      temporalFrames.length - 1,
      Math.round(currentTime * (temporalFrames.length - 1))
    );
    const frame = temporalFrames[idx];
    if (!frame || frame.nodes.length === 0) return layoutNodes;

    const sliceMap = new Map(frame.nodes.map((n) => [n.id, n]));
    return layoutNodes.map((ln) => {
      const sn = sliceMap.get(ln.id);
      if (!sn) return ln;
      return {
        ...ln,
        health: sn.health,
        color: sn.color,
        metrics: sn.metrics ?? ln.metrics,
        confidence: sn.confidence ?? ln.confidence,
        config_changed: sn.config_changed ?? ln.config_changed,
      };
    });
  }, [viewMode, temporalFrames, currentTime, layoutNodes]);

  const {
    state: hologramState,
    phaseTexture,
    sliceTexture,
    activeDepthIndex,
    depthSliceCount,
    reconstructHologram,
    setDepthSliceIndex,
  } = useHolographicReconstruction(activeSceneNodes, rawLinks, {
    gridSize: 256,
    depthSlices: 20,
  });

  const {
    result: cfResult,
    isComputing: isCfComputing,
    intervene,
    reset: resetCf,
  } = useCounterfactual(activeSceneNodes, rawLinks);

  // Extract backend fault diagnostics, anomalies, ambiguity regions, and boundary layers
  const faultDiagnostics: FaultDiagnostics | null =
    (provenanceMetadata?.fault_diagnostics as FaultDiagnostics | undefined) ?? null;

  const anomalies: AnomalyData[] = useMemo(
    () => asArray<AnomalyData>(apiData?.anomalies),
    [apiData]
  );

  const ambiguityRegions: AmbiguityRegionData[] = useMemo(
    () => asArray<AmbiguityRegionData>(apiData?.ambiguity_regions),
    [apiData]
  );

  const boundaryLayersMap: Record<string, Record<string, any>> = useMemo(
    () =>
      apiData?.boundary_layers && typeof apiData.boundary_layers === "object"
        ? apiData.boundary_layers
        : {},
    [apiData]
  );

  const topRootCauseId =
    faultDiagnostics?.root_cause_candidates?.[0]?.root_cause_score &&
    faultDiagnostics.root_cause_candidates[0].root_cause_score > 0.1
      ? faultDiagnostics.root_cause_candidates[0].component_id
      : null;

  const anomalyNodeIds = useMemo(
    () => new Set(anomalies.map((a) => a.component)),
    [anomalies]
  );

  const ambiguityNodeIds = useMemo(
    () =>
      new Set(
        ambiguityRegions
          .filter((r) => r.severity === "medium" || r.severity === "high")
          .map((r) => r.component)
      ),
    [ambiguityRegions]
  );

  // Directed adjacency for upstream / downstream blast radius highlighting
  const { upstreamNodes, downstreamNodes } = useMemo(() => {
    if (!selectedNodeId) {
      return { upstreamNodes: new Set<string>(), downstreamNodes: new Set<string>() };
    }
    const outAdj = new Map<string, string[]>();
    const inAdj = new Map<string, string[]>();
    for (const l of rawLinks) {
      const s = typeof l.source === "object" ? (l.source as any).id : l.source;
      const t = typeof l.target === "object" ? (l.target as any).id : l.target;
      if (!s || !t || s === t) continue;
      if (!outAdj.has(s)) outAdj.set(s, []);
      if (!inAdj.has(t)) inAdj.set(t, []);
      outAdj.get(s)!.push(t);
      inAdj.get(t)!.push(s);
    }
    return {
      upstreamNodes: collectReachable(selectedNodeId, inAdj),
      downstreamNodes: collectReachable(selectedNodeId, outAdj),
    };
  }, [selectedNodeId, rawLinks]);

  const highlightedPathNodes = useMemo(() => {
    if (
      activePathIndex === null ||
      !faultDiagnostics?.propagation_paths?.[activePathIndex]
    ) {
      return new Set<string>();
    }
    return new Set(faultDiagnostics.propagation_paths[activePathIndex].nodes);
  }, [activePathIndex, faultDiagnostics]);

  // Convert real Patch Forge candidates into 3D graph mutations targeting affected components/edges
  const patchMutations: GraphMutation[] = useMemo(() => {
    if (!showPatch || patchCandidates.length === 0 || activeSceneNodes.length === 0) {
      return [];
    }
    const mutations: GraphMutation[] = [];
    const seenEdges = new Set<string>();
    for (const patch of patchCandidates.slice(0, 3)) {
      const hay = `${patch.title || ""} ${(patch.affected_files || []).join(" ")} ${patch.rationale || ""}`.toLowerCase();
      const matchedNodes = activeSceneNodes.filter(
        (n) =>
          hay.includes(n.id.toLowerCase()) ||
          hay.includes((n.label || "").toLowerCase())
      );
      const targets =
        matchedNodes.length > 0
          ? matchedNodes
          : topRootCauseId
            ? activeSceneNodes.filter((n) => n.id === topRootCauseId)
            : activeSceneNodes.slice(0, 1);

      for (const node of targets) {
        const incidentLinks = rawLinks.filter((l) => {
          const s = typeof l.source === "object" ? (l.source as any).id : l.source;
          const t = typeof l.target === "object" ? (l.target as any).id : l.target;
          return s === node.id || t === node.id;
        });
        if (incidentLinks.length > 0) {
          const link = incidentLinks[0];
          const s = typeof link.source === "object" ? (link.source as any).id : link.source;
          const t = typeof link.target === "object" ? (link.target as any).id : link.target;
          const key = `${s}->${t}`;
          if (!seenEdges.has(key)) {
            seenEdges.add(key);
            mutations.push({
              kind: "modifyEdge",
              source: s,
              target: t,
              before: { strength: link.strength },
              after: { strength: Math.max(0.1, link.strength - 0.35) },
            });
          }
        } else {
          mutations.push({ kind: "addNode", node });
        }
      }
    }
    return mutations;
  }, [showPatch, patchCandidates, activeSceneNodes, rawLinks, topRootCauseId]);

  const selectedNode = useMemo(
    () => activeSceneNodes.find((n) => n.id === selectedNodeId) || null,
    [activeSceneNodes, selectedNodeId]
  );

  const selectedNodeLayers = useMemo(() => {
    if (!selectedNode) return [];
    const raw = boundaryLayersMap[selectedNode.id];
    if (!raw || typeof raw !== "object") return [];
    return Object.entries(raw).map(([layerName, data]: [string, any]) => ({
      layer: layerName,
      numHeus: toFiniteNumber(data?.num_heus, 0),
      ambiguity: toFiniteNumber(data?.ambiguity_score, 0),
      weight: toFiniteNumber(data?.reconstruction_weight, 0),
    }));
  }, [selectedNode, boundaryLayersMap]);

  const handleRunBackendCounterfactual = useCallback(async () => {
    if (!incidentId || !selectedNode) return;
    setBackendCfLoading(true);
    setBackendCfError(null);
    // Also trigger local SCM ghost trajectory overlay immediately for 3D visual feedback
    intervene(selectedNode.id, 0.95);
    try {
      const res = await api.simulateHolographicCounterfactual({
        incident_id: incidentId,
        target_component: selectedNode.id,
        intervention_type: interventionType,
        scale_factor: scaleFactor,
        use_gpu: gpuEnabled,
        gpu_decay_type: gpuDecayType,
        gpu_normalization: gpuNormalization,
      });
      setBackendCfResult(res as CounterfactualData);
    } catch (err: any) {
      setBackendCfError(err?.message || "Backend counterfactual simulation failed");
    } finally {
      setBackendCfLoading(false);
    }
  }, [
    incidentId,
    selectedNode,
    interventionType,
    scaleFactor,
    gpuEnabled,
    gpuDecayType,
    gpuNormalization,
    intervene,
  ]);

  return (
    <div className="w-full space-y-5 text-[var(--color-fg-default)]">
      <PageHeader
        title={PAGE_TERMS.title}
        subtitle={
          incidentId
            ? PAGE_TERMS.subtitleWithIncident(incidentId)
            : PAGE_TERMS.subtitleNoIncident
        }
        badge={
          <Badge tone={hologramState.isComputing || loading ? "amber" : "primary"} dot>
            {loading
              ? "Inverting Telemetry..."
              : hologramState.isComputing
                ? STATUS_TERMS.computing.label
                : STATUS_TERMS.idle.label}
          </Badge>
        }
      />

      <ProvenanceBanner metadata={provenanceMetadata} />

      <Panel variant="inset" padding="md">
        <PanelHeader
          title="Forensic Reconstruction Controls"
          subtitle="Scene layout, causal overlays, evidence-sliced replay, and solver parameters"
          divider={true}
        />
        <PanelSection
          dividerBefore={false}
          className="flex flex-wrap items-center justify-between gap-4"
        >
          <div className="flex flex-wrap items-center gap-2.5">
            <Select
              aria-label="Scene view mode"
              value={viewMode}
              onValueChange={(val: string) =>
                setViewMode(val as (typeof SCENE_VIEWS)[number]["value"])
              }
              options={SCENE_VIEWS.map((v) => ({ value: v.value, label: v.label }))}
              className="w-48 text-xs"
            />

            <Button
              size="sm"
              variant={showEdgeLatency ? "primary" : "secondary"}
              onClick={() => setShowEdgeLatency(!showEdgeLatency)}
            >
              <Clock className="h-3.5 w-3.5 mr-1.5" />
              Edge Latency {showEdgeLatency ? "ON" : "OFF"}
            </Button>

            <Button
              size="sm"
              variant={showGhosts ? "primary" : "secondary"}
              onClick={() => setShowGhosts(!showGhosts)}
            >
              <FlaskConical className="h-3.5 w-3.5 mr-1.5" />
              Ghost Trajectories {showGhosts ? "ON" : "OFF"}
            </Button>

            <Button
              size="sm"
              variant={showPatch ? "primary" : "secondary"}
              onClick={() => setShowPatch(!showPatch)}
            >
              <Wrench className="h-3.5 w-3.5 mr-1.5" />
              Patch Forge Preview {showPatch ? "ON" : "OFF"}
            </Button>

            <Button
              size="sm"
              variant={showWavefield ? "primary" : "secondary"}
              onClick={() => setShowWavefield(!showWavefield)}
            >
              <Layers className="h-3.5 w-3.5 mr-1.5" />
              Wavefield Overlay {showWavefield ? "ON" : "OFF"}
            </Button>

            {showWavefield && (
              <Select
                aria-label="Wavefield display mode"
                value={fieldMode}
                onValueChange={(val: string) => setFieldMode(val as ViewModeValue)}
                options={VIEW_MODES.map((m) => ({ value: m.value, label: m.label }))}
                className="w-44 text-xs"
              />
            )}

            <div className="flex items-center gap-2 ml-2 border-l border-[var(--color-border-default)] pl-3">
              <Button
                size="sm"
                variant={gpuEnabled ? "primary" : "secondary"}
                onClick={() => setGpuEnabled(!gpuEnabled)}
                className="flex items-center gap-1"
              >
                <Cpu className="h-3.5 w-3.5" />
                GPU {gpuEnabled ? "AUTO" : "CPU"}
              </Button>
              {gpuEnabled && (
                <>
                  <Select
                    aria-label="Causal kernel decay model"
                    value={gpuDecayType}
                    onValueChange={(val: string) => setGpuDecayType(val as any)}
                    options={[
                      { value: "exponential", label: "Exp Decay" },
                      { value: "gamma", label: "Gamma" },
                      { value: "bi_exponential", label: "Bi-Exp" },
                      { value: "power_law", label: "Power Law" },
                      { value: "stretched_exponential", label: "Stretched Exp" },
                    ]}
                    className="w-32 text-[10px]"
                  />
                  <Select
                    aria-label="Kernel normalization"
                    value={gpuNormalization}
                    onValueChange={(val: string) => setGpuNormalization(val as any)}
                    options={[
                      { value: "l1", label: "L1 Norm" },
                      { value: "l2", label: "L2 Norm" },
                      { value: "max", label: "Max Norm" },
                    ]}
                    className="w-24 text-[10px]"
                  />
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-3">
            {showWavefield && (
              <div className="flex items-center gap-2 text-xs text-[var(--color-fg-muted)]">
                <span>{PAGE_TERMS.displayGain}:</span>
                <input
                  type="range"
                  min={0.2}
                  max={3.0}
                  step={0.1}
                  value={displayGain}
                  onChange={(e) => setDisplayGain(parseFloat(e.target.value))}
                  className="w-20 h-1 bg-[var(--color-border-default)] rounded appearance-none accent-[var(--color-fg-default)]"
                  aria-label={PAGE_TERMS.displayGain}
                />
                <span className="font-mono w-8">{displayGain.toFixed(1)}x</span>
              </div>
            )}

            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                restartLayout();
                if (showWavefield) reconstructHologram(80);
                fetchHolographicData();
                if (viewMode === "timeline") fetchTimelineSlices();
              }}
              disabled={loading}
            >
              <RefreshCw className={`h-3.5 w-3.5 mr-1 ${loading ? "animate-spin" : ""}`} />
              {PAGE_TERMS.recompute}
            </Button>
          </div>
        </PanelSection>
      </Panel>

      {error && (
        <Panel variant="inset" padding="sm" className="bg-zinc-900 border border-zinc-700">
          <div className="flex items-center gap-2 text-xs text-zinc-200">
            <Activity className="h-3.5 w-3.5" />
            Error: {error}
            <Button size="sm" variant="ghost" onClick={fetchHolographicData} className="ml-2">
              Retry
            </Button>
          </div>
        </Panel>
      )}

      {(loading || loadingTimeline) && (
        <Panel
          variant="inset"
          padding="sm"
          className="bg-[var(--color-canvas-subtle)] border border-[var(--color-border-default)]"
        >
          <div className="flex items-center gap-2 text-xs text-[var(--color-fg-default)]">
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            {loadingTimeline
              ? "Reconstructing evidence-sliced 3D timeline frames..."
              : "Running bulk-boundary holographic inversion..."}
          </div>
        </Panel>
      )}

      <PanelStack space="lg" className="grid lg:grid-cols-[1fr_390px] gap-5">
        {/* R3F 3D Forensic Topology Canvas */}
        <div className="relative min-h-[700px] rounded-[var(--radius-md)] overflow-hidden border border-[var(--color-border-default)] bg-[var(--color-canvas-inset)] flex items-center justify-center">
          {rawNodes.length === 0 ? (
            <div className="text-center p-8 max-w-md">
              <Box className="h-12 w-12 mx-auto text-[var(--color-fg-muted)] opacity-50 mb-3" />
              <h3 className="text-sm font-semibold text-[var(--color-fg-default)]">
                No Holographic Reconstruction Data
              </h3>
              <p className="text-xs text-[var(--color-fg-muted)] mt-1">
                {error ||
                  "No telemetry components available for this incident. Run inversion to generate 3D state."}
              </p>
              <Button
                size="sm"
                variant="outline"
                className="mt-4"
                onClick={() => fetchHolographicData()}
                disabled={loading}
              >
                <RefreshCw className={`h-3 w-3 mr-1.5 ${loading ? "animate-spin" : ""}`} />
                Retry Fetch
              </Button>
            </div>
          ) : (
            <>
              <WebGLGate>
                <Canvas
                  camera={{ position: [0, 45, 225], fov: 45, near: 0.1, far: 2000 }}
                  gl={{
                    antialias: true,
                    powerPreference: "high-performance",
                    alpha: true,
                  }}
                >
                  <ambientLight intensity={0.85} />
                  <directionalLight position={[100, 150, 100]} intensity={1.0} />
                  <pointLight position={[0, 0, 50]} intensity={0.5} color="#e6edf3" />
                  <gridHelper args={[400, 40, "#30363d", "#21262d"]} position={[0, -70, 0]} />

                  {showWavefield && (
                    <HologramVolume
                      phaseTexture={phaseTexture}
                      sliceTexture={sliceTexture}
                      displayMode={fieldMode}
                      exposure={displayGain}
                      planeSize={240}
                    />
                  )}

                  <CausalGraph3D
                    nodes={activeSceneNodes}
                    links={rawLinks}
                    selectedNodeId={selectedNodeId}
                    onNodeSelect={handleSelectNode}
                    highlightedPathNodes={highlightedPathNodes}
                    upstreamNodes={upstreamNodes}
                    downstreamNodes={downstreamNodes}
                    rootCauseNodeId={topRootCauseId}
                    anomalyNodeIds={anomalyNodeIds}
                    ambiguityNodeIds={ambiguityNodeIds}
                    showEdgeLatency={showEdgeLatency}
                  />

                  <GhostTrajectories
                    nodes={activeSceneNodes}
                    counterfactual={cfResult}
                    visible={showGhosts}
                  />

                  <PatchMutations
                    mutations={patchMutations}
                    nodes={activeSceneNodes}
                    visible={showPatch}
                  />

                  <OrbitControls
                    enablePan={true}
                    enableZoom={true}
                    enableRotate={true}
                    minDistance={30}
                    maxDistance={700}
                    dampingFactor={0.05}
                  />
                </Canvas>
              </WebGLGate>

              {/* Top-left forensic legend overlay */}
              <div className="absolute top-3 left-3 px-2.5 py-1.5 rounded bg-[var(--color-canvas)]/85 backdrop-blur border border-[var(--color-border-default)] text-[10px] font-mono flex flex-wrap items-center gap-3 pointer-events-none">
                <span className="flex items-center gap-1 text-red-400">
                  <span className="w-2 h-2 rounded-full bg-red-500 inline-block" />
                  #1 Root Suspect
                </span>
                <span className="flex items-center gap-1 text-amber-400">
                  <span className="w-2 h-2 rounded-full bg-amber-400 inline-block" />
                  Upstream / Anomaly
                </span>
                <span className="flex items-center gap-1 text-rose-300">
                  <span className="w-2 h-2 rounded-full bg-rose-400 inline-block" />
                  Blast Radius
                </span>
                <span className="flex items-center gap-1 text-purple-300">
                  <span className="w-2 h-2 rounded-full border border-purple-400 inline-block" />
                  Blind Spot
                </span>
              </div>

              {showWavefield && fieldMode === "intensity_slice" && (
                <div className="absolute top-12 left-3 p-3 rounded-[2px] bg-[var(--panel-recessed,#0e0e11)]/95 border border-[var(--divider,#27272a)] text-xs flex flex-col gap-2 w-64 shadow-md font-mono">
                  <div className="flex justify-between items-center text-slate-300">
                    <span className="font-semibold text-zinc-100">
                      {PAGE_TERMS.sliceOverlayTitle}
                    </span>
                    <span className="font-mono">
                      Depth {activeDepthIndex + 1} / {Math.max(1, depthSliceCount)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={Math.max(0, depthSliceCount - 1)}
                    value={activeDepthIndex}
                    onChange={(e) => setDepthSliceIndex(parseInt(e.target.value, 10))}
                    className="w-full h-1.5 bg-slate-700 rounded accent-zinc-200"
                    aria-label="Bulk depth slice"
                  />
                </div>
              )}

              {viewMode === "timeline" && (
                <div className="absolute bottom-4 left-4 right-4 max-w-xl mx-auto">
                  <TemporalController
                    frames={temporalFrames}
                    currentTime={currentTime}
                    onTimeChange={handleTimelineScrub}
                    speed={1.0}
                  />
                  {timelineDurationS > 0 && (
                    <div className="mt-1 text-center text-[10px] font-mono text-slate-400">
                      Total incident span: {timelineDurationS.toFixed(3)}s across {temporalFrames.length} evidence slices
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Right Forensic Diagnostics & Inspector Column */}
        <PanelStack space="lg">
          {/* 1. Graph-Theoretic Root-Cause Suspects & Fault Cascade Paths */}
          <Panel padding="none">
            <PanelHeader
              title="Root-Cause Ranking & Propagation Paths"
              subtitle="Graph-theoretic fault localization from reconstructed bulk state"
              divider={true}
            />
            <PanelSection dividerBefore={false} className="space-y-3 text-xs">
              <div className="grid grid-cols-4 gap-1.5 font-mono text-center">
                <div className="p-1.5 rounded bg-[var(--color-canvas-subtle)] border border-[var(--color-border-default)]">
                  <div className="text-[10px] text-[var(--color-fg-muted)]">Degraded</div>
                  <div className="text-sm font-bold text-amber-400">
                    {faultDiagnostics?.degraded_count ?? 0}
                  </div>
                </div>
                <div className="p-1.5 rounded bg-[var(--color-canvas-subtle)] border border-[var(--color-border-default)]">
                  <div className="text-[10px] text-[var(--color-fg-muted)]">Critical</div>
                  <div className="text-sm font-bold text-red-400">
                    {faultDiagnostics?.critical_count ?? 0}
                  </div>
                </div>
                <div className="p-1.5 rounded bg-[var(--color-canvas-subtle)] border border-[var(--color-border-default)]">
                  <div className="text-[10px] text-[var(--color-fg-muted)]">Anomalies</div>
                  <div className="text-sm font-bold text-orange-300">{anomalies.length}</div>
                </div>
                <div className="p-1.5 rounded bg-[var(--color-canvas-subtle)] border border-[var(--color-border-default)]">
                  <div className="text-[10px] text-[var(--color-fg-muted)]">Blind Spots</div>
                  <div className="text-sm font-bold text-purple-300">
                    {faultDiagnostics?.unobserved_blind_spots ?? ambiguityNodeIds.size}
                  </div>
                </div>
              </div>

              {faultDiagnostics?.root_cause_candidates?.length ? (
                <div className="space-y-1.5">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--color-fg-muted)]">
                    Top Root-Cause Suspects
                  </div>
                  {faultDiagnostics.root_cause_candidates.slice(0, 5).map((cand, idx) => {
                    const isSel = selectedNodeId === cand.component_id;
                    return (
                      <button
                        key={cand.component_id}
                        type="button"
                        onClick={() => handleSelectNode(cand.component_id)}
                        className={`w-full text-left p-2 rounded border transition-colors cursor-pointer ${
                          isSel
                            ? "bg-[var(--color-accent-muted)] border-[var(--color-accent-fg)]"
                            : "bg-[var(--color-canvas-subtle)]/70 border-[var(--color-border-default)] hover:border-[var(--color-border-strong)]"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-semibold text-[var(--color-fg-default)] truncate">
                            #{idx + 1} {cand.name}
                          </span>
                          <span
                            className={`font-mono font-bold text-[11px] shrink-0 ${
                              cand.root_cause_score >= 0.55
                                ? "text-red-400"
                                : cand.root_cause_score >= 0.3
                                  ? "text-amber-400"
                                  : "text-emerald-400"
                            }`}
                          >
                            Score {(cand.root_cause_score * 100).toFixed(0)}%
                          </span>
                        </div>
                        <div className="text-[10px] font-mono text-[var(--color-fg-muted)] mt-0.5 truncate">
                          {cand.rationale}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="text-[11px] text-[var(--color-fg-muted)]">
                  No ranked root-cause suspects yet for this incident.
                </p>
              )}

              {faultDiagnostics?.propagation_paths?.length ? (
                <div className="space-y-1.5 pt-2 border-t border-[var(--color-border-default)]">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-mono uppercase tracking-wider text-[var(--color-fg-muted)]">
                      Fault Propagation Chains (click to highlight)
                    </span>
                    {activePathIndex !== null && (
                      <button
                        type="button"
                        onClick={() => setActivePathIndex(null)}
                        className="text-[10px] font-mono text-sky-400 hover:underline cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  {faultDiagnostics.propagation_paths.map((path: PropagationPath, idx: number) => {
                    const isActive = activePathIndex === idx;
                    return (
                      <button
                        key={`${path.root}-${path.terminal}-${idx}`}
                        type="button"
                        onClick={() => setActivePathIndex(isActive ? null : idx)}
                        className={`w-full text-left p-2 rounded border font-mono text-[11px] transition-colors cursor-pointer ${
                          isActive
                            ? "bg-orange-500/15 border-orange-400 text-orange-200"
                            : "bg-[var(--color-canvas-inset)] border-[var(--color-border-muted)] hover:border-[var(--color-border-strong)]"
                        }`}
                      >
                        <div className="truncate font-semibold">{path.nodes.join(" → ")}</div>
                        <div className="flex justify-between text-[10px] text-[var(--color-fg-muted)] mt-0.5">
                          <span>{path.hop_count} hop(s) · {path.total_latency_ms.toFixed(1)} ms</span>
                          <span>min health {(path.min_health * 100).toFixed(0)}%</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </PanelSection>
          </Panel>

          {/* 2. Component Inspector, Boundary Coverage & Backend Pearl Counterfactual */}
          <Panel padding="none">
            <PanelHeader
              title={selectedNode ? `Component: ${selectedNode.label}` : "Component Inspector"}
              subtitle={
                selectedNode
                  ? "Metrics, blast radius, boundary telemetry, and counterfactual interventions"
                  : "Select a node in the 3D scene or suspect list"
              }
              divider={true}
            />
            <PanelSection dividerBefore={false}>
              {selectedNode ? (
                <div className="space-y-3 text-xs">
                  <div className="flex items-center gap-2">
                    <div
                      className="w-3.5 h-3.5 rounded-full"
                      style={{ backgroundColor: selectedNode.color }}
                    />
                    <span className="font-semibold text-sm">{selectedNode.label}</span>
                    {selectedNode.config_changed && (
                      <Badge tone="amber" size="sm">
                        CONFIG Δ
                      </Badge>
                    )}
                    <Badge tone="muted" className="text-[10px] ml-auto uppercase">
                      {selectedNode.type}
                    </Badge>
                  </div>

                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <span className="text-slate-400">Health State</span>
                      <span
                        className={`font-mono font-bold ${
                          selectedNode.health > 0.7
                            ? "text-emerald-400"
                            : selectedNode.health > 0.4
                              ? "text-amber-400"
                              : "text-red-400"
                        }`}
                      >
                        {(selectedNode.health * 100).toFixed(0)}%
                      </span>
                    </div>
                    <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${selectedNode.health * 100}%`,
                          backgroundColor:
                            selectedNode.health > 0.7
                              ? "#10b981"
                              : selectedNode.health > 0.4
                                ? "#f59e0b"
                                : "#ef4444",
                        }}
                      />
                    </div>
                  </div>

                  {/* Upstream / Downstream neighborhood chips */}
                  {(upstreamNodes.size > 0 || downstreamNodes.size > 0) && (
                    <div className="space-y-1.5 text-[11px] font-mono pt-1">
                      {upstreamNodes.size > 0 && (
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="text-amber-400">Upstream:</span>
                          {Array.from(upstreamNodes).map((u) => (
                            <button
                              key={u}
                              type="button"
                              onClick={() => handleSelectNode(u)}
                              className="px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-amber-200 hover:bg-amber-500/20 cursor-pointer"
                            >
                              {u}
                            </button>
                          ))}
                        </div>
                      )}
                      {downstreamNodes.size > 0 && (
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="text-rose-400">Blast Radius:</span>
                          {Array.from(downstreamNodes).map((d) => (
                            <button
                              key={d}
                              type="button"
                              onClick={() => handleSelectNode(d)}
                              className="px-1.5 py-0.5 rounded bg-rose-500/10 border border-rose-500/30 text-rose-200 hover:bg-rose-500/20 cursor-pointer"
                            >
                              {d}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {selectedNode.metrics && (
                    <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[var(--color-border-default)]">
                      <Panel variant="inset" padding="sm">
                        <div className="text-[var(--color-fg-muted)] text-[10px] flex items-center gap-1">
                          <Cpu className="h-3 w-3" />
                          CPU Usage
                        </div>
                        <div className="font-mono text-[var(--color-fg-default)]">
                          {(selectedNode.metrics.cpu_usage * 100).toFixed(0)}%
                        </div>
                      </Panel>
                      <Panel variant="inset" padding="sm">
                        <div className="text-[var(--color-fg-muted)] text-[10px] flex items-center gap-1">
                          <HardDrive className="h-3 w-3" />
                          Memory
                        </div>
                        <div className="font-mono text-[var(--color-fg-default)]">
                          {(selectedNode.metrics.memory_usage * 100).toFixed(0)}%
                        </div>
                      </Panel>
                      <Panel variant="inset" padding="sm">
                        <div className="text-[var(--color-fg-muted)] text-[10px] flex items-center gap-1">
                          <Wifi className="h-3 w-3" />
                          Network
                        </div>
                        <div className="font-mono text-zinc-100">
                          {(selectedNode.metrics.network_usage * 100).toFixed(0)}%
                        </div>
                      </Panel>
                      <Panel variant="inset" padding="sm">
                        <div className="text-[var(--color-fg-muted)] text-[10px] flex items-center gap-1">
                          <Activity className="h-3 w-3" />
                          P99 Latency
                        </div>
                        <div className="font-mono text-zinc-200">
                          {Number(selectedNode.metrics.latency_p99_ms).toFixed(1)} ms
                        </div>
                      </Panel>
                      <Panel variant="inset" padding="sm">
                        <div className="text-[var(--color-fg-muted)] text-[10px]">Error Rate</div>
                        <div className="font-mono text-zinc-200">
                          {(selectedNode.metrics.error_rate * 100).toFixed(1)}%
                        </div>
                      </Panel>
                      <Panel variant="inset" padding="sm">
                        <div className="text-[var(--color-fg-muted)] text-[10px]">Confidence</div>
                        <div className="font-mono text-zinc-100">
                          {((selectedNode.confidence ?? 0) * 100).toFixed(0)}%
                        </div>
                      </Panel>
                    </div>
                  )}

                  {/* Per-component boundary telemetry coverage */}
                  {selectedNodeLayers.length > 0 && (
                    <div className="pt-2 border-t border-[var(--color-border-default)] space-y-1">
                      <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--color-fg-muted)]">
                        Observed Boundary Layers ({selectedNodeLayers.length})
                      </div>
                      <div className="space-y-1 font-mono text-[10px]">
                        {selectedNodeLayers.map((bl) => (
                          <div
                            key={bl.layer}
                            className="flex items-center justify-between px-2 py-1 rounded bg-[var(--color-canvas-inset)] border border-[var(--color-border-muted)]"
                          >
                            <span className="truncate">{bl.layer}</span>
                            <span className="text-[var(--color-fg-muted)] shrink-0">
                              {bl.numHeus} HEU · amb {(bl.ambiguity * 100).toFixed(0)}%
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <PanelDivider label="Backend Counterfactual Intervention" />

                  <div className="space-y-2">
                    <div className="text-[11px] font-semibold text-[var(--color-fg-default)] flex items-center gap-1">
                      <FlaskConical className="h-3.5 w-3.5" />
                      Holographic do(X) Intervention
                    </div>
                    <div className="grid grid-cols-[1fr_84px] gap-2">
                      <Select
                        aria-label="Intervention type"
                        value={interventionType}
                        onValueChange={setInterventionType}
                        options={INTERVENTION_OPTIONS}
                        className="text-xs"
                      />
                      <Select
                        aria-label="Intervention scale factor"
                        value={String(scaleFactor)}
                        onValueChange={(v) => setScaleFactor(Number(v))}
                        options={[
                          { value: "0.5", label: "0.5×" },
                          { value: "1.5", label: "1.5×" },
                          { value: "2", label: "2.0×" },
                          { value: "3", label: "3.0×" },
                        ]}
                        className="text-xs font-mono"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="primary"
                        className="flex-1 text-xs"
                        onClick={() => void handleRunBackendCounterfactual()}
                        disabled={backendCfLoading || isCfComputing}
                      >
                        {backendCfLoading ? "Simulating..." : "Run Counterfactual"}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        className="text-xs"
                        onClick={() => {
                          resetCf();
                          setBackendCfResult(null);
                          setBackendCfError(null);
                        }}
                      >
                        Reset
                      </Button>
                    </div>
                    {backendCfError && (
                      <p className="text-[11px] text-red-400 font-mono">{backendCfError}</p>
                    )}
                  </div>

                  <PanelDivider label="Continue Investigation" />

                  <div className="space-y-1.5">
                    {COMPONENT_ACTIONS.map((action) => (
                      <PanelCard
                        key={action.href}
                        title={action.label}
                        subtitle={action.description}
                        trailing={<ArrowRight className="h-3 w-3 shrink-0 opacity-60" />}
                        hoverable
                        onClick={() =>
                          router.push(
                            componentDeepLink(action.href, selectedNode.id, incidentId)
                          )
                        }
                      />
                    ))}
                  </div>
                </div>
              ) : (
                <div className="text-center py-6 text-[var(--color-fg-muted)] text-xs">
                  <Box className="h-8 w-8 mx-auto mb-2 opacity-50" />
                  Click any node in the 3D scene or suspect list to inspect metrics, boundary coverage, and counterfactuals.
                </div>
              )}
            </PanelSection>
          </Panel>

          {/* 3. Real Backend Counterfactual & Local SCM Diff Output */}
          {(backendCfResult || cfResult) && (
            <Panel padding="none">
              <PanelHeader
                title="Counterfactual Simulation Output"
                subtitle={
                  backendCfResult
                    ? `${backendCfResult.intervention_type}: ${backendCfResult.intervention}`
                    : cfResult
                      ? `Local SCM: do(${cfResult.interventionNode} = ${(cfResult.interventionValue * 100).toFixed(0)}%)`
                      : ""
                }
                divider={true}
              />
              <PanelSection dividerBefore={false} className="space-y-2.5 text-xs">
                {backendCfResult && (
                  <>
                    <div className="grid grid-cols-3 gap-1.5 font-mono text-center">
                      <div className="p-1.5 rounded bg-[var(--color-canvas-subtle)] border border-[var(--color-border-default)]">
                        <div className="text-[10px] text-[var(--color-fg-muted)]">Fidelity Δ</div>
                        <div className="font-bold text-emerald-400">
                          {backendCfResult.fidelity_improvement >= 0 ? "+" : ""}
                          {(backendCfResult.fidelity_improvement * 100).toFixed(1)}%
                        </div>
                      </div>
                      <div className="p-1.5 rounded bg-[var(--color-canvas-subtle)] border border-[var(--color-border-default)]">
                        <div className="text-[10px] text-[var(--color-fg-muted)]">Risk</div>
                        <div className="font-bold text-amber-300">
                          {(backendCfResult.risk_score * 100).toFixed(0)}%
                        </div>
                      </div>
                      <div className="p-1.5 rounded bg-[var(--color-canvas-subtle)] border border-[var(--color-border-default)]">
                        <div className="text-[10px] text-[var(--color-fg-muted)]">Cost</div>
                        <div className="font-bold text-zinc-200">
                          {Number(backendCfResult.cost_estimate ?? 0).toFixed(2)}
                        </div>
                      </div>
                    </div>

                    {asArray(backendCfResult.changes).length > 0 && (
                      <div className="space-y-1 max-h-44 overflow-y-auto pr-1 font-mono text-[11px]">
                        {backendCfResult.changes.slice(0, 12).map((ch, idx) => (
                          <div
                            key={`${ch.component}-${ch.dimension}-${idx}`}
                            className="p-1.5 rounded bg-slate-800/40 border border-slate-700/50 flex items-center justify-between gap-2"
                          >
                            <span className="truncate text-slate-300">
                              {ch.component} · {ch.dimension}
                            </span>
                            <span
                              className={`shrink-0 font-bold ${
                                ch.improvement ? "text-emerald-400" : "text-amber-300"
                              }`}
                            >
                              {ch.original.toFixed(2)} → {ch.intervened.toFixed(2)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}

                {cfResult && (
                  <div className="space-y-1 max-h-36 overflow-y-auto pr-1 font-mono text-[11px] pt-1 border-t border-[var(--color-border-default)]">
                    <div className="text-[10px] uppercase text-[var(--color-fg-muted)]">
                      3D Ghost Trajectory Deltas
                    </div>
                    {cfResult.diff
                      .filter((d) => Math.abs(d.valueDelta) > 0.01)
                      .map((d) => (
                        <div
                          key={d.nodeId}
                          className="p-1.5 rounded bg-slate-800/40 border border-slate-700/50 flex items-center justify-between"
                        >
                          <span className="text-slate-300">{d.nodeId}</span>
                          <span className="font-bold text-sky-300">
                            {d.valueDelta > 0 ? "+" : ""}
                            {(d.valueDelta * 100).toFixed(0)}% (Attr: {(d.attribution * 100).toFixed(0)}%)
                          </span>
                        </div>
                      ))}
                  </div>
                )}
              </PanelSection>
            </Panel>
          )}

          {/* 4. Patch Forge Preview Card (when toggled ON) */}
          {showPatch && (
            <Panel padding="none">
              <PanelHeader
                title="Patch Forge Preview"
                subtitle="Live incident patches mapped onto 3D graph mutations"
                divider={true}
              />
              <PanelSection dividerBefore={false} className="space-y-2 text-xs">
                {patchesLoading ? (
                  <div className="flex items-center gap-2 text-[var(--color-fg-muted)]">
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    Loading patch candidates...
                  </div>
                ) : patchCandidates.length === 0 ? (
                  <p className="text-[11px] text-[var(--color-fg-muted)]">
                    No patch candidates generated for this incident yet. Open Patch Forge to synthesize and verify fixes.
                  </p>
                ) : (
                  <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                    {patchCandidates.map((p) => (
                      <div
                        key={p.id || p.candidate_id}
                        className="p-2 rounded bg-[var(--color-canvas-subtle)] border border-[var(--color-border-default)] space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold truncate">{p.title}</span>
                          <Badge tone={p.verified ? "success" : "amber"} size="sm">
                            {p.verified ? "VERIFIED" : `Score ${(p.score * 100).toFixed(0)}%`}
                          </Badge>
                        </div>
                        {p.rationale && (
                          <p className="text-[10px] text-[var(--color-fg-muted)] line-clamp-2">
                            {p.rationale}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </PanelSection>
            </Panel>
          )}

          {/* 5. Anomalies, Blind Spots & Honest Backend Fidelity */}
          <Panel padding="none">
            <PanelHeader
              title="Telemetry Diagnostics & Solver Health"
              subtitle="Backend anomalies, unobserved blind spots, and inversion fidelity"
              divider={true}
            />
            <PanelSection dividerBefore={false} className="space-y-3 text-xs">
              <div className="flex gap-1 p-1 rounded bg-[var(--color-canvas-inset)] border border-[var(--color-border-default)] font-mono text-[11px]">
                <button
                  type="button"
                  onClick={() => setDiagnosticsTab("anomalies")}
                  className={`flex-1 py-1 rounded cursor-pointer transition-colors ${
                    diagnosticsTab === "anomalies"
                      ? "bg-[var(--color-canvas-subtle)] text-[var(--color-fg-default)] font-bold"
                      : "text-[var(--color-fg-muted)]"
                  }`}
                >
                  Anomalies ({anomalies.length})
                </button>
                <button
                  type="button"
                  onClick={() => setDiagnosticsTab("blindspots")}
                  className={`flex-1 py-1 rounded cursor-pointer transition-colors ${
                    diagnosticsTab === "blindspots"
                      ? "bg-[var(--color-canvas-subtle)] text-[var(--color-fg-default)] font-bold"
                      : "text-[var(--color-fg-muted)]"
                  }`}
                >
                  Blind Spots ({ambiguityRegions.length})
                </button>
                <button
                  type="button"
                  onClick={() => setDiagnosticsTab("fidelity")}
                  className={`flex-1 py-1 rounded cursor-pointer transition-colors ${
                    diagnosticsTab === "fidelity"
                      ? "bg-[var(--color-canvas-subtle)] text-[var(--color-fg-default)] font-bold"
                      : "text-[var(--color-fg-muted)]"
                  }`}
                >
                  Fidelity
                </button>
              </div>

              {diagnosticsTab === "anomalies" && (
                <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                  {anomalies.length === 0 ? (
                    <div className="flex items-center gap-2 text-[var(--color-fg-muted)] py-2">
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                      No active anomalies flagged by backend detector.
                    </div>
                  ) : (
                    anomalies.map((a, idx) => (
                      <button
                        key={`${a.component}-${a.type}-${idx}`}
                        type="button"
                        onClick={() => handleSelectNode(a.component)}
                        className="w-full text-left p-2 rounded bg-[var(--color-canvas-subtle)] border border-[var(--color-border-default)] hover:border-[var(--color-border-strong)] space-y-1 cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2 font-mono">
                          <span className="font-semibold flex items-center gap-1.5 truncate">
                            <AlertTriangle className="h-3 w-3 text-amber-400 shrink-0" />
                            {a.component}
                          </span>
                          <Badge
                            tone={
                              a.severity === "CRITICAL" || a.severity === "HIGH"
                                ? "danger"
                                : "amber"
                            }
                            size="sm"
                          >
                            {a.severity}
                          </Badge>
                        </div>
                        <p className="text-[11px] text-[var(--color-fg-muted)] line-clamp-2">
                          {a.description}
                        </p>
                        <div className="text-[10px] font-mono text-slate-400 flex justify-between">
                          <span>{a.type}</span>
                          <span>
                            obs {toFiniteNumber(a.observed_value, 0).toFixed(2)} vs exp{" "}
                            {toFiniteNumber(a.expected_value, 0).toFixed(2)}
                          </span>
                        </div>
                      </button>
                    ))
                  )}
                </div>
              )}

              {diagnosticsTab === "blindspots" && (
                <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                  {ambiguityRegions.length === 0 ? (
                    <div className="flex items-center gap-2 text-[var(--color-fg-muted)] py-2">
                      <Shield className="h-4 w-4 text-emerald-400" />
                      All reconstructed components have low telemetry ambiguity.
                    </div>
                  ) : (
                    ambiguityRegions.map((reg, idx) => (
                      <button
                        key={`${reg.component}-${reg.dimension}-${idx}`}
                        type="button"
                        onClick={() => handleSelectNode(reg.component)}
                        className="w-full text-left p-2 rounded bg-purple-500/5 border border-purple-500/30 hover:border-purple-400 space-y-1 cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2 font-mono">
                          <span className="font-semibold flex items-center gap-1.5 truncate text-purple-200">
                            <Eye className="h-3 w-3 text-purple-400 shrink-0" />
                            {reg.component} · {reg.dimension}
                          </span>
                          <span className="text-[10px] text-purple-300 font-bold">
                            {(toFiniteNumber(reg.ambiguity_score, 0) * 100).toFixed(0)}% amb
                          </span>
                        </div>
                        <p className="text-[11px] text-[var(--color-fg-muted)] line-clamp-2">
                          {reg.description}
                        </p>
                        {asArray(reg.missing_layers).length > 0 && (
                          <div className="text-[10px] font-mono text-purple-300/80 truncate">
                            Missing: {reg.missing_layers.join(", ")}
                          </div>
                        )}
                      </button>
                    ))
                  )}
                </div>
              )}

              {diagnosticsTab === "fidelity" && (
                <div className="space-y-3">
                  {/* Backend inversion metrics */}
                  <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
                    <div className="p-2 rounded bg-[var(--color-canvas-subtle)] border border-[var(--color-border-default)]">
                      <div className="text-[10px] text-[var(--color-fg-muted)]">Backend Fidelity</div>
                      <div className="font-bold text-emerald-400">
                        {(toFiniteNumber(provenanceMetadata?.overall_fidelity, 0) * 100).toFixed(1)}%
                      </div>
                    </div>
                    <div className="p-2 rounded bg-[var(--color-canvas-subtle)] border border-[var(--color-border-default)]">
                      <div className="text-[10px] text-[var(--color-fg-muted)]">Boundary Residual</div>
                      <div className="font-bold text-zinc-200">
                        {toFiniteNumber(provenanceMetadata?.boundary_residual, 0).toFixed(4)}
                      </div>
                    </div>
                  </div>

                  {/* Honest Compute Backend */}
                  <div className="flex justify-between p-2 rounded bg-slate-800/50 border border-slate-700/50">
                    <span className="text-slate-400 flex items-center gap-2">
                      <Cpu className="h-3.5 w-3.5" />
                      Compute Backend
                    </span>
                    <span className="font-mono font-bold text-zinc-100">
                      {computeBackendLabel}
                    </span>
                  </div>

                  {/* Multi-scale hierarchy from backend */}
                  {asArray(apiData?.scale_hierarchy).length > 0 && (
                    <div className="space-y-1 font-mono text-[10px]">
                      <div className="uppercase text-[var(--color-fg-muted)]">
                        Multi-Scale Inversion Hierarchy
                      </div>
                      {asArray(apiData.scale_hierarchy).map((sc: any, idx: number) => (
                        <div
                          key={`${sc.scale}-${idx}`}
                          className="flex justify-between px-2 py-1 rounded bg-[var(--color-canvas-inset)] border border-[var(--color-border-muted)]"
                        >
                          <span>{sc.scale}</span>
                          <span>
                            Fidelity {(toFiniteNumber(sc.fidelity, 0) * 100).toFixed(1)}% ·{" "}
                            {toFiniteNumber(sc.num_components, 0)} nodes
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Local Wavefield Solver Metrics (secondary) */}
                  <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-800 text-[11px]">
                    <div title={INSTRUMENTATION_TERMS.observationWindow.implementationNote}>
                      <span className="text-slate-500">
                        {INSTRUMENTATION_TERMS.observationWindow.label}:
                      </span>
                      <div className="font-mono text-slate-300">
                        {formatObservationWindow(provenanceMetadata?.time_window_ns)}
                      </div>
                    </div>
                    <div title={INSTRUMENTATION_TERMS.layout.implementationNote}>
                      <span className="text-slate-500">
                        {INSTRUMENTATION_TERMS.layout.label}:
                      </span>
                      <div className="font-mono text-zinc-100">
                        {isConverged ? "Converged" : "Relaxing..."}
                      </div>
                    </div>
                    <div title={QUALITY_TERMS.residual.implementationNote}>
                      <span className="text-slate-500">Wavefield Residual:</span>
                      <div className="font-mono text-slate-300">
                        {toFiniteNumber(hologramState.quality?.mse, 0) > 0
                          ? toFiniteNumber(hologramState.quality?.mse, 0).toExponential(2)
                          : "Idle"}
                      </div>
                    </div>
                    <div title={QUALITY_TERMS.fidelity.implementationNote}>
                      <span className="text-slate-500">Wavefield SSIM:</span>
                      <div className="font-mono text-slate-300">
                        {(toFiniteNumber(hologramState.quality?.ssim, 0) * 100).toFixed(1)}%
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </PanelSection>
          </Panel>
        </PanelStack>
      </PanelStack>

      <Divider className="my-[var(--divider-margin)]" />

      <PanelStack space="lg" className="space-y-5">
        <PanelHeader
          title="Connected Investigation Pipeline"
          subtitle="Navigate to related investigation tools with current context"
          divider={true}
        />
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {[
            {
              icon: Clock,
              title: "Reality Rewind",
              desc: "Chronological incident playback & temporal scrubbing",
              href: "/reality-rewind",
            },
            {
              icon: GitBranch,
              title: "Causal Constellation",
              desc: "DAG dependency analysis & longest causal chain tracing",
              href: "/causal-constellation",
            },
            {
              icon: FlaskConical,
              title: "Ghost Lab",
              desc: "Pearl counterfactual abduction, action & prediction",
              href: "/ghost-lab",
            },
            {
              icon: Wrench,
              title: "Patch Forge",
              desc: "Synthesize graph mutations & test remediation",
              href: "/patch-forge",
            },
            {
              icon: RotateCcw,
              title: "Victory Replay",
              desc: "Factual vs counterfactual before-and-after audit",
              href: "/victory-replay",
            },
            {
              icon: Database,
              title: "Evidence Vault",
              desc: "Cryptographic telemetry provenance & artifact inventory",
              href: "/evidence-vault",
            },
          ].map((card, index) => (
            <PanelCard
              key={index}
              title={card.title}
              subtitle={card.desc}
              leading={
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--color-canvas-subtle)] text-[var(--color-fg-default)] border border-[var(--color-border-default)]">
                  <card.icon className="h-5 w-5" />
                </div>
              }
              trailing={
                <ArrowRight className="h-4 w-4 text-[var(--color-fg-muted)] group-hover:text-[var(--color-fg-default)] transition-colors" />
              }
              hoverable
              onClick={() =>
                router.push(
                  componentDeepLink(card.href, selectedNode?.id ?? null, incidentId)
                )
              }
            />
          ))}
        </div>
      </PanelStack>
    </div>
  );
}
