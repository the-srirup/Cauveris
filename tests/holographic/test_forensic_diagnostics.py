"""Regression tests for forensic holographic diagnostics, clamping, timestamp scaling, and API endpoints."""

from __future__ import annotations

import json
import sys
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).parent))


from cauveris.api.holographic import _parse_jsonl_logs, router as holographic_router
from cauveris.holographic.reconstruction import (
    HolographicReconstruction,
    ReconstructedServiceState,
)
from cauveris.holographic.topology import CausalEdge, ComponentInfo, SystemTopology
from cauveris.holographic.visualization import (
    VisualizationDataGenerator,
    generate_visualization_data,
)


def _make_cascade_topology() -> SystemTopology:
    topo = SystemTopology()
    for cid, ctype in [
        ("db_primary", "database"),
        ("auth_svc", "service"),
        ("api_gateway", "gateway"),
        ("healthy_worker", "service"),
    ]:
        topo.add_component(ComponentInfo(name=cid, component_type=ctype))
    topo.add_causal_edge(CausalEdge(source="db_primary", target="auth_svc", latency_ms=12.5))
    topo.add_causal_edge(CausalEdge(source="auth_svc", target="api_gateway", latency_ms=8.0))
    topo.add_causal_edge(CausalEdge(source="api_gateway", target="healthy_worker", latency_ms=3.0))
    return topo


class TestFaultDiagnosticsAndEdgeClamping:
    def test_root_cause_ranks_upstream_origin_above_downstream_victims(self):
        topo = _make_cascade_topology()
        recon = HolographicReconstruction(
            incident_id="CAU-CASCADE-1",
            reconstruction_timestamp_ns=1_700_000_000_000_000_000,
            time_window_ns=(1_700_000_000_000_000_000, 1_700_000_010_000_000_000),
            reconstructed_services={
                "db_primary": ReconstructedServiceState(
                    component_name="db_primary",
                    instance_id="db-1",
                    cpu_usage=0.92,
                    memory_usage=0.80,
                    error_rate=0.45,
                    confidence=0.95,
                    config_changed_recently=True,
                ),
                "auth_svc": ReconstructedServiceState(
                    component_name="auth_svc",
                    instance_id="auth-1",
                    cpu_usage=0.82,
                    memory_usage=0.60,
                    error_rate=0.35,
                    confidence=0.90,
                ),
                "api_gateway": ReconstructedServiceState(
                    component_name="api_gateway",
                    instance_id="gw-1",
                    cpu_usage=0.68,
                    memory_usage=0.55,
                    error_rate=0.25,
                    confidence=0.85,
                ),
                "healthy_worker": ReconstructedServiceState(
                    component_name="healthy_worker",
                    instance_id="wrk-1",
                    cpu_usage=0.10,
                    memory_usage=0.12,
                    error_rate=0.0,
                    confidence=0.95,
                ),
            },
            overall_fidelity=0.88,
            boundary_residual=0.05,
        )

        viz = generate_visualization_data(
            topology=topo,
            reconstruction=recon,
            incident_id="CAU-CASCADE-1",
            timestamp_ns=recon.reconstruction_timestamp_ns,
        )

        diag = viz.metadata.get("fault_diagnostics")
        assert isinstance(diag, dict)
        candidates = diag["root_cause_candidates"]
        assert len(candidates) == 4
        assert candidates[0]["component_id"] == "db_primary"
        assert candidates[0]["root_cause_score"] > candidates[1]["root_cause_score"]
        assert candidates[0]["upstream_degraded"] == []
        assert set(candidates[0]["downstream_affected"]) == {"auth_svc", "api_gateway"}

        assert diag["degraded_count"] == 3
        assert diag["critical_count"] == 3

        paths = diag["propagation_paths"]
        assert len(paths) >= 1
        top_path = paths[0]
        assert top_path["nodes"] == ["db_primary", "auth_svc", "api_gateway"]
        assert top_path["hop_count"] == 2
        assert top_path["total_latency_ms"] == 20.5
        assert 0.0 <= top_path["min_health"] <= 1.0

    def test_causal_edge_health_is_clamped_between_zero_and_one(self):
        topo = _make_cascade_topology()
        recon = HolographicReconstruction(
            incident_id="CAU-CLAMP-1",
            reconstruction_timestamp_ns=1_700_000_000_000_000_000,
            time_window_ns=(1_700_000_000_000_000_000, 1_700_000_005_000_000_000),
            reconstructed_services={
                "db_primary": ReconstructedServiceState(
                    component_name="db_primary",
                    instance_id="db-1",
                    cpu_usage=0.95,
                    memory_usage=0.90,
                    error_rate=0.85,  # previously caused 1 - 0.85*5 = -3.25
                    confidence=0.9,
                ),
                "auth_svc": ReconstructedServiceState(
                    component_name="auth_svc",
                    instance_id="auth-1",
                    cpu_usage=0.40,
                    memory_usage=0.30,
                    error_rate=0.60,  # previously caused 1 - 0.60*5 = -2.0
                    confidence=0.9,
                ),
                "api_gateway": ReconstructedServiceState(
                    component_name="api_gateway",
                    instance_id="gw-1",
                    cpu_usage=0.1,
                    memory_usage=0.1,
                    error_rate=0.0,
                    confidence=0.9,
                ),
                "healthy_worker": ReconstructedServiceState(
                    component_name="healthy_worker",
                    instance_id="wrk-1",
                    cpu_usage=0.1,
                    memory_usage=0.1,
                    error_rate=0.0,
                    confidence=0.9,
                ),
            },
            overall_fidelity=0.85,
            boundary_residual=0.06,
        )

        gen = VisualizationDataGenerator(topo, "CAU-CLAMP-1")
        edges = gen._generate_bulk_edges(recon)
        assert len(edges) > 0
        for edge in edges:
            if edge["type"] == "causal":
                assert 0.0 <= edge["source_health"] <= 1.0
                assert 0.0 <= edge["target_health"] <= 1.0

    def test_unobserved_blind_spots_count_medium_and_high_ambiguity(self):
        topo = _make_cascade_topology()
        gen = VisualizationDataGenerator(topo, "CAU-BLIND-1")
        diag = gen._compute_fault_diagnostics(
            bulk_nodes=[
                {"id": "db_primary", "name": "db_primary", "type": "database", "health": 0.9, "confidence": 0.8}
            ],
            bulk_edges=[],
            anomalies=[],
            ambiguity_regions=[
                {"component": "db_primary", "severity": "low"},
                {"component": "db_primary", "severity": "medium"},
                {"component": "db_primary", "severity": "high"},
            ],
        )
        assert diag["unobserved_blind_spots"] == 2


class TestJsonlTimestampScaling:
    def test_scales_seconds_ms_us_ns_to_nanoseconds(self, tmp_path: Path):
        log_file = tmp_path / "mixed_units.jsonl"
        rows = [
            {"timestamp": 1_700_000_000, "message": "seconds"},
            {"timestamp": 1_700_000_000_123, "message": "milliseconds"},
            {"timestamp": 1_700_000_000_123_456, "message": "microseconds"},
            {"timestamp": 1_700_000_000_123_456_789, "message": "nanoseconds"},
        ]
        log_file.write_text("\n".join(json.dumps(r) for r in rows), encoding="utf-8")

        events = _parse_jsonl_logs(log_file)
        assert len(events) == 4
        assert events[0]["timestamp_ns"] == 1_700_000_000_000_000_000
        assert events[1]["timestamp_ns"] == 1_700_000_000_123_000_000
        assert events[2]["timestamp_ns"] == 1_700_000_000_123_456_000
        assert events[3]["timestamp_ns"] == 1_700_000_000_123_456_789


class TestHolographicApiEndpointsSmoke:
    def _client(self) -> TestClient:
        app = FastAPI()
        app.include_router(holographic_router, prefix="/api/v1")
        return TestClient(app)

    def test_reconstruction_timeline_and_counterfactual_contracts(self):
        client = self._client()

        # 1. Reconstruction endpoint emits fault_diagnostics + honest compute backend metadata
        r_recon = client.get(
            "/api/v1/holographic/reconstruction",
            params={"incident_id": "CAU-SMOKE-TEST", "use_gpu": "true"},
        )
        assert r_recon.status_code == 200
        body = r_recon.json()
        meta = body["metadata"]
        assert "fault_diagnostics" in meta
        assert isinstance(meta["fault_diagnostics"]["root_cause_candidates"], list)
        assert meta["compute_backend_requested"] == "cuda"
        assert meta["compute_backend_used"] in ("cuda", "cpu_numpy")
        assert isinstance(meta["gpu_available"], bool)
        if not meta["gpu_available"]:
            assert meta["compute_backend_used"] == "cpu_numpy"

        # All causal edge health values remain strictly clamped in [0, 1]
        for edge in body["bulk_edges"]:
            if edge.get("type") == "causal":
                assert 0.0 <= edge["source_health"] <= 1.0
                assert 0.0 <= edge["target_health"] <= 1.0

        # 2. Timeline endpoint emits relative time anchors synced for Reality Rewind
        r_tl = client.get(
            "/api/v1/holographic/timeline",
            params={"incident_id": "CAU-SMOKE-TEST", "frames": 4, "use_gpu": "false"},
        )
        assert r_tl.status_code == 200
        tl = r_tl.json()
        assert tl["frame_count"] == 4
        assert "base_timestamp_ns" in tl
        assert "duration_s" in tl and tl["duration_s"] >= 0.0
        for frame in tl["frames"]:
            assert "relative_time_s" in frame and frame["relative_time_s"] >= 0.0
            assert len(frame["window_relative_s"]) == 2
            assert frame["window_relative_s"][1] >= frame["window_relative_s"][0]

        # 3. Counterfactual endpoint executes against a real component from the reconstruction
        target_comp = body["bulk_nodes"][0]["id"]
        r_cf = client.get(
            "/api/v1/holographic/counterfactual",
            params={
                "incident_id": "CAU-SMOKE-TEST",
                "target_component": target_comp,
                "intervention_type": "CPU_SCALING",
                "scale_factor": 2.0,
                "use_gpu": "false",
            },
        )
        assert r_cf.status_code == 200
        cf = r_cf.json()
        assert cf["intervention_type"] == "cpu_scaling"
        assert isinstance(cf["changes"], list)
        assert "fidelity_improvement" in cf
