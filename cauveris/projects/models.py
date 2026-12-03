"""
Domain models and request/response schemas for Cauveris Engineering Projects.

A *Project* wraps an incident (``CAU-XXXX``) with first-class desktop
engineering workflow semantics: in-place Save (``PATCH``) with optimistic
revision concurrency, named Checkpoints, Lab Notebook markdown, synchronized
timeline/evidence Bookmarks, workbench layout presets, pinning, archiving,
and 30-day recoverable Trash.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field, field_validator

ALLOWED_SEVERITIES = frozenset({"critical", "high", "medium", "low"})
ALLOWED_CATEGORIES = frozenset(
    {"detection", "navigation", "planning", "control", "communication", "other"}
)
ALLOWED_ENVIRONMENTS = frozenset({"warehouse", "outdoor", "lab", "simulation", "other"})
ALLOWED_CHECKPOINT_KINDS = frozenset({"manual", "auto_stage", "pre_restore"})


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def random_checkpoint_id() -> str:
    return f"cp-{os.urandom(6).hex()}"


class ProjectError(Exception):
    """Base error for project operations."""

    code = "project_error"

    def __init__(self, message: str, **context: Any):
        super().__init__(message)
        self.message = message
        self.context = context


class ProjectNotFoundError(ProjectError):
    """Requested project record does not exist."""

    code = "project_not_found"


class CheckpointNotFoundError(ProjectError):
    """Requested checkpoint record does not exist."""

    code = "checkpoint_not_found"


class RevisionConflictError(ProjectError):
    """Optimistic concurrency check failed on save."""

    code = "revision_conflict"

    def __init__(self, expected: int, current: int):
        super().__init__(
            f"Project revision conflict: expected revision {expected}, current is {current}",
            expected_revision=expected,
            current_revision=current,
        )
        self.expected_revision = expected
        self.current_revision = current


class TimelineBookmarkModel(BaseModel):
    """A persistent annotation marker on a timeline frame or evidence line."""

    id: str = Field(..., min_length=1, max_length=64)
    label: str = Field(..., min_length=1, max_length=200)
    note: str = Field(default="", max_length=2000)
    color: str = Field(default="accent", max_length=32)
    timestamp_ms: Optional[float] = None
    artifact_path: Optional[str] = Field(default=None, max_length=512)
    line_number: Optional[int] = Field(default=None, ge=1)
    created_at: str = Field(default_factory=utc_now_iso)


class ProjectPatchRequest(BaseModel):
    """Partial update payload for in-place Project Save (Ctrl+S)."""

    title: Optional[str] = Field(default=None, min_length=1, max_length=240)
    description: Optional[str] = Field(default=None, max_length=8000)
    system_name: Optional[str] = Field(default=None, max_length=160)
    severity: Optional[str] = None
    category: Optional[str] = None
    environment: Optional[str] = None
    tags: Optional[List[str]] = None
    notebook_md: Optional[str] = Field(default=None, max_length=200_000)
    bookmarks: Optional[List[TimelineBookmarkModel]] = None
    layout: Optional[Dict[str, Any]] = None
    sim_params: Optional[Dict[str, Any]] = None
    selected_hyp_id: Optional[str] = Field(default=None, max_length=128)
    selected_patch_id: Optional[str] = Field(default=None, max_length=128)
    pinned: Optional[bool] = None
    archived: Optional[bool] = None
    expected_revision: Optional[int] = Field(default=None, ge=1)

    @field_validator("severity")
    @classmethod
    def _validate_severity(cls, value: Optional[str]) -> Optional[str]:
        if value is None or value == "":
            return None
        low = value.strip().lower()
        if low not in ALLOWED_SEVERITIES:
            raise ValueError(f"severity must be one of {sorted(ALLOWED_SEVERITIES)}")
        return low

    @field_validator("category")
    @classmethod
    def _validate_category(cls, value: Optional[str]) -> Optional[str]:
        if value is None or value == "":
            return None
        low = value.strip().lower()
        if low not in ALLOWED_CATEGORIES:
            raise ValueError(f"category must be one of {sorted(ALLOWED_CATEGORIES)}")
        return low

    @field_validator("environment")
    @classmethod
    def _validate_environment(cls, value: Optional[str]) -> Optional[str]:
        if value is None or value == "":
            return None
        low = value.strip().lower()
        if low not in ALLOWED_ENVIRONMENTS:
            raise ValueError(f"environment must be one of {sorted(ALLOWED_ENVIRONMENTS)}")
        return low

    @field_validator("tags")
    @classmethod
    def _validate_tags(cls, value: Optional[List[str]]) -> Optional[List[str]]:
        if value is None:
            return None
        cleaned: List[str] = []
        seen: set[str] = set()
        for raw in value:
            tag = str(raw).strip()
            if not tag or len(tag) > 64:
                continue
            key = tag.lower()
            if key not in seen:
                seen.add(key)
                cleaned.append(tag)
        return cleaned[:50]


class ProjectDuplicateRequest(BaseModel):
    """Request body for Save As / Clone / Branch from Checkpoint."""

    title: Optional[str] = Field(default=None, min_length=1, max_length=240)
    include_pipeline_state: bool = True
    from_checkpoint_id: Optional[str] = Field(default=None, max_length=64)


class CheckpointCreateRequest(BaseModel):
    """Request body for saving a named point-in-time checkpoint."""

    label: str = Field(..., min_length=1, max_length=200)
    notes: str = Field(default="", max_length=2000)
    kind: Literal["manual", "auto_stage", "pre_restore"] = "manual"


class ArtifactGrepRequest(BaseModel):
    """Bounded read-only search request against a single evidence artifact."""

    pattern: str = Field(..., min_length=1, max_length=200)
    case_sensitive: bool = False
    regex: bool = False
    max_matches: int = Field(default=100, ge=1, le=500)


@dataclass
class ProjectRecord:
    """Persisted mutable engineering state for an incident workspace."""

    incident_id: str
    title: str
    description: str = ""
    system_name: Optional[str] = None
    severity: Optional[str] = None
    category: Optional[str] = None
    environment: Optional[str] = None
    tags: List[str] = field(default_factory=list)
    notebook_md: str = ""
    bookmarks: List[Dict[str, Any]] = field(default_factory=list)
    layout: Dict[str, Any] = field(default_factory=dict)
    sim_params: Dict[str, Any] = field(default_factory=dict)
    selected_hyp_id: Optional[str] = None
    selected_patch_id: Optional[str] = None
    pinned: bool = False
    archived: bool = False
    deleted_at: Optional[str] = None
    revision: int = 1
    owner_user_id: str = ""
    owner_org_id: str = ""
    created_at: str = field(default_factory=utc_now_iso)
    updated_at: str = field(default_factory=utc_now_iso)
    checkpoint_count: int = 0

    def to_dict(self) -> Dict[str, Any]:
        return {
            "incident_id": self.incident_id,
            "title": self.title,
            "description": self.description,
            "system_name": self.system_name,
            "severity": self.severity,
            "category": self.category,
            "environment": self.environment,
            "tags": list(self.tags),
            "notebook_md": self.notebook_md,
            "bookmarks": list(self.bookmarks),
            "layout": dict(self.layout),
            "sim_params": dict(self.sim_params),
            "selected_hyp_id": self.selected_hyp_id,
            "selected_patch_id": self.selected_patch_id,
            "pinned": bool(self.pinned),
            "archived": bool(self.archived),
            "deleted_at": self.deleted_at,
            "revision": self.revision,
            "owner_user_id": self.owner_user_id,
            "owner_org_id": self.owner_org_id,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "checkpoint_count": self.checkpoint_count,
        }


@dataclass
class ProjectCheckpoint:
    """An immutable point-in-time snapshot of a project's investigation state."""

    checkpoint_id: str
    incident_id: str
    revision: int
    label: str
    notes: str = ""
    kind: str = "manual"
    pipeline_state: str = "IDLE"
    active_stage_id: Optional[str] = None
    snapshot: Dict[str, Any] = field(default_factory=dict)
    created_by: str = ""
    created_at: str = field(default_factory=utc_now_iso)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "checkpoint_id": self.checkpoint_id,
            "incident_id": self.incident_id,
            "revision": self.revision,
            "label": self.label,
            "notes": self.notes,
            "kind": self.kind,
            "pipeline_state": self.pipeline_state,
            "active_stage_id": self.active_stage_id,
            "snapshot": dict(self.snapshot),
            "created_by": self.created_by,
            "created_at": self.created_at,
        }


@dataclass
class SearchHit:
    """One match returned by project-wide search (Ctrl+K)."""

    kind: str  # artifact | event | hypothesis | patch | bookmark | notebook
    id: str
    title: str
    snippet: str
    route: str
    score: float = 1.0
    metadata: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "kind": self.kind,
            "id": self.id,
            "title": self.title,
            "snippet": self.snippet,
            "route": self.route,
            "score": self.score,
            "metadata": dict(self.metadata),
        }
