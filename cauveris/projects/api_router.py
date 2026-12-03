"""
HTTP surface for Cauveris Engineering Project Lifecycle, Checkpoints, Search, and Grep.

Endpoints (mounted under ``/api/v1/incidents``):
* ``PATCH  /api/v1/incidents/{incident_id}``                              In-place Save (Ctrl+S)
* ``DELETE /api/v1/incidents/{incident_id}``                              Soft-delete (Trash) or permanent purge
* ``POST   /api/v1/incidents/{incident_id}/restore``                      Restore from Trash
* ``POST   /api/v1/incidents/{incident_id}/duplicate``                    Save As / Clone / Branch from checkpoint
* ``GET    /api/v1/incidents/{incident_id}/checkpoints``                  List named checkpoints
* ``POST   /api/v1/incidents/{incident_id}/checkpoints``                  Create named checkpoint (Ctrl+Shift+S)
* ``POST   /api/v1/incidents/{incident_id}/checkpoints/{cp_id}/restore``  Safe time-travel restore
* ``DELETE /api/v1/incidents/{incident_id}/checkpoints/{cp_id}``          Delete checkpoint
* ``GET    /api/v1/incidents/{incident_id}/search``                       Real project-wide search (Ctrl+K)
* ``POST   /api/v1/incidents/{incident_id}/artifacts/{artifact_id}/grep`` Real bounded artifact grep

Every endpoint enforces JWT auth, RBAC permissions, org/owner scoping, and audit logging.
"""

from __future__ import annotations

import json
import logging
import shutil
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

from fastapi import APIRouter, Depends, HTTPException, Query, Request

from cauveris.api.deps import get_current_user
from cauveris.auth import AuditLogEntry, UserRole, get_auth_store
from cauveris.config import get_settings
from cauveris.projects.checkpoints import (
    capture_checkpoint,
    restore_checkpoint,
    sync_project_to_incident_and_manifest,
)
from cauveris.projects.models import (
    ArtifactGrepRequest,
    CheckpointCreateRequest,
    CheckpointNotFoundError,
    ProjectDuplicateRequest,
    ProjectNotFoundError,
    ProjectPatchRequest,
    RevisionConflictError,
)
from cauveris.projects.search import grep_artifact, search_project
from cauveris.projects.store import get_project_store
from cauveris.schemas.base import StatusLabel
from cauveris.schemas.incident import Incident

logger = logging.getLogger(__name__)

router = APIRouter(
    prefix="/api/v1/incidents",
    tags=["projects"],
)


# ---------------------------------------------------------------------------
# authorization & resolution helpers
# ---------------------------------------------------------------------------


def _resolve_incident(incident_id: str) -> Any:
    from cauveris.api.main import _ensure_incident

    incident = _ensure_incident(incident_id)
    if incident is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "incident_not_found", "incident_id": incident_id},
        )
    return incident


async def _audit(
    request: Request,
    auth_store: Any,
    user: Any,
    org_id: str,
    action: str,
    resource_id: str,
    decision: str,
    reason: str = "",
    resource_owner_id: Optional[str] = None,
) -> None:
    try:
        await auth_store.write_audit_log(
            AuditLogEntry(
                user_id=user.id,
                org_id=org_id,
                action=action,
                resource_type="project",
                resource_id=resource_id,
                resource_owner_id=resource_owner_id,
                decision=decision,
                reason=reason,
                ip_address=(
                    request.headers.get("X-Forwarded-For", "").split(",")[0].strip()
                    or (request.client.host if request.client else "unknown")
                ),
                user_agent=request.headers.get("User-Agent", ""),
                request_id=getattr(request.state, "request_id", None),
            )
        )
    except Exception as exc:  # pragma: no cover
        logger.warning(f"Could not write project audit log entry: {exc}")


async def _authorize(
    request: Request,
    incident: Any,
    user_data: tuple,
    action: str,
    required_permissions: List[str],
) -> tuple:
    user_id, org_id, _role = user_data
    auth_store = get_auth_store()
    if not auth_store:
        raise HTTPException(status_code=503, detail={"error": "auth_store_unavailable"})

    user = await auth_store.get_user(user_id)
    if not user:
        raise HTTPException(status_code=401, detail={"error": "user_not_found"})

    is_admin = (
        getattr(user, "is_superuser", False)
        or user.has_permission("*")
        or user.has_permission("incident:*")
        or getattr(user, "role", None) in (UserRole.ADMIN, UserRole.SUPER_ADMIN)
    )

    if not is_admin and not any(user.has_permission(perm) for perm in required_permissions):
        await _audit(
            request,
            auth_store,
            user,
            org_id,
            action,
            str(getattr(incident, "id", "")),
            "deny",
            f"Missing permission: one of {required_permissions}",
        )
        raise HTTPException(
            status_code=403,
            detail={
                "error": "insufficient_permissions",
                "required": required_permissions,
            },
        )

    owner_user = getattr(incident, "_owner_user_id", None)
    owner_org = getattr(incident, "_owner_org_id", None)

    if not is_admin:
        if owner_org and owner_org != org_id:
            await _audit(
                request,
                auth_store,
                user,
                org_id,
                action,
                str(getattr(incident, "id", "")),
                "deny",
                "Cross-organization project access denied",
                owner_user,
            )
            raise HTTPException(
                status_code=403,
                detail={"error": "access_denied", "incident_id": str(getattr(incident, "id", ""))},
            )
        if owner_user and owner_user != user_id:
            await _audit(
                request,
                auth_store,
                user,
                org_id,
                action,
                str(getattr(incident, "id", "")),
                "deny",
                "Not authorized to access another user's project",
                owner_user,
            )
            raise HTTPException(
                status_code=403,
                detail={"error": "access_denied", "incident_id": str(getattr(incident, "id", ""))},
            )

    return user, auth_store


# ---------------------------------------------------------------------------
# PATCH / DELETE / RESTORE / DUPLICATE
# ---------------------------------------------------------------------------


@router.patch("/{incident_id}", name="patch_project")
async def patch_project(
    request: Request,
    incident_id: str,
    payload: ProjectPatchRequest,
    user_data: tuple = Depends(get_current_user),
) -> Dict[str, Any]:
    """
    In-place Project Save (Ctrl+S).

    Persists metadata, lab notebook, timeline bookmarks, layout preferences,
    simulation parameters, pin/archive flags, and selected hypothesis/patch
    atomically with optional optimistic concurrency checking.
    """
    incident = _resolve_incident(incident_id)
    user, auth_store = await _authorize(
        request,
        incident,
        user_data,
        "project.update",
        ["incident:update_own", "incident:update_any"],
    )

    store = get_project_store()
    store.ensure_from_incident(incident)

    raw_updates = payload.model_dump(exclude_unset=True)
    expected_revision = raw_updates.pop("expected_revision", None)
    if "bookmarks" in raw_updates and raw_updates["bookmarks"] is not None:
        raw_updates["bookmarks"] = [
            bm.model_dump() if hasattr(bm, "model_dump") else dict(bm)
            for bm in raw_updates["bookmarks"]
        ]

    try:
        updated = store.update_project(
            incident_id,
            raw_updates,
            expected_revision=expected_revision,
        )
    except RevisionConflictError as exc:
        raise HTTPException(
            status_code=409,
            detail={
                "error": exc.code,
                "message": exc.message,
                "expected_revision": exc.expected_revision,
                "current_revision": exc.current_revision,
            },
        )
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=404, detail={"error": exc.code, "message": exc.message})

    sync_project_to_incident_and_manifest(incident, updated)

    await _audit(
        request,
        auth_store,
        user,
        user_data[1],
        "project.update",
        incident_id,
        "allow",
        f"Saved revision {updated.revision}",
        getattr(incident, "_owner_user_id", None),
    )

    return {
        "status": "SAVED",
        "incident_id": incident_id,
        "revision": updated.revision,
        "updated_at": updated.updated_at,
        "project": updated.to_dict(),
    }


@router.delete("/{incident_id}", name="delete_project")
async def delete_project(
    request: Request,
    incident_id: str,
    permanent: bool = Query(default=False),
    user_data: tuple = Depends(get_current_user),
) -> Dict[str, Any]:
    """
    Soft-delete a project into Trash (default) or permanently purge it
    (``?permanent=true``).
    """
    incident = _resolve_incident(incident_id)
    user, auth_store = await _authorize(
        request,
        incident,
        user_data,
        "project.delete" if permanent else "project.trash",
        ["incident:delete_any", "incident:update_own", "incident:update_any"],
    )

    store = get_project_store()
    store.ensure_from_incident(incident)

    if not permanent:
        trashed = store.soft_delete(incident_id)
        await _audit(
            request,
            auth_store,
            user,
            user_data[1],
            "project.trash",
            incident_id,
            "allow",
            "Moved project to Trash",
            getattr(incident, "_owner_user_id", None),
        )
        return {
            "status": "TRASHED",
            "incident_id": incident_id,
            "deleted_at": trashed.deleted_at,
            "recoverable": True,
        }

    # Permanent purge
    from cauveris.api.main import (
        incidents,
        pipeline_contexts,
        pipeline_progress,
        pipeline_tasks,
    )

    settings = get_settings()
    bundle_dir = Path(settings.evidence_store_path) / incident_id
    report_dir = Path(settings.report_store_path) / incident_id

    if bundle_dir.exists() and bundle_dir.is_dir():
        shutil.rmtree(bundle_dir, ignore_errors=True)
    if report_dir.exists() and report_dir.is_dir():
        shutil.rmtree(report_dir, ignore_errors=True)

    incidents.pop(incident_id, None)
    pipeline_tasks.pop(incident_id, None)
    pipeline_progress.pop(incident_id, None)
    pipeline_contexts.pop(incident_id, None)
    store.permanent_delete(incident_id)

    await _audit(
        request,
        auth_store,
        user,
        user_data[1],
        "project.delete",
        incident_id,
        "allow",
        "Permanently deleted project",
        getattr(incident, "_owner_user_id", None),
    )

    return {
        "status": "DELETED",
        "incident_id": incident_id,
        "recoverable": False,
    }


@router.post("/{incident_id}/restore", name="restore_project")
async def restore_project(
    request: Request,
    incident_id: str,
    user_data: tuple = Depends(get_current_user),
) -> Dict[str, Any]:
    """Restore a soft-deleted project from Trash."""
    incident = _resolve_incident(incident_id)
    user, auth_store = await _authorize(
        request,
        incident,
        user_data,
        "project.restore",
        ["incident:update_own", "incident:update_any"],
    )

    store = get_project_store()
    store.ensure_from_incident(incident)
    restored = store.restore_deleted(incident_id)
    sync_project_to_incident_and_manifest(incident, restored)

    await _audit(
        request,
        auth_store,
        user,
        user_data[1],
        "project.restore",
        incident_id,
        "allow",
        "Restored project from Trash",
        getattr(incident, "_owner_user_id", None),
    )

    return {
        "status": "RESTORED",
        "incident_id": incident_id,
        "project": restored.to_dict(),
    }


@router.post("/{incident_id}/duplicate", name="duplicate_project")
async def duplicate_project(
    request: Request,
    incident_id: str,
    payload: Optional[ProjectDuplicateRequest] = None,
    user_data: tuple = Depends(get_current_user),
) -> Dict[str, Any]:
    """
    Save As / Clone / Branch from Checkpoint into a new independent project.
    """
    body = payload or ProjectDuplicateRequest()
    source_incident = _resolve_incident(incident_id)
    user, auth_store = await _authorize(
        request,
        source_incident,
        user_data,
        "project.duplicate",
        ["incident:create"],
    )

    user_id, org_id, _role = user_data
    store = get_project_store()
    source_project = store.ensure_from_incident(source_incident)

    # Optionally branch mutable state from a specific checkpoint
    source_state: Dict[str, Any] = source_project.to_dict()
    branched_from: Optional[str] = None
    if body.from_checkpoint_id:
        try:
            cp = store.get_checkpoint(incident_id, body.from_checkpoint_id)
            source_state.update(cp.snapshot or {})
            branched_from = cp.checkpoint_id
        except CheckpointNotFoundError as exc:
            raise HTTPException(
                status_code=404, detail={"error": exc.code, "message": exc.message}
            )

    new_id = f"CAU-{uuid.uuid4().hex[:8].upper()}"
    new_title = body.title or f"{source_state.get('title') or source_incident.title} (Copy)"

    settings = get_settings()
    src_bundle = Path(
        getattr(source_incident, "bundle_path", None)
        or (Path(settings.evidence_store_path) / incident_id)
    )
    dst_bundle = Path(settings.evidence_store_path) / new_id
    dst_bundle.mkdir(parents=True, exist_ok=True)

    copied_files = 0
    if src_bundle.is_dir():
        for item in sorted(src_bundle.rglob("*")):
            if not item.is_file():
                continue
            if item.name in (".cauveris-owner.json", ".cauveris-incident.json"):
                continue
            rel = item.relative_to(src_bundle)
            target = dst_bundle / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(item, target)
            copied_files += 1

    # Write owner sidecar for the caller
    (dst_bundle / ".cauveris-owner.json").write_text(
        json.dumps(
            {
                k: v
                for k, v in (("owner_user_id", user_id), ("owner_org_id", org_id))
                if v
            },
            indent=2,
        ),
        encoding="utf-8",
    )

    # Optionally clone report and pipeline history
    if body.include_pipeline_state:
        src_report = Path(settings.report_store_path) / incident_id / "incident_report.json"
        if src_report.is_file():
            dst_report_dir = Path(settings.report_store_path) / new_id
            dst_report_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src_report, dst_report_dir / "incident_report.json")
        try:
            from cauveris.state_machine.persistence import PipelinePersistenceStore

            pstore = PipelinePersistenceStore.get_instance()
            stages = pstore.export_stages(incident_id)
            events = pstore.export_events(incident_id)
            if stages or events:
                pstore.initialize_incident_stages(new_id, overwrite=True, record_event=False)
                pstore.import_stages(new_id, stages)
                pstore.import_events(new_id, events)
        except Exception as exc:
            logger.warning(f"Could not clone pipeline history for {new_id}: {exc}")

    # Create in-memory Incident and ProjectRecord
    from cauveris.api.main import incidents

    cloned_incident = Incident(
        id=new_id,
        title=new_title,
        description=source_state.get("description") or source_incident.description or "",
        system_name=source_state.get("system_name") or source_incident.system_name,
        approximate_time=source_incident.approximate_time,
        evidence_items=list(source_incident.evidence_items),
        manifest=dict(source_incident.manifest or {}),
        status=StatusLabel.OBSERVED,
        bundle_path=str(dst_bundle),
        artifact_inventory=[
            {**dict(item), "incident_id": new_id}
            for item in (source_incident.artifact_inventory or [])
            if isinstance(item, dict)
        ],
        is_demonstration=False,
        severity=source_state.get("severity"),
        category=source_state.get("category"),
        environment=source_state.get("environment"),
        tags=list(source_state.get("tags") or []),
        intake_method=getattr(source_incident, "intake_method", None),
        evidence_count=source_incident.evidence_count,
        required_evidence_count=source_incident.required_evidence_count,
    )
    cloned_incident._owner_user_id = user_id
    cloned_incident._owner_org_id = org_id
    incidents[new_id] = cloned_incident

    store.ensure_from_incident(cloned_incident)
    cloned_project = store.update_project(
        new_id,
        {
            "title": new_title,
            "description": source_state.get("description") or "",
            "system_name": source_state.get("system_name"),
            "severity": source_state.get("severity"),
            "category": source_state.get("category"),
            "environment": source_state.get("environment"),
            "tags": list(source_state.get("tags") or []),
            "notebook_md": source_state.get("notebook_md") or "",
            "bookmarks": list(source_state.get("bookmarks") or []),
            "layout": dict(source_state.get("layout") or {}),
            "sim_params": dict(source_state.get("sim_params") or {}),
            "selected_hyp_id": source_state.get("selected_hyp_id"),
            "selected_patch_id": source_state.get("selected_patch_id"),
        },
    )
    sync_project_to_incident_and_manifest(cloned_incident, cloned_project)

    await _audit(
        request,
        auth_store,
        user,
        org_id,
        "project.duplicate",
        new_id,
        "allow",
        f"Duplicated from {incident_id}" + (f" (checkpoint {branched_from})" if branched_from else ""),
        user_id,
    )

    return {
        "status": "DUPLICATED",
        "incident_id": new_id,
        "source_incident_id": incident_id,
        "branched_from_checkpoint_id": branched_from,
        "copied_files": copied_files,
        "project": cloned_project.to_dict(),
    }


# ---------------------------------------------------------------------------
# CHECKPOINTS
# ---------------------------------------------------------------------------


@router.get("/{incident_id}/checkpoints", name="list_project_checkpoints")
async def list_project_checkpoints(
    request: Request,
    incident_id: str,
    user_data: tuple = Depends(get_current_user),
) -> Dict[str, Any]:
    """List saved checkpoints for a project, newest first."""
    incident = _resolve_incident(incident_id)
    await _authorize(request, incident, user_data, "project.checkpoints.list", ["incident:read"])

    store = get_project_store()
    store.ensure_from_incident(incident)
    checkpoints = store.list_checkpoints(incident_id)
    return {
        "incident_id": incident_id,
        "count": len(checkpoints),
        "checkpoints": [cp.to_dict() for cp in checkpoints],
    }


@router.post("/{incident_id}/checkpoints", status_code=201, name="create_project_checkpoint")
async def create_project_checkpoint(
    request: Request,
    incident_id: str,
    payload: CheckpointCreateRequest,
    user_data: tuple = Depends(get_current_user),
) -> Dict[str, Any]:
    """Create a named immutable checkpoint (Ctrl+Shift+S)."""
    incident = _resolve_incident(incident_id)
    user, auth_store = await _authorize(
        request,
        incident,
        user_data,
        "project.checkpoints.create",
        ["incident:update_own", "incident:update_any"],
    )

    cp = capture_checkpoint(
        incident_id,
        incident,
        label=payload.label,
        notes=payload.notes,
        kind=payload.kind,
        user_id=user_data[0],
    )

    await _audit(
        request,
        auth_store,
        user,
        user_data[1],
        "project.checkpoints.create",
        incident_id,
        "allow",
        f"Created checkpoint {cp.checkpoint_id}: {cp.label}",
        getattr(incident, "_owner_user_id", None),
    )

    return {
        "status": "CREATED",
        "incident_id": incident_id,
        "checkpoint": cp.to_dict(),
    }


@router.post(
    "/{incident_id}/checkpoints/{checkpoint_id}/restore",
    name="restore_project_checkpoint",
)
async def restore_project_checkpoint(
    request: Request,
    incident_id: str,
    checkpoint_id: str,
    user_data: tuple = Depends(get_current_user),
) -> Dict[str, Any]:
    """
    Restore a project to a previously saved checkpoint.

    Automatically creates a ``pre_restore`` safety checkpoint first.
    """
    incident = _resolve_incident(incident_id)
    user, auth_store = await _authorize(
        request,
        incident,
        user_data,
        "project.checkpoints.restore",
        ["incident:update_own", "incident:update_any"],
    )

    try:
        updated, target, safety = restore_checkpoint(
            incident_id, incident, checkpoint_id, user_id=user_data[0]
        )
    except CheckpointNotFoundError as exc:
        raise HTTPException(
            status_code=404, detail={"error": exc.code, "message": exc.message}
        )

    await _audit(
        request,
        auth_store,
        user,
        user_data[1],
        "project.checkpoints.restore",
        incident_id,
        "allow",
        f"Restored checkpoint {target.checkpoint_id} (backup: {safety.checkpoint_id})",
        getattr(incident, "_owner_user_id", None),
    )

    return {
        "status": "RESTORED",
        "incident_id": incident_id,
        "restored_checkpoint": target.to_dict(),
        "safety_checkpoint": safety.to_dict(),
        "project": updated.to_dict(),
    }


@router.delete(
    "/{incident_id}/checkpoints/{checkpoint_id}",
    name="delete_project_checkpoint",
)
async def delete_project_checkpoint(
    request: Request,
    incident_id: str,
    checkpoint_id: str,
    user_data: tuple = Depends(get_current_user),
) -> Dict[str, Any]:
    """Delete a specific checkpoint."""
    incident = _resolve_incident(incident_id)
    user, auth_store = await _authorize(
        request,
        incident,
        user_data,
        "project.checkpoints.delete",
        ["incident:update_own", "incident:update_any"],
    )

    store = get_project_store()
    deleted = store.delete_checkpoint(incident_id, checkpoint_id)
    if not deleted:
        raise HTTPException(
            status_code=404,
            detail={"error": "checkpoint_not_found", "checkpoint_id": checkpoint_id},
        )

    await _audit(
        request,
        auth_store,
        user,
        user_data[1],
        "project.checkpoints.delete",
        incident_id,
        "allow",
        f"Deleted checkpoint {checkpoint_id}",
        getattr(incident, "_owner_user_id", None),
    )

    return {"status": "DELETED", "checkpoint_id": checkpoint_id}


# ---------------------------------------------------------------------------
# PROJECT-WIDE SEARCH & REAL ARTIFACT GREP
# ---------------------------------------------------------------------------


@router.get("/{incident_id}/search", name="search_project_entities")
async def search_project_entities(
    request: Request,
    incident_id: str,
    q: str = Query(default="", max_length=200),
    types: Optional[str] = Query(default=None),
    limit: int = Query(default=30, ge=1, le=100),
    user_data: tuple = Depends(get_current_user),
) -> Dict[str, Any]:
    """Real project-wide search across artifacts, events, hypotheses, patches, bookmarks, and notebook."""
    incident = _resolve_incident(incident_id)
    await _authorize(request, incident, user_data, "project.search", ["incident:read"])

    store = get_project_store()
    project = store.get_project(incident_id)

    parsed_types: Optional[Set[str]] = None
    if types:
        parsed_types = {t.strip().lower() for t in types.split(",") if t.strip()}

    return search_project(
        incident,
        project,
        query=q,
        types=parsed_types,
        limit=limit,
    )


@router.post("/{incident_id}/artifacts/{artifact_id:path}/grep", name="grep_incident_artifact")
async def grep_incident_artifact(
    request: Request,
    incident_id: str,
    artifact_id: str,
    payload: ArtifactGrepRequest,
    user_data: tuple = Depends(get_current_user),
) -> Dict[str, Any]:
    """Bounded read-only grep over a verified artifact on disk with secret redaction."""
    incident = _resolve_incident(incident_id)
    await _authorize(request, incident, user_data, "artifact.grep", ["incident:read"])

    try:
        return grep_artifact(
            incident,
            artifact_id,
            pattern=payload.pattern,
            case_sensitive=payload.case_sensitive,
            regex=payload.regex,
            max_matches=payload.max_matches,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail={"error": "artifact_not_found", "message": str(exc)})
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"error": "artifact_grep_rejected", "message": str(exc)})
    except Exception as exc:
        logger.warning(f"Artifact grep failed for {incident_id}/{artifact_id}: {exc}")
        raise HTTPException(status_code=400, detail={"error": "artifact_grep_error", "message": str(exc)})
