"use client";

import { useState, useEffect, useMemo, useRef, useCallback, Suspense } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import {
  Button,
  Badge,
  PageHeader,
} from "@/components/ui";
import {
  ZoomIn,
  ZoomOut,
  Maximize,
  RotateCcw,
  Sliders,
  GitBranch,
  AlertTriangle,
  ArrowRight,
  ArrowLeft,
  Play,
  Clock,
  Shield,
  CheckCircle2,
  Loader2,
  RefreshCw,
} from "lucide-react";
import {
  api,
  Hypothesis,
  TemporalVisualizationResponse,
  TemporalVisualizationCausalChain,
  TemporalVisualizationLane,
} from "@/lib/api";
import { notify } from "@/components/Notification";
import { useActiveIncident } from "@/lib/useIncident";
import { useShell } from "@/lib/useShell";
import { useWorkbenchStore } from "@/lib/stores/useWorkbenchStore";
import { useProjectStore } from "@/lib/stores/useProjectStore";
import { AuthGate } from "@/components/AuthGate";
import { readDeepLink, componentDeepLink } from "@/holographic";
import {
  InstrumentPanel,
  TraceValue,
  HypothesisPlate,
} from "@/design-system";

export default function CausalConstellation() {
  return (
    <AuthGate redirect="/causal-constellation" loadingLabel="Loading causal constellation...">
      <Suspense
        fallback={
          <div className="min-h-screen flex items-center justify-center bg-[var(--color-canvas)] p-4">
            <Loader2 className="h-8 w-8 animate-spin text-[var(--color-accent-fg)]" />
          </div>
        }
      >
        <CausalConstellationContent />
      </Suspense>
    </AuthGate>
  );
}

interface LaneNode {
  id: string;
  label: string;
  subtitle: string;
  tier: number;
  x: number;
  y: number;
  color: string;
  eventCount: number;
  domains: string[];
  sources: string[];
  isSafetyOutcome: boolean;
  start_s: number;
  end_s: number;
  firstMessage?: string;
  lastMessage?: string;
}

interface LaneEdge {
  id: string;
  source: string;
  target: string;
  edgeCount: number;
  provenance: string;
  provenanceBreakdown?: Record<string, number>;
  dashed: boolean;
}

const LANE_DISPLAY_NAMES: Record<string, string> = {
  deployment_events: "Deployment",
  system: "Host System",
  cloud_requests: "Cloud Inference",
  gpu_queue: "GPU Queue",
  network: "Network",
  detection_publication: "Detection Publication",
  tf_events: "Transform State",
  controller_latency: "Control Loop",
  safety_state: "Safety Monitor",
};

function laneLabel(lane: string): string {
  return (
    LANE_DISPLAY_NAMES[lane] ??
    lane.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
  );
}

const PROVENANCE_LABELS: Record<string, string> = {
  deployment_chain: "Deployment Horizon",
  temporal_proximity: "Temporal Order",
  cross_domain_handoff: "Cross-Domain Handoff",
  ros_topic_order: "ROS Topic Order",
  otel_trace_order: "Trace Order",
  log_node_order: "Log Node Order",
};

function formatProvenance(prov: string): string {
  return PROVENANCE_LABELS[prov] ?? prov.replace(/_/g, " ");
}

function CausalConstellationContent() {
  const searchParams = useSearchParams();
  const deepLink = readDeepLink(searchParams);
  const router = useRouter();
  const { incidentId, incident, setIncidentId, judgeMode, engineerMode } = useActiveIncident();
  const { setIncidentContext, state: shellState } = useShell();

  const setActiveTimestampMs = useWorkbenchStore((s) => s.setActiveTimestampMs);
  const setSelectedEntity = useWorkbenchStore((s) => s.setSelectedEntity);
  const updateProjectField = useProjectStore((s) => s.updateField);
  const activeProject = useProjectStore((s) => s.activeProject);

  useEffect(() => {
    if (deepLink.incidentId && deepLink.incidentId !== incidentId && typeof setIncidentId === "function") {
      setIncidentId(deepLink.incidentId);
    }
  }, [deepLink.incidentId, incidentId, setIncidentId]);

  const [loading, setLoading] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hypotheses, setHypotheses] = useState<Hypothesis[]>([]);
  const [testResults, setTestResults] = useState<Record<string, any>>({});
  const [selectedNode, setSelectedNode] = useState<string>("");
  const [selectedLaneId, setSelectedLaneId] = useState<string>("");
  const [selectedChainIndex, setSelectedChainIndex] = useState<number | null>(null);
  const [zoom, setZoom] = useState(100);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef({ x: 0, y: 0 });
  const [confidenceThreshold, setConfidenceThreshold] = useState(50);
  const [layoutMode, setLayoutMode] = useState<"hierarchical" | "constellation">(
    "hierarchical"
  );
  const [evidenceFilter, setEvidenceFilter] = useState<
    "ALL" | "SUPPORTED" | "CONTRADICTED" | "UNKNOWN"
  >("ALL");
  const [graph, setGraph] = useState<TemporalVisualizationResponse | null>(null);

  const loadData = useCallback(async (id: string) => {
    setLoading(true);
    setError(null);
    try {
      const [hypRes, visRes] = await Promise.all([
        api.getHypotheses(id),
        typeof api.getTemporalVisualization === "function"
          ? api.getTemporalVisualization(id).catch(() => null)
          : Promise.resolve(null),
      ]);

      const hyps = hypRes?.hypotheses ?? [];
      setHypotheses(hyps);
      if (hyps.length > 0) {
        setSelectedNode((prev) => prev || hyps[0].hypothesis_id || hyps[0].id);
      }
      setGraph(visRes);
    } catch (e: any) {
      setError(e.message || "Failed to load causal data");
    } finally {
      setLoading(false);
    }
  }, []);

  const [starting, setStarting] = useState(false);

  const runInvestigation = async () => {
    if (!incidentId || starting) return;
    setStarting(true);
    setError(null);
    try {
      await api.reconstruct(incidentId).catch((e: any) => {
        if (!/409|already running/i.test(String(e?.message || e))) {
          throw e;
        }
      });
      notify("Investigation started — computing causal topology...", "info");
      const deadline = Date.now() + 180_000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 3000));
        const [hypRes, visRes] = await Promise.all([
          api.getHypotheses(incidentId).catch(() => null),
          typeof api.getTemporalVisualization === "function"
            ? api.getTemporalVisualization(incidentId).catch(() => null)
            : Promise.resolve(null),
        ]);
        if (hypRes) {
          setHypotheses(hypRes.hypotheses ?? []);
          if (hypRes.hypotheses?.length) {
            setSelectedNode(
              (prev) => prev || hypRes.hypotheses[0].hypothesis_id || hypRes.hypotheses[0].id
            );
          }
        }
        if (visRes) setGraph(visRes);
        const events = visRes?.summary?.total_events ?? 0;
        if ((hypRes?.hypotheses?.length ?? 0) > 0 && events > 0) break;
      }
      await loadData(incidentId);
    } catch (e: any) {
      setError(e?.message || "Failed to start investigation");
      notify(e?.message || "Failed to start investigation", "error");
    } finally {
      setStarting(false);
    }
  };

  useEffect(() => {
    if (incidentId) {
      loadData(incidentId);
    }
  }, [incidentId, loadData]);

  // Publish active shell context
  useEffect(() => {
    if (incidentId) {
      setIncidentContext({
        id: incidentId,
        title: incident?.title || "Causal Constellation",
        state: hypotheses.length > 0 || (graph?.lanes?.length ?? 0) > 0 ? "ACTIVE" : "IDLE",
        pipelineStage: "CAUSAL_CONSTELLATION",
        evidenceCoverage: (graph?.summary?.total_events ?? 0) > 0 ? 100 : 0,
        modelProvider: shellState?.incidentContext?.modelProvider || "Nebius Token Factory",
        backendStatus: "online",
        processingMode: judgeMode ? "judge" : engineerMode ? "engineer" : "autonomous",
        isDemonstration: false,
      });
    } else {
      setIncidentContext(null);
    }
  }, [
    incidentId,
    incident?.title,
    hypotheses.length,
    graph?.lanes?.length,
    graph?.summary?.total_events,
    judgeMode,
    engineerMode,
    setIncidentContext,
  ]);

  // Sort causal chains with safety outcomes first and longest cascades next
  const sortedChains: TemporalVisualizationCausalChain[] = useMemo(() => {
    const raw = graph?.causal_chains ?? [];
    return [...raw].sort((a, b) => {
      if (a.is_safety_outcome !== b.is_safety_outcome) {
        return a.is_safety_outcome ? -1 : 1;
      }
      return (b.length ?? b.steps?.length ?? 0) - (a.length ?? a.steps?.length ?? 0);
    });
  }, [graph?.causal_chains]);

  // Auto-highlight matching lane or hypothesis from ?component= deep link
  useEffect(() => {
    const comp = deepLink.componentId;
    if (!comp) return;
    const q = comp.toLowerCase();
    const laneMatch = (graph?.lanes ?? []).find(
      (l) =>
        l.lane.toLowerCase().includes(q) ||
        l.sources.some((s) => s.toLowerCase().includes(q)) ||
        l.domains.some((d) => d.toLowerCase().includes(q))
    );
    if (laneMatch) {
      setSelectedLaneId(laneMatch.lane);
      return;
    }
    const hypMatch = hypotheses.find(
      (h) =>
        h.title.toLowerCase().includes(q) ||
        (h.causal_claim ?? "").toLowerCase().includes(q) ||
        (h.description ?? "").toLowerCase().includes(q)
    );
    if (hypMatch) {
      setSelectedNode(hypMatch.hypothesis_id || hypMatch.id);
    }
  }, [deepLink.componentId, graph?.lanes, hypotheses]);

  const handleSelectHypothesis = useCallback(
    (hyp: Hypothesis) => {
      const hypKey = hyp.hypothesis_id || hyp.id;
      setSelectedNode(hypKey);
      setSelectedEntity({ type: "hypothesis", id: hypKey, label: hyp.title });
      if (activeProject?.incident_id === incidentId) {
        updateProjectField("selected_hyp_id", hypKey);
      }
    },
    [setSelectedEntity, activeProject?.incident_id, incidentId, updateProjectField]
  );

  const handleSelectLane = useCallback(
    (node: LaneNode) => {
      setSelectedLaneId(node.id);
      setSelectedEntity({ type: "node", id: node.id, label: node.label });
      if (typeof node.start_s === "number" && Number.isFinite(node.start_s) && node.start_s >= 0) {
        setActiveTimestampMs(Math.round(node.start_s * 1000));
      }
      const matchingHyp = hypotheses.find((h) => (h.hypothesis_id || h.id) === node.id);
      if (matchingHyp) {
        setSelectedNode(matchingHyp.hypothesis_id || matchingHyp.id);
      }
    },
    [hypotheses, setSelectedEntity, setActiveTimestampMs]
  );

  const handleTestHypothesis = async (hyp: Hypothesis) => {
    const hypKey = hyp.hypothesis_id || hyp.id;
    setTestingId(hypKey);
    setError(null);
    try {
      if (!incidentId) {
        throw new Error("No incident selected");
      }
      notify(`Running digital twin experiment branch for ${hyp.title}...`, "info");
      const result = await api.testHypothesis(incidentId, hypKey);

      setTestResults((prev) => ({
        ...prev,
        [hypKey]: result,
      }));

      if (result.status === "CONFIRMED") {
        notify(
          `${hyp.title}: Confirmed root cause. Failures eliminated in twin.`,
          "success"
        );
      } else {
        notify(
          `${hyp.title}: Refuted. Failures persisted at ${Math.round(
            result.reproduction_rate * 100
          )}% in twin.`,
          "info"
        );
      }
    } catch (e: any) {
      setError(e.message || "Failed to test hypothesis");
      notify(e.message || "Hypothesis testing failed", "error");
    } finally {
      setTestingId(null);
    }
  };

  // Highlighted lanes & edges from the selected causal propagation chain
  const activeChain =
    selectedChainIndex !== null && sortedChains[selectedChainIndex]
      ? sortedChains[selectedChainIndex]
      : null;

  const { chainLanes, chainEdgePairs } = useMemo(() => {
    const lanes = new Set<string>();
    const pairs = new Set<string>();
    if (activeChain) {
      if (activeChain.terminal_lane) lanes.add(activeChain.terminal_lane);
      for (const step of activeChain.steps ?? []) {
        if (step.source_lane) lanes.add(step.source_lane);
        if (step.target_lane) lanes.add(step.target_lane);
        if (step.source_lane && step.target_lane) {
          pairs.add(`${step.source_lane}->${step.target_lane}`);
        }
      }
    }
    return { chainLanes: lanes, chainEdgePairs: pairs };
  }, [activeChain]);

  // Real lane DAG derived from backend with support for both Hierarchical and Constellation modes
  const { laneNodes, laneEdges } = useMemo(() => {
    const rawNodes: LaneNode[] = [];
    const rawEdges: LaneEdge[] = [];

    // Fallback: When backend event lanes are not yet ready, synthesize DAG from evaluated hypotheses
    if (!graph?.lanes?.length) {
      if (!hypotheses.length) return { laneNodes: rawNodes, laneEdges: rawEdges };

      rawNodes.push({
        id: "failure-origin",
        label: "Failure Horizon",
        subtitle: "Anomaly Trigger",
        tier: 0,
        x: layoutMode === "constellation" ? 420 : 110,
        y: 250,
        color: "#ffffff",
        eventCount: 1,
        domains: ["ingestion"],
        sources: ["sensor"],
        isSafetyOutcome: false,
        start_s: 0,
        end_s: 0,
      });

      rawNodes.push({
        id: "safety-guardrail",
        label: "Safety Monitor",
        subtitle: "Terminal Interlock",
        tier: 3,
        x: layoutMode === "constellation" ? 420 : 750,
        y: 250,
        color: "#ffffff",
        eventCount: 1,
        domains: ["safety"],
        sources: ["runtime"],
        isSafetyOutcome: true,
        start_s: 0,
        end_s: 0,
      });

      const visibleHyps = hypotheses.slice(0, 4);
      visibleHyps.forEach((hyp, idx) => {
        const hypKey = hyp.hypothesis_id || hyp.id;
        const nSib = visibleHyps.length;
        const yStep = nSib > 1 ? 260 / (nSib - 1) : 0;
        const y = nSib === 1 ? 250 : 120 + idx * yStep;
        const angle = (idx / Math.max(nSib, 1)) * 2 * Math.PI - Math.PI / 2;
        const x = layoutMode === "constellation" ? Math.round(420 + Math.cos(angle) * 160) : 340;
        const constellY = layoutMode === "constellation" ? Math.round(250 + Math.sin(angle) * 110) : y;

        rawNodes.push({
          id: hypKey,
          label: hyp.title.length > 20 ? hyp.title.slice(0, 18) + "…" : hyp.title,
          subtitle: `${Math.round((hyp.confidence_prior ?? hyp.confidence ?? 0.5) * 100)}% conf · ${(hyp as any).mechanism || "fault"}`,
          tier: 1,
          x,
          y: constellY,
          color: "#e4e4e7",
          eventCount:
            hyp.supporting_artifact_ids?.length ??
            hyp.supporting_evidence_ids?.length ??
            hyp.evidence_count ??
            0,
          domains: ["inference"],
          sources: ["reasoning"],
          isSafetyOutcome: false,
          start_s: 0,
          end_s: 0,
          firstMessage: hyp.causal_claim || hyp.description,
        });

        rawEdges.push({
          id: `e-origin-${hypKey}`,
          source: "failure-origin",
          target: hypKey,
          edgeCount: 1,
          provenance: "INFERRED",
          dashed: false,
        });

        if (hyp.intervention) {
          const intId = `int-${hypKey}`;
          const intX = layoutMode === "constellation" ? Math.round(420 + Math.cos(angle) * 260) : 560;
          const intY = layoutMode === "constellation" ? Math.round(250 + Math.sin(angle) * 180) : constellY;
          rawNodes.push({
            id: intId,
            label: "Intervention",
            subtitle: hyp.intervention.length > 22 ? hyp.intervention.slice(0, 20) + "…" : hyp.intervention,
            tier: 2,
            x: intX,
            y: intY,
            color: "#a1a1aa",
            eventCount: 1,
            domains: ["repair"],
            sources: ["twin"],
            isSafetyOutcome: false,
            start_s: 0,
            end_s: 0,
            firstMessage: hyp.intervention,
          });

          rawEdges.push({
            id: `e-${hypKey}-${intId}`,
            source: hypKey,
            target: intId,
            edgeCount: 1,
            provenance: "DERIVED",
            dashed: false,
          });

          rawEdges.push({
            id: `e-${intId}-safety`,
            source: intId,
            target: "safety-guardrail",
            edgeCount: 1,
            provenance: "VERIFIED",
            dashed: true,
          });
        } else {
          rawEdges.push({
            id: `e-${hypKey}-safety`,
            source: hypKey,
            target: "safety-guardrail",
            edgeCount: 1,
            provenance: "INFERRED",
            dashed: true,
          });
        }
      });

      return { laneNodes: rawNodes, laneEdges: rawEdges };
    }

    const safetyLanes = new Set(
      (graph.causal_chains ?? [])
        .filter((c) => c.is_safety_outcome)
        .map((c) => c.terminal_lane)
    );

    const byTier = new Map<number, TemporalVisualizationLane[]>();
    graph.lanes.forEach((lane) => {
      const bucket = byTier.get(lane.tier) ?? [];
      bucket.push(lane);
      byTier.set(lane.tier, bucket);
    });
    const tiers = Array.from(byTier.keys()).sort((a, b) => a - b);

    if (layoutMode === "constellation") {
      const centerLane =
        graph.lanes.find((l) => safetyLanes.has(l.lane)) ||
        graph.lanes[graph.lanes.length - 1];
      const otherLanes = graph.lanes.filter((l) => l.lane !== centerLane.lane);

      const centerIsSafety = safetyLanes.has(centerLane.lane);
      rawNodes.push({
        id: centerLane.lane,
        label: laneLabel(centerLane.lane),
        subtitle: `${centerLane.event_count} events · ${centerLane.domains.join(" + ")}`,
        tier: centerLane.tier,
        x: 420,
        y: 250,
        color: centerIsSafety ? "#ffffff" : "#d4d4d8",
        eventCount: centerLane.event_count,
        domains: centerLane.domains,
        sources: centerLane.sources,
        isSafetyOutcome: centerIsSafety,
        start_s: centerLane.start_s,
        end_s: centerLane.end_s,
        firstMessage: centerLane.first_message,
        lastMessage: centerLane.last_message,
      });

      otherLanes.forEach((lane, idx) => {
        const tierDist = Math.max(1, Math.abs(lane.tier - centerLane.tier));
        const ringRadiusX = 110 + tierDist * 85;
        const ringRadiusY = 75 + tierDist * 55;
        const angle = (idx / Math.max(otherLanes.length, 1)) * 2 * Math.PI - Math.PI / 2;

        const x = Math.round(420 + Math.cos(angle) * ringRadiusX);
        const y = Math.round(250 + Math.sin(angle) * ringRadiusY);
        const isSafety = safetyLanes.has(lane.lane);

        rawNodes.push({
          id: lane.lane,
          label: laneLabel(lane.lane),
          subtitle: `${lane.event_count} events · ${lane.domains.join(" + ")}`,
          tier: lane.tier,
          x,
          y,
          color: isSafety ? "#ffffff" : "#a1a1aa",
          eventCount: lane.event_count,
          domains: lane.domains,
          sources: lane.sources,
          isSafetyOutcome: isSafety,
          start_s: lane.start_s,
          end_s: lane.end_s,
          firstMessage: lane.first_message,
          lastMessage: lane.last_message,
        });
      });
    } else {
      const numTiers = tiers.length;
      const xStep = numTiers > 1 ? 620 / (numTiers - 1) : 0;
      const xByTier = new Map<number, number>();
      tiers.forEach((tier, idx) => {
        xByTier.set(tier, numTiers === 1 ? 420 : 110 + idx * xStep);
      });

      graph.lanes.forEach((lane) => {
        const siblings = byTier.get(lane.tier) ?? [lane];
        const idx = siblings.indexOf(lane);
        const nSib = siblings.length;
        const yStep = nSib > 1 ? 300 / (nSib - 1) : 0;
        const y = nSib === 1 ? 250 : 90 + idx * yStep;
        const isSafety = safetyLanes.has(lane.lane);
        const domainLabel = lane.domains.join(" + ");

        rawNodes.push({
          id: lane.lane,
          label: laneLabel(lane.lane),
          subtitle: `${lane.event_count} events · ${domainLabel}`,
          tier: lane.tier,
          x: xByTier.get(lane.tier) ?? 420,
          y,
          color: isSafety ? "#ffffff" : "#a1a1aa",
          eventCount: lane.event_count,
          domains: lane.domains,
          sources: lane.sources,
          isSafetyOutcome: isSafety,
          start_s: lane.start_s,
          end_s: lane.end_s,
          firstMessage: lane.first_message,
          lastMessage: lane.last_message,
        });
      });
    }

    (graph.lane_edges ?? []).forEach((edge: any, idx: number) => {
      const breakdown =
        edge.provenance && typeof edge.provenance === "object"
          ? (edge.provenance as Record<string, number>)
          : undefined;
      const prov = breakdown
        ? Object.entries(breakdown).sort((a, b) => b[1] - a[1])[0]?.[0] || "OBSERVED"
        : edge.primary_provenance || "OBSERVED";
      rawEdges.push({
        id: `e-${idx}-${edge.source || edge.source_lane}-${edge.target || edge.target_lane}`,
        source: edge.source || edge.source_lane,
        target: edge.target || edge.target_lane,
        edgeCount: edge.edge_count,
        provenance: prov,
        provenanceBreakdown: breakdown,
        dashed: prov === "temporal_proximity",
      });
    });

    return { laneNodes: rawNodes, laneEdges: rawEdges };
  }, [graph, hypotheses, layoutMode]);

  const selectedLaneNode = useMemo(
    () => laneNodes.find((n) => n.id === selectedLaneId) ?? null,
    [laneNodes, selectedLaneId]
  );

  const selectedLaneConnections = useMemo(() => {
    if (!selectedLaneNode) return { incoming: [] as LaneEdge[], outgoing: [] as LaneEdge[] };
    return {
      incoming: laneEdges.filter((e) => e.target === selectedLaneNode.id),
      outgoing: laneEdges.filter((e) => e.source === selectedLaneNode.id),
    };
  }, [laneEdges, selectedLaneNode]);

  // Visible hypotheses based on confidence threshold & evidence filter
  const visibleHypotheses = useMemo(() => {
    return hypotheses.filter((hyp) => {
      const hypKey = hyp.hypothesis_id || hyp.id;
      const rawConf =
        hyp.confidence_prior ??
        (typeof hyp.confidence === "number"
          ? hyp.confidence > 1
            ? hyp.confidence / 100
            : hyp.confidence
          : 0.5);
      const conf = Math.round(rawConf * 100);
      if (conf < confidenceThreshold) return false;

      const testResult = testResults[hypKey];
      const statusUpper = (testResult?.status || hyp.status || "").toUpperCase();
      if (evidenceFilter === "SUPPORTED") {
        return statusUpper === "CONFIRMED" || statusUpper === "SUPPORTED" || conf >= 75;
      }
      if (evidenceFilter === "CONTRADICTED") {
        return (
          statusUpper === "REFUTED" ||
          statusUpper === "CONTRADICTED" ||
          (hyp.contradicting_artifact_ids?.length ?? 0) > 0
        );
      }
      if (evidenceFilter === "UNKNOWN") {
        return !testResult && statusUpper !== "CONFIRMED" && statusUpper !== "REFUTED" && conf < 75;
      }
      return true;
    });
  }, [hypotheses, confidenceThreshold, evidenceFilter, testResults]);

  const handleMouseDown = (e: React.MouseEvent) => {
    setIsDragging(true);
    dragStartRef.current = { x: e.clientX - pan.x, y: e.clientY - pan.y };
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!isDragging) return;
    setPan({
      x: e.clientX - dragStartRef.current.x,
      y: e.clientY - dragStartRef.current.y,
    });
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  const summary = graph?.summary;
  const anomalyPoints = graph?.anomaly_points ?? [];
  const untrustedBands = graph?.untrusted_bands ?? [];

  return (
    <div className="w-full space-y-5">
      {/* Standard Page Header */}
      <PageHeader
        title="Hypotheses"
        ariaLabel="Causal Constellation"
        subtitle={
          incident
            ? `Causal graph topology, propagation chains & hypothesis evaluation for ${incident.title || incident.system_name || incident.id}`
            : "Causal graph topology, propagation chains & hypothesis evaluation for the active incident"
        }
        breadcrumbs={[{ label: "Overview", href: "/" }, { label: "Hypotheses" }]}
        badge={
          <div className="flex items-center gap-2">
            <Badge tone="neutral" size="sm">
              INFERRED
            </Badge>
            <Badge tone="info" size="sm">
              {hypotheses.length} Evaluated
            </Badge>
            {sortedChains.length > 0 && (
              <Badge tone="amber" size="sm">
                {sortedChains.length} Chains
              </Badge>
            )}
          </div>
        }
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center gap-1 border border-[var(--color-border-default,#d9e0e7)] bg-[var(--color-canvas-subtle,#f8f9fa)] p-1 rounded-[var(--radius-md,6px)]">
              <Button
                variant="ghost"
                size="sm"
                aria-label="Zoom In"
                onClick={() => setZoom((prev) => Math.min(prev + 15, 200))}
                className="h-7 w-7 p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Zoom Out"
                onClick={() => setZoom((prev) => Math.max(prev - 15, 50))}
                className="h-7 w-7 p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Fit View to Contents"
                onClick={() => {
                  setZoom(100);
                  setPan({ x: 0, y: 0 });
                }}
                className="h-7 w-7 p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
              >
                <Maximize className="h-3.5 w-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Reset View"
                onClick={() => {
                  setZoom(100);
                  setPan({ x: 0, y: 0 });
                  setConfidenceThreshold(50);
                  setEvidenceFilter("ALL");
                  setSelectedChainIndex(null);
                  setSelectedLaneId("");
                }}
                className="h-7 w-7 p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Toggle Layout Mode"
                onClick={() =>
                  setLayoutMode((prev) =>
                    prev === "hierarchical" ? "constellation" : "hierarchical"
                  )
                }
                className="h-7 w-7 p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
              >
                <Sliders className="h-3.5 w-3.5" />
              </Button>
            </div>

            {/* Confidence Slider */}
            <div className="flex items-center gap-2 px-2.5 py-1 border border-[var(--color-border-default,#d9e0e7)] bg-[var(--color-canvas-subtle,#f8f9fa)] rounded-[var(--radius-md,6px)] text-xs">
              <label
                htmlFor="confidence-threshold-input"
                className="text-[var(--color-fg-muted,#5f6b76)] text-xs font-medium"
              >
                Confidence:
              </label>
              <input
                id="confidence-threshold-input"
                aria-label="Confidence:"
                type="range"
                min="0"
                max="100"
                value={confidenceThreshold}
                onChange={(e) => setConfidenceThreshold(Number(e.target.value))}
                className="w-16 accent-[var(--color-accent,#0969da)]"
              />
              <span className="tabular-nums font-mono text-[var(--color-fg-default,#1f2933)] font-semibold text-xs">
                {confidenceThreshold}%
              </span>
            </div>

            {/* Evidence State Filter Buttons */}
            <div className="flex items-center border border-[var(--color-border-default,#d9e0e7)] bg-[var(--color-canvas-subtle,#f8f9fa)] rounded-[var(--radius-md,6px)] text-xs p-0.5">
              <span className="px-2 text-[var(--color-fg-muted,#5f6b76)]">State:</span>
              {(["ALL", "SUPPORTED", "CONTRADICTED", "UNKNOWN"] as const).map((filter) => (
                <button
                  key={filter}
                  type="button"
                  onClick={() => setEvidenceFilter(filter)}
                  className={`px-2 py-0.5 rounded-[var(--radius-sm,4px)] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                    evidenceFilter === filter
                      ? "bg-[var(--color-canvas-default,#ffffff)] shadow-xs text-[var(--color-fg-default,#1f2933)] font-semibold"
                      : "text-[var(--color-fg-muted,#5f6b76)] hover:text-[var(--color-fg-default,#1f2933)]"
                  }`}
                >
                  {filter}
                </button>
              ))}
            </div>

            <Button
              variant="outline"
              size="sm"
              disabled={loading || !incidentId}
              onClick={() => incidentId && loadData(incidentId)}
              aria-label="Refresh causal graph"
              className="h-8 px-2.5 text-xs"
              leadingIcon={
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              }
            >
              Refresh
            </Button>
          </div>
        }
      />

      {/* Deep-link context banner */}
      {deepLink.componentId && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--color-border-default)] bg-[var(--color-canvas-subtle)] px-4 py-2.5 text-xs"
        >
          <span className="text-[var(--color-fg-default)]">
            Focused from 3D Reconstruction on component{" "}
            <strong className="font-mono">{deepLink.componentId}</strong>
            {selectedLaneId ? ` (matched lane: ${laneLabel(selectedLaneId)})` : ""}.
          </span>
          <a
            href="/holographic-reconstruction"
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--color-border-default)] bg-[var(--color-canvas-inset)] px-2.5 py-1 font-medium text-[var(--color-fg-default)] hover:bg-[var(--color-canvas-subtle)]"
          >
            <ArrowLeft className="h-3 w-3" />
            Back to 3D Reconstruction
          </a>
        </div>
      )}

      {/* Error Banner */}
      {error && (
        <div className="p-3 bg-zinc-900 border border-zinc-700 rounded-[2px] flex items-center justify-between text-xs text-zinc-300">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-xs uppercase font-bold text-zinc-400 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Real Graph Summary Strip */}
      {summary && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <TraceValue
            label="Evidence Nodes"
            value={summary.total_events}
            unit="events"
            provenance="OBSERVED"
            source="Timeline Graph Engine"
          />
          <TraceValue
            label="Causal Edges"
            value={summary.causal_edge_count}
            unit="relations"
            provenance="DERIVED"
            source={`${Object.keys(summary.provenance_breakdown || {}).length} provenance rules`}
          />
          <TraceValue
            label="Propagation Chains"
            value={summary.chain_count}
            unit="chains"
            provenance="INFERRED"
            source={
              summary.violation_count > 0
                ? `${summary.violation_count} causal violations`
                : "Cross-Domain Tracer"
            }
          />
          <TraceValue
            label="Temporal Anomalies"
            value={summary.anomaly_count}
            unit={summary.time_loop_count > 0 ? `(${summary.time_loop_count} loops)` : "deviations"}
            provenance="CALIBRATED"
            uncertainty={`${Math.round((summary.confidence ?? 0) * 100)}%`}
          />
        </div>
      )}

      {/* Main Split Workbench: Left Hypotheses + Right Interactive Causal DAG */}
      <div className="grid grid-cols-12 gap-3 min-h-[580px]">
        {/* Left: Ranked Causal Hypotheses (Col 5) */}
        <div className="col-span-12 lg:col-span-5 flex flex-col space-y-3">
          <InstrumentPanel
            title="Falsifiable Causal Hypotheses"
            subtitle="Ranked by Bayesian prior confidence. Test in digital twin to confirm or refute."
          >
            {visibleHypotheses.length === 0 ? (
              <div className="p-6 text-center text-xs text-[var(--text-tertiary,#71717a)] italic">
                No hypotheses match current confidence and evidence filters.
              </div>
            ) : (
              <div className="space-y-3 max-h-[560px] overflow-y-auto pr-1">
                {visibleHypotheses.map((hyp, idx) => {
                  const hypKey = hyp.hypothesis_id || hyp.id;
                  const isSelected = selectedNode === hypKey;
                  const isTesting = testingId === hypKey;
                  const testResult = testResults[hypKey];
                  const rawConf =
                    hyp.confidence_prior ??
                    (typeof hyp.confidence === "number"
                      ? hyp.confidence > 1
                        ? hyp.confidence / 100
                        : hyp.confidence
                      : 0.5);
                  const conf = Math.round(rawConf * 100);

                  const realSupporting = [
                    ...(hyp.supporting_artifact_ids ?? []),
                    ...(hyp.supporting_evidence_ids ?? []),
                  ];
                  const realContradicting = [
                    ...(hyp.contradicting_artifact_ids ?? []),
                    ...(hyp.contradicting_evidence_ids ?? []),
                    ...(testResult?.status === "REFUTED"
                      ? [
                          `Digital twin failure persisted (${Math.round(
                            (testResult.reproduction_rate ?? 0) * 100
                          )}% repro)`,
                        ]
                      : []),
                  ];
                  const realMissing = hyp.missing_evidence ?? [];

                  return (
                    <div
                      key={hypKey}
                      className="relative flex flex-col"
                      onClick={() => handleSelectHypothesis(hyp)}
                    >
                      <HypothesisPlate
                        hypothesis={{
                          id: hypKey,
                          rank: idx + 1,
                          mechanism: (hyp as any).mechanism || hyp.title || "system_fault",
                          title: hyp.title,
                          causalClaim: hyp.causal_claim || hyp.description || hyp.title || "",
                          confidence: conf / 100,
                          supportingEvidence: realSupporting,
                          contradictoryEvidence: realContradicting,
                          missingEvidence: realMissing,
                          canSimulate: true,
                          canRepair: Boolean(hyp.intervention),
                          proposedIntervention: hyp.intervention,
                        }}
                        selected={isSelected}
                        onSimulate={() => handleTestHypothesis(hyp)}
                      />

                      {/* Falsification criteria & rationale from backend */}
                      {(hyp.falsification_criteria || hyp.confidence_rationale) && isSelected && (
                        <div className="mt-1 px-2.5 py-1.5 rounded bg-[var(--color-canvas-inset)] border border-[var(--color-border-muted)] text-[11px] font-mono space-y-1 text-[var(--color-fg-muted)]">
                          {hyp.confidence_rationale && (
                            <div>
                              <strong className="text-[var(--color-fg-default)]">Rationale:</strong>{" "}
                              {hyp.confidence_rationale}
                            </div>
                          )}
                          {hyp.falsification_criteria && (
                            <div>
                              <strong className="text-[var(--color-fg-default)]">
                                Falsification Test:
                              </strong>{" "}
                              {hyp.falsification_criteria}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Sandbox test button & result readout */}
                      <div className="mt-1 flex items-center justify-between px-2 text-xs">
                        {testResult ? (
                          <span
                            className={`text-[11px] font-bold ${
                              testResult.status === "CONFIRMED"
                                ? "text-emerald-400"
                                : "text-amber-300"
                            }`}
                          >
                            {testResult.status}: {testResult.message}
                          </span>
                        ) : (
                          <span className="text-[10px] text-[var(--text-tertiary,#71717a)]">
                            {hyp.status ? `Status: ${hyp.status}` : "Falsifiable in Digital Twin"}
                          </span>
                        )}

                        <Button
                          variant={testResult?.status === "CONFIRMED" ? "primary" : "outline"}
                          size="sm"
                          disabled={isTesting}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleTestHypothesis(hyp);
                          }}
                          className="h-6 text-[10px] px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                        >
                          {isTesting ? "Simulating..." : testResult ? "Re-test" : "Test in Twin"}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </InstrumentPanel>
        </div>

        {/* Right: Dynamic SVG Causal Graph + Chain Tracer + Lane Inspector (Col 7) */}
        <div className="col-span-12 lg:col-span-7 flex flex-col space-y-3">
          <InstrumentPanel
            title="Interactive Causal Topology DAG"
            subtitle="Derived cross-domain propagation paths with verified timebounds"
            className="flex-1 flex flex-col"
            bodyClassName="p-0 flex-1 flex flex-col"
          >
            <div
              className="relative w-full flex-1 min-h-[440px] overflow-hidden bg-[var(--color-canvas-inset,#f8f9fa)] dark:bg-[#0d1117] cursor-grab active:cursor-grabbing"
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUp}
            >
              {graph && laneNodes.length > 0 && hypotheses.length === 0 && (
                <div className="absolute top-3 right-3 z-10 flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--color-border-default,#d9e0e7)] bg-[var(--color-canvas-default,#ffffff)]/95 px-2 py-1.5">
                  <span className="text-[10px] text-[var(--text-tertiary,#71717a)]">
                    Evidence inventory view — hypotheses not yet computed
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={starting}
                    onClick={runInvestigation}
                    className="h-6 text-[10px] px-2 gap-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                  >
                    <Play className="h-3 w-3" />
                    {starting ? "Running…" : "Run Investigation"}
                  </Button>
                </div>
              )}
              {laneNodes.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full min-h-[440px] p-6 text-center">
                  <GitBranch className="w-8 h-8 text-zinc-500 mb-2.5" />
                  <span className="text-xs font-bold uppercase text-zinc-200">
                    Causal Topology Ingestion Standby
                  </span>
                  <p className="text-[11px] text-[var(--text-tertiary,#71717a)] max-w-sm mt-1">
                    {error
                      ? error
                      : "No causal DAG data loaded for this incident yet. Start the investigation to compute temporal cross-domain pathways."}
                  </p>
                  {incidentId && (
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={starting}
                      onClick={runInvestigation}
                      className="mt-3 h-8 text-xs gap-1.5"
                    >
                      <Play className="h-3.5 w-3.5" />
                      {starting ? "Investigation running…" : "Run Investigation"}
                    </Button>
                  )}
                </div>
              ) : (
                <svg
                  className="w-full h-full select-none"
                  viewBox="0 0 840 500"
                  preserveAspectRatio="xMidYMid meet"
                >
                  <defs>
                    <marker
                      id="causal-arrow"
                      viewBox="0 0 10 10"
                      refX="16"
                      refY="5"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--color-fg-muted, #5f6b76)" />
                    </marker>
                    <marker
                      id="causal-arrow-active"
                      viewBox="0 0 10 10"
                      refX="16"
                      refY="5"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 0 L 10 5 L 0 10 z" fill="#38bdf8" />
                    </marker>
                    <marker
                      id="causal-arrow-chain"
                      viewBox="0 0 10 10"
                      refX="16"
                      refY="5"
                      markerWidth="7"
                      markerHeight="7"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 0 L 10 5 L 0 10 z" fill="#f97316" />
                    </marker>
                  </defs>

                  <g
                    transform={`translate(${pan.x}, ${pan.y}) scale(${zoom / 100})`}
                    style={{ transformOrigin: "420px 250px" }}
                  >
                    {layoutMode === "constellation" && (
                      <>
                        <ellipse
                          cx="420"
                          cy="250"
                          rx="195"
                          ry="130"
                          fill="none"
                          stroke="var(--color-border-default, #d9e0e7)"
                          strokeWidth="1"
                          strokeDasharray="4 4"
                          opacity="0.7"
                        />
                        <ellipse
                          cx="420"
                          cy="250"
                          rx="300"
                          ry="195"
                          fill="none"
                          stroke="var(--color-border-default, #d9e0e7)"
                          strokeWidth="1"
                          strokeDasharray="4 4"
                          opacity="0.4"
                        />
                      </>
                    )}

                    {/* Edges */}
                    {laneEdges.map((edge) => {
                      const src = laneNodes.find((n) => n.id === edge.source);
                      const tgt = laneNodes.find((n) => n.id === edge.target);
                      if (!src || !tgt) return null;

                      const isInActiveChain = chainEdgePairs.has(`${edge.source}->${edge.target}`);
                      const isSelected =
                        selectedLaneId === edge.source ||
                        selectedLaneId === edge.target ||
                        selectedNode === edge.source ||
                        selectedNode === edge.target;
                      const dimmed = Boolean(activeChain) && !isInActiveChain;

                      return (
                        <g key={edge.id}>
                          <line
                            x1={src.x}
                            y1={src.y}
                            x2={tgt.x}
                            y2={tgt.y}
                            stroke={
                              isInActiveChain
                                ? "#f97316"
                                : isSelected
                                  ? "#38bdf8"
                                  : "var(--color-border-default, #d9e0e7)"
                            }
                            strokeWidth={isInActiveChain ? 2.8 : isSelected ? 2 : 1.1}
                            strokeDasharray={edge.dashed ? "4 4" : undefined}
                            markerEnd={
                              isInActiveChain
                                ? "url(#causal-arrow-chain)"
                                : isSelected
                                  ? "url(#causal-arrow-active)"
                                  : "url(#causal-arrow)"
                            }
                            opacity={dimmed ? 0.18 : isInActiveChain || isSelected ? 1 : 0.65}
                            className="transition-colors"
                          />
                          {(isInActiveChain || isSelected) && edge.edgeCount > 0 && (
                            <text
                              x={(src.x + tgt.x) / 2}
                              y={(src.y + tgt.y) / 2 - 6}
                              textAnchor="middle"
                              fill={isInActiveChain ? "#fdba74" : "#7dd3fc"}
                              fontSize={8.5}
                              fontFamily="monospace"
                              className="select-none pointer-events-none font-bold"
                            >
                              {edge.edgeCount}× {formatProvenance(edge.provenance)}
                            </text>
                          )}
                        </g>
                      );
                    })}

                    {/* Nodes */}
                    {laneNodes.map((node) => {
                      const isInActiveChain = chainLanes.has(node.id);
                      const isSelected =
                        selectedLaneId === node.id ||
                        selectedNode === node.id ||
                        Boolean(selectedNode && node.id.includes(selectedNode));
                      const isSafety = node.isSafetyOutcome;
                      const dimmed = Boolean(activeChain) && !isInActiveChain && !isSelected;

                      return (
                        <g
                          key={node.id}
                          transform={`translate(${node.x}, ${node.y})`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSelectLane(node);
                          }}
                          opacity={dimmed ? 0.3 : 1}
                          className="cursor-pointer transition-transform duration-100 hover:scale-105"
                        >
                          {isSafety && (
                            <circle
                              r={18}
                              fill="none"
                              stroke="#f87171"
                              strokeWidth={1.5}
                              strokeDasharray="3 3"
                              className="animate-pulse"
                            />
                          )}

                          {(isSelected || isInActiveChain) && (
                            <circle
                              r={16}
                              fill="none"
                              stroke={isInActiveChain ? "#f97316" : "#38bdf8"}
                              strokeWidth={2}
                            />
                          )}

                          <circle
                            r={11}
                            fill={
                              isSafety
                                ? "rgba(218, 54, 51, 0.25)"
                                : isInActiveChain
                                  ? "rgba(249, 115, 22, 0.25)"
                                  : isSelected
                                    ? "rgba(56, 189, 248, 0.25)"
                                    : "var(--color-canvas-subtle, #161b22)"
                            }
                            stroke={
                              isSafety
                                ? "var(--color-danger-emphasis, #da3633)"
                                : isInActiveChain
                                  ? "#f97316"
                                  : isSelected
                                    ? "#38bdf8"
                                    : "var(--color-border-default, #30363d)"
                            }
                            strokeWidth={isSafety || isInActiveChain ? 2 : 1.5}
                          />

                          <text
                            y={22}
                            textAnchor="middle"
                            fill={
                              isInActiveChain
                                ? "#fdba74"
                                : isSelected
                                  ? "#38bdf8"
                                  : "var(--color-fg-default, #1f2933)"
                            }
                            fontSize={10}
                            fontFamily="inherit"
                            className="select-none pointer-events-none font-semibold"
                          >
                            {node.label}
                          </text>
                          <text
                            y={32}
                            textAnchor="middle"
                            fill="var(--color-fg-muted, #5f6b76)"
                            fontSize={8.5}
                            fontFamily="monospace"
                            className="select-none pointer-events-none"
                          >
                            {node.eventCount} evs
                            {node.end_s > 0 ? ` · +${node.start_s.toFixed(2)}s` : ""}
                          </text>
                        </g>
                      );
                    })}
                  </g>
                </svg>
              )}

              {/* Bottom graph legend */}
              <div className="absolute bottom-3 left-3 flex flex-wrap items-center gap-3 bg-[var(--color-canvas-default,#ffffff)]/95 p-2 border border-[var(--color-border-default,#d9e0e7)] text-[10px] text-[var(--text-tertiary,#71717a)] rounded-[2px]">
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-sky-400 inline-block" /> Selected Lane
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-orange-500 inline-block" /> Traced Chain
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full border border-rose-400 bg-rose-200 inline-block" /> Safety Outcome
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-3 border-t border-dashed border-slate-400 inline-block" /> Temporal Proximity
                </span>
              </div>
            </div>
          </InstrumentPanel>

          {/* Selected Lane Forensic Inspector */}
          {selectedLaneNode && (
            <InstrumentPanel
              title={`Lane Inspector: ${selectedLaneNode.label}`}
              subtitle={`Tier ${selectedLaneNode.tier} · ${selectedLaneNode.eventCount} observed events`}
            >
              <div className="space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                    <span className="px-2 py-0.5 rounded bg-[var(--color-canvas-inset)] border border-[var(--color-border-default)] text-sky-300">
                      Window: +{selectedLaneNode.start_s.toFixed(3)}s → +
                      {selectedLaneNode.end_s.toFixed(3)}s (
                      {Math.max(0, selectedLaneNode.end_s - selectedLaneNode.start_s).toFixed(3)}s)
                    </span>
                    {selectedLaneNode.domains.length > 0 && (
                      <span className="text-[var(--color-fg-muted)]">
                        Domains: {selectedLaneNode.domains.join(", ")}
                      </span>
                    )}
                    {selectedLaneNode.sources.length > 0 && (
                      <span className="text-[var(--color-fg-muted)]">
                        Sources: {selectedLaneNode.sources.join(", ")}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 text-[11px]"
                      onClick={() => {
                        setActiveTimestampMs(Math.round(selectedLaneNode.start_s * 1000));
                        router.push(
                          componentDeepLink(
                            "/reality-rewind",
                            selectedLaneNode.sources[0] || selectedLaneNode.id,
                            incidentId
                          )
                        );
                      }}
                      leadingIcon={<Clock className="h-3 w-3" />}
                    >
                      Seek in Reality Rewind
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 text-[11px]"
                      onClick={() => {
                        setSelectedEntity({
                          type: "node",
                          id: selectedLaneNode.sources[0] || selectedLaneNode.id,
                          label: selectedLaneNode.label,
                        });
                        router.push(
                          componentDeepLink(
                            "/holographic-reconstruction",
                            selectedLaneNode.sources[0] || selectedLaneNode.id,
                            incidentId
                          )
                        );
                      }}
                      leadingIcon={<ArrowRight className="h-3 w-3" />}
                    >
                      Open in 3D View
                    </Button>
                  </div>
                </div>

                {(selectedLaneNode.firstMessage || selectedLaneNode.lastMessage) && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 font-mono text-[11px]">
                    {selectedLaneNode.firstMessage && (
                      <div className="p-2 rounded bg-[var(--color-canvas-inset)] border border-[var(--color-border-muted)]">
                        <div className="text-[10px] uppercase text-[var(--color-fg-muted)] mb-0.5">
                          First Observed Event
                        </div>
                        <div className="text-[var(--color-fg-default)] break-words">
                          {selectedLaneNode.firstMessage}
                        </div>
                      </div>
                    )}
                    {selectedLaneNode.lastMessage && (
                      <div className="p-2 rounded bg-[var(--color-canvas-inset)] border border-[var(--color-border-muted)]">
                        <div className="text-[10px] uppercase text-[var(--color-fg-muted)] mb-0.5">
                          Last Observed Event
                        </div>
                        <div className="text-[var(--color-fg-default)] break-words">
                          {selectedLaneNode.lastMessage}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {(selectedLaneConnections.incoming.length > 0 ||
                  selectedLaneConnections.outgoing.length > 0) && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 font-mono text-[11px]">
                    <div className="space-y-1">
                      <div className="text-[10px] uppercase text-[var(--color-fg-muted)]">
                        Upstream Inputs ({selectedLaneConnections.incoming.length})
                      </div>
                      {selectedLaneConnections.incoming.length === 0 ? (
                        <div className="text-[var(--color-fg-subtle)]">Root / no upstream lane</div>
                      ) : (
                        selectedLaneConnections.incoming.map((e) => (
                          <button
                            key={e.id}
                            type="button"
                            onClick={() => setSelectedLaneId(e.source)}
                            className="w-full text-left px-2 py-1 rounded bg-[var(--color-canvas-subtle)] border border-[var(--color-border-default)] hover:border-[var(--color-border-strong)] flex justify-between gap-2 cursor-pointer"
                          >
                            <span>{laneLabel(e.source)}</span>
                            <span className="text-[var(--color-fg-muted)]">
                              {e.edgeCount}× {formatProvenance(e.provenance)}
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                    <div className="space-y-1">
                      <div className="text-[10px] uppercase text-[var(--color-fg-muted)]">
                        Downstream Impacts ({selectedLaneConnections.outgoing.length})
                      </div>
                      {selectedLaneConnections.outgoing.length === 0 ? (
                        <div className="text-[var(--color-fg-subtle)]">Terminal lane</div>
                      ) : (
                        selectedLaneConnections.outgoing.map((e) => (
                          <button
                            key={e.id}
                            type="button"
                            onClick={() => setSelectedLaneId(e.target)}
                            className="w-full text-left px-2 py-1 rounded bg-[var(--color-canvas-subtle)] border border-[var(--color-border-default)] hover:border-[var(--color-border-strong)] flex justify-between gap-2 cursor-pointer"
                          >
                            <span>{laneLabel(e.target)}</span>
                            <span className="text-[var(--color-fg-muted)]">
                              {e.edgeCount}× {formatProvenance(e.provenance)}
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>
            </InstrumentPanel>
          )}
        </div>
      </div>

      {/* Real Cross-Domain Propagation Chain Tracer & Temporal Anomalies */}
      {(sortedChains.length > 0 || anomalyPoints.length > 0 || untrustedBands.length > 0) && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
          {/* Propagation Chains (Col 8) */}
          <div className="lg:col-span-8">
            <InstrumentPanel
              title="Verified Causal Propagation Chains"
              subtitle="Click any chain to highlight its exact cross-domain path on the DAG above"
            >
              {sortedChains.length === 0 ? (
                <p className="text-xs text-[var(--color-fg-muted)]">
                  No multi-hop causal chains recorded for this incident.
                </p>
              ) : (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {sortedChains.map((chain, idx) => {
                      const active = selectedChainIndex === idx;
                      return (
                        <button
                          key={`${chain.terminal_id}-${idx}`}
                          type="button"
                          onClick={() => setSelectedChainIndex(active ? null : idx)}
                          className={`px-2.5 py-1.5 rounded border text-xs font-mono transition-colors cursor-pointer flex items-center gap-1.5 ${
                            active
                              ? "bg-orange-500/15 border-orange-400 text-orange-200 font-semibold"
                              : "bg-[var(--color-canvas-subtle)] border-[var(--color-border-default)] text-[var(--color-fg-default)] hover:border-[var(--color-border-strong)]"
                          }`}
                        >
                          {chain.is_safety_outcome && (
                            <Shield className="h-3 w-3 text-red-400 shrink-0" />
                          )}
                          <span>
                            Chain #{idx + 1}: {laneLabel(chain.terminal_lane)} (
                            {chain.steps?.length ?? chain.length} hops)
                          </span>
                        </button>
                      );
                    })}
                    {selectedChainIndex !== null && (
                      <button
                        type="button"
                        onClick={() => setSelectedChainIndex(null)}
                        className="px-2 py-1 text-[11px] font-mono text-sky-400 hover:underline cursor-pointer"
                      >
                        Clear highlight
                      </button>
                    )}
                  </div>

                  {activeChain && (
                    <div className="mt-2 p-3 rounded bg-[var(--color-canvas-inset)] border border-orange-500/30 space-y-2 text-xs font-mono">
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-[var(--color-border-muted)]">
                        <span className="font-semibold text-orange-200">
                          Terminal Outcome: {laneLabel(activeChain.terminal_lane)} ({activeChain.terminal_source})
                        </span>
                        <Badge tone={activeChain.is_safety_outcome ? "danger" : "amber"} size="sm">
                          {activeChain.is_safety_outcome ? "SAFETY INTERLOCK" : "PROPAGATION"}
                        </Badge>
                      </div>
                      <p className="font-sans text-xs text-[var(--color-fg-default)]">
                        {activeChain.terminal_message}
                      </p>
                      {activeChain.steps && activeChain.steps.length > 0 && (
                        <ol className="space-y-1.5 pt-1">
                          {activeChain.steps.map((step, sIdx) => (
                            <li
                              key={`${step.source}-${step.target}-${sIdx}`}
                              className="p-2 rounded bg-[var(--color-canvas-subtle)] border border-[var(--color-border-default)] space-y-0.5"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-orange-300 font-semibold">
                                  {sIdx + 1}. {laneLabel(step.source_lane)} →{" "}
                                  {laneLabel(step.target_lane)}
                                </span>
                                <span className="text-[10px] text-[var(--color-fg-muted)]">
                                  {formatProvenance(step.provenance)}
                                </span>
                              </div>
                              <div className="text-[11px] font-sans text-[var(--color-fg-muted)]">
                                {step.source_message} → {step.target_message}
                              </div>
                            </li>
                          ))}
                        </ol>
                      )}
                    </div>
                  )}
                </div>
              )}
            </InstrumentPanel>
          </div>

          {/* Temporal Anomalies & Untrusted Clock Bands (Col 4) */}
          <div className="lg:col-span-4">
            <InstrumentPanel
              title="Temporal Anomalies & Clock Warnings"
              subtitle="Detected ordering violations and untrusted telemetry intervals"
            >
              <div className="space-y-2 text-xs">
                {anomalyPoints.length === 0 && untrustedBands.length === 0 ? (
                  <div className="flex items-center gap-2 text-[var(--color-fg-muted)] py-2">
                    <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                    No temporal ordering anomalies or untrusted clock bands detected.
                  </div>
                ) : (
                  <>
                    {anomalyPoints.map((anom, idx) => (
                      <div
                        key={anom.id || idx}
                        className="p-2 rounded bg-[var(--color-canvas-subtle)] border border-amber-500/30 space-y-0.5"
                      >
                        <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                          <span className="font-semibold text-amber-300 flex items-center gap-1">
                            <AlertTriangle className="h-3 w-3 shrink-0" />
                            {anom.type}
                          </span>
                          <span className="text-[var(--color-fg-muted)]">
                            conf {Math.round((anom.confidence ?? 0) * 100)}%
                          </span>
                        </div>
                        <p className="text-[11px] text-[var(--color-fg-muted)]">
                          {anom.explanation}
                        </p>
                      </div>
                    ))}
                    {untrustedBands.map((band, idx) => (
                      <div
                        key={`band-${idx}`}
                        className="p-2 rounded bg-[var(--color-danger-muted)]/20 border border-[var(--color-danger-fg)]/30 space-y-0.5 font-mono text-[11px]"
                      >
                        <div className="text-[var(--color-danger-fg)] font-semibold">
                          Untrusted Clock Band: +{band.start_s.toFixed(3)}s → +
                          {band.end_s.toFixed(3)}s
                        </div>
                        <div className="font-sans text-[11px] text-[var(--color-fg-muted)]">
                          {band.reason}: {band.description}
                        </div>
                      </div>
                    ))}
                  </>
                )}
              </div>
            </InstrumentPanel>
          </div>
        </div>
      )}
    </div>
  );
}
