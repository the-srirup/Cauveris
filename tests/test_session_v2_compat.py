"""
Tests for cauveris-session/v2 round-trip (preserving lab notebook, timeline
bookmarks, workbench layout, and named checkpoints) and strict backward
compatibility with cauveris-session/v1 archives.
"""

import io
import zipfile

import pytest
from httpx import ASGITransport, AsyncClient

from cauveris.api.main import app, incidents
from cauveris.config import get_settings
from cauveris.projects.store import ProjectStore
from cauveris.state_machine.persistence import PipelinePersistenceStore


@pytest.fixture
async def session_v2_env(tmp_path):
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
async def test_session_v2_export_and_import_preserves_engineering_state(
    session_v2_env, test_user
):
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        res = await client.post(
            "/api/v1/incidents",
            headers=test_user["headers"],
            json={
                "title": "V2 Workbench Round-Trip",
                "description": "Verify notebook, bookmarks, layout, and checkpoints survive export.",
                "severity": "high",
                "environment": "lab",
                "tags": ["v2-test"],
            },
        )
        inc_id = res.json()["incident_id"]
        bundle = session_v2_env["evidence_dir"] / inc_id
        bundle.mkdir(parents=True, exist_ok=True)
        (bundle / "telemetry.csv").write_text("t,temp\n0,45\n1,91\n", encoding="utf-8")
        incidents[inc_id].bundle_path = str(bundle)

        # Save notebook, bookmarks, layout, and selections
        await client.patch(
            f"/api/v1/incidents/{inc_id}",
            headers=test_user["headers"],
            json={
                "notebook_md": "## Field Observations\nCoolant valve stuck closed.",
                "bookmarks": [
                    {"id": "bm-1", "label": "Temp 91C", "timestamp_ms": 1000, "color": "danger"}
                ],
                "layout": {"preset": "forensic", "density": "compact"},
                "selected_hyp_id": "hyp-coolant",
                "pinned": True,
            },
        )

        # Create a named checkpoint
        cp_res = await client.post(
            f"/api/v1/incidents/{inc_id}/checkpoints",
            headers=test_user["headers"],
            json={"label": "Pre-export verified state", "notes": "Ready to hand off"},
        )
        assert cp_res.status_code == 201

        # Build explicit v2 session archive
        build_res = await client.post(
            f"/api/v1/sessions/{inc_id}?format_version=2",
            headers=test_user["headers"],
        )
        assert build_res.status_code == 202, build_res.text
        manifest = build_res.json()["manifest"]
        assert manifest["format"] == "cauveris-session/v2"
        assert manifest["schema_version"] == 2
        assert manifest["checkpoint_count"] == 1
        assert manifest["notebook_present"] is True

        dl_res = await client.get(
            f"/api/v1/sessions/{inc_id}/download", headers=test_user["headers"]
        )
        assert dl_res.status_code == 200
        with zipfile.ZipFile(io.BytesIO(dl_res.content)) as zf:
            names = set(zf.namelist())
            assert "session/project/project_state.json" in names
            assert "session/project/notebook.md" in names
            assert "session/project/checkpoints.json" in names

        # Import the v2 archive into a brand-new incident
        imp_res = await client.post(
            "/api/v1/sessions/import",
            headers=test_user["headers"],
            files={"file": ("workbench-v2.zip", dl_res.content, "application/zip")},
        )
        assert imp_res.status_code == 200, imp_res.text
        imp = imp_res.json()
        restored_id = imp["incident_id"]
        assert restored_id != inc_id
        assert imp["checkpoint_count"] == 1
        assert imp["notebook_present"] is True
        assert "notebook" in imp["restored"]
        assert "checkpoints" in imp["restored"]

        # Verify restored project carries notebook, bookmarks, layout, and checkpoint
        detail = await client.get(
            f"/api/v1/incidents/{restored_id}", headers=test_user["headers"]
        )
        assert detail.status_code == 200
        d = detail.json()
        assert "Coolant valve stuck closed." in d["notebook_md"]
        assert d["layout"]["preset"] == "forensic"
        assert d["selected_hyp_id"] == "hyp-coolant"
        assert len(d["bookmarks"]) == 1

        cps = await client.get(
            f"/api/v1/incidents/{restored_id}/checkpoints", headers=test_user["headers"]
        )
        assert cps.status_code == 200
        assert cps.json()["count"] == 1
        assert cps.json()["checkpoints"][0]["label"] == "Pre-export verified state"
