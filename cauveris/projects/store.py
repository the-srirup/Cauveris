"""
SQLite-backed Project Metadata & Checkpoint Store (WAL mode).

Follows the same hermetic singleton discipline as
``cauveris.state_machine.persistence.PipelinePersistenceStore`` so unit tests
can point ``settings.projects_db_path`` at a temporary file and reset
``ProjectStore._instance = None`` cleanly.
"""

from __future__ import annotations

import json
import logging
import sqlite3
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional

from cauveris.config import get_settings
from cauveris.projects.models import (
    CheckpointNotFoundError,
    ProjectCheckpoint,
    ProjectNotFoundError,
    ProjectRecord,
    RevisionConflictError,
    random_checkpoint_id,
    utc_now_iso,
)

logger = logging.getLogger(__name__)


def _json_loads(raw: Optional[str], fallback: Any) -> Any:
    if not raw:
        return fallback
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, type(fallback)) else fallback
    except (json.JSONDecodeError, TypeError):
        return fallback


class ProjectStore:
    """Thread-safe SQLite store for mutable project metadata and checkpoints."""

    _instance: Optional["ProjectStore"] = None
    _lock = threading.RLock()

    def __init__(self, db_path: Optional[str] = None):
        settings = get_settings()
        self.db_path = Path(
            db_path or getattr(settings, "projects_db_path", "data/cauveris_projects.db")
        )
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._op_lock = threading.RLock()
        self._init_db()

    @classmethod
    def get_instance(cls) -> "ProjectStore":
        settings = get_settings()
        target = Path(getattr(settings, "projects_db_path", "data/cauveris_projects.db"))
        with cls._lock:
            if cls._instance is None or cls._instance.db_path != target:
                cls._instance = cls(str(target))
            return cls._instance

    @classmethod
    def reset_instance(cls) -> None:
        with cls._lock:
            cls._instance = None

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=30.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA synchronous = NORMAL")
        return conn

    def _init_db(self) -> None:
        with self._op_lock:
            with self._connect() as conn:
                conn.executescript(
                    """
                    CREATE TABLE IF NOT EXISTS project_metadata (
                        incident_id       TEXT PRIMARY KEY,
                        owner_user_id     TEXT NOT NULL DEFAULT '',
                        owner_org_id      TEXT NOT NULL DEFAULT '',
                        title             TEXT NOT NULL,
                        description       TEXT NOT NULL DEFAULT '',
                        system_name       TEXT,
                        severity          TEXT,
                        category          TEXT,
                        environment       TEXT,
                        tags_json         TEXT NOT NULL DEFAULT '[]',
                        notebook_md       TEXT NOT NULL DEFAULT '',
                        bookmarks_json    TEXT NOT NULL DEFAULT '[]',
                        layout_json       TEXT NOT NULL DEFAULT '{}',
                        sim_params_json   TEXT NOT NULL DEFAULT '{}',
                        selected_hyp_id   TEXT,
                        selected_patch_id TEXT,
                        pinned            INTEGER NOT NULL DEFAULT 0,
                        archived          INTEGER NOT NULL DEFAULT 0,
                        deleted_at        TEXT,
                        revision          INTEGER NOT NULL DEFAULT 1,
                        created_at        TEXT NOT NULL,
                        updated_at        TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS project_checkpoints (
                        checkpoint_id     TEXT PRIMARY KEY,
                        incident_id       TEXT NOT NULL,
                        revision          INTEGER NOT NULL,
                        label             TEXT NOT NULL,
                        notes             TEXT NOT NULL DEFAULT '',
                        kind              TEXT NOT NULL DEFAULT 'manual',
                        pipeline_state    TEXT NOT NULL DEFAULT 'IDLE',
                        active_stage_id   TEXT,
                        snapshot_json     TEXT NOT NULL,
                        created_by        TEXT NOT NULL DEFAULT '',
                        created_at        TEXT NOT NULL,
                        FOREIGN KEY (incident_id)
                            REFERENCES project_metadata(incident_id)
                            ON DELETE CASCADE
                    );

                    CREATE INDEX IF NOT EXISTS idx_projects_owner_deleted
                        ON project_metadata(owner_org_id, deleted_at, updated_at DESC);

                    CREATE INDEX IF NOT EXISTS idx_checkpoints_incident
                        ON project_checkpoints(incident_id, created_at DESC);
                    """
                )

    # ------------------------------------------------------------------ rows

    def _row_to_project(
        self, row: sqlite3.Row, checkpoint_count: int = 0
    ) -> ProjectRecord:
        return ProjectRecord(
            incident_id=row["incident_id"],
            owner_user_id=row["owner_user_id"] or "",
            owner_org_id=row["owner_org_id"] or "",
            title=row["title"] or "",
            description=row["description"] or "",
            system_name=row["system_name"],
            severity=row["severity"],
            category=row["category"],
            environment=row["environment"],
            tags=_json_loads(row["tags_json"], []),
            notebook_md=row["notebook_md"] or "",
            bookmarks=_json_loads(row["bookmarks_json"], []),
            layout=_json_loads(row["layout_json"], {}),
            sim_params=_json_loads(row["sim_params_json"], {}),
            selected_hyp_id=row["selected_hyp_id"],
            selected_patch_id=row["selected_patch_id"],
            pinned=bool(row["pinned"]),
            archived=bool(row["archived"]),
            deleted_at=row["deleted_at"],
            revision=int(row["revision"] or 1),
            created_at=row["created_at"] or "",
            updated_at=row["updated_at"] or "",
            checkpoint_count=checkpoint_count,
        )

    @staticmethod
    def _row_to_checkpoint(row: sqlite3.Row) -> ProjectCheckpoint:
        return ProjectCheckpoint(
            checkpoint_id=row["checkpoint_id"],
            incident_id=row["incident_id"],
            revision=int(row["revision"] or 1),
            label=row["label"] or "",
            notes=row["notes"] or "",
            kind=row["kind"] or "manual",
            pipeline_state=row["pipeline_state"] or "IDLE",
            active_stage_id=row["active_stage_id"],
            snapshot=_json_loads(row["snapshot_json"], {}),
            created_by=row["created_by"] or "",
            created_at=row["created_at"] or "",
        )

    # -------------------------------------------------------------- projects

    def ensure_project(
        self,
        incident_id: str,
        *,
        title: str = "",
        description: str = "",
        system_name: Optional[str] = None,
        severity: Optional[str] = None,
        category: Optional[str] = None,
        environment: Optional[str] = None,
        tags: Optional[List[str]] = None,
        owner_user_id: str = "",
        owner_org_id: str = "",
        created_at: Optional[str] = None,
    ) -> ProjectRecord:
        """Return existing project metadata or insert an initial row atomically."""
        with self._op_lock:
            with self._connect() as conn:
                row = conn.execute(
                    "SELECT * FROM project_metadata WHERE incident_id = ?",
                    (incident_id,),
                ).fetchone()
                if row is not None:
                    count_row = conn.execute(
                        "SELECT COUNT(*) AS cnt FROM project_checkpoints WHERE incident_id = ?",
                        (incident_id,),
                    ).fetchone()
                    return self._row_to_project(
                        row, int(count_row["cnt"]) if count_row else 0
                    )

                now = utc_now_iso()
                created = created_at or now
                conn.execute(
                    """
                    INSERT INTO project_metadata (
                        incident_id, owner_user_id, owner_org_id,
                        title, description, system_name,
                        severity, category, environment, tags_json,
                        notebook_md, bookmarks_json, layout_json, sim_params_json,
                        selected_hyp_id, selected_patch_id,
                        pinned, archived, deleted_at, revision,
                        created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '[]', '{}', '{}', NULL, NULL, 0, 0, NULL, 1, ?, ?)
                    """,
                    (
                        incident_id,
                        owner_user_id or "",
                        owner_org_id or "",
                        title or f"Incident {incident_id}",
                        description or "",
                        system_name,
                        severity,
                        category,
                        environment,
                        json.dumps(list(tags or [])),
                        created,
                        now,
                    ),
                )
                row = conn.execute(
                    "SELECT * FROM project_metadata WHERE incident_id = ?",
                    (incident_id,),
                ).fetchone()
                return self._row_to_project(row, 0)

    def ensure_from_incident(self, incident: Any) -> ProjectRecord:
        """Hydrate or fetch a ProjectRecord from a live ``Incident`` instance."""
        created_val = getattr(incident, "created_at", None)
        created_iso = created_val.isoformat() if hasattr(created_val, "isoformat") else None
        return self.ensure_project(
            str(getattr(incident, "id")),
            title=getattr(incident, "title", "") or "",
            description=getattr(incident, "description", "") or "",
            system_name=getattr(incident, "system_name", None),
            severity=getattr(incident, "severity", None),
            category=getattr(incident, "category", None),
            environment=getattr(incident, "environment", None),
            tags=list(getattr(incident, "tags", None) or []),
            owner_user_id=str(getattr(incident, "_owner_user_id", None) or ""),
            owner_org_id=str(getattr(incident, "_owner_org_id", None) or ""),
            created_at=created_iso,
        )

    def get_project(self, incident_id: str) -> Optional[ProjectRecord]:
        with self._op_lock:
            with self._connect() as conn:
                row = conn.execute(
                    "SELECT * FROM project_metadata WHERE incident_id = ?",
                    (incident_id,),
                ).fetchone()
                if row is None:
                    return None
                count_row = conn.execute(
                    "SELECT COUNT(*) AS cnt FROM project_checkpoints WHERE incident_id = ?",
                    (incident_id,),
                ).fetchone()
                return self._row_to_project(
                    row, int(count_row["cnt"]) if count_row else 0
                )

    def get_projects_map(self, incident_ids: Optional[List[str]] = None) -> Dict[str, ProjectRecord]:
        """Batch-fetch project records keyed by incident_id."""
        with self._op_lock:
            with self._connect() as conn:
                counts: Dict[str, int] = {}
                for crow in conn.execute(
                    "SELECT incident_id, COUNT(*) AS cnt FROM project_checkpoints GROUP BY incident_id"
                ):
                    counts[crow["incident_id"]] = int(crow["cnt"])

                if incident_ids is not None:
                    if not incident_ids:
                        return {}
                    placeholders = ",".join("?" for _ in incident_ids)
                    rows = conn.execute(
                        f"SELECT * FROM project_metadata WHERE incident_id IN ({placeholders})",
                        incident_ids,
                    ).fetchall()
                else:
                    rows = conn.execute("SELECT * FROM project_metadata").fetchall()

                return {
                    row["incident_id"]: self._row_to_project(
                        row, counts.get(row["incident_id"], 0)
                    )
                    for row in rows
                }

    def update_project(
        self,
        incident_id: str,
        updates: Dict[str, Any],
        *,
        expected_revision: Optional[int] = None,
    ) -> ProjectRecord:
        """Apply partial updates atomically, incrementing ``revision``."""
        with self._op_lock:
            with self._connect() as conn:
                row = conn.execute(
                    "SELECT * FROM project_metadata WHERE incident_id = ?",
                    (incident_id,),
                ).fetchone()
                if row is None:
                    raise ProjectNotFoundError(f"Project {incident_id} not found")

                current_rev = int(row["revision"] or 1)
                if expected_revision is not None and current_rev != expected_revision:
                    raise RevisionConflictError(expected_revision, current_rev)

                column_map = {
                    "title": ("title", lambda v: v),
                    "description": ("description", lambda v: v or ""),
                    "system_name": ("system_name", lambda v: v),
                    "severity": ("severity", lambda v: v),
                    "category": ("category", lambda v: v),
                    "environment": ("environment", lambda v: v),
                    "tags": ("tags_json", lambda v: json.dumps(list(v or []))),
                    "notebook_md": ("notebook_md", lambda v: v or ""),
                    "bookmarks": ("bookmarks_json", lambda v: json.dumps(list(v or []))),
                    "layout": ("layout_json", lambda v: json.dumps(dict(v or {}))),
                    "sim_params": ("sim_params_json", lambda v: json.dumps(dict(v or {}))),
                    "selected_hyp_id": ("selected_hyp_id", lambda v: v),
                    "selected_patch_id": ("selected_patch_id", lambda v: v),
                    "pinned": ("pinned", lambda v: 1 if v else 0),
                    "archived": ("archived", lambda v: 1 if v else 0),
                }

                set_clauses: List[str] = []
                params: List[Any] = []
                for key, val in updates.items():
                    if key not in column_map:
                        continue
                    col, transform = column_map[key]
                    set_clauses.append(f"{col} = ?")
                    params.append(transform(val))

                next_rev = current_rev + 1
                now = utc_now_iso()
                set_clauses.append("revision = ?")
                params.append(next_rev)
                set_clauses.append("updated_at = ?")
                params.append(now)
                params.append(incident_id)

                conn.execute(
                    f"UPDATE project_metadata SET {', '.join(set_clauses)} WHERE incident_id = ?",
                    params,
                )
                updated_row = conn.execute(
                    "SELECT * FROM project_metadata WHERE incident_id = ?",
                    (incident_id,),
                ).fetchone()
                count_row = conn.execute(
                    "SELECT COUNT(*) AS cnt FROM project_checkpoints WHERE incident_id = ?",
                    (incident_id,),
                ).fetchone()
                return self._row_to_project(
                    updated_row, int(count_row["cnt"]) if count_row else 0
                )

    def soft_delete(self, incident_id: str) -> ProjectRecord:
        """Move a project to Trash without removing its data."""
        with self._op_lock:
            with self._connect() as conn:
                row = conn.execute(
                    "SELECT * FROM project_metadata WHERE incident_id = ?",
                    (incident_id,),
                ).fetchone()
                if row is None:
                    raise ProjectNotFoundError(f"Project {incident_id} not found")
                now = utc_now_iso()
                next_rev = int(row["revision"] or 1) + 1
                conn.execute(
                    """
                    UPDATE project_metadata
                    SET deleted_at = ?, pinned = 0, revision = ?, updated_at = ?
                    WHERE incident_id = ?
                    """,
                    (now, next_rev, now, incident_id),
                )
                updated_row = conn.execute(
                    "SELECT * FROM project_metadata WHERE incident_id = ?",
                    (incident_id,),
                ).fetchone()
                return self._row_to_project(updated_row, 0)

    def restore_deleted(self, incident_id: str) -> ProjectRecord:
        """Restore a project from Trash."""
        with self._op_lock:
            with self._connect() as conn:
                row = conn.execute(
                    "SELECT * FROM project_metadata WHERE incident_id = ?",
                    (incident_id,),
                ).fetchone()
                if row is None:
                    raise ProjectNotFoundError(f"Project {incident_id} not found")
                now = utc_now_iso()
                next_rev = int(row["revision"] or 1) + 1
                conn.execute(
                    """
                    UPDATE project_metadata
                    SET deleted_at = NULL, revision = ?, updated_at = ?
                    WHERE incident_id = ?
                    """,
                    (next_rev, now, incident_id),
                )
                updated_row = conn.execute(
                    "SELECT * FROM project_metadata WHERE incident_id = ?",
                    (incident_id,),
                ).fetchone()
                count_row = conn.execute(
                    "SELECT COUNT(*) AS cnt FROM project_checkpoints WHERE incident_id = ?",
                    (incident_id,),
                ).fetchone()
                return self._row_to_project(
                    updated_row, int(count_row["cnt"]) if count_row else 0
                )

    def permanent_delete(self, incident_id: str) -> bool:
        """Permanently delete project metadata and cascading checkpoints."""
        with self._op_lock:
            with self._connect() as conn:
                cur = conn.execute(
                    "DELETE FROM project_metadata WHERE incident_id = ?",
                    (incident_id,),
                )
                return cur.rowcount > 0

    # ----------------------------------------------------------- checkpoints

    def create_checkpoint(
        self,
        incident_id: str,
        *,
        label: str,
        notes: str = "",
        kind: str = "manual",
        pipeline_state: str = "IDLE",
        active_stage_id: Optional[str] = None,
        snapshot: Optional[Dict[str, Any]] = None,
        created_by: str = "",
        checkpoint_id: Optional[str] = None,
        created_at: Optional[str] = None,
    ) -> ProjectCheckpoint:
        with self._op_lock:
            with self._connect() as conn:
                row = conn.execute(
                    "SELECT revision FROM project_metadata WHERE incident_id = ?",
                    (incident_id,),
                ).fetchone()
                if row is None:
                    raise ProjectNotFoundError(f"Project {incident_id} not found")

                cp_id = checkpoint_id or random_checkpoint_id()
                rev = int(row["revision"] or 1)
                ts = created_at or utc_now_iso()
                snap = dict(snapshot or {})
                conn.execute(
                    """
                    INSERT INTO project_checkpoints (
                        checkpoint_id, incident_id, revision,
                        label, notes, kind,
                        pipeline_state, active_stage_id,
                        snapshot_json, created_by, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        cp_id,
                        incident_id,
                        rev,
                        label,
                        notes or "",
                        kind or "manual",
                        pipeline_state or "IDLE",
                        active_stage_id,
                        json.dumps(snap, default=str),
                        created_by or "",
                        ts,
                    ),
                )
                cp_row = conn.execute(
                    "SELECT * FROM project_checkpoints WHERE checkpoint_id = ?",
                    (cp_id,),
                ).fetchone()
                return self._row_to_checkpoint(cp_row)

    def list_checkpoints(self, incident_id: str) -> List[ProjectCheckpoint]:
        with self._op_lock:
            with self._connect() as conn:
                rows = conn.execute(
                    """
                    SELECT * FROM project_checkpoints
                    WHERE incident_id = ?
                    ORDER BY created_at DESC, rowid DESC
                    """,
                    (incident_id,),
                ).fetchall()
                return [self._row_to_checkpoint(r) for r in rows]

    def get_checkpoint(
        self, incident_id: str, checkpoint_id: str
    ) -> ProjectCheckpoint:
        with self._op_lock:
            with self._connect() as conn:
                row = conn.execute(
                    """
                    SELECT * FROM project_checkpoints
                    WHERE incident_id = ? AND checkpoint_id = ?
                    """,
                    (incident_id, checkpoint_id),
                ).fetchone()
                if row is None:
                    raise CheckpointNotFoundError(
                        f"Checkpoint {checkpoint_id} not found for incident {incident_id}"
                    )
                return self._row_to_checkpoint(row)

    def delete_checkpoint(self, incident_id: str, checkpoint_id: str) -> bool:
        with self._op_lock:
            with self._connect() as conn:
                cur = conn.execute(
                    """
                    DELETE FROM project_checkpoints
                    WHERE incident_id = ? AND checkpoint_id = ?
                    """,
                    (incident_id, checkpoint_id),
                )
                return cur.rowcount > 0


def get_project_store() -> ProjectStore:
    """Return the active ProjectStore singleton."""
    return ProjectStore.get_instance()
