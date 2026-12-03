"""
Holographic Reconstruction Visualization - Generates data for visualization.

Produces structured data for:
- 3D bulk state rendering
- Causal graph visualization
- Boundary layer heatmaps
- Ambiguity region display
- Counterfactual comparison
- Multi-scale hierarchy display
"""

from __future__ import annotations

from dataclasses import dataclass, field, asdict
from typing import Any, Dict, List, Optional, Tuple
from enum import Enum
import json

import numpy as np

from .topology import SystemTopology
from .heu import BoundaryLayer
from .reconstruction import (
    HolographicReconstruction,
)
from .counterfactual import CounterfactualResult, Intervention
from .anomaly import AnomalyReport, AnomalySeverity


class VisualizationFormat(Enum):
    """Output formats for visualization."""

    JSON = "json"
    MERMAID = "mermaid"
    PLOTLY = "plotly"
    D3 = "d3"
    THREEJS = "threejs"


@dataclass
class VisualizationData:
    """Complete visualization data package."""

    incident_id: str
    timestamp_ns: int
    format: VisualizationFormat = VisualizationFormat.JSON

    # Bulk state
    bulk_nodes: List[Dict[str, Any]] = field(default_factory=list)
    bulk_edges: List[Dict[str, Any]] = field(default_factory=list)

    # Boundary layers
    boundary_layers: Dict[str, Dict[str, Any]] = field(default_factory=dict)

    # Multi-scale
    scale_hierarchy: List[Dict[str, Any]] = field(default_factory=list)

    # Ambiguity
    ambiguity_regions: List[Dict[str, Any]] = field(default_factory=list)

    # Counterfactual
    counterfactual: Optional[Dict[str, Any]] = None

    # Anomalies
    anomalies: List[Dict[str, Any]] = field(default_factory=list)

    # Metadata
    metadata: Dict[str, Any] = field(default_factory=dict)

    def to_json(self) -> str:
        """Serialize to JSON."""
        return json.dumps(asdict(self), default=str, indent=2)

    def save(self, path: str) -> None:
        """Save to file."""
        with open(path, "w") as f:
            f.write(self.to_json())


# ---------------------------------------------------------------------------
# Evidence provenance
#
# A reconstruction is only as trustworthy as the telemetry it was inverted
# from. Requests for an incident whose bundle was absent used to silently
# produce a reconstructed *fictional* system, and the UI presented it with no
# indication that nothing real had been read (production survey report §5,
# "Sparse Bundle Resilience"). The provenance record below travels with every
# visualization payload so that distinction is impossible to lose.
# ---------------------------------------------------------------------------

DATA_SOURCE_VERIFIED = "verified_bundle"
DATA_SOURCE_SYNTHETIC = "synthetic_fallback"

#: Below this many parsed timeline events a bundle is reported as sparse. It
#: is a heuristic, not a physical constant: the point is that a bundle with a
#: handful of events cannot constrain a causal ordering, and the engineer
#: should be told that rather than shown a confident-looking graph.
SPARSE_TIMELINE_EVENT_THRESHOLD = 50

#: What goes unobserved when a given boundary layer is absent — used to turn a
#: bare list of missing layer names into a statement of what the engineer
#: cannot conclude.
LAYER_BLIND_SPOTS: Dict[str, str] = {
    BoundaryLayer.APPLICATION_LOG.value: "error semantics and failure mode",
    BoundaryLayer.INFRASTRUCTURE_LOG.value: "host-level resource contention",
    BoundaryLayer.DISTRIBUTED_TRACE.value: "causal ordering between components",
    BoundaryLayer.METRICS_EXPORT.value: "resource saturation and latency spread",
    BoundaryLayer.NETWORK_FLOW.value: "packet loss and bandwidth between components",
    BoundaryLayer.CONFIG_STATE.value: "configuration drift from the deployment baseline",
    BoundaryLayer.DEPLOYMENT_EVENT.value: "version transitions and rollback boundaries",
}


def default_provenance() -> Dict[str, Any]:
    """Provenance of a reconstruction with no evidence record attached.

    Deliberately pessimistic. Absent an explicit statement, a payload is
    described as an unverified synthetic reconstruction rather than left
    unlabelled, so a call site that forgets to pass provenance degrades into a
    visible warning instead of a silent falsehood.

    The warning is included rather than left empty on purpose. A mute
    ``provenance_warnings: []`` paired with ``synthetic_fallback`` is honest
    only for as long as every consumer branches on ``data_source``; any
    consumer that renders warnings instead of the source would show a
    fabricated graph with nothing to read. The code below states what actually
    happened — that the record was never written — rather than claiming a
    bundle search that never ran.
    """
    return {
        "data_source": DATA_SOURCE_SYNTHETIC,
        "bundle_found": False,
        "bundle_path": None,
        "bundle_search_paths": [],
        "timeline_event_count": 0,
        "observed_boundary_layers": [],
        "missing_boundary_layers": [],
        "undeclared_boundary_layers": sorted(layer.value for layer in BoundaryLayer),
        "provenance_warnings": [
            {
                "code": "PROVENANCE_NOT_RECORDED",
                "severity": "critical",
                "message": (
                    "This reconstruction was served without an evidence record, "
                    "so nothing is known about which incident bundle it came "
                    "from."
                ),
                "impact": (
                    "The payload is treated as synthetic. Absent a provenance "
                    "record there is no evidence that the graph on screen "
                    "describes the selected system at all."
                ),
                "remediation": (
                    "This is a server-side defect: the reconstruction endpoint "
                    "must pass `provenance=` into the visualization generator."
                ),
            }
        ],
    }


def summarize_boundary_coverage(
    reconstruction: HolographicReconstruction,
) -> Tuple[List[str], List[str]]:
    """Split the observed boundary layers from the never-observed ones.

    The second element is the complement of :class:`BoundaryLayer` — the
    dimensions this reconstruction never read *anywhere*. It answers "how much
    of the modelled telemetry surface was actually seen", which is the honest
    denominator for a coverage statement.

    It is deliberately *not* the deficiency list. See
    :func:`scoped_boundary_layer_gaps` for that: a system that never declared
    ``network_flow`` in its topology has not failed to deliver it, so counting
    it as a missing layer would report a sparse bundle where none exists. Only
    the declared-but-unobserved set is a real deficiency.
    """
    observed: set = set()

    # Preferred source: the per-component layer index the reconstruction
    # builds while fusing evidence.
    for layers in (getattr(reconstruction, "observed_layers", None) or {}).values():
        for layer in layers or []:
            observed.add(str(getattr(layer, "value", layer)))

    # Fallback for reconstructions that populate only the raw HEU group
    # (hand-built fixtures, older call sites).
    if not observed:
        for heus in (getattr(reconstruction, "observed_heus", None) or {}).values():
            for heu in heus or []:
                layer = getattr(heu, "boundary_layer", None)
                if layer is not None:
                    observed.add(str(getattr(layer, "value", layer)))

    undeclared = sorted(
        layer.value for layer in BoundaryLayer if layer.value not in observed
    )
    return sorted(observed), undeclared


def scoped_boundary_layer_gaps(
    reconstruction: HolographicReconstruction,
) -> List[str]:
    """Layers the topology declared that the bundle delivered no evidence for.

    This is the genuine deficiency signal, and it is scoped per component
    (``"<component>.<layer>"``) because that is how it is computed — see
    ``integration.py``, where ``_missing_layers`` diffs each component's
    declared layers against the ones actually observed.

    Returns an empty list when the reconstruction carries no scoped record,
    which is the honest answer: without a declaration there is no way to tell
    an undelivered layer from one that was never expected, and inventing a
    deficiency would be worse than reporting none.
    """
    scoped = getattr(reconstruction, "missing_boundary_layers", None) or []
    return sorted(str(entry) for entry in scoped)


def _layer_name(entry: str) -> str:
    """``"payment-svc.network_flow"`` -> ``"network_flow"`` for blind-spot lookup."""
    return entry.rsplit(".", 1)[-1]


def build_provenance(
    *,
    bundle_found: bool,
    bundle_path: Optional[str] = None,
    bundle_search_paths: Optional[List[str]] = None,
    timeline_event_count: int = 0,
    observed_boundary_layers: Optional[List[str]] = None,
    missing_boundary_layers: Optional[List[str]] = None,
    undeclared_boundary_layers: Optional[List[str]] = None,
    synthetic_seed: Optional[int] = None,
    synthetic_incident_type: Optional[str] = None,
) -> Dict[str, Any]:
    """Build the provenance record for a visualization payload.

    Emits both the raw facts and the human-readable warnings derived from
    them, so every consumer (UI banner, API client, report export) renders the
    same explanation instead of each re-deriving its own.

    ``missing_boundary_layers`` and ``undeclared_boundary_layers`` are kept
    distinct because they support opposite conclusions:

    * *missing* — the topology declared this layer and the bundle delivered
      nothing for it. A real deficiency, and the only thing that warrants
      telling an engineer to go export more telemetry.
    * *undeclared* — the layer was never observed anywhere. A limitation of
      what this incident can support, but declaring a layer you never
      instrumented is not a bundle defect. Reported as a fact, never as a
      demand.

    Collapsing the two (as an earlier revision did, by deriving "missing" from
    the 7-value enum complement) told every system that models only logs and
    metrics that it had five missing layers — a fabricated sparseness signal on
    a perfectly complete bundle.
    """
    observed = sorted(observed_boundary_layers or [])
    missing = sorted(missing_boundary_layers or [])
    undeclared = sorted(undeclared_boundary_layers or [])
    warnings: List[Dict[str, str]] = []

    if not bundle_found:
        warnings.append(
            {
                "code": "BUNDLE_NOT_FOUND",
                "severity": "critical",
                "message": (
                    "No incident bundle was found on disk, so this "
                    "reconstruction describes a synthetic incident and NOT the "
                    "system you selected."
                ),
                "impact": (
                    "Every component, edge, metric and ambiguity region below "
                    "is generated from a fixed synthetic scenario. It cannot "
                    "be used to diagnose the real incident."
                ),
                "remediation": (
                    "Ingest the incident's evidence bundle (logs, traces, "
                    "metrics, config snapshot, deployment history) and re-run "
                    "the reconstruction."
                ),
            }
        )
    else:
        if timeline_event_count == 0:
            warnings.append(
                {
                    "code": "BUNDLE_HAS_NO_TIMELINE",
                    "severity": "critical",
                    "message": (
                        "The incident bundle was found but yielded no timeline "
                        "events, so causal ordering could not be derived."
                    ),
                    "impact": (
                        "Causal edges come from the declared topology only; "
                        "the sequence of what happened when is unavailable."
                    ),
                    "remediation": (
                        "Check that the bundle contains parseable JSONL logs, "
                        "plain logs, traces or metrics CSVs, and that the "
                        "manifest's evidence paths match the files on disk."
                    ),
                }
            )
        elif timeline_event_count < SPARSE_TIMELINE_EVENT_THRESHOLD:
            warnings.append(
                {
                    "code": "BUNDLE_TIMELINE_SPARSE",
                    "severity": "warning",
                    "message": (
                        f"Only {timeline_event_count} timeline events were "
                        "parsed from the bundle."
                    ),
                    "impact": (
                        "Fewer evidence units reach the inversion, which "
                        "widens ambiguity regions and lowers reconstruction "
                        "confidence."
                    ),
                    "remediation": (
                        "Widen the capture window, or add the missing "
                        "telemetry exports listed below."
                    ),
                }
            )

        if missing:
            blind_spots = ", ".join(
                LAYER_BLIND_SPOTS.get(_layer_name(entry), _layer_name(entry))
                for entry in missing[:3]
            )
            warnings.append(
                {
                    "code": "BOUNDARY_LAYERS_MISSING",
                    "severity": "warning" if observed else "critical",
                    "message": (
                        f"{len(missing)} declared telemetry "
                        f"{'layer' if len(missing) == 1 else 'layers'} delivered "
                        f"no evidence: {', '.join(missing)}."
                    ),
                    "impact": (
                        f"These are dimensions the incident's own topology "
                        f"expects to be observable, so their absence is a gap "
                        f"in the bundle rather than a limit of the system. "
                        f"Blind spots include: {blind_spots}."
                    ),
                    "remediation": (
                        "Export the listed layers for the named components into "
                        "the bundle to narrow the ambiguity regions reported "
                        "below."
                    ),
                }
            )
        elif undeclared:
            # Only worth saying when nothing worse is true. This is a coverage
            # fact, not a defect, so it never escalates past info and asks for
            # nothing.
            blind_spots = ", ".join(
                LAYER_BLIND_SPOTS.get(layer, layer) for layer in undeclared[:3]
            )
            warnings.append(
                {
                    "code": "BOUNDARY_LAYERS_UNDECLARED",
                    "severity": "info",
                    "message": (
                        f"{len(undeclared)} of the {len(BoundaryLayer)} modelled "
                        f"telemetry dimensions were not observed anywhere in "
                        f"this incident: {', '.join(undeclared)}."
                    ),
                    "impact": (
                        f"Nothing this bundle was supposed to contain is "
                        f"missing; these dimensions simply were not part of the "
                        f"incident's telemetry surface, so the reconstruction "
                        f"cannot speak to them. Blind spots include: "
                        f"{blind_spots}."
                    ),
                    "remediation": (
                        "No action required for this incident. To widen future "
                        "coverage, enable these exporters for the affected "
                        "components."
                    ),
                }
            )

    record: Dict[str, Any] = {
        "data_source": DATA_SOURCE_VERIFIED if bundle_found else DATA_SOURCE_SYNTHETIC,
        "bundle_found": bundle_found,
        "bundle_path": bundle_path,
        "bundle_search_paths": list(bundle_search_paths or []),
        "timeline_event_count": timeline_event_count,
        "synthetic_seed": synthetic_seed,
        "synthetic_incident_type": synthetic_incident_type,
        "provenance_warnings": warnings,
    }

    # Boundary-layer facts are emitted only when the caller actually supplied
    # them. `VisualizationDataGenerator.generate` treats an absent key as "the
    # caller did not pin this" and derives it from the reconstruction, so
    # emitting a placeholder empty list here would silently suppress that
    # derivation and report zero coverage for a fully instrumented incident.
    if observed_boundary_layers is not None:
        record["observed_boundary_layers"] = observed
    if missing_boundary_layers is not None:
        record["missing_boundary_layers"] = missing
    if undeclared_boundary_layers is not None:
        record["undeclared_boundary_layers"] = undeclared

    return record


class VisualizationDataGenerator:
    """
    Generates visualization data from holographic reconstruction.

    Produces data structures optimized for different visualization backends.
    """

    def __init__(
        self,
        topology: SystemTopology,
        incident_id: str = "",
        timestamp_ns: int = 0,
    ):
        self.topology = topology
        self.incident_id = incident_id
        self.timestamp_ns = timestamp_ns

        # Color schemes
        self.severity_colors = {
            AnomalySeverity.INFO: "#6b7280",
            AnomalySeverity.LOW: "#f59e0b",
            AnomalySeverity.MEDIUM: "#f97316",
            AnomalySeverity.HIGH: "#ef4444",
            AnomalySeverity.CRITICAL: "#7f1d1d",
        }

        self.component_colors = {
            "service": "#3b82f6",
            "database": "#8b5cf6",
            "cache": "#06b6d4",
            "gateway": "#ec4899",
            "message_queue": "#84cc16",
        }

        self.layer_colors: Dict[Any, str] = {
            BoundaryLayer.APPLICATION_LOG: "#10b981",
            BoundaryLayer.APPLICATION_LOG.value: "#10b981",
            BoundaryLayer.METRICS_EXPORT: "#3b82f6",
            BoundaryLayer.METRICS_EXPORT.value: "#3b82f6",
            BoundaryLayer.DISTRIBUTED_TRACE: "#8b5cf6",
            BoundaryLayer.DISTRIBUTED_TRACE.value: "#8b5cf6",
            BoundaryLayer.NETWORK_FLOW: "#f59e0b",
            BoundaryLayer.NETWORK_FLOW.value: "#f59e0b",
            BoundaryLayer.INFRASTRUCTURE_LOG: "#6b7280",
            BoundaryLayer.INFRASTRUCTURE_LOG.value: "#6b7280",
        }

    def generate(
        self,
        reconstruction: HolographicReconstruction,
        counterfactual: Optional[CounterfactualResult] = None,
        anomalies: Optional[AnomalyReport] = None,
        scale_results: Optional[Dict] = None,
        provenance: Optional[Dict[str, Any]] = None,
    ) -> VisualizationData:
        """
        Generate complete visualization data.

        Args:
            reconstruction: Main reconstruction
            counterfactual: Optional counterfactual result
            anomalies: Optional anomaly report
            scale_results: Optional multi-scale results
            provenance: Optional evidence-provenance record. Callers that
                resolved a real incident bundle must supply
                ``build_provenance(...)``; callers that fell back to synthetic
                data must supply the synthetic variant. Anything not supplied
                defaults to the *synthetic* description — the visualization
                must never claim to be bundle-backed by omission.

        Returns:
            VisualizationData with all visualization-ready structures
        """
        viz = VisualizationData(
            incident_id=self.incident_id or reconstruction.incident_id,
            timestamp_ns=self.timestamp_ns or reconstruction.reconstruction_timestamp_ns,
        )

        # Generate bulk state visualization
        viz.bulk_nodes = self._generate_bulk_nodes(reconstruction)
        viz.bulk_edges = self._generate_bulk_edges(reconstruction)

        # Generate boundary layer heatmaps
        viz.boundary_layers = self._generate_boundary_layers(reconstruction)

        # Generate multi-scale hierarchy
        if scale_results:
            viz.scale_hierarchy = self._generate_scale_hierarchy(scale_results)

        # Generate ambiguity regions
        viz.ambiguity_regions = self._generate_ambiguity_regions(reconstruction)

        # Generate counterfactual comparison
        if counterfactual:
            viz.counterfactual = self._generate_counterfactual(counterfactual)

        # Generate anomalies
        if anomalies:
            viz.anomalies = [a.to_dict() for a in anomalies.anomalies]

        # Metadata. The provenance block comes FIRST so an explicit record
        # always wins over the defaults, and the defaults are the pessimistic
        # ones: an unlabelled reconstruction is reported as synthetic, never
        # as verified.
        fault_diagnostics = self._compute_fault_diagnostics(
            viz.bulk_nodes,
            viz.bulk_edges,
            viz.anomalies,
            viz.ambiguity_regions,
        )
        viz.metadata = {
            **default_provenance(),
            "overall_fidelity": reconstruction.overall_fidelity,
            "boundary_residual": reconstruction.boundary_residual,
            "num_components": len(reconstruction.reconstructed_services),
            "num_ambiguity_regions": len(reconstruction.ambiguity_regions),
            "time_window_ns": reconstruction.time_window_ns,
            "generation_timestamp_ns": self.timestamp_ns,
            "fault_diagnostics": fault_diagnostics,
        }
        if provenance:
            viz.metadata.update(provenance)

        # The boundary-layer summary is derived from the reconstruction itself
        # when the caller did not pin it explicitly — it is the single most
        # useful "is this bundle sparse?" signal, so it must not depend on the
        # caller remembering to compute it.
        #
        # Coverage (observed/undeclared) and deficiency (scoped missing) are
        # derived independently: a caller may legitimately pin the scoped gaps
        # — it knows the declaration — while leaving coverage to be read off
        # the reconstruction.
        if not provenance or "observed_boundary_layers" not in provenance:
            observed, undeclared = summarize_boundary_coverage(reconstruction)
            viz.metadata["observed_boundary_layers"] = observed
            viz.metadata["undeclared_boundary_layers"] = undeclared
        if not provenance or "missing_boundary_layers" not in provenance:
            viz.metadata["missing_boundary_layers"] = scoped_boundary_layer_gaps(
                reconstruction
            )

        return viz

    def _generate_bulk_nodes(
        self,
        reconstruction: HolographicReconstruction,
    ) -> List[Dict[str, Any]]:
        """Generate 3D bulk node data."""
        nodes = []

        for comp_name, state in reconstruction.reconstructed_services.items():
            comp = self.topology.components.get(comp_name)
            if not comp:
                continue

            # Compute 3D position based on topology
            pos = self._compute_3d_position(comp_name)

            # Node size based on load
            size = 10 + (state.cpu_usage + state.memory_usage) * 30

            # Color based on health
            health = max(0.0, min(1.0, 1.0 - max(state.cpu_usage, state.memory_usage, min(1.0, state.error_rate))))
            color = self._health_to_color(health)

            node = {
                "id": comp_name,
                "name": comp_name,
                "type": comp.component_type,
                "position": pos,
                "size": size,
                "color": color,
                "health": health,
                "metrics": {
                    "cpu_usage": state.cpu_usage,
                    "memory_usage": state.memory_usage,
                    "network_usage": state.network_usage,
                    "error_rate": state.error_rate,
                    "latency_p99_ms": state.latency_p99_ms,
                },
                "confidence": state.confidence,
                "config_changed": state.config_changed_recently,
            }
            nodes.append(node)

        return nodes

    def _generate_bulk_edges(
        self,
        reconstruction: HolographicReconstruction,
    ) -> List[Dict[str, Any]]:
        """Generate 3D bulk edge data (causal dependencies)."""
        edges = []

        for edge in self.topology.causal_edges:
            if (
                edge.source in reconstruction.reconstructed_services
                and edge.target in reconstruction.reconstructed_services
            ):
                src_state = reconstruction.reconstructed_services[edge.source]
                tgt_state = reconstruction.reconstructed_services[edge.target]

                # Edge thickness based on interaction strength
                thickness = 1 + (src_state.cpu_usage + tgt_state.cpu_usage) * 3

                # Edge color based on health of connection
                if src_state.error_rate > 0.1 or tgt_state.error_rate > 0.1:
                    color = "#ef4444"
                elif src_state.cpu_usage > 0.8 or tgt_state.cpu_usage > 0.8:
                    color = "#f97316"
                else:
                    color = "#94a3b8"

                edge_data = {
                    "source": edge.source,
                    "target": edge.target,
                    "type": "causal",
                    "thickness": thickness,
                    "color": color,
                    "latency_ms": edge.latency_ms,
                    "source_health": max(
                        0.0,
                        min(
                            1.0,
                            1.0
                            - max(
                                src_state.cpu_usage,
                                src_state.memory_usage,
                                min(1.0, src_state.error_rate),
                            ),
                        ),
                    ),
                    "target_health": max(
                        0.0,
                        min(
                            1.0,
                            1.0
                            - max(
                                tgt_state.cpu_usage,
                                tgt_state.memory_usage,
                                min(1.0, tgt_state.error_rate),
                            ),
                        ),
                    ),
                }
                edges.append(edge_data)

        # Add network edges if available
        if reconstruction.reconstructed_network:
            for (src, dst), net_edge in reconstruction.reconstructed_network.edges.items():
                edge_data = {
                    "source": src,
                    "target": dst,
                    "type": "network",
                    "thickness": 2,
                    "color": "#06b6d4",
                    "latency_ms": net_edge.latency_ms,
                    "loss_rate": net_edge.loss_rate,
                    "bandwidth_mbps": net_edge.bandwidth_mbps,
                }
                edges.append(edge_data)

        return edges

    def _compute_fault_diagnostics(
        self,
        bulk_nodes: List[Dict[str, Any]],
        bulk_edges: List[Dict[str, Any]],
        anomalies: List[Dict[str, Any]],
        ambiguity_regions: List[Dict[str, Any]],
    ) -> Dict[str, Any]:
        """Compute graph-theoretic root-cause ranking and fault propagation paths."""
        degraded_threshold = 0.75
        critical_threshold = 0.40

        nodes_by_id: Dict[str, Dict[str, Any]] = {
            str(n["id"]): n for n in bulk_nodes if isinstance(n, dict) and n.get("id")
        }
        outgoing: Dict[str, List[Tuple[str, float]]] = {nid: [] for nid in nodes_by_id}
        incoming: Dict[str, List[str]] = {nid: [] for nid in nodes_by_id}
        seen_edges: set[Tuple[str, str]] = set()

        for edge in bulk_edges:
            if not isinstance(edge, dict):
                continue
            src = str(edge.get("source", ""))
            tgt = str(edge.get("target", ""))
            if src in nodes_by_id and tgt in nodes_by_id and src != tgt and (src, tgt) not in seen_edges:
                seen_edges.add((src, tgt))
                lat = float(edge.get("latency_ms", 0.0) or 0.0)
                outgoing[src].append((tgt, lat))
                incoming[tgt].append(src)

        anomalies_by_comp: Dict[str, List[Dict[str, Any]]] = {nid: [] for nid in nodes_by_id}
        for anom in anomalies or []:
            if not isinstance(anom, dict):
                continue
            comp = str(anom.get("component", ""))
            if comp in anomalies_by_comp:
                anomalies_by_comp[comp].append(anom)

        def _reachable(start: str, adj: Dict[str, List[str]]) -> List[str]:
            visited: set[str] = set()
            queue: List[str] = list(adj.get(start, []))
            while queue:
                cur = queue.pop(0)
                if cur in visited or cur == start:
                    continue
                visited.add(cur)
                for nxt in adj.get(cur, []):
                    if nxt not in visited:
                        queue.append(nxt)
            return sorted(visited)

        out_ids = {nid: [t for t, _ in nbrs] for nid, nbrs in outgoing.items()}
        total_other = max(1, len(nodes_by_id) - 1)
        candidates: List[Dict[str, Any]] = []
        degraded_count = 0
        critical_count = 0

        for nid, node in nodes_by_id.items():
            health = float(node.get("health", 1.0) or 0.0)
            degradation = max(0.0, min(1.0, 1.0 - health))
            if health < degraded_threshold:
                degraded_count += 1
            if health < critical_threshold:
                critical_count += 1

            confidence = max(0.0, min(1.0, float(node.get("confidence", 0.0) or 0.0)))
            config_changed = bool(node.get("config_changed", False))
            comp_anoms = anomalies_by_comp.get(nid, [])
            max_anom_score = max(
                (float(a.get("score", 0.0) or 0.0) for a in comp_anoms), default=0.0
            )
            max_anom_norm = max(0.0, min(1.0, max_anom_score))

            upstream_all = _reachable(nid, incoming)
            downstream_all = _reachable(nid, out_ids)
            upstream_degraded = [
                u for u in upstream_all if float(nodes_by_id[u].get("health", 1.0)) < degraded_threshold
            ]
            downstream_degraded = [
                d for d in downstream_all if float(nodes_by_id[d].get("health", 1.0)) < degraded_threshold
            ]

            upstream_origin_factor = 1.0 / (1.0 + len(upstream_degraded))
            blast_radius_ratio = len(downstream_degraded) / total_other
            is_faulty = degradation > 0.05 or len(comp_anoms) > 0 or config_changed

            raw_score = (
                0.38 * degradation
                + (0.24 * upstream_origin_factor if is_faulty else 0.0)
                + 0.18 * max_anom_norm
                + 0.12 * blast_radius_ratio
                + (0.08 if config_changed else 0.0)
            )
            # Confidence calibration: modestly damp unverified guesses without erasing real faults
            score = max(0.0, min(1.0, raw_score * (0.7 + 0.3 * confidence)))

            reasons: List[str] = [f"health {round(health * 100)}%"]
            if comp_anoms:
                reasons.append(f"{len(comp_anoms)} anomal{'y' if len(comp_anoms) == 1 else 'ies'}")
            if is_faulty:
                reasons.append(f"{len(upstream_degraded)} degraded upstream")
            if downstream_degraded:
                reasons.append(f"impacts {len(downstream_degraded)} downstream")
            if config_changed:
                reasons.append("config changed")

            candidates.append(
                {
                    "component_id": nid,
                    "name": str(node.get("name") or nid),
                    "type": str(node.get("type") or "service"),
                    "health": round(health, 4),
                    "degradation": round(degradation, 4),
                    "confidence": round(confidence, 4),
                    "config_changed": config_changed,
                    "anomaly_count": len(comp_anoms),
                    "max_anomaly_score": round(max_anom_score, 4),
                    "upstream_degraded": upstream_degraded,
                    "downstream_affected": downstream_degraded,
                    "blast_radius_ratio": round(blast_radius_ratio, 4),
                    "root_cause_score": round(score, 4),
                    "rationale": " · ".join(reasons),
                }
            )

        candidates.sort(
            key=lambda c: (c["root_cause_score"], c["degradation"], c["anomaly_count"]),
            reverse=True,
        )

        # Build directed fault propagation chains from top degraded origin candidates
        propagation_paths: List[Dict[str, Any]] = []
        seen_path_keys: set[Tuple[str, ...]] = set()
        for cand in candidates[:5]:
            root_id = cand["component_id"]
            if not cand["downstream_affected"]:
                continue
            # DFS bounded to depth 6 for degraded cascades
            stack: List[Tuple[str, List[str], float, float]] = [
                (root_id, [root_id], 0.0, float(nodes_by_id[root_id].get("health", 1.0)))
            ]
            while stack and len(propagation_paths) < 6:
                cur, path, acc_lat, min_h = stack.pop()
                degraded_next = [
                    (nxt, lat)
                    for nxt, lat in outgoing.get(cur, [])
                    if nxt not in path
                    and float(nodes_by_id[nxt].get("health", 1.0)) < degraded_threshold
                ]
                if not degraded_next and len(path) >= 2:
                    key = tuple(path)
                    if key not in seen_path_keys:
                        seen_path_keys.add(key)
                        propagation_paths.append(
                            {
                                "root": path[0],
                                "terminal": path[-1],
                                "nodes": path,
                                "hop_count": len(path) - 1,
                                "total_latency_ms": round(acc_lat, 2),
                                "min_health": round(min_h, 4),
                            }
                        )
                elif len(path) < 6:
                    for nxt, lat in degraded_next:
                        nxt_h = float(nodes_by_id[nxt].get("health", 1.0))
                        stack.append((nxt, path + [nxt], acc_lat + lat, min(min_h, nxt_h)))

        blind_spots = sum(
            1
            for reg in (ambiguity_regions or [])
            if isinstance(reg, dict) and str(reg.get("severity", "")).lower() in ("medium", "high")
        )

        return {
            "root_cause_candidates": candidates,
            "propagation_paths": propagation_paths,
            "degraded_count": degraded_count,
            "critical_count": critical_count,
            "unobserved_blind_spots": blind_spots,
        }

    def _generate_boundary_layers(
        self,
        reconstruction: HolographicReconstruction,
    ) -> Dict[str, Dict[str, Any]]:
        """
        Generate boundary layer heatmap data.

        Aggregates the observed HEUs per (component, layer) into signal
        intensities (from HEU payloads) and bulk-dimension weights (from the
        HEU holographic encoding).
        """
        layers = {}

        observed_heus = getattr(reconstruction, "observed_heus", {}) or {}

        for comp_name, state in reconstruction.reconstructed_services.items():
            comp = self.topology.components.get(comp_name)
            if not comp:
                continue

            comp_heus = observed_heus.get(comp_name, [])
            if not comp_heus:
                continue

            layer_data = {}
            for layer in comp.boundary_layers:
                layer_name = layer.value if hasattr(layer, "value") else str(layer)
                layer_heus = [h for h in comp_heus if h.boundary_layer == layer]

                if not layer_heus:
                    continue

                # Aggregate numeric payload signals across HEUs in this layer
                signal_values: Dict[str, List[float]] = {}
                for heu in layer_heus:
                    for key, raw in (heu.payload or {}).items():
                        if isinstance(raw, (int, float)) and not isinstance(raw, bool):
                            signal_values.setdefault(key, []).append(float(raw))

                signals = {
                    key: {
                        "value": float(np.mean(vals)),
                        "count": len(vals),
                        "min": float(np.min(vals)),
                        "max": float(np.max(vals)),
                    }
                    for key, vals in signal_values.items()
                }

                # Aggregate holographic encoding: which bulk dims this layer informs
                dim_weights: Dict[str, List[float]] = {}
                for heu in layer_heus:
                    for dim, weight in (heu.encoded_dimensions or {}).items():
                        dim_weights.setdefault(dim, []).append(float(weight))

                encoded = {dim: float(np.mean(vals)) for dim, vals in dim_weights.items()}

                reconstruction_weight = float(
                    np.mean([h.reconstruction_weight for h in layer_heus])
                )
                ambiguity = float(np.mean([h.ambiguity_score for h in layer_heus]))

                layer_data[layer_name] = {
                    "layer": layer_name,
                    "component": comp_name,
                    "num_heus": len(layer_heus),
                    "signals": signals,
                    "encoded_dimensions": encoded,
                    "reconstruction_weight": reconstruction_weight,
                    "ambiguity_score": ambiguity,
                    "synthesized_ratio": float(
                        np.mean([1.0 if h.is_synthesized else 0.0 for h in layer_heus])
                    ),
                    "color": self.layer_colors.get(layer, "#6b7280"),
                }

            if layer_data:
                layers[comp_name] = layer_data

        return layers

    def _generate_scale_hierarchy(
        self,
        scale_results: Dict,
    ) -> List[Dict[str, Any]]:
        """Generate multi-scale hierarchy visualization."""
        hierarchy = []

        for scale, result in scale_results.items():
            scale_name = scale.name if hasattr(scale, "name") else str(scale)
            hierarchy.append(
                {
                    "scale": scale_name,
                    "time_window_ns": result.reconstruction.time_window_ns
                    if hasattr(result.reconstruction, "time_window_ns")
                    else (0, 0),
                    "fidelity": result.reconstruction.overall_fidelity,
                    "num_components": len(result.reconstruction.reconstructed_services),
                    "prior_chained": getattr(scale_results.get(scale), "prior_chained_from", None)
                    is not None,
                }
            )

        return hierarchy

    def _generate_ambiguity_regions(
        self,
        reconstruction: HolographicReconstruction,
    ) -> List[Dict[str, Any]]:
        """Generate ambiguity region visualization data."""
        regions = []

        for region in reconstruction.ambiguity_regions:
            dim_str = (
                ", ".join(region.affected_dimensions) if region.affected_dimensions else "unknown"
            )
            regions.append(
                {
                    "component": region.component,
                    "dimension": dim_str,
                    "affected_dimensions": region.affected_dimensions,
                    "time_range_ns": region.time_range_ns,
                    "duration_ms": region.duration_ms,
                    "ambiguity_score": region.ambiguity_score,
                    "missing_layers": region.missing_layers,
                    "description": region.description,
                    "primary_value": region.ambiguity_score,
                    "ci_lower": max(0.0, region.ambiguity_score - 0.1),
                    "ci_upper": min(1.0, region.ambiguity_score + 0.1),
                    "ci_width": 0.2,
                    "entropy": region.ambiguity_score,
                    "num_alternatives": 0,
                    "alternatives": [],
                    "severity": (
                        "high"
                        if region.ambiguity_score > 0.5
                        else "medium"
                        if region.ambiguity_score > 0.2
                        else "low"
                    ),
                }
            )

        return regions

    def _generate_counterfactual(
        self,
        counterfactual: CounterfactualResult,
    ) -> Dict[str, Any]:
        """Generate counterfactual comparison visualization."""
        orig = counterfactual.original_reconstruction
        interv = counterfactual.intervened_reconstruction

        # Compare states
        changes = []
        for comp_name in set(orig.reconstructed_services.keys()) | set(
            interv.reconstructed_services.keys()
        ):
            if (
                comp_name in orig.reconstructed_services
                and comp_name in interv.reconstructed_services
            ):
                o = orig.reconstructed_services[comp_name]
                i = interv.reconstructed_services[comp_name]

                for dim in ["cpu_usage", "memory_usage", "error_rate", "latency_p99_ms"]:
                    o_val = getattr(o, dim, 0)
                    i_val = getattr(i, dim, 0)
                    diff = i_val - o_val

                    if abs(diff) > 0.01:
                        changes.append(
                            {
                                "component": comp_name,
                                "dimension": dim,
                                "original": o_val,
                                "intervened": i_val,
                                "change": diff,
                                "improvement": diff < 0,  # Lower is better for most dims
                            }
                        )

        return {
            "intervention": counterfactual.intervention.description,
            "intervention_type": counterfactual.intervention.intervention_type.value,
            "fidelity_improvement": counterfactual.fidelity_improvement,
            "cost_estimate": counterfactual.cost_estimate,
            "risk_score": counterfactual.risk_score,
            "changes": changes,
            "predicted_boundary": counterfactual.predicted_boundary,
        }

    def _compute_3d_position(self, comp_name: str) -> List[float]:
        """Compute 3D position for a component using force-directed layout."""
        # Simplified: arrange in grid based on topological order
        components = list(self.topology.components.keys())
        idx = components.index(comp_name) if comp_name in components else 0

        # Simple circular layout
        angle = (idx * 2 * np.pi) / max(1, len(components))
        radius = 100

        x = radius * np.cos(angle)
        y = radius * np.sin(angle)
        z = hash(comp_name) % 50  # Some variation in Z

        return [float(x), float(y), float(z)]

    def _health_to_color(self, health: float) -> str:
        """Convert health score (0-1) to color."""
        health = max(0.0, min(1.0, health))
        # Green to red gradient
        if health > 0.5:
            # Green to yellow
            r = int(255 * (1 - health) * 2)
            g = 255
            b = 0
        else:
            # Yellow to red
            r = 255
            g = int(255 * health * 2)
            b = 0
        return f"#{r:02x}{g:02x}{b:02x}"

    def generate_mermaid_graph(
        self,
        reconstruction: HolographicReconstruction,
        anomalies: Optional[AnomalyReport] = None,
    ) -> str:
        """Generate Mermaid graph for causal dependencies with anomalies."""
        lines = ["graph TD"]

        # Add nodes with styling
        for comp_name, state in reconstruction.reconstructed_services.items():
            comp = self.topology.components.get(comp_name)
            if not comp:
                continue

            health = 1.0 - max(state.cpu_usage, state.memory_usage, state.error_rate * 5)
            color = self._health_to_color(health)
            label = f"{comp_name}\\nCPU:{state.cpu_usage:.0%} MEM:{state.memory_usage:.0%} ERR:{state.error_rate:.1%}"

            # Determine shape based on component type
            if comp.component_type == "database":
                node_def = f'{comp_name}[("{label}")]'  # Stadium
            elif comp.component_type == "gateway":
                node_def = f"{comp_name}>{{{label}}}]"  # Subroutine
            else:
                node_def = f'{comp_name}["{label}"]'  # Rectangle

            lines.append(f"  {node_def}")
            lines.append(f"  style {comp_name} fill:{color},stroke:#333,stroke-width:2px")

        # Add anomaly indicators
        if anomalies:
            for anomaly in anomalies.get_high_anomalies():
                comp = anomaly.component.split("->")[0]  # Handle edge anomalies
                if comp in reconstruction.reconstructed_services:
                    color = self.severity_colors.get(anomaly.severity, "#ef4444")
                    lines.append(
                        f"  style {comp} fill:{color},stroke:#7f1d1d,stroke-width:4px,stroke-dasharray: 5 5"
                    )

        # Add edges
        for edge in self.topology.causal_edges:
            if (
                edge.source in reconstruction.reconstructed_services
                and edge.target in reconstruction.reconstructed_services
            ):
                lines.append(f"  {edge.source} -->|{edge.latency_ms:.0f}ms| {edge.target}")

        # Add network edges
        if reconstruction.reconstructed_network:
            for (src, dst), net_edge in reconstruction.reconstructed_network.edges.items():
                lines.append(f"  {src} -.->|net {net_edge.latency_ms:.0f}ms| {dst}")

        return "\n".join(lines)

    def generate_plotly_3d(
        self,
        reconstruction: HolographicReconstruction,
    ) -> Dict[str, Any]:
        """Generate Plotly 3D scatter plot data."""
        bulk_nodes = self._generate_bulk_nodes(reconstruction)
        bulk_edges = self._generate_bulk_edges(reconstruction)

        # Nodes
        node_trace = {
            "type": "scatter3d",
            "mode": "markers+text",
            "x": [n["position"][0] for n in bulk_nodes],
            "y": [n["position"][1] for n in bulk_nodes],
            "z": [n["position"][2] for n in bulk_nodes],
            "text": [n["name"] for n in bulk_nodes],
            "marker": {
                "size": [n["size"] for n in bulk_nodes],
                "color": [n["color"] for n in bulk_nodes],
                "opacity": 0.8,
            },
            "hovertemplate": (
                "%{text}<br>CPU: %{customdata[0]:.1%}<br>MEM: %{customdata[1]:.1%}"
                "<br>ERR: %{customdata[2]:.1%}<br>LAT: %{customdata[3]:.0f}ms<extra></extra>"
            ),
            "customdata": [
                [
                    n["metrics"]["cpu_usage"],
                    n["metrics"]["memory_usage"],
                    n["metrics"]["error_rate"],
                    n["metrics"]["latency_p99_ms"],
                ]
                for n in bulk_nodes
            ],
        }

        # Edges
        edge_traces = []
        for edge in bulk_edges:
            src_idx = next(i for i, n in enumerate(bulk_nodes) if n["id"] == edge["source"])
            tgt_idx = next(i for i, n in enumerate(bulk_nodes) if n["id"] == edge["target"])

            src_pos = bulk_nodes[src_idx]["position"]
            tgt_pos = bulk_nodes[tgt_idx]["position"]

            edge_traces.append(
                {
                    "type": "scatter3d",
                    "mode": "lines",
                    "x": [src_pos[0], tgt_pos[0], None],
                    "y": [src_pos[1], tgt_pos[1], None],
                    "z": [src_pos[2], tgt_pos[2], None],
                    "line": {"color": edge["color"], "width": edge["thickness"]},
                    "showlegend": False,
                    "hoverinfo": "none",
                }
            )

        return {
            "data": [node_trace] + edge_traces,
            "layout": {
                "title": f"Holographic Reconstruction - {self.incident_id}",
                "scene": {
                    "xaxis": {"title": "X"},
                    "yaxis": {"title": "Y"},
                    "zaxis": {"title": "Z"},
                },
                "showlegend": False,
            },
        }


def generate_visualization_data(
    topology: SystemTopology,
    reconstruction: HolographicReconstruction,
    counterfactual: Optional[CounterfactualResult] = None,
    anomalies: Optional[AnomalyReport] = None,
    scale_results: Optional[Dict] = None,
    incident_id: str = "",
    timestamp_ns: int = 0,
    provenance: Optional[Dict[str, Any]] = None,
) -> VisualizationData:
    """
    Convenience function to generate visualization data.

    Main integration point for PipelineOrchestrator. Callers that resolved a
    real incident bundle should pass ``provenance=build_provenance(...)``; see
    :meth:`VisualizationDataGenerator.generate` for what omission means.
    """
    generator = VisualizationDataGenerator(topology, incident_id, timestamp_ns)
    return generator.generate(
        reconstruction, counterfactual, anomalies, scale_results, provenance
    )


if __name__ == "__main__":
    # Quick test
    import sys

    sys.path.insert(0, "tests/holographic")
    from synthetic import SyntheticIncidentGenerator, IncidentType
    from cauveris.holographic.integration import analyze_incident_holographically, HolographicConfig
    from cauveris.holographic.counterfactual import (
        CounterfactualHolographer,
        CausalKernelBuilder,
        Intervention,
        InterventionType,
    )
    from cauveris.holographic.anomaly import create_anomaly_detector

    generator = SyntheticIncidentGenerator(seed=42)
    incident = generator.generate(IncidentType.CPU_SPIKE_CASCADE)

    config = HolographicConfig(enable_multiscale=False, enable_compression=False)
    result = analyze_incident_holographically(
        incident_id=incident.incident_id,
        timeline=incident.timeline,
        topology=incident.topology,
        config=config,
    )

    print(f"Generating visualization for {incident.incident_id}...")

    # Build kernels
    kernel_builder = CausalKernelBuilder(incident.topology)
    kernel_builder.build_all_kernels()

    # Counterfactual
    holographer = CounterfactualHolographer(incident.topology, kernel_builder)
    intervention = Intervention(
        intervention_type=InterventionType.CPU_SCALING,
        target_component="svc_0",
        parameters={"scale_factor": 4.0},
    )
    cf_result = holographer.simulate(result.reconstruction, intervention, result.time_window_ns)

    # Anomalies
    detector = create_anomaly_detector(incident.topology)
    anomaly_report = detector.detect(result.reconstruction)

    # Generate visualization
    viz_gen = VisualizationDataGenerator(
        incident.topology, incident.incident_id, result.reconstruction.reconstruction_timestamp_ns
    )
    viz_data = viz_gen.generate(result.reconstruction, cf_result, anomaly_report)

    print(f"Bulk nodes: {len(viz_data.bulk_nodes)}")
    print(f"Bulk edges: {len(viz_data.bulk_edges)}")
    print(f"Boundary layers: {len(viz_data.boundary_layers)} components")
    print(f"Ambiguity regions: {len(viz_data.ambiguity_regions)}")
    print(f"Anomalies: {len(viz_data.anomalies)}")

    # Generate Mermaid
    mermaid = viz_gen.generate_mermaid_graph(result.reconstruction, anomaly_report)
    print(f"\nMermaid graph ({len(mermaid)} chars)")

    # Save JSON
    output_path = "test_visualization.json"
    viz_data.save(output_path)
    print(f"\nSaved to {output_path}")
