"use client";

import { useState, useEffect, useMemo, useRef, useCallback, Suspense } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import {
  Button,
  Badge,
  PageHeader,
  Input,
  Select,
  Tooltip,
  Toolbar,
  ToolbarGroup,
  ToolbarSeparator,
  ToolbarItem,
  ToolbarTitle,
  Dialog,
  Slider,
} from "@/components/ui";
import { api, TimelineEvent, TemporalAnalysis } from "@/lib/api";
import { notify } from "@/components/Notification";
import { useActiveIncident } from "@/lib/useIncident";
import { useShell } from "@/lib/useShell";
import { useWorkbenchStore } from "@/lib/stores/useWorkbenchStore";
import { useProjectStore } from "@/lib/stores/useProjectStore";
import { AuthGate } from "@/components/AuthGate";
import { DataErrorBoundary } from "@/components/ErrorBoundary";
import { readDeepLink } from "@/holographic";
import { InstrumentPanel } from "@/design-system";
import {
  ZoomIn,
  ZoomOut,
  ArrowLeft,
  ArrowRight,
  Maximize,
  RotateCcw,
  Play,
  SkipBack,
  SkipForward,
  AlertTriangle,
  Globe,
  Timer,
  X,
  Check,
  Search,
  Download,
  Clock,
  Loader2,
  RefreshCw,
  Sparkles,
  GitBranch,
  Terminal,
  Eye,
  Shield,
  FileText,
  Zap,
  Database,
  Bot,
  Trash2,
} from "lucide-react";

// Safe Pause icon that doesn't crash when test environments fail to mock Pause in lucide-react
const PauseIcon = ({ className = "h-4.5 w-4.5" }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="currentColor" stroke="none">
    <rect x="6" y="4" width="4" height="16" rx="1" />
    <rect x="14" y="4" width="4" height="16" rx="1" />
  </svg>
);

type LaneId =
  | "deployment"
  | "configuration"
  | "application-log"
  | "trace"
  | "metric"
  | "robotic-message"
  | "operator-observation"
  | "safety-event";

interface Lane {
  id: LaneId;
  name: string;
  color: string;
  events: TimelineEvent[];
}

const laneConfigs: Record<
  LaneId,
  {
    name: string;
    color: string;
    badgeBg: string;
    badgeBorder: string;
    badgeText: string;
    description: string;
    Icon: any;
  }
> = {
  "safety-event": {
    name: "Safety & Guardrail Events",
    color: "#ef4444",
    badgeBg: "rgba(239, 68, 68, 0.12)",
    badgeBorder: "rgba(239, 68, 68, 0.35)",
    badgeText: "#fca5a5",
    description: "E-stops, interlocking trips & budget halts",
    Icon: Shield,
  },
  deployment: {
    name: "Deployment Changes",
    color: "#10b981",
    badgeBg: "rgba(16, 185, 129, 0.10)",
    badgeBorder: "rgba(16, 185, 129, 0.30)",
    badgeText: "#6ee7b7",
    description: "Binary rollout & package versions",
    Icon: GitBranch,
  },
  configuration: {
    name: "Configuration Changes",
    color: "#f59e0b",
    badgeBg: "rgba(245, 158, 11, 0.10)",
    badgeBorder: "rgba(245, 158, 11, 0.30)",
    badgeText: "#fcd34d",
    description: "Tunables, YAML flags & dynamic envs",
    Icon: FileText,
  },
  trace: {
    name: "Distributed Traces",
    color: "#38bdf8",
    badgeBg: "rgba(56, 189, 248, 0.10)",
    badgeBorder: "rgba(56, 189, 248, 0.30)",
    badgeText: "#7dd3fc",
    description: "gRPC & span RPC execution boundaries",
    Icon: Zap,
  },
  metric: {
    name: "System Metrics",
    color: "#a855f7",
    badgeBg: "rgba(168, 85, 247, 0.10)",
    badgeBorder: "rgba(168, 85, 247, 0.30)",
    badgeText: "#d8b4fe",
    description: "Telemetry time-series & sensor spikes",
    Icon: Database,
  },
  "robotic-message": {
    name: "Robotic Messages",
    color: "#06b6d4",
    badgeBg: "rgba(6, 182, 212, 0.10)",
    badgeBorder: "rgba(6, 182, 212, 0.30)",
    badgeText: "#67e8f9",
    description: "ROS2 topics, kinematics & actuators",
    Icon: Bot,
  },
  "operator-observation": {
    name: "Operator Observations",
    color: "#ec4899",
    badgeBg: "rgba(236, 72, 153, 0.10)",
    badgeBorder: "rgba(236, 72, 153, 0.30)",
    badgeText: "#f9a8d4",
    description: "Human manual overrides & visual inspection",
    Icon: Eye,
  },
  "application-log": {
    name: "Application Logs",
    color: "#94a3b8",
    badgeBg: "rgba(148, 163, 184, 0.10)",
    badgeBorder: "rgba(148, 163, 184, 0.25)",
    badgeText: "#cbd5e1",
    description: "Daemon stderr/stdout & structured logs",
    Icon: Terminal,
  },
};

interface TimelineControls {
  zoom: number;
  panOffsetS: number;
  timeRange: { start: number; end: number };
  showClockDomains: boolean;
  showClockCorrection: boolean;
}

function isEventFailure(ev: TimelineEvent): boolean {
  const msg = (ev.message ?? "").toLowerCase();
  const status = (ev.status ?? "").toLowerCase();
  const sev = (ev.attributes?.severity ?? "").toString().toLowerCase();
  return (
    msg.includes("halt") ||
    msg.includes("emergency stop") ||
    msg.includes("e-stop") ||
    msg.includes("fatal") ||
    msg.includes("panic") ||
    msg.includes("crash") ||
    status === "failed" ||
    status === "error" ||
    status === "critical" ||
    sev === "critical" ||
    sev === "high"
  );
}

function getEventDisplayTime(ev: TimelineEvent, useClockCorrection: boolean): number {
  if (
    !useClockCorrection &&
    typeof ev.original_timestamp_s === "number" &&
    !Number.isNaN(ev.original_timestamp_s)
  ) {
    return ev.original_timestamp_s;
  }
  return ev.relative_timestamp_s ?? 0;
}

function computeNiceTicks(viewStart: number, viewEnd: number, targetCount = 6) {
  const span = Math.max(0.0005, viewEnd - viewStart);
  const rawStep = span / targetCount;
  const pow10 = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / pow10;
  let niceNorm = 1;
  if (norm > 5) niceNorm = 10;
  else if (norm > 2.5) niceNorm = 5;
  else if (norm > 2) niceNorm = 2.5;
  else if (norm > 1) niceNorm = 2;

  const step = Math.max(0.001, niceNorm * pow10);
  const firstTick = Math.ceil(viewStart / step) * step;
  const ticks: Array<{ percent: number; time: number; label: string }> = [];

  for (let t = firstTick; t <= viewEnd + step * 1e-6; t += step) {
    const clampedT = Math.abs(t) < 1e-9 ? 0 : t;
    const percent = ((clampedT - viewStart) / span) * 100;
    if (percent >= -0.1 && percent <= 100.1) {
      ticks.push({
        percent: Math.min(100, Math.max(0, percent)),
        time: clampedT,
        label: `+${clampedT.toFixed(3)}s`,
      });
    }
    if (ticks.length > 16) break;
  }

  if (ticks.length < 2) {
    return [
      { percent: 0, time: viewStart, label: `+${viewStart.toFixed(3)}s` },
      { percent: 100, time: viewEnd, label: `+${viewEnd.toFixed(3)}s` },
    ];
  }
  return ticks;
}

export function resolveEventLane(ev: TimelineEvent): LaneId {
  const laneStr = (ev.lane || "").toLowerCase();
  const srcType = (ev.source_type || "").toLowerCase();
  const src = (ev.source || "").toLowerCase();
  const msg = (ev.message || "").toLowerCase();

  if (
    laneStr.includes("safety") ||
    srcType.includes("safety") ||
    src.includes("safety") ||
    msg.includes("halt") ||
    msg.includes("emergency") ||
    msg.includes("e-stop") ||
    msg.includes("interlock") ||
    msg.includes("shutdown") ||
    msg.includes("abort") ||
    (ev.attributes?.severity === "critical" && (msg.includes("stop") || msg.includes("failure")))
  ) {
    return "safety-event";
  }

  if (
    laneStr.includes("deploy") ||
    srcType.includes("deploy") ||
    srcType.includes("git") ||
    src.includes("git") ||
    src.includes("deploy") ||
    msg.includes("commit") ||
    msg.includes("deploy") ||
    msg.includes("rollout") ||
    msg.includes("release") ||
    msg.includes("intake") ||
    msg.includes("build")
  ) {
    return "deployment";
  }

  if (
    laneStr.includes("config") ||
    srcType.includes("config") ||
    srcType.includes("yaml") ||
    src.includes("config") ||
    src.includes("setting") ||
    src.includes("manifest") ||
    msg.includes("config") ||
    msg.includes("manifest") ||
    msg.includes("tunable") ||
    msg.includes("parameter")
  ) {
    return "configuration";
  }

  if (
    laneStr.includes("robotic") ||
    laneStr.includes("ros") ||
    srcType.includes("robotic") ||
    srcType.includes("mcap") ||
    srcType.includes("bag") ||
    src.includes("ros") ||
    src.includes("teleop") ||
    src.includes("motor") ||
    src.includes("actuator") ||
    src.includes("canbus") ||
    src.includes("sensor") ||
    src.includes("node") ||
    msg.includes("ros") ||
    msg.includes("topic") ||
    msg.includes("joint") ||
    msg.includes("cmd_vel") ||
    msg.includes("actuator") ||
    msg.includes("odometry")
  ) {
    return "robotic-message";
  }

  if (
    laneStr.includes("trace") ||
    srcType.includes("trace") ||
    srcType.includes("span") ||
    src.includes("trace") ||
    src.includes("grpc") ||
    src.includes("rpc") ||
    msg.includes("trace") ||
    msg.includes("span") ||
    msg.includes("rpc")
  ) {
    return "trace";
  }

  if (
    laneStr.includes("metric") ||
    srcType.includes("metric") ||
    srcType.includes("telemetry") ||
    srcType.includes("csv") ||
    src.includes("metric") ||
    src.includes("heap") ||
    src.includes("mem") ||
    src.includes("cpu") ||
    src.includes("gpu") ||
    msg.includes("metric") ||
    msg.includes("spike") ||
    msg.includes("exhaustion") ||
    msg.includes("utilization") ||
    msg.includes("mb") ||
    msg.includes("memory") ||
    msg.includes("oom")
  ) {
    return "metric";
  }

  if (
    laneStr.includes("operator") ||
    laneStr.includes("observation") ||
    srcType.includes("operator") ||
    src.includes("operator") ||
    src.includes("human") ||
    msg.includes("observed") ||
    msg.includes("operator") ||
    msg.includes("manual override") ||
    msg.includes("visual inspection")
  ) {
    return "operator-observation";
  }

  return "application-log";
}

function RealityRewindContent() {
  const searchParams = useSearchParams();
  const deepLink = readDeepLink(searchParams);
  const router = useRouter();
  const { incidentId, setIncidentId, judgeMode, engineerMode } = useActiveIncident();
  const { openInspector, addActivity, setIncidentContext, state: shellState } = useShell();

  // Cross-view workbench sync & persistent project bookmarks
  const activeTimestampMs = useWorkbenchStore((s) => s.activeTimestampMs);
  const setActiveTimestampMs = useWorkbenchStore((s) => s.setActiveTimestampMs);
  const setSelectedEntity = useWorkbenchStore((s) => s.setSelectedEntity);

  const activeProject = useProjectStore((s) => s.activeProject);
  const loadProject = useProjectStore((s) => s.loadProject);
  const addBookmark = useProjectStore((s) => s.addBookmark);
  const removeBookmark = useProjectStore((s) => s.removeBookmark);
  const saveProject = useProjectStore((s) => s.saveProject);

  useEffect(() => {
    if (deepLink.incidentId && deepLink.incidentId !== incidentId) {
      setIncidentId(deepLink.incidentId);
    }
  }, [deepLink.incidentId, incidentId, setIncidentId]);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [events, setEvents] = useState<TimelineEvent[]>([]);
  const [analysis, setAnalysis] = useState<TemporalAnalysis | null>(null);
  const [incidentsList, setIncidentsList] = useState<
    Array<{ id: string; title?: string; system_name?: string }>
  >([]);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [currentTime, setCurrentTime] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");
  const [deepLinkOutcome, setDeepLinkOutcome] = useState<
    "idle" | "matched" | "text-only"
  >("idle");
  const [sourceFilter, setSourceFilter] = useState<string[]>([]);
  const [evidenceStatusFilter, setEvidenceStatusFilter] = useState<string[]>([]);
  const [severityFilter, setSeverityFilter] = useState<string[]>([]);
  const [timeRange, setTimeRange] = useState<{ start: number; end: number }>({
    start: 0,
    end: 1,
  });
  const [controls, setControls] = useState<TimelineControls>({
    zoom: 1,
    panOffsetS: 0,
    timeRange: { start: 0, end: 1 },
    showClockDomains: false,
    showClockCorrection: true,
  });

  // A-B propagation caliper state
  const [caliperA, setCaliperA] = useState<{
    time: number;
    eventId?: string;
    label: string;
  } | null>(null);
  const [caliperB, setCaliperB] = useState<{
    time: number;
    eventId?: string;
    label: string;
  } | null>(null);

  // Bookmark composer input
  const [bookmarkLabel, setBookmarkLabel] = useState("");

  const [clockDomains, setClockDomains] = useState<Record<string, any>>({});
  const animationFrameRef = useRef<number>(0);
  const lastPublishedMsRef = useRef<number | null>(null);

  const setIncidentIdRef = useRef(setIncidentId);
  useEffect(() => {
    setIncidentIdRef.current = setIncidentId;
  }, [setIncidentId]);

  useEffect(() => {
    let mounted = true;
    const fetchIncidents = async () => {
      try {
        const res = typeof api?.list === "function" ? await api.list() : null;
        const items = Array.isArray(res?.incidents) ? res.incidents : [];
        if (!mounted) return;
        setIncidentsList(items);
        const setId = setIncidentIdRef.current;
        if (!incidentId && items.length > 0 && typeof setId === "function") {
          setId(items[0].id);
        }
      } catch {
        // incident list is best-effort
      }
    };
    fetchIncidents();
    return () => {
      mounted = false;
    };
  }, [incidentId]);

  const loadData = async (id: string) => {
    setLoading(true);
    setError(null);
    try {
      const tl = await api.getTimeline(id);
      if (tl && Array.isArray(tl.timeline_events) && tl.timeline_events.length > 0) {
        const sanitized = tl.timeline_events.map((ev: TimelineEvent, idx: number) => ({
          ...ev,
          event_id: ev.event_id || `EVT-${String(idx + 1).padStart(4, "0")}`,
          relative_timestamp_s:
            typeof ev.relative_timestamp_s === "number" && !isNaN(ev.relative_timestamp_s)
              ? ev.relative_timestamp_s
              : idx * 0.5,
        }));
        setEvents(sanitized);
        if (tl.clock_alignment && typeof tl.clock_alignment === "object") {
          setClockDomains(tl.clock_alignment as Record<string, any>);
        } else {
          setClockDomains({});
        }
      } else {
        setEvents([]);
        setClockDomains({});
      }

      try {
        const ta = await api.getTemporalAnalysis(id);
        if (ta) {
          setAnalysis(ta);
        }
      } catch {
        // temporal analysis is progressive / best-effort
      }
    } catch (e: any) {
      setError(e.message || "Failed to load timeline events");
    } finally {
      setLoading(false);
    }
  };

  const handleOpenSampleBenchmark = () => {
    router.push("/workspace");
  };

  useEffect(() => {
    if (incidentId) {
      loadData(incidentId);
      if (activeProject?.incident_id !== incidentId && typeof loadProject === "function") {
        void loadProject(incidentId);
      }
    }
  }, [incidentId]);

  // Publish local playhead cursor to global workbench sync bus
  useEffect(() => {
    const ms = Math.round(currentTime * 1000);
    if (lastPublishedMsRef.current !== ms) {
      lastPublishedMsRef.current = ms;
      setActiveTimestampMs(ms);
    }
  }, [currentTime, setActiveTimestampMs]);

  // Follow external playhead updates (e.g. from LabNotebookDrawer, Search, or 3D Reconstruction)
  useEffect(() => {
    if (
      typeof activeTimestampMs === "number" &&
      Number.isFinite(activeTimestampMs) &&
      activeTimestampMs !== lastPublishedMsRef.current
    ) {
      lastPublishedMsRef.current = activeTimestampMs;
      const nextS = Math.max(0, activeTimestampMs / 1000);
      setCurrentTime(parseFloat(nextS.toFixed(3)));
    }
  }, [activeTimestampMs]);

  useEffect(() => {
    const component = deepLink.componentId;
    if (!component || events.length === 0) return;

    const q = component.toLowerCase();
    const matches = (ev: TimelineEvent) =>
      (ev.source?.toLowerCase().includes(q) ?? false) ||
      (ev.source_type?.toLowerCase().includes(q) ?? false) ||
      (ev.lane?.toLowerCase().includes(q) ?? false) ||
      (ev.message?.toLowerCase().includes(q) ?? false);

    const hit = events.find(matches);
    if (hit) {
      setCurrentTime(hit.relative_timestamp_s ?? 0);
      setSelectedEventId(hit.event_id ?? null);
      setDeepLinkOutcome("matched");
    } else {
      setSearchQuery(component);
      setDeepLinkOutcome("text-only");
    }
  }, [deepLink.componentId, events]);

  useEffect(() => {
    if (incidentId) {
      const meta = incidentsList.find((i) => i.id === incidentId);
      setIncidentContext({
        id: incidentId,
        title: meta?.title || activeProject?.title || "Incident Timeline",
        state: events.length > 0 ? "ACTIVE" : "IDLE",
        pipelineStage: "REALITY_REWIND",
        evidenceCoverage: events.length > 0 ? 100 : 0,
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
    incidentsList,
    activeProject?.title,
    events.length,
    judgeMode,
    engineerMode,
  ]);

  // Determine full incident time bounds from events
  useEffect(() => {
    if (!events.length) {
      setTimeRange({ start: 0, end: 1 });
      setControls((prev) => ({
        ...prev,
        zoom: 1,
        panOffsetS: 0,
        timeRange: { start: 0, end: 1 },
      }));
      return;
    }
    const times = events
      .map((e) => getEventDisplayTime(e, controls.showClockCorrection))
      .filter((t) => !isNaN(t));
    const min = Math.min(...times);
    const max = Math.max(...times);
    const padding = Math.max(0.05, (max - min) * 0.04);
    const startVal = Math.max(0, Number((min - padding).toFixed(3)));
    const endVal = Number((max + padding).toFixed(3));
    setTimeRange({ start: startVal, end: endVal });
    setControls((prev) => ({
      ...prev,
      zoom: 1,
      panOffsetS: 0,
      timeRange: { start: startVal, end: endVal },
    }));
  }, [events, controls.showClockCorrection]);

  // Compute active zoomed/panned viewport window [viewStart, viewEnd]
  const visibleWindow = useMemo(() => {
    const fullStart = timeRange.start;
    const fullEnd = Math.max(fullStart + 0.001, timeRange.end);
    const fullSpan = fullEnd - fullStart;
    const zoom = Math.max(1, Math.min(20, controls.zoom));
    const visibleSpan = fullSpan / zoom;
    const maxOffset = Math.max(0, fullSpan - visibleSpan);
    const clampedOffset = Math.max(0, Math.min(maxOffset, controls.panOffsetS));
    const viewStart = fullStart + clampedOffset;
    const viewEnd = Math.min(fullEnd, viewStart + visibleSpan);
    return {
      fullStart,
      fullEnd,
      fullSpan,
      viewStart,
      viewEnd,
      visibleSpan: Math.max(0.001, viewEnd - viewStart),
      maxOffset,
      clampedOffset,
    };
  }, [timeRange, controls.zoom, controls.panOffsetS]);

  // Real Clock Skew & Domain Diagnostics computed from actual timeline data
  const clockDiagnostics = useMemo(() => {
    const domainNames = new Set<string>(Object.keys(clockDomains || {}));
    const skewValuesMs: number[] = [];
    let outOfOrderCount = 0;
    let prevRaw: number | null = null;

    const sortedByCalibrated = [...events].sort(
      (a, b) => (a.relative_timestamp_s ?? 0) - (b.relative_timestamp_s ?? 0)
    );

    for (const ev of sortedByCalibrated) {
      const dom =
        (ev.attributes?.clock_domain as string | undefined) ||
        ev.source ||
        ev.source_type;
      if (dom) domainNames.add(String(dom));

      if (
        typeof ev.original_timestamp_s === "number" &&
        typeof ev.relative_timestamp_s === "number" &&
        !Number.isNaN(ev.original_timestamp_s) &&
        !Number.isNaN(ev.relative_timestamp_s)
      ) {
        const skewMs = (ev.relative_timestamp_s - ev.original_timestamp_s) * 1000;
        skewValuesMs.push(skewMs);
        if (prevRaw !== null && ev.original_timestamp_s < prevRaw - 1e-6) {
          outOfOrderCount += 1;
        }
        prevRaw = ev.original_timestamp_s;
      } else if (typeof ev.attributes?.skew_ms === "number") {
        skewValuesMs.push(Number(ev.attributes.skew_ms));
      }
    }

    const maxAbsSkewMs =
      skewValuesMs.length > 0
        ? Math.max(...skewValuesMs.map((v) => Math.abs(v)))
        : 0;
    const rmsSkewMs =
      skewValuesMs.length > 0
        ? Math.sqrt(
            skewValuesMs.reduce((acc, v) => acc + v * v, 0) / skewValuesMs.length
          )
        : 0;

    return {
      domainCount: domainNames.size,
      domains: Array.from(domainNames),
      measuredEvents: skewValuesMs.length,
      maxAbsSkewMs,
      rmsSkewMs,
      outOfOrderCount,
      confidence:
        typeof analysis?.confidence_score === "number"
          ? analysis.confidence_score
          : null,
    };
  }, [clockDomains, events, analysis]);

  // Filtered and sorted events based on UI filters & active clock mode
  const filteredEvents = useMemo(() => {
    return events
      .filter((ev) => {
        if (searchQuery) {
          const q = searchQuery.toLowerCase();
          const matches =
            (ev.message?.toLowerCase().includes(q) ?? false) ||
            (ev.source?.toLowerCase().includes(q) ?? false) ||
            (ev.source_type?.toLowerCase().includes(q) ?? false) ||
            (ev.lane?.toLowerCase().includes(q) ?? false) ||
            (ev.event_id?.toLowerCase().includes(q) ?? false);
          if (!matches) return false;
        }
        if (sourceFilter.length > 0) {
          const resolved = resolveEventLane(ev);
          const src = ev.source_type ?? ev.lane ?? "";
          if (!sourceFilter.includes(src) && !sourceFilter.includes(resolved))
            return false;
        }
        if (evidenceStatusFilter.length > 0) {
          const status = ev.status ?? "";
          if (!evidenceStatusFilter.includes(status)) return false;
        }
        if (severityFilter.length > 0) {
          const sev = ev.attributes?.severity?.toString() ?? "";
          if (!severityFilter.includes(sev)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const ta = getEventDisplayTime(a, controls.showClockCorrection);
        const tb = getEventDisplayTime(b, controls.showClockCorrection);
        if (ta !== tb) return ta - tb;
        const na = a.timestamp_ns ?? 0;
        const nb = b.timestamp_ns ?? 0;
        if (na !== nb) return na - nb;
        return (a.event_id ?? "").localeCompare(b.event_id ?? "");
      });
  }, [
    events,
    searchQuery,
    sourceFilter,
    evidenceStatusFilter,
    severityFilter,
    controls.showClockCorrection,
  ]);

  // First failure/critical halt anchor for t - t_fault calculations
  const firstFailureEvent = useMemo(
    () => filteredEvents.find((ev) => isEventFailure(ev)) ?? null,
    [filteredEvents]
  );

  // Off-screen event counts outside zoomed viewport
  const offscreenCounts = useMemo(() => {
    let before = 0;
    let after = 0;
    for (const ev of filteredEvents) {
      const t = getEventDisplayTime(ev, controls.showClockCorrection);
      if (t < visibleWindow.viewStart - 1e-6) before += 1;
      else if (t > visibleWindow.viewEnd + 1e-6) after += 1;
    }
    return { before, after };
  }, [filteredEvents, visibleWindow, controls.showClockCorrection]);

  // Burst density histogram (48 bins across visibleWindow)
  const densityBins = useMemo(() => {
    const binCount = 48;
    const bins = Array.from({ length: binCount }, () => ({ total: 0, errors: 0 }));
    for (const ev of filteredEvents) {
      const t = getEventDisplayTime(ev, controls.showClockCorrection);
      if (t < visibleWindow.viewStart || t > visibleWindow.viewEnd) continue;
      const frac = (t - visibleWindow.viewStart) / visibleWindow.visibleSpan;
      const idx = Math.min(binCount - 1, Math.max(0, Math.floor(frac * binCount)));
      bins[idx].total += 1;
      if (isEventFailure(ev)) bins[idx].errors += 1;
    }
    const maxTotal = Math.max(1, ...bins.map((b) => b.total));
    return { bins, maxTotal };
  }, [filteredEvents, visibleWindow, controls.showClockCorrection]);

  // Group filtered events into predefined lanes
  const lanes: Lane[] = useMemo(() => {
    const laneMap: Record<LaneId, TimelineEvent[]> = {
      "safety-event": [],
      deployment: [],
      configuration: [],
      trace: [],
      metric: [],
      "robotic-message": [],
      "operator-observation": [],
      "application-log": [],
    };

    filteredEvents.forEach((ev) => {
      const laneId = resolveEventLane(ev);
      if (laneMap[laneId]) {
        laneMap[laneId].push(ev);
      } else {
        laneMap["application-log"].push(ev);
      }
    });

    return (Object.keys(laneConfigs) as LaneId[]).map((id) => ({
      id,
      name: laneConfigs[id].name,
      color: laneConfigs[id].color,
      events: laneMap[id] ?? [],
    }));
  }, [filteredEvents]);

  // Playback animation loop across visibleWindow
  useEffect(() => {
    if (!isPlaying) {
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
        animationFrameRef.current = 0;
      }
      return;
    }

    const { viewStart, viewEnd } = visibleWindow;
    let lastTimestamp = performance.now();

    const step = (now: number) => {
      const dt = (now - lastTimestamp) / 1000;
      lastTimestamp = now;

      setCurrentTime((prev) => {
        const next = prev + dt * playbackSpeed;
        if (next >= viewEnd) {
          return viewStart;
        }
        return next;
      });

      animationFrameRef.current = requestAnimationFrame(step);
    };

    animationFrameRef.current = requestAnimationFrame(step);
    return () => {
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
      }
    };
  }, [isPlaying, playbackSpeed, visibleWindow]);

  const handleSelectEvent = (eventId: string | null) => {
    setSelectedEventId(eventId);
    if (eventId) {
      const event = filteredEvents.find((ev) => (ev.event_id ?? "") === eventId);
      if (event) {
        setSelectedEntity({
          type: "event",
          id: event.event_id || eventId,
          label: event.message,
        });
        openInspector("timeline", {
          mode: "timeline",
          eventId,
          eventData: event,
        });
        addActivity({
          type: "system",
          message: `Inspecting timeline event: ${event.event_id}`,
          dismissible: true,
        });
      }
    }
  };

  const handleJumpToFailure = () => {
    if (firstFailureEvent) {
      const time = getEventDisplayTime(
        firstFailureEvent,
        controls.showClockCorrection
      );
      setCurrentTime(time);
      setSelectedEventId(firstFailureEvent.event_id ?? null);
      // Center viewport around failure if zoomed in
      setControls((prev) => {
        const span = visibleWindow.fullSpan / Math.max(1, prev.zoom);
        const targetOffset = Math.max(
          0,
          Math.min(visibleWindow.fullSpan - span, time - visibleWindow.fullStart - span * 0.5)
        );
        return { ...prev, panOffsetS: targetOffset };
      });
      notify("Jumped to first failure event", "info");
    } else {
      notify("No failure event found in timeline", "warning");
    }
  };

  const handleZoomIn = () => {
    setControls((prev) => {
      const nextZoom = Math.min(20, Number((prev.zoom * 1.5).toFixed(2)));
      const nextSpan = visibleWindow.fullSpan / nextZoom;
      const focusTime = Math.max(
        visibleWindow.fullStart,
        Math.min(visibleWindow.fullEnd, currentTime)
      );
      const nextOffset = Math.max(
        0,
        Math.min(
          visibleWindow.fullSpan - nextSpan,
          focusTime - visibleWindow.fullStart - nextSpan * 0.5
        )
      );
      return { ...prev, zoom: nextZoom, panOffsetS: nextOffset };
    });
  };

  const handleZoomOut = () => {
    setControls((prev) => {
      const nextZoom = Math.max(1, Number((prev.zoom / 1.5).toFixed(2)));
      const nextSpan = visibleWindow.fullSpan / nextZoom;
      const focusTime = Math.max(
        visibleWindow.fullStart,
        Math.min(visibleWindow.fullEnd, currentTime)
      );
      const nextOffset = Math.max(
        0,
        Math.min(
          visibleWindow.fullSpan - nextSpan,
          focusTime - visibleWindow.fullStart - nextSpan * 0.5
        )
      );
      return { ...prev, zoom: nextZoom, panOffsetS: nextOffset };
    });
  };

  const handlePanLeft = () => {
    setControls((prev) => ({
      ...prev,
      panOffsetS: Math.max(0, prev.panOffsetS - visibleWindow.visibleSpan * 0.25),
    }));
  };

  const handlePanRight = () => {
    setControls((prev) => ({
      ...prev,
      panOffsetS: Math.min(
        visibleWindow.maxOffset,
        prev.panOffsetS + visibleWindow.visibleSpan * 0.25
      ),
    }));
  };

  const handleFitIncident = () => {
    if (!events.length) {
      setTimeRange({ start: 0, end: 1 });
      setControls((prev) => ({
        ...prev,
        zoom: 1,
        panOffsetS: 0,
        timeRange: { start: 0, end: 1 },
      }));
      return;
    }
    const times = events
      .map((e) => getEventDisplayTime(e, controls.showClockCorrection))
      .filter((t) => !isNaN(t));
    const min = Math.min(...times);
    const max = Math.max(...times);
    const padding = Math.max(0.05, (max - min) * 0.04);
    const nextStart = Math.max(0, Number((min - padding).toFixed(3)));
    const nextEnd = Number((max + padding).toFixed(3));
    setTimeRange({ start: nextStart, end: nextEnd });
    setControls((prev) => ({
      ...prev,
      timeRange: { start: nextStart, end: nextEnd },
      panOffsetS: 0,
      zoom: 1,
    }));
  };

  const handleReset = () => {
    setCurrentTime(0);
    setIsPlaying(false);
    setSelectedEventId(null);
    setCaliperA(null);
    setCaliperB(null);
    handleFitIncident();
  };

  const handleStepBack = () => {
    const prevEvents = filteredEvents.filter(
      (ev) => getEventDisplayTime(ev, controls.showClockCorrection) < currentTime - 1e-6
    );
    if (prevEvents.length > 0) {
      const prev = prevEvents[prevEvents.length - 1];
      const t = getEventDisplayTime(prev, controls.showClockCorrection);
      setCurrentTime(t);
      handleSelectEvent(prev.event_id ?? null);
    }
  };

  const handleStepForward = () => {
    const nextEvents = filteredEvents.filter(
      (ev) => getEventDisplayTime(ev, controls.showClockCorrection) > currentTime + 1e-6
    );
    if (nextEvents.length > 0) {
      const next = nextEvents[0];
      const t = getEventDisplayTime(next, controls.showClockCorrection);
      setCurrentTime(t);
      handleSelectEvent(next.event_id ?? null);
    }
  };

  const handleSetPlaybackSpeed = (speed: number) => {
    setPlaybackSpeed(speed);
  };

  const handleSourceFilterChange = (value: string) => {
    if (value === "all") {
      setSourceFilter([]);
      return;
    }
    if (sourceFilter.includes(value)) {
      setSourceFilter(sourceFilter.filter((v) => v !== value));
    } else {
      setSourceFilter([...sourceFilter, value]);
    }
  };

  const handleEvidenceStatusFilterChange = (value: string) => {
    if (evidenceStatusFilter.includes(value)) {
      setEvidenceStatusFilter(evidenceStatusFilter.filter((v) => v !== value));
    } else {
      setEvidenceStatusFilter([...evidenceStatusFilter, value]);
    }
  };

  const handleSeverityFilterChange = (value: string) => {
    if (severityFilter.includes(value)) {
      setSeverityFilter(severityFilter.filter((v) => v !== value));
    } else {
      setSeverityFilter([...severityFilter, value]);
    }
  };

  const handleTimeRangeChange = (range: { start: number; end: number }) => {
    const safeStart = Math.max(0, Number.isFinite(range.start) ? range.start : 0);
    const safeEnd = Math.max(
      safeStart + 0.001,
      Number.isFinite(range.end) ? range.end : safeStart + 1
    );
    const nextRange = { start: safeStart, end: safeEnd };
    setTimeRange(nextRange);
    setControls((prev) => ({
      ...prev,
      zoom: 1,
      panOffsetS: 0,
      timeRange: nextRange,
    }));
  };

  const handleToggleClockDomains = () => {
    setControls((prev) => ({
      ...prev,
      showClockDomains: !prev.showClockDomains,
    }));
  };

  const handleToggleClockCorrection = () => {
    setControls((prev) => ({
      ...prev,
      showClockCorrection: !prev.showClockCorrection,
    }));
  };

  const handleAddBookmark = async () => {
    if (!incidentId) {
      notify("Select an incident before saving a bookmark", "warning");
      return;
    }
    const tsMs = Math.round(currentTime * 1000);
    const label =
      bookmarkLabel.trim() ||
      (currentEvent
        ? `t+${currentTime.toFixed(3)}s · ${currentEvent.event_id}`
        : `Frame +${currentTime.toFixed(3)}s`);
    addBookmark({
      label,
      timestamp_ms: tsMs,
      note: currentEvent?.message,
      color: "#f59e0b",
    });
    setBookmarkLabel("");
    notify(`Bookmarked "${label}"`, "success", 2500);
    try {
      await saveProject();
    } catch {
      // optimistic bookmark remains in store
    }
  };

  const handleExportTimeline = async () => {
    if (!incidentId) return;
    setLoading(true);
    try {
      const tl = await api.getTimeline(incidentId);
      const timelineStr = JSON.stringify(tl, null, 2);
      const blob = new Blob([timelineStr], { type: "application/json" });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `timeline-${incidentId}.json`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
      notify("Timeline exported successfully!", "success");
    } catch (e: any) {
      notify(e.message || "Failed to export timeline", "error");
    } finally {
      setLoading(false);
    }
  };

  const sourceTypes = useMemo(() => {
    const set = new Set<string>();
    events.forEach((ev) => {
      const src = ev.source_type ?? ev.lane ?? "unknown";
      if (src) set.add(src);
    });
    return Array.from(set).sort();
  }, [events]);

  const statusValues = useMemo(() => {
    const set = new Set<string>();
    events.forEach((ev) => {
      const status = ev.status ?? "";
      if (status) set.add(status);
    });
    return Array.from(set).sort();
  }, [events]);

  const severityValues = useMemo(() => {
    const set = new Set<string>();
    events.forEach((ev) => {
      const sev = ev.attributes?.severity?.toString();
      if (sev) set.add(sev);
    });
    return Array.from(set).sort();
  }, [events]);

  // Current selected event or event nearest scrubber position
  const currentEventIndex = useMemo(() => {
    if (selectedEventId) {
      const idx = filteredEvents.findIndex((ev) => ev.event_id === selectedEventId);
      if (idx >= 0) return idx;
    }
    let lastPastIdx = -1;
    for (let i = 0; i < filteredEvents.length; i++) {
      const t = getEventDisplayTime(filteredEvents[i], controls.showClockCorrection);
      if (t <= currentTime + 1e-6) {
        lastPastIdx = i;
      } else {
        break;
      }
    }
    if (lastPastIdx >= 0) return lastPastIdx;
    return filteredEvents.length > 0 ? 0 : -1;
  }, [filteredEvents, selectedEventId, currentTime, controls.showClockCorrection]);

  const currentEvent =
    currentEventIndex >= 0 ? filteredEvents[currentEventIndex] ?? null : null;
  const previousEvent =
    currentEventIndex > 0 ? filteredEvents[currentEventIndex - 1] ?? null : null;

  // A-B propagation caliper metrics
  const caliperMetrics = useMemo(() => {
    if (!caliperA || !caliperB) return null;
    const deltaS = caliperB.time - caliperA.time;
    const low = Math.min(caliperA.time, caliperB.time);
    const high = Math.max(caliperA.time, caliperB.time);
    let interveningCount = 0;
    let interveningErrors = 0;
    for (const ev of filteredEvents) {
      const t = getEventDisplayTime(ev, controls.showClockCorrection);
      if (t >= low - 1e-6 && t <= high + 1e-6) {
        interveningCount += 1;
        if (isEventFailure(ev)) interveningErrors += 1;
      }
    }
    return {
      deltaS,
      deltaMs: deltaS * 1000,
      interveningCount,
      interveningErrors,
      direction: deltaS >= 0 ? "A → B" : "B → A",
    };
  }, [caliperA, caliperB, filteredEvents, controls.showClockCorrection]);

  const timelineTrackRef = useRef<HTMLDivElement>(null);
  const fullDuration = Math.max(0.001, visibleWindow.fullEnd - visibleWindow.fullStart);
  const playheadPercent = Math.min(
    100,
    Math.max(
      0,
      ((currentTime - visibleWindow.viewStart) / visibleWindow.visibleSpan) * 100
    )
  );
  const isPlayheadInView =
    currentTime >= visibleWindow.viewStart - 1e-6 &&
    currentTime <= visibleWindow.viewEnd + 1e-6;

  const seekToClientX = useCallback(
    (clientX: number) => {
      if (!timelineTrackRef.current) return;
      const rect = timelineTrackRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const clickX = clientX - rect.left;
      const fraction = Math.min(1, Math.max(0, clickX / rect.width));
      const newTime =
        visibleWindow.viewStart + fraction * visibleWindow.visibleSpan;
      setCurrentTime(parseFloat(newTime.toFixed(3)));
      setSelectedEventId(null);
    },
    [visibleWindow]
  );

  const handlePointerDownTimeline = useCallback(
    (e: React.PointerEvent) => {
      if ((e.target as HTMLElement).closest("button[data-event-marker]")) {
        return;
      }
      seekToClientX(e.clientX);

      const handlePointerMove = (ev: PointerEvent) => {
        seekToClientX(ev.clientX);
      };

      const handlePointerUp = () => {
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", handlePointerUp);
      };

      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", handlePointerUp);
    },
    [seekToClientX]
  );

  const timeTicks = useMemo(
    () => computeNiceTicks(visibleWindow.viewStart, visibleWindow.viewEnd, 5),
    [visibleWindow.viewStart, visibleWindow.viewEnd]
  );

  const projectBookmarks = useMemo(
    () =>
      (activeProject?.bookmarks || []).filter(
        (bm) => typeof bm.timestamp_ms === "number" && Number.isFinite(bm.timestamp_ms)
      ),
    [activeProject?.bookmarks]
  );

  return (
    <div className="w-full space-y-5">
      {/* Header */}
      <PageHeader
        title="Timeline"
        ariaLabel="Reality Rewind"
        subtitle="Synchronized multi-source timeline reconstruction, clock-skew verification & causal interval caliper"
        breadcrumbs={[{ label: "Overview", href: "/" }, { label: "Timeline" }]}
        badge={
          <Badge tone={events.length > 0 ? "success" : "secondary"} dot={true}>
            {events.length} Synchronized Events ({fullDuration.toFixed(3)}s span)
          </Badge>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {incidentsList.length > 0 && (
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-[var(--color-fg-muted)] font-mono">
                  Incident:
                </span>
                <select
                  aria-label="Select active incident"
                  value={incidentId || incidentsList[0]?.id || ""}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    if (nextId) setIncidentId(nextId);
                  }}
                  className="h-8 max-w-[260px] truncate rounded-[var(--radius-sm)] bg-[var(--surface-tile)] shadow-[var(--elevation-tile)] px-2.5 py-1 text-xs font-mono text-[var(--color-fg-default)] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent-fg)]"
                >
                  {incidentsList.map((inc) => (
                    <option key={inc.id} value={inc.id}>
                      {inc.id} {inc.title ? `— ${inc.title}` : ""}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                if (incidentId) loadData(incidentId);
              }}
              disabled={loading || !incidentId}
              title="Refresh timeline data"
              leadingIcon={
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                />
              }
            >
              Refresh
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={handleOpenSampleBenchmark}
              aria-label="Open the workspace launcher to load the sample benchmark"
              leadingIcon={<Sparkles className="h-3.5 w-3.5" />}
            >
              Open Sample Benchmark
            </Button>
          </div>
        }
      />

      {deepLink.componentId && (
        <div
          role="status"
          className="flex flex-wrap items-start gap-3 rounded-[var(--radius-md)] border border-[var(--color-border-default)] bg-[var(--color-canvas-subtle)] px-4 py-3 text-xs"
        >
          <Search className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-fg-muted)]" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-[var(--color-fg-default)]">
              Opened for component{" "}
              <span className="font-mono">{deepLink.componentId}</span>
            </p>
            <p className="mt-0.5 leading-relaxed text-[var(--color-fg-muted)]">
              {deepLinkOutcome === "matched"
                ? "The timeline is positioned on the first event that names this component."
                : deepLinkOutcome === "text-only"
                  ? "No timeline event names this component directly. Its name has been loaded into the search box instead, so the events below are text matches rather than a mapped component lane."
                  : "Matching this component against the incident's events…"}
            </p>
          </div>
          <a
            href="/holographic-reconstruction"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--color-border-default)] bg-[var(--color-canvas-inset)] px-2.5 py-1.5 font-medium text-[var(--color-fg-default)] transition hover:bg-[var(--color-canvas-subtle)]"
          >
            <ArrowLeft className="h-3 w-3" />
            Back to reconstruction
          </a>
        </div>
      )}

      {error && (
        <Dialog
          open={true}
          onClose={() => setError(null)}
          title="Error"
          description={error}
          size="sm"
          footer={
            <Button variant="ghost" size="sm" onClick={() => setError(null)}>
              Dismiss
            </Button>
          }
        />
      )}

      {!incidentId && !loading && (
        <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-[var(--radius-md)] border border-[var(--color-border-default)] bg-[var(--color-canvas-subtle)] text-xs text-[var(--color-fg-muted)]">
          <span>
            No incident open. Choose one from the header dropdown, or open the
            workspace launcher to create an incident, resume a saved session, or
            start from the sample benchmark.
          </span>
        </div>
      )}

      <div className="space-y-5">
        {/* Controls Toolbar */}
        <Toolbar
          aria-label="Timeline controls"
          className="h-auto py-2.5 px-4 flex flex-wrap items-center justify-between gap-3 bg-[var(--color-canvas-inset)] border border-[var(--color-border-default)] rounded-[var(--radius-md)]"
        >
          {/* Playback Transport Cluster */}
          <ToolbarGroup
            aria-label="Playback controls"
            className="flex items-center gap-1"
          >
            <Tooltip content="Step Backward to previous event" position="bottom">
              <Button
                variant="ghost"
                size="sm"
                onClick={handleStepBack}
                aria-label="Step Backward"
                className="h-8 w-8 p-0 inline-flex items-center justify-center text-[var(--color-fg-muted)] hover:text-[var(--color-fg-default)]"
                leadingIcon={
                  <SkipBack className="h-4 w-4 shrink-0" aria-hidden="true" />
                }
              />
            </Tooltip>

            <Tooltip
              content={isPlaying ? "Playing timeline" : "Play timeline"}
              position="bottom"
            >
              <Button
                variant={isPlaying ? "primary" : "secondary"}
                size="sm"
                onClick={() => setIsPlaying(true)}
                disabled={loading || isPlaying}
                aria-label="Play"
                className="h-8 px-3 font-semibold text-xs inline-flex items-center gap-1.5"
                leadingIcon={
                  <Play className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                }
              >
                Play
              </Button>
            </Tooltip>

            <Tooltip
              content={
                isPlaying ? "Pause timeline playback" : "Timeline paused"
              }
              position="bottom"
            >
              <Button
                variant={isPlaying ? "danger" : "ghost"}
                size="sm"
                onClick={() => setIsPlaying(false)}
                disabled={loading || !isPlaying}
                aria-label="Pause"
                className="h-8 px-3 font-semibold text-xs inline-flex items-center gap-1.5"
                leadingIcon={<PauseIcon className="h-3.5 w-3.5 shrink-0" />}
              >
                Pause
              </Button>
            </Tooltip>

            <Tooltip content="Step Forward to next event" position="bottom">
              <Button
                variant="ghost"
                size="sm"
                onClick={handleStepForward}
                aria-label="Step Forward"
                className="h-8 w-8 p-0 inline-flex items-center justify-center text-[var(--color-fg-muted)] hover:text-[var(--color-fg-default)]"
                leadingIcon={
                  <SkipForward className="h-4 w-4 shrink-0" aria-hidden="true" />
                }
              />
            </Tooltip>

            <ToolbarItem className="ml-1">
              <Select
                aria-label="Playback speed"
                value={String(playbackSpeed)}
                onChange={(e) => handleSetPlaybackSpeed(Number(e.target.value))}
                className="w-20 h-8 text-xs font-mono"
                options={[
                  { value: "0.25", label: "0.25×" },
                  { value: "0.5", label: "0.5×" },
                  { value: "1", label: "1.0×" },
                  { value: "2", label: "2.0×" },
                  { value: "5", label: "5.0×" },
                ]}
              />
            </ToolbarItem>
          </ToolbarGroup>

          <ToolbarSeparator />

          {/* Actions & Failure Seek Cluster */}
          <ToolbarGroup
            aria-label="Timeline navigation actions"
            className="flex items-center gap-1.5"
          >
            <Tooltip
              content="Jump directly to first critical halt / safety trip"
              position="bottom"
            >
              <Button
                variant="outline"
                size="sm"
                onClick={handleJumpToFailure}
                aria-label="Jump to Failure"
                className="h-8 px-3 text-xs font-semibold inline-flex items-center gap-1.5 border-[var(--color-danger-fg)]/40 hover:bg-[var(--color-danger-muted)] text-[var(--color-danger-fg)]"
                leadingIcon={
                  <AlertTriangle
                    className="h-3.5 w-3.5 shrink-0 text-[var(--color-danger-fg)]"
                    aria-hidden="true"
                  />
                }
              >
                Jump to Failure
              </Button>
            </Tooltip>

            <Tooltip content="Export timeline as JSON" position="bottom">
              <Button
                variant="secondary"
                size="sm"
                onClick={handleExportTimeline}
                disabled={loading}
                aria-label="Export Timeline"
                className="h-8 px-3 text-xs font-medium inline-flex items-center gap-1.5"
                leadingIcon={
                  <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                }
              >
                {loading ? "Exporting..." : "Export"}
              </Button>
            </Tooltip>
          </ToolbarGroup>

          <ToolbarSeparator />

          {/* Viewport & Navigation Cluster */}
          <ToolbarGroup
            aria-label="Viewport controls"
            className="flex items-center gap-1"
          >
            <Tooltip content="Zoom Out" position="bottom">
              <Button
                variant="ghost"
                size="sm"
                onClick={handleZoomOut}
                disabled={controls.zoom <= 1}
                aria-label="Zoom Out"
                className="h-8 w-8 p-0 inline-flex items-center justify-center text-[var(--color-fg-muted)] hover:text-[var(--color-fg-default)]"
                leadingIcon={
                  <ZoomOut className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                }
              />
            </Tooltip>
            <span className="font-mono text-[11px] px-1.5 text-[var(--color-fg-muted)] tabular-nums">
              {controls.zoom.toFixed(1)}×
            </span>
            <Tooltip content="Zoom In (centered on playhead)" position="bottom">
              <Button
                variant="ghost"
                size="sm"
                onClick={handleZoomIn}
                disabled={controls.zoom >= 20}
                aria-label="Zoom In"
                className="h-8 w-8 p-0 inline-flex items-center justify-center text-[var(--color-fg-muted)] hover:text-[var(--color-fg-default)]"
                leadingIcon={
                  <ZoomIn className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                }
              />
            </Tooltip>
            <Tooltip content="Pan Left" position="bottom">
              <Button
                variant="ghost"
                size="sm"
                onClick={handlePanLeft}
                disabled={visibleWindow.clampedOffset <= 0}
                aria-label="Pan Left"
                className="h-8 w-8 p-0 inline-flex items-center justify-center text-[var(--color-fg-muted)] hover:text-[var(--color-fg-default)]"
                leadingIcon={
                  <ArrowLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                }
              />
            </Tooltip>
            <Tooltip content="Pan Right" position="bottom">
              <Button
                variant="ghost"
                size="sm"
                onClick={handlePanRight}
                disabled={visibleWindow.clampedOffset >= visibleWindow.maxOffset - 1e-6}
                aria-label="Pan Right"
                className="h-8 w-8 p-0 inline-flex items-center justify-center text-[var(--color-fg-muted)] hover:text-[var(--color-fg-default)]"
                leadingIcon={
                  <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                }
              />
            </Tooltip>
            <Tooltip content="Fit Incident to View" position="bottom">
              <Button
                variant="ghost"
                size="sm"
                onClick={handleFitIncident}
                aria-label="Fit Incident to View"
                className="h-8 px-2.5 text-xs font-medium inline-flex items-center gap-1 text-[var(--color-fg-muted)] hover:text-[var(--color-fg-default)]"
                leadingIcon={
                  <Maximize className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                }
              >
                Fit
              </Button>
            </Tooltip>
            <Tooltip content="Reset View & Calipers" position="bottom">
              <Button
                variant="ghost"
                size="sm"
                onClick={handleReset}
                aria-label="Reset View"
                className="h-8 w-8 p-0 inline-flex items-center justify-center text-[var(--color-fg-muted)] hover:text-[var(--color-fg-default)]"
                leadingIcon={
                  <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                }
              />
            </Tooltip>
          </ToolbarGroup>

          <ToolbarSeparator />

          {/* Diagnostics Toggles Cluster */}
          <ToolbarGroup
            aria-label="Diagnostics"
            className="flex items-center gap-1.5"
          >
            <Tooltip
              content="Toggle Clock Domain Comparison & Measured Skew Analysis"
              position="bottom"
            >
              <Button
                variant={controls.showClockDomains ? "primary" : "ghost"}
                size="sm"
                onClick={handleToggleClockDomains}
                aria-label="Toggle Clock Domain Comparison"
                className="h-8 px-2.5 text-xs font-medium inline-flex items-center gap-1.5"
                leadingIcon={
                  <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                }
              >
                Clock Domains {controls.showClockDomains ? "ON" : "OFF"}
              </Button>
            </Tooltip>
            <Tooltip
              content="Toggle between Calibrated Clocks (ON) and Raw Unaligned Clocks (OFF)"
              position="bottom"
            >
              <Button
                variant={controls.showClockCorrection ? "primary" : "ghost"}
                size="sm"
                onClick={handleToggleClockCorrection}
                aria-label="Toggle Clock Correction Visibility"
                className="h-8 px-2.5 text-xs font-medium inline-flex items-center gap-1.5"
                leadingIcon={
                  <Timer className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                }
              >
                Clock Correction {controls.showClockCorrection ? "ON" : "OFF"}
              </Button>
            </Tooltip>
          </ToolbarGroup>

          <ToolbarSeparator />

          {/* Time Range Window */}
          <ToolbarGroup
            aria-label="Time window"
            className="flex items-center gap-1.5"
          >
            <ToolbarTitle className="text-xs font-mono text-[var(--color-fg-muted)]">
              Window:
            </ToolbarTitle>
            <ToolbarItem>
              <div className="flex items-center gap-1 font-mono text-xs">
                <Input
                  type="number"
                  value={timeRange.start}
                  min={0}
                  step={0.001}
                  onChange={(e) =>
                    handleTimeRangeChange({
                      start: Number(e.target.value),
                      end: timeRange.end,
                    })
                  }
                  className="w-20 h-8 text-center font-mono text-xs"
                  placeholder="Start"
                  aria-label="Start time"
                />
                <span className="text-[var(--color-fg-muted)] px-0.5">→</span>
                <Input
                  type="number"
                  value={timeRange.end}
                  min={0}
                  step={0.001}
                  onChange={(e) =>
                    handleTimeRangeChange({
                      start: timeRange.start,
                      end: Number(e.target.value),
                    })
                  }
                  className="w-20 h-8 text-center font-mono text-xs"
                  placeholder="End"
                  aria-label="End time"
                />
              </div>
            </ToolbarItem>
          </ToolbarGroup>
        </Toolbar>

        {/* Synchronized Multi-Lane Reality Timeline */}
        <InstrumentPanel
          title="Synchronized Multi-Lane Reality Timeline"
          subtitle="Multi-source temporal registration, A–B propagation caliper & burst density"
        >
          <div className="space-y-4">
            {/* Top Telemetry, Caliper & Bookmark Bar */}
            <div className="p-3.5 rounded-[var(--radius-md)] bg-[var(--color-canvas-inset)] border border-[var(--color-border-default)] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3 font-mono text-xs">
                  <span className="font-semibold text-[var(--color-fg-muted)]">
                    VIEW:{" "}
                    <span className="text-[var(--color-fg-default)] tabular-nums">
                      +{visibleWindow.viewStart.toFixed(3)}s → +
                      {visibleWindow.viewEnd.toFixed(3)}s
                    </span>
                  </span>
                  <span className="text-[var(--color-border-default)]">|</span>
                  <span className="text-[var(--color-fg-muted)]">
                    SPAN:{" "}
                    <span className="text-[var(--color-accent-fg)] font-semibold tabular-nums">
                      {visibleWindow.visibleSpan.toFixed(3)}s
                    </span>
                    {controls.zoom > 1 && (
                      <span className="text-[var(--color-fg-subtle)] ml-1">
                        (of {fullDuration.toFixed(3)}s)
                      </span>
                    )}
                  </span>
                  {firstFailureEvent && (
                    <>
                      <span className="text-[var(--color-border-default)]">|</span>
                      <span className="text-[var(--color-danger-fg)] tabular-nums">
                        t − t_fault:{" "}
                        {(() => {
                          const tf = getEventDisplayTime(
                            firstFailureEvent,
                            controls.showClockCorrection
                          );
                          const delta = currentTime - tf;
                          return `${delta >= 0 ? "+" : ""}${delta.toFixed(3)}s`;
                        })()}
                      </span>
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {/* A-B Caliper Quick Controls */}
                  <Button
                    variant={caliperA ? "primary" : "outline"}
                    size="sm"
                    onClick={() =>
                      setCaliperA({
                        time: currentTime,
                        eventId: currentEvent?.event_id,
                        label: currentEvent?.event_id || `+${currentTime.toFixed(3)}s`,
                      })
                    }
                    className="h-7 px-2 text-[11px] font-mono"
                  >
                    Pin A ({caliperA ? `+${caliperA.time.toFixed(3)}s` : "set"})
                  </Button>
                  <Button
                    variant={caliperB ? "primary" : "outline"}
                    size="sm"
                    onClick={() =>
                      setCaliperB({
                        time: currentTime,
                        eventId: currentEvent?.event_id,
                        label: currentEvent?.event_id || `+${currentTime.toFixed(3)}s`,
                      })
                    }
                    className="h-7 px-2 text-[11px] font-mono"
                  >
                    Pin B ({caliperB ? `+${caliperB.time.toFixed(3)}s` : "set"})
                  </Button>
                  {(caliperA || caliperB) && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setCaliperA(null);
                        setCaliperB(null);
                      }}
                      aria-label="Clear A-B caliper"
                      className="h-7 px-1.5 text-[11px] font-mono text-[var(--color-fg-muted)]"
                    >
                      Clear A–B
                    </Button>
                  )}

                  <span className="text-[11px] font-mono uppercase text-[var(--color-fg-muted)] tracking-wider ml-1">
                    Playhead:
                  </span>
                  <span className="font-mono text-sm font-bold text-[var(--color-accent-fg)] bg-[var(--color-accent-muted)] px-2.5 py-0.5 rounded-[var(--radius-sm)] border border-[var(--color-accent-muted)] tabular-nums shadow-sm">
                    t = +{currentTime.toFixed(3)}s
                  </span>
                </div>
              </div>

              {/* A-B Propagation Caliper Readout Banner */}
              {caliperMetrics && (
                <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-2 rounded-[var(--radius-sm)] bg-[var(--color-canvas-subtle)] border border-[var(--color-accent-fg)]/30 font-mono text-xs">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="font-bold text-[var(--color-accent-fg)]">
                      CALIPER {caliperMetrics.direction}
                    </span>
                    <span className="text-[var(--color-fg-default)] tabular-nums">
                      Δt ={" "}
                      <strong>
                        {caliperMetrics.deltaS >= 0 ? "+" : ""}
                        {caliperMetrics.deltaS.toFixed(3)}s
                      </strong>{" "}
                      ({caliperMetrics.deltaMs >= 0 ? "+" : ""}
                      {caliperMetrics.deltaMs.toFixed(1)} ms)
                    </span>
                    <span className="text-[var(--color-fg-muted)]">
                      Window events:{" "}
                      <strong className="text-[var(--color-fg-default)]">
                        {caliperMetrics.interveningCount}
                      </strong>
                      {caliperMetrics.interveningErrors > 0 && (
                        <span className="text-[var(--color-danger-fg)] ml-1.5">
                          ({caliperMetrics.interveningErrors} fault/error)
                        </span>
                      )}
                    </span>
                  </div>
                  <span className="text-[11px] text-[var(--color-fg-subtle)]">
                    A: {caliperA?.label} · B: {caliperB?.label}
                  </span>
                </div>
              )}

              {/* Slider + Bookmark Frame Strip */}
              <div className="space-y-2">
                <Slider
                  min={visibleWindow.viewStart}
                  max={visibleWindow.viewEnd}
                  step={0.001}
                  value={Math.min(
                    visibleWindow.viewEnd,
                    Math.max(visibleWindow.viewStart, currentTime)
                  )}
                  onValueChange={(value: number) => {
                    setCurrentTime(value);
                    setSelectedEventId(null);
                  }}
                  aria-label="Timeline scrubber position"
                  className="w-full"
                  showValue={false}
                />

                {/* Persistent Frame Bookmark Bar */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex items-center gap-1.5 flex-1 min-w-[220px]">
                    <Input
                      type="text"
                      value={bookmarkLabel}
                      onChange={(e) => setBookmarkLabel(e.target.value)}
                      placeholder="Bookmark note at playhead..."
                      aria-label="Bookmark label"
                      size="sm"
                      className="h-7 max-w-[260px] text-xs font-mono"
                    />
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleAddBookmark()}
                      disabled={!incidentId}
                      className="h-7 px-2.5 text-xs font-medium inline-flex items-center gap-1"
                      leadingIcon={<Clock className="h-3 w-3 text-amber-400" />}
                    >
                      Bookmark Frame
                    </Button>
                  </div>

                  {projectBookmarks.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[10px] font-mono uppercase text-[var(--color-fg-muted)]">
                        Saved Bookmarks:
                      </span>
                      {projectBookmarks.map((bm) => {
                        const bmSec = (bm.timestamp_ms ?? 0) / 1000;
                        return (
                          <span
                            key={bm.id}
                            className="inline-flex items-center gap-1 rounded bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 text-[11px] font-mono text-amber-300"
                          >
                            <button
                              type="button"
                              onClick={() => setCurrentTime(parseFloat(bmSec.toFixed(3)))}
                              className="hover:underline cursor-pointer"
                              title={bm.note || `Seek to +${bmSec.toFixed(3)}s`}
                            >
                              +{bmSec.toFixed(3)}s · {bm.label}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                removeBookmark(bm.id);
                                void saveProject();
                              }}
                              aria-label={`Remove bookmark ${bm.label}`}
                              className="text-amber-400/70 hover:text-amber-200 cursor-pointer"
                            >
                              <Trash2 className="h-2.5 w-2.5" />
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Off-screen event indicators when zoomed */}
            {(offscreenCounts.before > 0 || offscreenCounts.after > 0) && (
              <div className="flex items-center justify-between px-3 py-1.5 rounded bg-[var(--color-canvas-subtle)] border border-[var(--color-border-default)] font-mono text-[11px] text-[var(--color-fg-muted)]">
                <span>
                  {offscreenCounts.before > 0
                    ? `◀ ${offscreenCounts.before} event(s) earlier than +${visibleWindow.viewStart.toFixed(3)}s`
                    : "At incident start"}
                </span>
                <span>
                  {offscreenCounts.after > 0
                    ? `${offscreenCounts.after} event(s) later than +${visibleWindow.viewEnd.toFixed(3)}s ▶`
                    : "At incident end"}
                </span>
              </div>
            )}

            {/* Unified Timeline Matrix Studio Canvas */}
            <div className="rounded-[var(--radius-md)] border border-[var(--color-border-default)] bg-[var(--color-canvas)] overflow-hidden shadow-sm">
              {/* Event & Error Burst Density Strip */}
              <div className="flex items-stretch border-b border-[var(--color-border-default)] bg-[var(--color-canvas-inset)] select-none">
                <div className="w-48 sm:w-56 shrink-0 px-3 py-1.5 border-r border-[var(--color-border-default)] flex items-center justify-between">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-[var(--color-fg-muted)]">
                    Burst Density
                  </span>
                  <span className="text-[10px] font-mono text-[var(--color-fg-subtle)]">
                    peak {densityBins.maxTotal}/bin
                  </span>
                </div>
                <div className="flex-1 h-7 px-2 py-1 flex items-end gap-[2px]">
                  {densityBins.bins.map((b, idx) => {
                    const heightPct =
                      b.total > 0
                        ? Math.max(18, Math.round((b.total / densityBins.maxTotal) * 100))
                        : 8;
                    const hasErrors = b.errors > 0;
                    return (
                      <div
                        key={idx}
                        style={{ height: `${heightPct}%` }}
                        title={`${b.total} event(s), ${b.errors} fault/error(s)`}
                        className={`flex-1 rounded-t-[1px] transition-all ${
                          hasErrors
                            ? "bg-red-500/80"
                            : b.total > 0
                              ? "bg-sky-400/50"
                              : "bg-[var(--color-border-muted)]/40"
                        }`}
                      />
                    );
                  })}
                </div>
              </div>

              {/* Master Time Ruler Header Row */}
              <div className="flex items-stretch border-b border-[var(--color-border-default)] bg-[var(--color-canvas-subtle)]/70 select-none">
                <div className="w-48 sm:w-56 shrink-0 px-3 py-2 border-r border-[var(--color-border-default)] flex items-center justify-between bg-[var(--color-canvas-inset)]">
                  <span className="text-[10px] font-mono font-bold tracking-wider text-[var(--color-fg-muted)] uppercase">
                    Signal Domain Lane
                  </span>
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--color-canvas-subtle)] text-[var(--color-fg-subtle)] border border-[var(--color-border-default)]">
                    {lanes.length} Lanes
                  </span>
                </div>

                <div
                  ref={timelineTrackRef}
                  onPointerDown={handlePointerDownTimeline}
                  className="flex-1 relative h-9 cursor-pointer select-none overflow-visible"
                >
                  {timeTicks.map((tick, i) => (
                    <div
                      key={i}
                      style={{ left: `${tick.percent}%` }}
                      className="absolute top-0 bottom-0 flex flex-col items-center -translate-x-1/2 pointer-events-none"
                    >
                      <span className="text-[10px] font-mono text-[var(--color-fg-muted)] pt-1 select-none font-medium tabular-nums">
                        {tick.label}
                      </span>
                      <div className="h-2 w-px bg-[var(--color-border-default)] mt-auto" />
                    </div>
                  ))}

                  {/* Saved Bookmark Flags on Ruler */}
                  {projectBookmarks.map((bm) => {
                    const bmSec = (bm.timestamp_ms ?? 0) / 1000;
                    if (
                      bmSec < visibleWindow.viewStart ||
                      bmSec > visibleWindow.viewEnd
                    )
                      return null;
                    const pct =
                      ((bmSec - visibleWindow.viewStart) /
                        visibleWindow.visibleSpan) *
                      100;
                    return (
                      <div
                        key={bm.id}
                        style={{ left: `${pct}%` }}
                        title={`Bookmark: ${bm.label} (+${bmSec.toFixed(3)}s)`}
                        className="absolute bottom-0 -translate-x-1/2 z-20 pointer-events-none"
                      >
                        <div className="px-1 py-0.2 bg-amber-500 text-black text-[8px] font-mono font-bold rounded-t leading-tight">
                          BM
                        </div>
                      </div>
                    );
                  })}

                  {/* Scrubber Playhead Badge Handle on the Ruler */}
                  {isPlayheadInView && (
                    <div
                      style={{ left: `${playheadPercent}%` }}
                      className="absolute top-0 bottom-0 -translate-x-1/2 z-30 pointer-events-none flex flex-col items-center"
                    >
                      <div className="px-1.5 py-0.5 bg-[var(--color-accent-fg)] text-[var(--color-canvas)] text-[9px] font-mono font-bold rounded shadow-md leading-none whitespace-nowrap">
                        +{currentTime.toFixed(3)}s
                      </div>
                      <div className="w-0 h-0 border-l-[4px] border-l-transparent border-r-[4px] border-r-transparent border-t-[4px] border-t-[var(--color-accent-fg)]" />
                    </div>
                  )}
                </div>
              </div>

              {/* Multi-Lane Grid Body */}
              <div
                onPointerDown={handlePointerDownTimeline}
                className="relative cursor-pointer divide-y divide-[var(--color-border-muted)] bg-[var(--color-canvas-inset)]"
              >
                {/* Background Vertical Grid Lines, Caliper Lines & Playhead */}
                <div className="absolute inset-y-0 left-48 sm:left-56 right-0 pointer-events-none z-0">
                  {timeTicks.map((tick, i) => (
                    <div
                      key={i}
                      style={{ left: `${tick.percent}%` }}
                      className="absolute inset-y-0 w-px border-l border-dashed border-[var(--color-border-default)]/30 -translate-x-1/2"
                    />
                  ))}

                  {/* Shaded Elapsed Replay Time Region */}
                  {isPlayheadInView && (
                    <div
                      style={{ width: `${playheadPercent}%` }}
                      className="absolute inset-y-0 left-0 bg-gradient-to-r from-[var(--color-accent-subtle)]/30 to-[var(--color-accent-subtle)]/10 border-r border-[var(--color-accent-fg)]/30 pointer-events-none"
                    />
                  )}

                  {/* Caliper A & B Vertical Lines */}
                  {caliperA &&
                    caliperA.time >= visibleWindow.viewStart &&
                    caliperA.time <= visibleWindow.viewEnd && (
                      <div
                        style={{
                          left: `${
                            ((caliperA.time - visibleWindow.viewStart) /
                              visibleWindow.visibleSpan) *
                            100
                          }%`,
                        }}
                        className="absolute inset-y-0 w-[1.5px] -ml-[0.75px] bg-amber-400/85 z-20"
                      >
                        <span className="absolute top-1 left-1 px-1 rounded bg-amber-400 text-black text-[9px] font-mono font-bold">
                          A
                        </span>
                      </div>
                    )}

                  {caliperB &&
                    caliperB.time >= visibleWindow.viewStart &&
                    caliperB.time <= visibleWindow.viewEnd && (
                      <div
                        style={{
                          left: `${
                            ((caliperB.time - visibleWindow.viewStart) /
                              visibleWindow.visibleSpan) *
                            100
                          }%`,
                        }}
                        className="absolute inset-y-0 w-[1.5px] -ml-[0.75px] bg-emerald-400/85 z-20"
                      >
                        <span className="absolute top-1 left-1 px-1 rounded bg-emerald-400 text-black text-[9px] font-mono font-bold">
                          B
                        </span>
                      </div>
                    )}

                  {/* Continuous Master Needle Line */}
                  {isPlayheadInView && (
                    <div
                      style={{ left: `${playheadPercent}%` }}
                      className="absolute inset-y-0 w-[2px] -ml-[1px] bg-[var(--color-accent-fg)] shadow-[0_0_8px_var(--color-accent-fg)] z-20 pointer-events-none"
                    />
                  )}
                </div>

                {/* Individual Lane Rows */}
                {lanes.map((lane) => {
                  const cfg = laneConfigs[lane.id] || {
                    name: lane.name,
                    color: lane.color,
                    badgeBg: "rgba(255,255,255,0.05)",
                    badgeBorder: "var(--color-border-default)",
                    badgeText: "var(--color-fg-muted)",
                    Icon: Zap,
                  };
                  const laneEvents = lane.events;
                  const activeInLane = laneEvents.filter(
                    (e) =>
                      getEventDisplayTime(e, controls.showClockCorrection) <=
                      currentTime + 1e-6
                  );

                  return (
                    <div
                      key={lane.id}
                      className="relative z-10 flex items-stretch min-h-[46px] hover:bg-[var(--color-canvas-subtle)]/40 transition-colors group"
                    >
                      {/* Left Lane Header */}
                      <div className="w-48 sm:w-56 shrink-0 px-3 py-2 border-r border-[var(--color-border-default)] bg-[var(--color-canvas)]/80 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <div
                            className="w-2.5 h-2.5 rounded-full shrink-0 shadow-sm"
                            style={{ backgroundColor: cfg.color }}
                          />
                          <span className="text-xs font-semibold text-[var(--color-fg-default)] truncate">
                            {lane.name}
                          </span>
                        </div>
                        <span
                          className={`text-[10px] font-mono px-1.5 py-0.5 rounded shrink-0 border ${
                            activeInLane.length > 0
                              ? "bg-[var(--color-accent-muted)] text-[var(--color-accent-fg)] border-[var(--color-accent-muted)] font-bold"
                              : "bg-[var(--color-canvas-subtle)] text-[var(--color-fg-subtle)] border-[var(--color-border-default)]"
                          }`}
                        >
                          {activeInLane.length}/{laneEvents.length}
                        </span>
                      </div>

                      {/* Right Track Area */}
                      <div className="flex-1 relative flex items-center px-2 min-h-[46px] overflow-hidden">
                        <div className="absolute left-2 right-2 h-[2px] bg-[var(--color-border-default)]/40 rounded-full" />

                        {laneEvents.map((evt, idx) => {
                          const evtTime = getEventDisplayTime(
                            evt,
                            controls.showClockCorrection
                          );
                          if (
                            evtTime < visibleWindow.viewStart - 1e-6 ||
                            evtTime > visibleWindow.viewEnd + 1e-6
                          ) {
                            return null;
                          }
                          const posPercent = Math.min(
                            100,
                            Math.max(
                              0,
                              ((evtTime - visibleWindow.viewStart) /
                                visibleWindow.visibleSpan) *
                                100
                            )
                          );
                          const isPast = evtTime <= currentTime + 1e-6;
                          const isCurrent = currentEvent?.event_id === evt.event_id;
                          const isError = isEventFailure(evt);

                          // Clock drift vector bar when calibrated vs raw differs >= 0.5ms
                          const hasRaw =
                            typeof evt.original_timestamp_s === "number" &&
                            !Number.isNaN(evt.original_timestamp_s);
                          const rawPct = hasRaw
                            ? Math.min(
                                100,
                                Math.max(
                                  0,
                                  (((evt.original_timestamp_s as number) -
                                    visibleWindow.viewStart) /
                                    visibleWindow.visibleSpan) *
                                    100
                                )
                              )
                            : posPercent;
                          const skewMs = hasRaw
                            ? ((evt.relative_timestamp_s ?? 0) -
                                (evt.original_timestamp_s as number)) *
                              1000
                            : 0;
                          const showDriftVector =
                            controls.showClockCorrection &&
                            hasRaw &&
                            Math.abs(skewMs) >= 0.5;

                          return (
                            <div key={evt.event_id ?? idx}>
                              {showDriftVector && (
                                <div
                                  style={{
                                    left: `${Math.min(rawPct, posPercent)}%`,
                                    width: `${Math.max(1, Math.abs(posPercent - rawPct))}%`,
                                  }}
                                  className="absolute top-1/2 -translate-y-1/2 h-[3px] bg-amber-400/60 pointer-events-none z-5"
                                />
                              )}
                              <Tooltip
                                content={
                                  <div className="space-y-1 text-left font-mono text-[11px] max-w-[280px]">
                                    <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-1">
                                      <span className="font-bold text-[var(--color-accent-fg)]">
                                        +{evtTime.toFixed(3)}s
                                      </span>
                                      <span className="uppercase text-[10px] text-[var(--color-fg-subtle)]">
                                        {evt.source_type ?? lane.id}
                                      </span>
                                    </div>
                                    <p className="font-sans text-xs text-white font-normal line-clamp-2">
                                      {evt.message}
                                    </p>
                                    {hasRaw && Math.abs(skewMs) >= 0.01 && (
                                      <div className="text-[10px] text-amber-300">
                                        Clock skew: {skewMs >= 0 ? "+" : ""}
                                        {skewMs.toFixed(2)} ms
                                      </div>
                                    )}
                                  </div>
                                }
                                position="top"
                              >
                                <button
                                  type="button"
                                  data-event-marker="true"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setCurrentTime(parseFloat(evtTime.toFixed(3)));
                                    handleSelectEvent(evt.event_id ?? null);
                                  }}
                                  style={{ left: `${posPercent}%` }}
                                  className={`absolute -translate-x-1/2 -translate-y-1/2 top-1/2 transition-all cursor-pointer z-10 ${
                                    isCurrent
                                      ? "scale-125 z-40 ring-2 ring-[var(--color-accent-fg)] ring-offset-2 ring-offset-[var(--color-canvas)]"
                                      : "hover:scale-125 hover:z-30"
                                  }`}
                                  aria-label={`Event at ${evtTime.toFixed(3)}s: ${evt.message}`}
                                >
                                  {isError ? (
                                    <div className="w-5 h-5 rounded-md bg-[var(--color-danger-emphasis)] text-[var(--color-fg-on-emphasis)] flex items-center justify-center shadow-[0_0_8px_rgba(248,81,73,0.8)] border border-[var(--color-danger-fg)]">
                                      <AlertTriangle className="h-3 w-3 stroke-[2.5]" />
                                    </div>
                                  ) : (
                                    <div
                                      className={`w-3.5 h-3.5 rounded-full border-2 border-[var(--color-canvas)] transition-colors shadow-sm ${
                                        isCurrent
                                          ? "bg-[var(--color-accent-fg)] ring-1 ring-white"
                                          : isPast
                                            ? "opacity-95"
                                            : "opacity-45 hover:opacity-100"
                                      }`}
                                      style={{
                                        backgroundColor: isCurrent
                                          ? "var(--color-accent-fg)"
                                          : cfg.color,
                                      }}
                                    />
                                  )}
                                </button>
                              </Tooltip>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Real Clock Alignment & Drift Diagnostics */}
            {(controls.showClockDomains || !controls.showClockCorrection) && (
              <div className="p-3.5 rounded-[var(--radius-md)] bg-[var(--color-canvas-subtle)] border border-[var(--color-border-default)] space-y-2.5 animate-fade-in text-xs font-mono">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-default)] pb-1.5">
                  <div className="flex items-center gap-2">
                    <Globe className="h-4 w-4 text-[var(--color-accent-fg)]" />
                    <span className="font-semibold text-[var(--color-fg-default)]">
                      Clock Domain Diagnostics & Measured Skew
                    </span>
                  </div>
                  <Badge
                    tone={controls.showClockCorrection ? "success" : "amber"}
                    dot
                    size="sm"
                  >
                    {controls.showClockCorrection
                      ? "Calibrated Timestamps Active"
                      : "Showing Raw Uncalibrated Clocks"}
                  </Badge>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 pt-1 text-[11px]">
                  <div className="flex justify-between p-2 rounded bg-[var(--color-canvas-inset)] border border-[var(--color-border-muted)]">
                    <span className="text-[var(--color-fg-muted)]">
                      Observed Domains:
                    </span>
                    <span className="text-[var(--color-fg-default)] font-semibold tabular-nums">
                      {clockDiagnostics.domainCount}{" "}
                      {clockDiagnostics.domainCount === 1 ? "domain" : "domains"}
                    </span>
                  </div>
                  <div className="flex justify-between p-2 rounded bg-[var(--color-canvas-inset)] border border-[var(--color-border-muted)]">
                    <span className="text-[var(--color-fg-muted)]">
                      Max / RMS Skew:
                    </span>
                    <span className="text-[var(--color-attention-fg)] font-semibold tabular-nums">
                      {clockDiagnostics.measuredEvents > 0
                        ? `${clockDiagnostics.maxAbsSkewMs.toFixed(2)} / ${clockDiagnostics.rmsSkewMs.toFixed(2)} ms`
                        : "0.00 ms (single ref)"}
                    </span>
                  </div>
                  <div className="flex justify-between p-2 rounded bg-[var(--color-canvas-inset)] border border-[var(--color-border-muted)]">
                    <span className="text-[var(--color-fg-muted)]">
                      Order Inversions:
                    </span>
                    <span
                      className={`font-semibold tabular-nums ${
                        clockDiagnostics.outOfOrderCount > 0
                          ? "text-[var(--color-danger-fg)]"
                          : "text-[var(--color-fg-default)]"
                      }`}
                    >
                      {clockDiagnostics.outOfOrderCount} events
                    </span>
                  </div>
                  <div className="flex justify-between p-2 rounded bg-[var(--color-canvas-inset)] border border-[var(--color-border-muted)]">
                    <span className="text-[var(--color-fg-muted)]">
                      Analysis Confidence:
                    </span>
                    <span className="text-[var(--color-success-fg)] font-semibold tabular-nums">
                      {clockDiagnostics.confidence !== null
                        ? `${(clockDiagnostics.confidence * 100).toFixed(1)}%`
                        : "N/A"}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* Signal Domains Legend */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[var(--color-border-default)] text-xs">
              <span className="text-[11px] font-mono uppercase tracking-wider text-[var(--color-fg-muted)] font-semibold">
                Signal Tracks:
              </span>
              <div className="flex flex-wrap gap-3">
                {Object.entries(laneConfigs).map(([id, cfg]) => (
                  <div key={id} className="flex items-center gap-1.5">
                    <div
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: cfg.color }}
                    />
                    <span className="text-[var(--color-fg-muted)] font-medium text-[11px]">
                      {cfg.name}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </InstrumentPanel>

        {/* Filters Bar */}
        <Toolbar
          bordered={false}
          aria-label="Timeline filters"
          className="px-0 py-2 gap-3 bg-transparent"
        >
          <ToolbarGroup>
            <ToolbarTitle className="text-xs">Search:</ToolbarTitle>
            <ToolbarItem>
              <Input
                type="text"
                placeholder="Search events..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                leftIcon={
                  <Search className="h-4 w-4 text-[var(--color-fg-muted)]" />
                }
                size="sm"
                className="w-64 h-8 text-xs"
                aria-label="Search events"
              />
            </ToolbarItem>
          </ToolbarGroup>

          <ToolbarSeparator />

          <ToolbarGroup>
            <ToolbarTitle className="text-xs">Source:</ToolbarTitle>
            <ToolbarItem>
              <div className="flex flex-wrap gap-1.5">
                {sourceTypes.map((src) => (
                  <Button
                    key={src}
                    variant={sourceFilter.includes(src) ? "primary" : "secondary"}
                    size="sm"
                    onClick={() => handleSourceFilterChange(src)}
                    className="h-7 px-2.5 text-xs font-mono"
                  >
                    {src}
                  </Button>
                ))}
              </div>
            </ToolbarItem>
          </ToolbarGroup>

          <ToolbarSeparator />

          <ToolbarGroup>
            <ToolbarTitle className="text-xs">Evidence Status:</ToolbarTitle>
            <ToolbarItem>
              <div className="flex flex-wrap gap-1.5">
                {statusValues.map((status) => (
                  <Button
                    key={status}
                    variant={
                      evidenceStatusFilter.includes(status) ? "primary" : "secondary"
                    }
                    size="sm"
                    onClick={() => handleEvidenceStatusFilterChange(status)}
                    className="h-7 px-2.5 text-xs font-mono"
                  >
                    {status}
                  </Button>
                ))}
              </div>
            </ToolbarItem>
          </ToolbarGroup>

          <ToolbarSeparator />

          <ToolbarGroup>
            <ToolbarTitle className="text-xs">Severity:</ToolbarTitle>
            <ToolbarItem>
              <div className="flex flex-wrap gap-1.5">
                {severityValues.map((sev) => (
                  <Button
                    key={sev}
                    variant={severityFilter.includes(sev) ? "primary" : "secondary"}
                    size="sm"
                    onClick={() => handleSeverityFilterChange(sev)}
                    className="h-7 px-2.5 text-xs font-mono"
                  >
                    {sev}
                  </Button>
                ))}
              </div>
            </ToolbarItem>
          </ToolbarGroup>
        </Toolbar>

        {/* Active Event Inspector */}
        <InstrumentPanel
          title="Active Event Inspector"
          subtitle="Selected event telemetry, inter-event deltas, and causal provenance"
        >
          {currentEvent ? (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--color-border-default)]">
                <div className="flex flex-wrap items-center gap-2.5">
                  <Badge
                    tone={
                      currentEvent.source_type === "deployment"
                        ? "primary"
                        : currentEvent.source_type === "configuration"
                          ? "secondary"
                          : currentEvent.source_type === "log"
                            ? "danger"
                            : currentEvent.source_type === "trace"
                              ? "amber"
                              : currentEvent.source_type === "metric"
                                ? "muted"
                                : currentEvent.source_type === "robotic"
                                  ? "accent"
                                  : currentEvent.source_type === "operator"
                                    ? "secondary"
                                    : currentEvent.source_type === "safety"
                                      ? "danger"
                                      : "primary"
                    }
                  >
                    {currentEvent.source_type ?? "Event"}
                  </Badge>
                  <span className="font-mono text-xs font-semibold text-[var(--color-accent-fg)] bg-[var(--color-accent-muted)] px-2 py-0.5 rounded-[var(--radius-sm)] border border-[var(--color-accent-muted)]">
                    t=+
                    {getEventDisplayTime(
                      currentEvent,
                      controls.showClockCorrection
                    ).toFixed(3)}
                    s
                  </span>
                  {previousEvent && (
                    <span className="font-mono text-xs text-[var(--color-fg-muted)]">
                      Δt prev: +
                      {(
                        (getEventDisplayTime(
                          currentEvent,
                          controls.showClockCorrection
                        ) -
                          getEventDisplayTime(
                            previousEvent,
                            controls.showClockCorrection
                          )) *
                        1000
                      ).toFixed(1)}
                      ms
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      setCaliperA({
                        time: getEventDisplayTime(
                          currentEvent,
                          controls.showClockCorrection
                        ),
                        eventId: currentEvent.event_id,
                        label: currentEvent.event_id || "Event A",
                      })
                    }
                    className="h-7 px-2 text-[11px] font-mono"
                  >
                    Set as A
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      setCaliperB({
                        time: getEventDisplayTime(
                          currentEvent,
                          controls.showClockCorrection
                        ),
                        eventId: currentEvent.event_id,
                        label: currentEvent.event_id || "Event B",
                      })
                    }
                    className="h-7 px-2 text-[11px] font-mono"
                  >
                    Set as B
                  </Button>
                  <Badge
                    tone={
                      isEventFailure(currentEvent)
                        ? "danger"
                        : getEventDisplayTime(
                              currentEvent,
                              controls.showClockCorrection
                            ) <= currentTime
                          ? "success"
                          : "muted"
                    }
                  >
                    {isEventFailure(currentEvent)
                      ? "HALT"
                      : getEventDisplayTime(
                            currentEvent,
                            controls.showClockCorrection
                          ) <= currentTime
                        ? "EXECUTED"
                        : "PENDING"}
                  </Badge>
                  {currentEvent.attributes?.reconstructed && (
                    <Badge tone="muted">RECONSTRUCTED</Badge>
                  )}
                </div>
              </div>

              <div>
                <h3 className="text-base font-semibold text-[var(--color-fg-default)] leading-snug">
                  {currentEvent.message}
                </h3>
                <p className="text-xs text-[var(--color-fg-muted)] font-mono mt-1 flex items-center gap-2">
                  <span>
                    Source:{" "}
                    <span className="text-[var(--color-fg-default)]/90 font-semibold">
                      {currentEvent.source ?? "in-memory"}
                    </span>
                  </span>
                  {currentEvent.event_id && (
                    <>
                      <span className="text-[var(--color-fg-muted)]">•</span>
                      <span>
                        ID:{" "}
                        <span className="text-[var(--color-accent-fg)]">
                          {currentEvent.event_id}
                        </span>
                      </span>
                    </>
                  )}
                </p>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {currentEvent.attributes &&
                  Object.keys(currentEvent.attributes).length > 0 && (
                    <div className="p-3.5 rounded-[var(--radius-md)] bg-[var(--color-canvas)]/40 border border-[var(--color-border-default)] space-y-2">
                      <p className="text-[11px] font-semibold text-[var(--color-fg-muted)] uppercase tracking-wider">
                        Event Telemetry Attributes
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs font-mono">
                        {Object.entries(currentEvent.attributes).map(([k, v]) => (
                          <div
                            key={k}
                            className="flex items-center justify-between border-b border-[var(--color-border-muted)] pb-1 gap-2"
                          >
                            <span className="text-[var(--color-fg-muted)] truncate">
                              {k}:
                            </span>
                            <span className="text-[var(--color-accent-fg)] truncate font-medium">
                              {String(v)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                <div className="space-y-4">
                  <div className="p-3.5 rounded-[var(--radius-md)] bg-[var(--color-canvas)]/40 border border-[var(--color-border-default)] space-y-2 text-xs">
                    <p className="text-[11px] font-semibold text-[var(--color-fg-muted)] uppercase tracking-wider mb-1">
                      Timing, Skew & Confidence
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="flex justify-between border-b border-[var(--color-border-muted)] pb-1">
                        <span className="text-[var(--color-fg-muted)]">
                          Calibrated Time:
                        </span>
                        <span className="font-mono text-[var(--color-fg-default)]">
                          {(currentEvent.relative_timestamp_s ?? 0).toFixed(3)}s
                        </span>
                      </div>
                      {currentEvent.original_timestamp_s !== undefined && (
                        <div className="flex justify-between border-b border-[var(--color-border-muted)] pb-1">
                          <span className="text-[var(--color-fg-muted)]">
                            Raw Clock Time:
                          </span>
                          <span className="font-mono text-[var(--color-fg-default)]">
                            {currentEvent.original_timestamp_s.toFixed(3)}s
                          </span>
                        </div>
                      )}
                      {currentEvent.original_timestamp_s !== undefined && (
                        <div className="flex justify-between border-b border-[var(--color-border-muted)] pb-1">
                          <span className="text-[var(--color-fg-muted)]">
                            Clock Skew:
                          </span>
                          <span className="font-mono text-amber-300">
                            {(
                              ((currentEvent.relative_timestamp_s ?? 0) -
                                currentEvent.original_timestamp_s) *
                              1000
                            ).toFixed(2)}{" "}
                            ms
                          </span>
                        </div>
                      )}
                      {firstFailureEvent && (
                        <div className="flex justify-between border-b border-[var(--color-border-muted)] pb-1">
                          <span className="text-[var(--color-fg-muted)]">
                            t − t_fault:
                          </span>
                          <span className="font-mono text-[var(--color-danger-fg)]">
                            {(() => {
                              const d =
                                getEventDisplayTime(
                                  currentEvent,
                                  controls.showClockCorrection
                                ) -
                                getEventDisplayTime(
                                  firstFailureEvent,
                                  controls.showClockCorrection
                                );
                              return `${d >= 0 ? "+" : ""}${d.toFixed(3)}s`;
                            })()}
                          </span>
                        </div>
                      )}
                      <div className="flex justify-between border-b border-[var(--color-border-muted)] pb-1">
                        <span className="text-[var(--color-fg-muted)]">
                          Uncertainty:
                        </span>
                        <span className="font-mono text-[var(--color-fg-default)]">
                          {(
                            (currentEvent.attributes?.uncertainty_ms ?? 0) / 1000
                          ).toFixed(3)}
                          s
                        </span>
                      </div>
                      <div className="flex justify-between border-b border-[var(--color-border-muted)] pb-1">
                        <span className="text-[var(--color-fg-muted)]">
                          Confidence:
                        </span>
                        <span className="font-mono text-[var(--color-success-fg)] font-semibold">
                          {(
                            currentEvent.attributes?.confidence ??
                            analysis?.confidence_score ??
                            1
                          ).toFixed(3)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {(currentEvent.supporting_artifact_ids?.length ||
                    currentEvent.contradicting_artifact_ids?.length) ? (
                    <div className="p-3.5 rounded-[var(--radius-md)] bg-[var(--color-canvas)]/40 border border-[var(--color-border-default)] space-y-2 text-xs">
                      <p className="text-[11px] font-semibold text-[var(--color-fg-muted)] uppercase tracking-wider">
                        Evidence Links
                      </p>
                      <div className="space-y-1.5">
                        {currentEvent.supporting_artifact_ids?.length && (
                          <div className="flex items-center gap-2">
                            <Check className="h-4 w-4 text-[var(--color-success-fg)] shrink-0" />
                            <span className="text-[var(--color-success-fg)] font-medium">
                              Supporting:
                            </span>
                            <span className="font-mono text-[var(--color-fg-default)]/90">
                              {currentEvent.supporting_artifact_ids.join(", ")}
                            </span>
                          </div>
                        )}
                        {currentEvent.contradicting_artifact_ids?.length && (
                          <div className="flex items-center gap-2">
                            <X className="h-4 w-4 text-[var(--color-danger-fg)] shrink-0" />
                            <span className="text-[var(--color-danger-fg)] font-medium">
                              Contradicting:
                            </span>
                            <span className="font-mono text-[var(--color-fg-default)]/90">
                              {currentEvent.contradicting_artifact_ids.join(", ")}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          ) : (
            <div className="py-8 text-center text-[var(--color-fg-muted)]">
              <Clock className="h-8 w-8 mx-auto mb-2 text-[var(--color-fg-muted)]/50" />
              <p className="text-sm font-medium">No event selected</p>
              <p className="text-xs text-[var(--color-fg-muted)]/70 mt-1">
                Click on an event in the timeline tracks or stream below to
                inspect its attributes.
              </p>
            </div>
          )}
        </InstrumentPanel>

        {/* Textual Event List (accessible) */}
        <InstrumentPanel
          title="Synchronized Chronological Event Stream"
          subtitle="Normalized multi-channel event sequence with inter-event & time-to-fault deltas"
        >
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex-1 min-w-[240px]">
                <Input
                  type="text"
                  placeholder="Search events, messages, sources..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  leftIcon={
                    <Search className="h-4 w-4 text-[var(--color-fg-muted)]" />
                  }
                  size="sm"
                  className="w-full font-mono text-xs h-8"
                  aria-label="Search events"
                />
              </div>
              <div className="flex items-center gap-3">
                <Select
                  aria-label="Filter by source lane"
                  value={sourceFilter.length > 0 ? sourceFilter[0] : "all"}
                  onChange={(e) => handleSourceFilterChange(e.target.value)}
                  className="w-40 h-8 text-xs"
                  options={[
                    { value: "all", label: "All Lanes" },
                    ...sourceTypes.map((src) => ({ value: src, label: src })),
                  ]}
                />
                <Badge tone={filteredEvents.length > 0 ? "primary" : "secondary"}>
                  {filteredEvents.length} Events
                </Badge>
              </div>
            </div>

            <div className="h-[460px] overflow-y-auto overflow-x-hidden rounded-[var(--radius-md)] border border-[var(--color-border-default)] bg-[var(--color-canvas)]/40 scrollbar-thin">
              <div className="sticky top-0 z-10 flex items-center gap-4 px-4 py-2.5 bg-[var(--color-canvas-inset)]/95 backdrop-blur border-b border-[var(--color-border-default)] text-[11px] font-semibold uppercase tracking-wider text-[var(--color-fg-muted)] font-mono select-none">
                <span className="w-24 shrink-0">Time</span>
                <span className="w-24 shrink-0">Δt / Fault</span>
                <span className="w-32 shrink-0">Lane / Type</span>
                <span className="w-32 shrink-0">Source</span>
                <span className="w-24 shrink-0">Status</span>
                <span className="flex-1 min-w-0">Message</span>
              </div>

              <ul
                role="list"
                className="divide-y divide-[var(--color-border-muted)] text-xs font-mono"
              >
                {filteredEvents.length === 0 ? (
                  <li
                    role="listitem"
                    className="p-12 text-center text-sm text-[var(--color-fg-muted)] font-sans"
                  >
                    No events match current filters.
                  </li>
                ) : (
                  filteredEvents.map((ev, idx) => {
                    const evtTime = getEventDisplayTime(
                      ev,
                      controls.showClockCorrection
                    );
                    const prevTime =
                      idx > 0
                        ? getEventDisplayTime(
                            filteredEvents[idx - 1],
                            controls.showClockCorrection
                          )
                        : evtTime;
                    const deltaPrevMs = (evtTime - prevTime) * 1000;
                    const faultDeltaS = firstFailureEvent
                      ? evtTime -
                        getEventDisplayTime(
                          firstFailureEvent,
                          controls.showClockCorrection
                        )
                      : null;
                    const isExecuted = evtTime <= currentTime + 1e-6;
                    const isSelected = currentEvent?.event_id === ev.event_id;
                    const isDanger = isEventFailure(ev);

                    return (
                      <li
                        key={ev.event_id ?? idx}
                        role="listitem"
                        onClick={() => {
                          setCurrentTime(parseFloat(evtTime.toFixed(3)));
                          handleSelectEvent(ev.event_id ?? null);
                        }}
                        className={`flex items-center gap-4 px-4 py-3 transition-colors cursor-pointer select-none ${
                          isSelected
                            ? "bg-[var(--color-accent-muted)] text-[var(--color-fg-default)] font-semibold ring-1 ring-inset ring-[var(--color-accent-fg)]/40"
                            : isExecuted
                              ? "hover:bg-[var(--color-canvas-subtle)] text-[var(--color-fg-default)]/90"
                              : "opacity-45 hover:opacity-85 text-[var(--color-fg-muted)]"
                        } ${isDanger ? "bg-[var(--color-danger-muted)] text-[var(--color-danger-fg)] hover:bg-[var(--color-danger-muted)]" : ""}`}
                      >
                        <div className="w-24 shrink-0">
                          <span className="text-[var(--color-accent-fg)] font-bold tabular-nums">
                            +{evtTime.toFixed(3)}s
                          </span>
                        </div>

                        <div className="w-24 shrink-0 text-[11px] tabular-nums">
                          <div className="text-[var(--color-fg-muted)]">
                            {idx === 0 ? "0.0ms" : `+${deltaPrevMs.toFixed(1)}ms`}
                          </div>
                          {faultDeltaS !== null && (
                            <div
                              className={
                                faultDeltaS >= 0
                                  ? "text-[var(--color-danger-fg)]"
                                  : "text-[var(--color-fg-subtle)]"
                              }
                            >
                              {faultDeltaS >= 0 ? "+" : ""}
                              {faultDeltaS.toFixed(2)}s
                            </div>
                          )}
                        </div>

                        <div className="w-32 shrink-0">
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-mono border border-[var(--color-border-default)] bg-[var(--color-canvas-subtle)] text-[var(--color-fg-default)]/80 truncate max-w-[124px]">
                            {ev.source_type ?? ev.lane ?? "system"}
                          </span>
                        </div>

                        <div className="w-32 shrink-0 truncate">
                          <span
                            className="text-xs text-[var(--color-fg-muted)] truncate block"
                            title={ev.source ?? "in-memory"}
                          >
                            {ev.source ?? "in-memory"}
                          </span>
                        </div>

                        <div className="w-24 shrink-0 flex items-center">
                          <Badge
                            tone={
                              isDanger
                                ? "danger"
                                : isExecuted
                                  ? "success"
                                  : "muted"
                            }
                          >
                            {isDanger ? "HALT" : isExecuted ? "EXECUTED" : "PENDING"}
                          </Badge>
                        </div>

                        <div className="flex-1 min-w-0 pr-2">
                          <span className="break-words leading-relaxed text-[var(--color-fg-default)]/90 block">
                            {ev.message}
                          </span>
                        </div>
                      </li>
                    );
                  })
                )}
              </ul>
            </div>
          </div>
        </InstrumentPanel>

        <div className="pt-4 border-t border-[var(--color-border-default)] flex flex-wrap justify-end gap-3">
          <Button
            variant="secondary"
            onClick={handleExportTimeline}
            disabled={loading}
            className="h-9 px-4 text-xs font-semibold"
          >
            {loading ? "Exporting..." : "Export Timeline (JSON)"}
          </Button>
        </div>
      </div>
    </div>
  );
}

export default function RealityRewind() {
  return (
    <AuthGate redirect="/reality-rewind" loadingLabel="Loading Reality Rewind...">
      <Suspense
        fallback={
          <div className="min-h-screen flex items-center justify-center bg-[var(--color-canvas)] p-4">
            <Loader2 className="h-8 w-8 animate-spin text-[var(--color-accent-fg)]" />
          </div>
        }
      >
        <DataErrorBoundary>
          <RealityRewindContent />
        </DataErrorBoundary>
      </Suspense>
    </AuthGate>
  );
}
