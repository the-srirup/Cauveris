"""
Tests for Phase 1 Project-Wide Search (Ctrl+K) and Bounded Real Artifact Grep.
"""

import json
import pytest
from httpx import ASGITransport, AsyncClient

from cauveris.api.main import app, incidents
from cauveris.config import get_settings
from cauveris.projects.store import ProjectStore
from cauveris.state_machine.persistence import PipelinePersistenceStore


@pytest.fixture
async def search_env(tmp_path):
    settings = get_settings()
    orig_ev = settings.evidence_store_path
    orig_rep = settings.report_store_path
    orig_pipe = settings.pipeline_db_path
    orig_proj = settings.projects_db_path

    ev_dir = tmp_path / "evidence"
    rep_dir = tmp_path / "reports"
    ev_dir.mkdir(parents=True, exist_ok=True)
    rep_dir.mkdir(parents=True, exist_ok=True)

    settings.evidence_store_path = str(ev_dir)
    settings.report_store_path = str(rep_dir)
    settings.pipeline_db_path = str(tmp_path / "pipeline.db")
    settings.projects_db_path = str(tmp_path / "projects.db")
    PipelinePersistenceStore._instance = None
    ProjectStore.reset_instance()

    yield {"evidence_dir": ev_dir, "report_dir": rep_dir}

    settings.evidence_store_path = orig_ev
    settings.report_store_path = orig_rep
    settings.pipeline_db_path = orig_pipe
    settings.projects_db_path = orig_proj
    PipelinePersistenceStore._instance = None
    ProjectStore.reset_instance()


@pytest.mark.asyncio
async def test_project_search_and_bounded_artifact_grep(search_env, test_user):
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        res = await client.post(
            "/api/v1/incidents",
            headers=test_user["headers"],
            json={"title": "Pool Exhaustion Search Test", "description": "Searchable incident"},
        )
        inc_id = res.json()["incident_id"]

        # Seed real evidence files (text + binary + secret line)
        bundle = search_env["evidence_dir"] / inc_id
        (bundle / "config").mkdir(parents=True, exist_ok=True)
        (bundle / "logs").mkdir(parents=True, exist_ok=True)
        (bundle / "config" / "payments.toml").write_text(
            "[database]\nmax_connections = 10\napi_key = \"sk-live-secret1234567890abcdef\"\n",
            encoding="utf-8",
        )
        (bundle / "logs" / "gateway.log").write_text(
            "INFO booting\nERROR PoolTimeoutError: checkout timed out after 5000ms\n",
            encoding="utf-8",
        )
        (bundle / "blob.bin").write_bytes(b"\x00\x01\x02BINARY_HEADER")

        inc = incidents[inc_id]
        inc.bundle_path = str(bundle)
        inc.timeline_events = [
            {
                "id": "evt-42",
                "summary": "Connection pool saturated",
                "message": "10/10 slots exhausted on pg-orders",
                "component": "payments-gateway",
            }
        ]

        # Seed real report with hypothesis & patch
        rep_path = search_env["report_dir"] / inc_id / "incident_report.json"
        rep_path.parent.mkdir(parents=True, exist_ok=True)
        rep_path.write_text(
            json.dumps(
                {
                    "incident_id": inc_id,
                    "hypotheses": [
                        {
                            "hypothesis_id": "hyp-pool",
                            "title": "PostgreSQL connection pool exhaustion",
                            "description": "max_connections too low for burst traffic",
                            "confidence": 0.94,
                        }
                    ],
                    "patch_candidates": [
                        {
                            "candidate_id": "patch-pool-50",
                            "title": "Raise max_connections to 50",
                            "target_file": "config/payments.toml",
                            "verified": True,
                        }
                    ],
                }
            ),
            encoding="utf-8",
        )

        # Save notebook & bookmark
        await client.patch(
            f"/api/v1/incidents/{inc_id}",
            headers=test_user["headers"],
            json={
                "notebook_md": "Confirmed max_connections bottleneck under burst load.",
                "bookmarks": [
                    {
                        "id": "bm-pool",
                        "label": "max_connections ceiling hit",
                        "timestamp_ms": 5000,
                    }
                ],
            },
        )

        # 1. Project-wide search finds hits across artifact, hypothesis, patch, bookmark, notebook
        s_res = await client.get(
            f"/api/v1/incidents/{inc_id}/search?q=max_connections",
            headers=test_user["headers"],
        )
        assert s_res.status_code == 200, s_res.text
        hits = s_res.json()["hits"]
        kinds = {h["kind"] for h in hits}
        assert {"artifact", "hypothesis", "patch", "bookmark", "notebook"}.issubset(kinds)

        # 2. Bounded artifact grep returns real matching line numbers
        g_res = await client.post(
            f"/api/v1/incidents/{inc_id}/artifacts/logs/gateway.log/grep",
            headers=test_user["headers"],
            json={"pattern": "PoolTimeoutError", "case_sensitive": True},
        )
        assert g_res.status_code == 200, g_res.text
        g = g_res.json()
        assert g["match_count"] == 1
        assert g["matches"][0]["line_number"] == 2
        assert "5000ms" in g["matches"][0]["line"]

        # 3. Binary artifact grep is rejected cleanly with 422
        bin_res = await client.post(
            f"/api/v1/incidents/{inc_id}/artifacts/blob.bin/grep",
            headers=test_user["headers"],
            json={"pattern": "BINARY"},
        )
        assert bin_res.status_code == 422

        # 4. Path traversal is rejected cleanly
        trav_res = await client.post(
            f"/api/v1/incidents/{inc_id}/artifacts/..%2F..%2Fpyproject.toml/grep",
            headers=test_user["headers"],
            json={"pattern": "cauveris"},
        )
        assert trav_res.status_code in (400, 404, 422)
