"""
Tests for Phase 1 Engineering Project Lifecycle CRUD endpoints:
- PATCH /api/v1/incidents/{id} (in-place save, optimistic revision concurrency, manifest sync)
- DELETE /api/v1/incidents/{id} (soft-delete to Trash & permanent purge)
- POST /api/v1/incidents/{id}/restore (recover from Trash)
- POST /api/v1/incidents/{id}/duplicate (Save As / Clone)
- Extended GET /api/v1/incidents filtering & sorting
- Cross-owner RBAC isolation (403)
"""


import pytest
import yaml
from httpx import ASGITransport, AsyncClient

from cauveris.api.main import app, incidents
from cauveris.auth import Organization, Session, TokenManager, User, UserRole, get_auth_store
from cauveris.config import get_settings
from cauveris.projects.store import ProjectStore
from cauveris.state_machine.persistence import PipelinePersistenceStore


@pytest.fixture
async def project_env(tmp_path):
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


async def _create_project(client: AsyncClient, headers, **overrides) -> str:
    payload = {
        "title": "AMR Thermal Spike",
        "description": "Coolant loop stalled under peak load.",
        "system_name": "warehouse-amr-07",
        "severity": "high",
        "category": "control",
        "environment": "warehouse",
        "tags": ["thermal", "amr"],
    }
    payload.update(overrides)
    res = await client.post("/api/v1/incidents", headers=headers, json=payload)
    assert res.status_code == 200, res.text
    return res.json()["incident_id"]


async def _make_second_user_headers():
    import uuid

    settings = get_settings()
    auth_store = get_auth_store()
    tm = TokenManager(settings.auth_jwt_secret, settings.auth_jwt_algorithm)
    org = await auth_store.create_org(
        Organization(name="Other Org", slug=f"other-org-{uuid.uuid4().hex[:8]}", description="Other")
    )
    user = User(
        email=f"other-{uuid.uuid4().hex[:8]}@cauveris.local",
        full_name="Other Engineer",
        role=UserRole.ENGINEER,
        org_id=org.id,
        is_active=True,
    )
    user.set_password("other12345678")
    user = await auth_store.create_user(user)
    session = Session(user_id=user.id, org_id=org.id, ip_address="127.0.0.1", user_agent="pytest")
    session.access_token = tm.create_access_token(user, session, org)
    session.refresh_token = tm.create_refresh_token(session)
    await auth_store.create_session(session)
    return {"Authorization": f"Bearer {session.access_token}"}


@pytest.mark.asyncio
async def test_patch_save_updates_metadata_notebook_and_checks_revision(project_env, test_user):
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        inc_id = await _create_project(client, test_user["headers"])

        # Write bundle dir so manifest sync can be verified on disk
        bundle = project_env["evidence_dir"] / inc_id
        bundle.mkdir(parents=True, exist_ok=True)
        incidents[inc_id].bundle_path = str(bundle)

        # In-place save (Ctrl+S)
        patch_res = await client.patch(
            f"/api/v1/incidents/{inc_id}",
            headers=test_user["headers"],
            json={
                "title": "AMR Thermal Spike (Triaged)",
                "severity": "critical",
                "tags": ["thermal", "coolant", "bay-7"],
                "notebook_md": "# Root Cause Notes\nObserved fan stall at T+42s.",
                "bookmarks": [
                    {
                        "id": "bm-1",
                        "label": "Thermal onset",
                        "note": "Temp crossed 92C",
                        "timestamp_ms": 1700000042000,
                        "color": "danger",
                    }
                ],
                "pinned": True,
                "layout": {"preset": "twin-split", "sidebarWidth": 220},
                "expected_revision": 1,
            },
        )
        assert patch_res.status_code == 200, patch_res.text
        body = patch_res.json()
        assert body["status"] == "SAVED"
        assert body["revision"] == 2
        assert body["project"]["title"] == "AMR Thermal Spike (Triaged)"
        assert body["project"]["pinned"] is True
        assert body["project"]["severity"] == "critical"
        assert len(body["project"]["bookmarks"]) == 1

        # Stale expected_revision must fail with 409 Conflict
        conflict_res = await client.patch(
            f"/api/v1/incidents/{inc_id}",
            headers=test_user["headers"],
            json={"title": "Stale Overwrite", "expected_revision": 1},
        )
        assert conflict_res.status_code == 409, conflict_res.text
        assert conflict_res.json()["detail"]["error"] == "revision_conflict"

        # Manifest on disk was atomically updated
        manifest_file = bundle / "manifest.yaml"
        assert manifest_file.is_file()
        manifest_data = yaml.safe_load(manifest_file.read_text(encoding="utf-8"))
        assert manifest_data["title"] == "AMR Thermal Spike (Triaged)"
        assert manifest_data["severity"] == "critical"

        # GET /api/v1/incidents/{id} hydrates all persisted project fields
        detail = await client.get(f"/api/v1/incidents/{inc_id}", headers=test_user["headers"])
        assert detail.status_code == 200, detail.text
        d = detail.json()
        assert d["revision"] == 2
        assert d["pinned"] is True
        assert "Observed fan stall" in d["notebook_md"]
        assert d["layout"]["preset"] == "twin-split"


@pytest.mark.asyncio
async def test_soft_delete_restore_and_permanent_purge(project_env, test_user):
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        inc_id = await _create_project(client, test_user["headers"])
        bundle = project_env["evidence_dir"] / inc_id
        bundle.mkdir(parents=True, exist_ok=True)
        (bundle / "telemetry.log").write_text("temp=95C\n", encoding="utf-8")
        incidents[inc_id].bundle_path = str(bundle)

        # Soft delete (Trash)
        del_res = await client.delete(f"/api/v1/incidents/{inc_id}", headers=test_user["headers"])
        assert del_res.status_code == 200, del_res.text
        assert del_res.json()["status"] == "TRASHED"
        assert del_res.json()["recoverable"] is True

        # Hidden from default active list
        active_list = await client.get("/api/v1/incidents", headers=test_user["headers"])
        assert all(i["id"] != inc_id for i in active_list.json()["incidents"])

        # Visible in Trash list
        trash_list = await client.get(
            "/api/v1/incidents?trashed=true", headers=test_user["headers"]
        )
        assert any(i["id"] == inc_id for i in trash_list.json()["incidents"])

        # Restore from Trash
        res_restore = await client.post(
            f"/api/v1/incidents/{inc_id}/restore", headers=test_user["headers"]
        )
        assert res_restore.status_code == 200, res_restore.text
        assert res_restore.json()["status"] == "RESTORED"

        active_after = await client.get("/api/v1/incidents", headers=test_user["headers"])
        assert any(i["id"] == inc_id for i in active_after.json()["incidents"])

        # Permanent delete removes disk bundle and registry entry
        purge_res = await client.delete(
            f"/api/v1/incidents/{inc_id}?permanent=true", headers=test_user["headers"]
        )
        assert purge_res.status_code == 200, purge_res.text
        assert purge_res.json()["status"] == "DELETED"
        assert not bundle.exists()
        assert inc_id not in incidents


@pytest.mark.asyncio
async def test_duplicate_clone_and_studio_filtering(project_env, test_user):
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        src_id = await _create_project(
            client,
            test_user["headers"],
            title="Gateway Pool Exhaustion",
            severity="critical",
            tags=["db", "pool"],
        )
        bundle = project_env["evidence_dir"] / src_id
        bundle.mkdir(parents=True, exist_ok=True)
        (bundle / "payments.toml").write_text("max_connections = 10\n", encoding="utf-8")
        incidents[src_id].bundle_path = str(bundle)

        await client.patch(
            f"/api/v1/incidents/{src_id}",
            headers=test_user["headers"],
            json={"notebook_md": "Original findings", "pinned": True},
        )

        dup_res = await client.post(
            f"/api/v1/incidents/{src_id}/duplicate",
            headers=test_user["headers"],
            json={"title": "Gateway Pool — Counterfactual Branch"},
        )
        assert dup_res.status_code == 200, dup_res.text
        dup_body = dup_res.json()
        clone_id = dup_body["incident_id"]
        assert clone_id != src_id
        assert dup_body["copied_files"] >= 1
        assert dup_body["project"]["notebook_md"] == "Original findings"
        assert (project_env["evidence_dir"] / clone_id / "payments.toml").is_file()

        # Filter by pinned & search query
        pinned_res = await client.get(
            "/api/v1/incidents?pinned=true", headers=test_user["headers"]
        )
        pinned_ids = [i["id"] for i in pinned_res.json()["incidents"]]
        assert src_id in pinned_ids
        assert clone_id not in pinned_ids

        search_res = await client.get(
            "/api/v1/incidents?q=Counterfactual&tag=pool", headers=test_user["headers"]
        )
        search_ids = [i["id"] for i in search_res.json()["incidents"]]
        assert search_ids == [clone_id]


@pytest.mark.asyncio
async def test_cross_owner_isolation_blocks_patch_and_delete(project_env, test_user):
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        inc_id = await _create_project(client, test_user["headers"])
        other_headers = await _make_second_user_headers()

        patch_res = await client.patch(
            f"/api/v1/incidents/{inc_id}",
            headers=other_headers,
            json={"title": "Unauthorized rename"},
        )
        assert patch_res.status_code == 403

        del_res = await client.delete(
            f"/api/v1/incidents/{inc_id}", headers=other_headers
        )
        assert del_res.status_code == 403
