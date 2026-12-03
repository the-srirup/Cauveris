"""
Tests for Phase 1 Project Checkpoints & Safe Time-Travel Restore:
- POST /api/v1/incidents/{id}/checkpoints (create named snapshot)
- GET /api/v1/incidents/{id}/checkpoints (ordered history)
- POST /api/v1/incidents/{id}/checkpoints/{cp_id}/restore (auto pre_restore safety backup + state revert)
- POST /api/v1/incidents/{id}/duplicate with from_checkpoint_id (branch as new project)
- DELETE /api/v1/incidents/{id}/checkpoints/{cp_id}
"""

import pytest
from httpx import ASGITransport, AsyncClient

from cauveris.api.main import app, incidents
from cauveris.config import get_settings
from cauveris.projects.store import ProjectStore
from cauveris.state_machine.persistence import PipelinePersistenceStore


@pytest.fixture
async def checkpoint_env(tmp_path):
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
async def test_checkpoint_create_restore_and_branch(checkpoint_env, test_user):
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        res = await client.post(
            "/api/v1/incidents",
            headers=test_user["headers"],
            json={
                "title": "Sensor Drift Baseline",
                "description": "Initial lidar calibration drift investigation.",
                "severity": "medium",
                "environment": "outdoor",
            },
        )
        assert res.status_code == 200, res.text
        inc_id = res.json()["incident_id"]

        bundle = checkpoint_env["evidence_dir"] / inc_id
        bundle.mkdir(parents=True, exist_ok=True)
        (bundle / "lidar.yaml").write_text("offset_deg: 0.4\n", encoding="utf-8")
        incidents[inc_id].bundle_path = str(bundle)

        # Save v1 state
        await client.patch(
            f"/api/v1/incidents/{inc_id}",
            headers=test_user["headers"],
            json={
                "notebook_md": "Baseline hypothesis: thermal expansion on mount.",
                "selected_hyp_id": "hyp-mount",
                "bookmarks": [{"id": "bm-a", "label": "Drift start", "timestamp_ms": 1200}],
            },
        )

        # Create Checkpoint #1
        cp1_res = await client.post(
            f"/api/v1/incidents/{inc_id}/checkpoints",
            headers=test_user["headers"],
            json={"label": "Baseline verified", "notes": "Before trying firmware theory"},
        )
        assert cp1_res.status_code == 201, cp1_res.text
        cp1 = cp1_res.json()["checkpoint"]
        cp1_id = cp1["checkpoint_id"]
        assert cp1["label"] == "Baseline verified"
        assert cp1["kind"] == "manual"

        # Mutate project to a different theory
        await client.patch(
            f"/api/v1/incidents/{inc_id}",
            headers=test_user["headers"],
            json={
                "title": "Sensor Drift — Firmware Theory",
                "notebook_md": "Alternate theory: IMU firmware bug.",
                "selected_hyp_id": "hyp-firmware",
                "bookmarks": [],
            },
        )

        # Restore Checkpoint #1 -> must create an automatic pre_restore safety checkpoint first
        restore_res = await client.post(
            f"/api/v1/incidents/{inc_id}/checkpoints/{cp1_id}/restore",
            headers=test_user["headers"],
        )
        assert restore_res.status_code == 200, restore_res.text
        body = restore_res.json()
        assert body["status"] == "RESTORED"
        assert body["safety_checkpoint"]["kind"] == "pre_restore"
        assert body["project"]["title"] == "Sensor Drift Baseline"
        assert "thermal expansion on mount" in body["project"]["notebook_md"]
        assert body["project"]["selected_hyp_id"] == "hyp-mount"
        assert len(body["project"]["bookmarks"]) == 1

        # History now has 2 checkpoints (pre_restore + Baseline verified)
        list_res = await client.get(
            f"/api/v1/incidents/{inc_id}/checkpoints", headers=test_user["headers"]
        )
        assert list_res.status_code == 200
        assert list_res.json()["count"] == 2
        safety_cp_id = body["safety_checkpoint"]["checkpoint_id"]

        # Branch the discarded firmware theory from the auto pre_restore checkpoint into a new project
        branch_res = await client.post(
            f"/api/v1/incidents/{inc_id}/duplicate",
            headers=test_user["headers"],
            json={
                "title": "Branched Firmware Investigation",
                "from_checkpoint_id": safety_cp_id,
            },
        )
        assert branch_res.status_code == 200, branch_res.text
        b = branch_res.json()
        assert b["branched_from_checkpoint_id"] == safety_cp_id
        assert b["project"]["selected_hyp_id"] == "hyp-firmware"
        assert "IMU firmware bug" in b["project"]["notebook_md"]

        # Delete a checkpoint
        del_cp = await client.delete(
            f"/api/v1/incidents/{inc_id}/checkpoints/{cp1_id}",
            headers=test_user["headers"],
        )
        assert del_cp.status_code == 200
        assert del_cp.json()["status"] == "DELETED"

        # Deleting a non-existent checkpoint returns 404
        del_missing = await client.delete(
            f"/api/v1/incidents/{inc_id}/checkpoints/cp-doesnotexist",
            headers=test_user["headers"],
        )
        assert del_missing.status_code == 404
