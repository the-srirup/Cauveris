"""
Restore a ``cauveris-session/v1`` or ``cauveris-session/v2`` archive into a
fresh, resumable workspace.

The import path is the mirror image of the builder: it verifies the archive,
materializes the evidence bundle into the evidence store, restores the
pipeline history, restores any v2 engineering project state (notebook,
bookmarks, layout, simulation parameters, checkpoints), and re-registers the
incident so the operator lands on a dashboard that looks like the one they left.

The honesty rule governs this module.  The restore reports what the archive
*contained*.  A session with no report comes back with no report and says so
in the summary — it is never presented as an incident that was investigated
and found clean.
"""

from __future__ import annotations

import hashlib
import json
import logging
import shutil
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import yaml

from cauveris.config import get_settings
from cauveris.schemas.base import StatusLabel
from cauveris.schemas.incident import Incident
from cauveris.sessions.manifest import parse_manifest
from cauveris.sessions.models import (
    SESSION_ARTIFACTS_DIR,
    SESSION_EVENTS_PATH,
    SESSION_MANIFEST_PATH,
    SESSION_PACKAGES_DIR,
    SESSION_PROJECT_CHECKPOINTS_PATH,
    SESSION_PROJECT_NOTEBOOK_PATH,
    SESSION_PROJECT_STATE_PATH,
    SESSION_REPORT_PATH,
    SESSION_STAGES_PATH,
    SUPPORTED_SESSION_FORMATS,
    SessionChecksumError,
    SessionFormatError,
    SessionImportSummary,
    verify_checksum,
)

logger = logging.getLogger(__name__)


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _copy_tree(source: Path, destination: Path) -> int:
    if not source.exists():
        return 0
    count = 0
    for file_path in sorted(source.rglob("*")):
        if not file_path.is_file():
            continue
        rel = file_path.relative_to(source)
        target = destination / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(file_path, target)
        count += 1
    return count


class SessionRestorer:
    """Restores a v1 or v2 session archive into the evidence, report, and project stores."""

    def __init__(self, settings=None):
        self.settings = settings or get_settings()

    # ------------------------------------------------------------- internals

    def _verify_checksums(self, staging: Path, manifest) -> None:
        for entry in manifest.files:
            member = staging / entry.path
            if not member.is_file():
                raise SessionChecksumError(
                    f"Session archive is missing a declared member: {entry.path}"
                )
            actual = _sha256_file(member)
            if not verify_checksum(entry.sha256, actual):
                raise SessionChecksumError(
                    f"Checksum mismatch for {entry.path}: "
                    f"expected {entry.sha256}, got {actual}"
                )

    @staticmethod
    def _read_json(path: Path) -> Dict[str, Any]:
        if not path.is_file():
            return {}
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError) as exc:
            logger.warning(f"Could not read session member {path}: {exc}")
            return {}
        return data if isinstance(data, dict) else {}

    # --------------------------------------------------------------- restore

    def restore(
        self,
        archive_path: Path,
        staging_dir: Path,
        *,
        user_id: str = "",
        org_id: str = "",
        incident_id: Optional[str] = None,
    ) -> SessionImportSummary:
        from cauveris.ingestion.controller import extract_zip_safely

        staging_dir.mkdir(parents=True, exist_ok=True)
        extract_zip_safely(archive_path, staging_dir, self.settings)

        manifest_file = staging_dir / SESSION_MANIFEST_PATH
        if not manifest_file.is_file():
            raise SessionFormatError(
                f"Archive is not a supported Cauveris session package "
                f"({SESSION_MANIFEST_PATH} is missing)"
            )

        manifest = parse_manifest(manifest_file.read_bytes(), allowed=SUPPORTED_SESSION_FORMATS)
        if manifest.format not in SUPPORTED_SESSION_FORMATS:
            raise SessionFormatError(
                f"Archive declares format {manifest.format!r}; "
                f"expected one of {list(SUPPORTED_SESSION_FORMATS)!r}"
            )

        self._verify_checksums(staging_dir, manifest)

        source_incident_id = manifest.incident_id or "unknown"
        new_incident_id = incident_id or f"CAU-{uuid.uuid4().hex[:8].upper()}"

        restored: List[str] = []
        missing: List[str] = []
        warnings: List[str] = []

        # --- evidence bundle ---------------------------------------------
        bundle_root = Path(self.settings.evidence_store_path) / new_incident_id
        bundle_root.mkdir(parents=True, exist_ok=True)
        artifacts_dir = staging_dir / SESSION_ARTIFACTS_DIR
        evidence_count = _copy_tree(artifacts_dir, bundle_root)
        if evidence_count:
            restored.append("evidence")
        else:
            missing.append("evidence")
            if artifacts_dir.exists():
                warnings.append("The session carried an evidence directory with no files.")

        # --- report --------------------------------------------------------
        report_source = staging_dir / SESSION_REPORT_PATH
        report_present = report_source.is_file()
        if report_present:
            report_dir = Path(self.settings.report_store_path) / new_incident_id
            report_dir.mkdir(parents=True, exist_ok=True)
            try:
                shutil.copy2(report_source, report_dir / "incident_report.json")
                restored.append("report")
            except OSError as exc:
                warnings.append(f"Could not restore the incident report: {exc}")
                report_present = False
                missing.append("report")
        else:
            missing.append("report")

        # --- repair packages ----------------------------------------------
        packages_dir = staging_dir / SESSION_PACKAGES_DIR
        package_count = 0
        if packages_dir.is_dir():
            archives_dir = Path(self.settings.report_store_path) / "packaging" / "archives"
            archives_dir.mkdir(parents=True, exist_ok=True)
            for package in sorted(packages_dir.glob("*.zip")):
                try:
                    shutil.copy2(package, archives_dir / package.name)
                    package_count += 1
                except OSError as exc:
                    warnings.append(f"Could not restore repair package {package.name}: {exc}")
            if package_count:
                restored.append("repair_packages")
            else:
                missing.append("repair_packages")
        else:
            missing.append("repair_packages")

        # --- incident + manifest -------------------------------------------
        bundle_manifest = self._bundle_manifest(manifest, new_incident_id)
        try:
            (bundle_root / "manifest.yaml").write_text(
                yaml.safe_dump(bundle_manifest, sort_keys=False, default_flow_style=False),
                encoding="utf-8",
            )
        except OSError as exc:
            warnings.append(f"Could not write the restored bundle manifest: {exc}")

        if user_id or org_id:
            try:
                (bundle_root / ".cauveris-owner.json").write_text(
                    json.dumps(
                        {
                            k: v
                            for k, v in (
                                ("owner_user_id", user_id or None),
                                ("owner_org_id", org_id or None),
                            )
                            if v
                        },
                        indent=2,
                    ),
                    encoding="utf-8",
                )
            except OSError as exc:
                warnings.append(f"Could not persist the owner sidecar: {exc}")

        metadata = {
            key: manifest_value
            for key, manifest_value in {
                "severity": manifest.severity,
                "category": manifest.category,
                "environment": manifest.environment,
                "tags": manifest.tags,
                "intake_method": manifest.intake_method,
                "approximate_time": manifest.approximate_time,
            }.items()
            if manifest_value not in (None, [], "")
        }
        if metadata:
            try:
                (bundle_root / ".cauveris-incident.json").write_text(
                    json.dumps(metadata, indent=2, default=str), encoding="utf-8"
                )
            except OSError as exc:
                warnings.append(f"Could not persist the incident metadata sidecar: {exc}")

        incident = Incident(
            id=new_incident_id,
            title=manifest.title or f"Incident {new_incident_id}",
            description=manifest.description or "Restored from a saved session package",
            system_name=manifest.system_name or "unknown-system",
            approximate_time=manifest.approximate_time,
            manifest=bundle_manifest,
            bundle_path=str(bundle_root),
            status=StatusLabel.OBSERVED,
            is_demonstration=bool(manifest.is_demonstration),
        )
        incident.apply_metadata_snapshot(metadata)
        incident.apply_metadata_to_manifest()
        incident._owner_user_id = user_id or None
        incident._owner_org_id = org_id or None

        # --- pipeline history -----------------------------------------------
        stage_count = 0
        event_count = 0
        stages_doc = self._read_json(staging_dir / SESSION_STAGES_PATH)
        events_doc = self._read_json(staging_dir / SESSION_EVENTS_PATH)
        stage_records = stages_doc.get("stages") or []
        event_records = events_doc.get("events") or []
        try:
            from cauveris.state_machine.persistence import PipelinePersistenceStore

            store = PipelinePersistenceStore.get_instance()
            store.initialize_incident_stages(
                new_incident_id, overwrite=True, record_event=False
            )
            stage_count = store.import_stages(new_incident_id, stage_records)
            event_count = store.import_events(new_incident_id, event_records)
            restored.append("pipeline_history")
        except Exception as exc:
            logger.warning(f"Could not restore pipeline history: {exc}")
            warnings.append(f"Pipeline history could not be restored: {exc}")
            missing.append("pipeline_history")

        # --- engineering workbench project state (v2 or enriched v1) --------
        checkpoint_count = 0
        notebook_present = False
        try:
            from cauveris.projects.store import get_project_store

            pstore = get_project_store()
            pstore.ensure_from_incident(incident)

            project_updates: Dict[str, Any] = {}
            state_file = staging_dir / SESSION_PROJECT_STATE_PATH
            if state_file.is_file():
                state_doc = self._read_json(state_file)
                for key in (
                    "bookmarks",
                    "layout",
                    "sim_params",
                    "selected_hyp_id",
                    "selected_patch_id",
                    "pinned",
                    "archived",
                ):
                    if key in state_doc:
                        project_updates[key] = state_doc[key]
                restored.append("project_state")

            notebook_file = staging_dir / SESSION_PROJECT_NOTEBOOK_PATH
            if notebook_file.is_file():
                notebook_text = notebook_file.read_text(encoding="utf-8", errors="replace")
                project_updates["notebook_md"] = notebook_text
                notebook_present = bool(notebook_text.strip())
                if notebook_present:
                    restored.append("notebook")

            if project_updates:
                pstore.update_project(new_incident_id, project_updates)

            cp_file = staging_dir / SESSION_PROJECT_CHECKPOINTS_PATH
            if cp_file.is_file():
                cp_doc = self._read_json(cp_file)
                for cp in cp_doc.get("checkpoints") or []:
                    if not isinstance(cp, dict):
                        continue
                    pstore.create_checkpoint(
                        new_incident_id,
                        label=str(cp.get("label") or "Restored checkpoint"),
                        notes=str(cp.get("notes") or ""),
                        kind=str(cp.get("kind") or "manual"),
                        pipeline_state=str(cp.get("pipeline_state") or "IDLE"),
                        active_stage_id=cp.get("active_stage_id"),
                        snapshot=cp.get("snapshot") if isinstance(cp.get("snapshot"), dict) else {},
                        created_by=user_id or str(cp.get("created_by") or ""),
                        created_at=cp.get("created_at") or None,
                    )
                    checkpoint_count += 1
                if checkpoint_count:
                    restored.append("checkpoints")
        except Exception as exc:
            logger.warning(f"Could not restore engineering project state: {exc}")
            warnings.append(f"Engineering project state could not be restored: {exc}")

        # --- register in the console ------------------------------------------
        self._register(incident, manifest)

        return SessionImportSummary(
            incident_id=new_incident_id,
            title=incident.title,
            restored=restored,
            missing=missing,
            pipeline_state=manifest.pipeline_state,
            active_stage_id=manifest.active_stage_id,
            report_present=report_present,
            stage_count=stage_count,
            event_count=event_count,
            repair_package_count=package_count,
            evidence_file_count=evidence_count,
            checkpoint_count=checkpoint_count,
            notebook_present=notebook_present,
            source_incident_id=source_incident_id,
            warnings=warnings,
        )

    # -------------------------------------------------------------- helpers

    @staticmethod
    def _bundle_manifest(manifest, new_incident_id: str) -> Dict[str, Any]:
        return {
            "incident_id": new_incident_id,
            "title": manifest.title,
            "description": manifest.description,
            "system_name": manifest.system_name,
            "approximate_time": manifest.approximate_time,
            "severity": manifest.severity,
            "category": manifest.category,
            "environment": manifest.environment,
            "tags": list(manifest.tags or []),
            "intake_method": manifest.intake_method,
            "is_demonstration": manifest.is_demonstration,
            "source_session_id": manifest.session_id,
            "source_incident_id": manifest.incident_id,
            "source_pipeline_state": manifest.pipeline_state,
            "source_active_stage_id": manifest.active_stage_id,
            "restored_at": datetime.now(timezone.utc).isoformat(),
            "session_format": manifest.format,
        }

    @staticmethod
    def _register(incident: Incident, manifest) -> None:
        try:
            from cauveris.api.main import incidents, pipeline_progress, pipeline_tasks
            from cauveris.state_machine.orchestrator import (
                PipelineContext,
                PipelineOrchestrator,
                WorkflowStatus,
            )

            incidents[incident.id] = incident

            orch = PipelineOrchestrator()
            orch.context = PipelineContext(incident=incident)
            orch.current_state = manifest.pipeline_state or "IDLE"
            orch.active_stage_id = manifest.active_stage_id
            try:
                orch.workflow_status = WorkflowStatus(manifest.pipeline_state)
            except (ValueError, TypeError):
                pass
            pipeline_tasks[incident.id] = orch
            pipeline_progress[incident.id] = orch.get_pipeline_summary()
        except Exception as exc:  # pragma: no cover - defensive
            logger.warning(f"Could not register the restored incident: {exc}")


def restore_session(
    archive_path: Path,
    staging_dir: Path,
    *,
    user_id: str = "",
    org_id: str = "",
    incident_id: Optional[str] = None,
    settings=None,
) -> SessionImportSummary:
    restorer = SessionRestorer(settings)
    return restorer.restore(
        archive_path,
        staging_dir,
        user_id=user_id,
        org_id=org_id,
        incident_id=incident_id,
    )
