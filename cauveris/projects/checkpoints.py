"""
Checkpoint capture, manifest sync, and safe time-travel restore.

Restoring a checkpoint always creates an automatic ``pre_restore`` safety
checkpoint first so an engineer can never lose in-progress notes, bookmarks,
or selections by accident.
"""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

import yaml

from cauveris.config import get_settings
from cauveris.projects.models import ProjectCheckpoint, ProjectRecord
from cauveris.projects.store import ProjectStore, get_project_store

logger = logging.getLogger(__name__)


def resolve_pipeline_state(incident_id: str) -> Tuple[str, Optional[str]]:
    """Read the current pipeline state and active stage id without fabricating defaults."""
    try:
        from cauveris.api.main import pipeline_progress, pipeline_tasks

        orch = pipeline_tasks.get(incident_id)
        if orch is not None:
            summary = orch.get_pipeline_summary()
            return str(summary.get("state") or "IDLE"), summary.get("active_stage_id")

        progress = pipeline_progress.get(incident_id) or {}
        if progress:
            return (
                str(progress.get("state") or progress.get("workflow_status") or "IDLE"),
                progress.get("active_stage_id"),
            )
    except Exception as exc:
        logger.debug(f"Could not resolve live pipeline state for {incident_id}: {exc}")
    return "IDLE", None


def sync_project_to_incident_and_manifest(
    incident: Any, project: ProjectRecord
) -> None:
    """Mirror saved ProjectRecord fields onto the in-memory Incident and manifest.yaml."""
    incident.title = project.title
    incident.description = project.description
    if project.system_name is not None:
        incident.system_name = project.system_name
    incident.severity = project.severity
    incident.category = project.category
    incident.environment = project.environment
    incident.tags = list(project.tags)

    if not isinstance(getattr(incident, "manifest", None), dict):
        incident.manifest = {}

    incident.manifest["incident_id"] = incident.id
    incident.manifest["title"] = project.title
    incident.manifest["description"] = project.description
    if project.system_name is not None:
        incident.manifest["system_name"] = project.system_name
    if project.severity is not None:
        incident.manifest["severity"] = project.severity
    elif "severity" in incident.manifest:
        incident.manifest.pop("severity", None)
    if project.category is not None:
        incident.manifest["category"] = project.category
    elif "category" in incident.manifest:
        incident.manifest.pop("category", None)
    if project.environment is not None:
        incident.manifest["environment"] = project.environment
    elif "environment" in incident.manifest:
        incident.manifest.pop("environment", None)
    incident.manifest["tags"] = list(project.tags)
    incident.manifest["revision"] = project.revision
    incident.manifest["updated_at"] = project.updated_at

    # Persist manifest.yaml and .cauveris-incident.json atomically if bundle exists
    bundle_path = getattr(incident, "bundle_path", None)
    if not bundle_path:
        candidate = Path(get_settings().evidence_store_path) / incident.id
        if candidate.is_dir():
            bundle_path = str(candidate)

    if bundle_path:
        bundle_dir = Path(bundle_path)
        if bundle_dir.is_dir():
            try:
                tmp_manifest = bundle_dir / ".manifest.yaml.tmp"
                tmp_manifest.write_text(
                    yaml.safe_dump(
                        incident.manifest, sort_keys=False, default_flow_style=False
                    ),
                    encoding="utf-8",
                )
                tmp_manifest.replace(bundle_dir / "manifest.yaml")
            except OSError as exc:
                logger.warning(f"Could not sync manifest.yaml for {incident.id}: {exc}")

            try:
                snapshot = incident.metadata_snapshot() if hasattr(incident, "metadata_snapshot") else {}
                tmp_meta = bundle_dir / ".cauveris-incident.json.tmp"
                tmp_meta.write_text(
                    json.dumps(snapshot, indent=2, default=str), encoding="utf-8"
                )
                tmp_meta.replace(bundle_dir / ".cauveris-incident.json")
            except OSError as exc:
                logger.warning(f"Could not sync .cauveris-incident.json for {incident.id}: {exc}")


def capture_checkpoint(
    incident_id: str,
    incident: Any,
    *,
    label: str,
    notes: str = "",
    kind: str = "manual",
    user_id: str = "",
    store: Optional[ProjectStore] = None,
) -> ProjectCheckpoint:
    """Capture an immutable point-in-time snapshot of the project."""
    project_store = store or get_project_store()
    project = project_store.ensure_from_incident(incident)
    pipeline_state, active_stage_id = resolve_pipeline_state(incident_id)

    stage_summary: Dict[str, Any] = {}
    try:
        from cauveris.state_machine.persistence import PipelinePersistenceStore

        pstore = PipelinePersistenceStore.get_instance()
        stages = pstore.export_stages(incident_id)
        stage_summary = {
            "total": len(stages),
            "completed": sum(
                1 for s in stages if str(s.get("status", "")).upper() in ("SUCCESS", "COMPLETED")
            ),
            "failed": sum(1 for s in stages if str(s.get("status", "")).upper() == "FAILED"),
        }
    except Exception:
        stage_summary = {}

    snapshot: Dict[str, Any] = {
        "title": project.title,
        "description": project.description,
        "system_name": project.system_name,
        "severity": project.severity,
        "category": project.category,
        "environment": project.environment,
        "tags": list(project.tags),
        "notebook_md": project.notebook_md,
        "bookmarks": list(project.bookmarks),
        "layout": dict(project.layout),
        "sim_params": dict(project.sim_params),
        "selected_hyp_id": project.selected_hyp_id,
        "selected_patch_id": project.selected_patch_id,
        "stage_summary": stage_summary,
    }

    return project_store.create_checkpoint(
        incident_id,
        label=label,
        notes=notes,
        kind=kind,
        pipeline_state=pipeline_state,
        active_stage_id=active_stage_id,
        snapshot=snapshot,
        created_by=user_id,
    )


def restore_checkpoint(
    incident_id: str,
    incident: Any,
    checkpoint_id: str,
    *,
    user_id: str = "",
    store: Optional[ProjectStore] = None,
) -> Tuple[ProjectRecord, ProjectCheckpoint, ProjectCheckpoint]:
    """
    Restore a project's mutable state from ``checkpoint_id``.

    Automatically creates a ``pre_restore`` safety checkpoint before mutating
    the project, returning ``(updated_project, target_checkpoint, safety_checkpoint)``.
    """
    project_store = store or get_project_store()
    project_store.ensure_from_incident(incident)
    target = project_store.get_checkpoint(incident_id, checkpoint_id)

    safety_cp = capture_checkpoint(
        incident_id,
        incident,
        label=f"Auto-backup before restoring '{target.label}'",
        notes=f"Created automatically before restoring checkpoint {target.checkpoint_id}",
        kind="pre_restore",
        user_id=user_id,
        store=project_store,
    )

    snap = target.snapshot or {}
    updates = {
        "title": snap.get("title") or incident.title,
        "description": snap.get("description", ""),
        "system_name": snap.get("system_name"),
        "severity": snap.get("severity"),
        "category": snap.get("category"),
        "environment": snap.get("environment"),
        "tags": list(snap.get("tags") or []),
        "notebook_md": snap.get("notebook_md", ""),
        "bookmarks": list(snap.get("bookmarks") or []),
        "layout": dict(snap.get("layout") or {}),
        "sim_params": dict(snap.get("sim_params") or {}),
        "selected_hyp_id": snap.get("selected_hyp_id"),
        "selected_patch_id": snap.get("selected_patch_id"),
    }
    updated = project_store.update_project(incident_id, updates)
    sync_project_to_incident_and_manifest(incident, updated)
    return updated, target, safety_cp
