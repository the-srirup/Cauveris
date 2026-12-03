"""
Real read-only artifact grep and project-wide search for the Engineering Workbench.

Every search hit and grep match is grounded strictly in real persisted project
data, evidence files on disk, timeline events, hypotheses, patches, bookmarks,
and the engineer's lab notebook. Nothing is ever fabricated.
"""

from __future__ import annotations

import logging
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

from cauveris.config import get_settings
from cauveris.model_gateway.security import redact_secrets
from cauveris.projects.models import ProjectRecord, SearchHit
from cauveris.security import safe_join

logger = logging.getLogger(__name__)

# Safety bounds for bounded read-only file scanning
MAX_GREP_FILE_BYTES = 5 * 1024 * 1024  # 5 MB
MAX_GREP_LINES = 100_000
MAX_LINE_SNIPPET = 400
MAX_SEARCH_FILES_SCANNED = 60
MAX_SEARCH_FILE_BYTES = 512 * 1024  # 512 KB per file during broad project search

TEXT_EXTENSIONS = frozenset(
    {
        ".txt",
        ".log",
        ".json",
        ".jsonl",
        ".yaml",
        ".yml",
        ".toml",
        ".ini",
        ".cfg",
        ".conf",
        ".csv",
        ".tsv",
        ".md",
        ".py",
        ".ts",
        ".tsx",
        ".js",
        ".jsx",
        ".go",
        ".rs",
        ".c",
        ".cc",
        ".cpp",
        ".h",
        ".hpp",
        ".java",
        ".rb",
        ".sh",
        ".bash",
        ".ps1",
        ".xml",
        ".sql",
        ".env",
        ".diff",
        ".patch",
    }
)


def _is_binary_sample(raw: bytes) -> bool:
    return b"\x00" in raw[:4096]


def _resolve_bundle_dir(incident: Any) -> Optional[Path]:
    bundle_path = getattr(incident, "bundle_path", None)
    if bundle_path:
        p = Path(bundle_path)
        if p.is_dir():
            return p
    inc_id = getattr(incident, "id", None)
    if inc_id:
        candidate = Path(get_settings().evidence_store_path) / str(inc_id)
        if candidate.is_dir():
            return candidate
    return None


def _resolve_artifact_file(
    incident: Any, artifact_id: str
) -> tuple[str, str, Path]:
    """
    Resolve an artifact's ``(artifact_id, relative_path, file_path)`` safely.

    Checks ``incident.artifact_inventory`` first (matching either
    ``artifact_id`` or ``relative_path``), then falls back to safe path lookup
    inside the incident's evidence bundle directory.
    """
    bundle_dir = _resolve_bundle_dir(incident)
    if bundle_dir is None:
        raise FileNotFoundError("Incident bundle directory not found")

    inv = getattr(incident, "artifact_inventory", None) or []
    for item in inv:
        if not isinstance(item, dict):
            continue
        item_id = str(item.get("artifact_id") or "")
        rel_path = str(item.get("relative_path") or "")
        if artifact_id in (item_id, rel_path):
            if item.get("classification") == "binary" or item.get("parse_status") in (
                "BINARY",
                "ENCRYPTED",
                "REJECTED",
            ):
                raise ValueError("Grep is not supported for binary or encrypted artifacts")
            file_path = safe_join(str(bundle_dir), rel_path)
            if not file_path.is_file():
                raise FileNotFoundError(f"Artifact file not found: {rel_path}")
            return (item_id or rel_path, rel_path, file_path)

    # Direct relative-path lookup within the bundle (still guarded by safe_join)
    file_path = safe_join(str(bundle_dir), artifact_id)
    if not file_path.is_file():
        raise FileNotFoundError(f"Artifact not found: {artifact_id}")
    rel = str(file_path.relative_to(bundle_dir)).replace("\\", "/")
    return (rel, rel, file_path)


def grep_artifact(
    incident: Any,
    artifact_id: str,
    *,
    pattern: str,
    case_sensitive: bool = False,
    regex: bool = False,
    max_matches: int = 100,
) -> Dict[str, Any]:
    """Execute a bounded read-only grep over a verified artifact on disk."""
    resolved_id, rel_path, file_path = _resolve_artifact_file(incident, artifact_id)

    size = file_path.stat().st_size
    if size > MAX_GREP_FILE_BYTES:
        raise ValueError(
            f"Artifact exceeds maximum grep size ({MAX_GREP_FILE_BYTES // (1024 * 1024)} MB)"
        )

    with open(file_path, "rb") as raw_fh:
        sample = raw_fh.read(4096)
        if _is_binary_sample(sample):
            raise ValueError("Grep is not supported for binary artifacts")

    compiled: Optional[re.Pattern[str]] = None
    needle = pattern if case_sensitive else pattern.lower()
    if regex:
        flags = 0 if case_sensitive else re.IGNORECASE
        try:
            compiled = re.compile(pattern, flags)
        except re.error as exc:
            raise ValueError(f"Invalid regular expression: {exc}") from exc

    matches: List[Dict[str, Any]] = []
    lines_scanned = 0
    truncated = False

    with open(file_path, "r", encoding="utf-8", errors="replace") as handle:
        for line_no, raw_line in enumerate(handle, start=1):
            if line_no > MAX_GREP_LINES:
                truncated = True
                break
            lines_scanned = line_no
            line_text = raw_line.rstrip("\r\n")
            matched = (
                bool(compiled.search(line_text))
                if compiled is not None
                else (needle in (line_text if case_sensitive else line_text.lower()))
            )
            if not matched:
                continue

            if len(matches) >= max_matches:
                truncated = True
                break

            scrubbed, _ = redact_secrets(line_text[:MAX_LINE_SNIPPET])
            matches.append({"line_number": line_no, "line": scrubbed})

    return {
        "artifact_id": resolved_id,
        "relative_path": rel_path,
        "pattern": pattern,
        "total_lines_scanned": lines_scanned,
        "match_count": len(matches),
        "truncated": truncated,
        "matches": matches,
    }


def _excerpt(text: str, query_lower: str, radius: int = 90) -> str:
    clean = " ".join(text.split())
    idx = clean.lower().find(query_lower)
    if idx < 0:
        return clean[: radius * 2]
    start = max(0, idx - radius)
    end = min(len(clean), idx + len(query_lower) + radius)
    prefix = "…" if start > 0 else ""
    suffix = "…" if end < len(clean) else ""
    return f"{prefix}{clean[start:end]}{suffix}"


def search_project(
    incident: Any,
    project: Optional[ProjectRecord],
    *,
    query: str,
    types: Optional[Set[str]] = None,
    limit: int = 30,
) -> Dict[str, Any]:
    """
    Search across real artifacts, timeline events, hypotheses, patches,
    bookmarks, and lab notebook for a single project.
    """
    q = query.strip()
    if not q:
        return {"incident_id": incident.id, "query": q, "count": 0, "hits": []}

    q_lower = q.lower()
    allowed = types or {"artifact", "event", "hypothesis", "patch", "bookmark", "notebook"}
    hits: List[SearchHit] = []

    # 1. Bookmarks
    if "bookmark" in allowed and project and project.bookmarks:
        for bm in project.bookmarks:
            label = str(bm.get("label") or "")
            note = str(bm.get("note") or "")
            artifact_path = str(bm.get("artifact_path") or "")
            hay = f"{label} {note} {artifact_path}".lower()
            if q_lower in hay:
                hits.append(
                    SearchHit(
                        kind="bookmark",
                        id=str(bm.get("id") or label),
                        title=label or "Bookmark",
                        snippet=_excerpt(note or artifact_path or label, q_lower),
                        route="/reality-rewind" if bm.get("timestamp_ms") is not None else "/evidence-vault",
                        score=2.5 if q_lower in label.lower() else 1.5,
                        metadata={
                            "timestamp_ms": bm.get("timestamp_ms"),
                            "artifact_path": artifact_path or None,
                            "line_number": bm.get("line_number"),
                        },
                    )
                )

    # 2. Lab Notebook
    if "notebook" in allowed and project and project.notebook_md:
        if q_lower in project.notebook_md.lower():
            scrubbed, _ = redact_secrets(_excerpt(project.notebook_md, q_lower, 110))
            hits.append(
                SearchHit(
                    kind="notebook",
                    id="lab-notebook",
                    title="Engineering Lab Notebook",
                    snippet=scrubbed,
                    route="/",
                    score=2.0,
                    metadata={"revision": project.revision},
                )
            )

    # 3. Hypotheses & Patches (from live pipeline context or saved report)
    report_data: Dict[str, Any] = {}
    try:
        from cauveris.api.main import pipeline_contexts

        ctx = pipeline_contexts.get(incident.id)
        if ctx is not None:
            if getattr(ctx, "final_report", None) and isinstance(ctx.final_report, dict):
                report_data = ctx.final_report
            else:
                report_data = {
                    "hypotheses": [
                        h.model_dump() if hasattr(h, "model_dump") else (h if isinstance(h, dict) else {})
                        for h in (getattr(ctx, "hypotheses", None) or [])
                    ],
                    "patch_candidates": [
                        p.model_dump() if hasattr(p, "model_dump") else (p if isinstance(p, dict) else {})
                        for p in (getattr(ctx, "patch_candidates", None) or [])
                    ],
                }
    except Exception:
        pass

    if not report_data:
        report_file = Path(get_settings().report_store_path) / incident.id / "incident_report.json"
        if report_file.is_file():
            try:
                import json

                parsed = json.loads(report_file.read_text(encoding="utf-8"))
                if isinstance(parsed, dict):
                    report_data = parsed
            except Exception:
                pass

    if "hypothesis" in allowed:
        for hyp in report_data.get("hypotheses") or []:
            if not isinstance(hyp, dict):
                continue
            hid = str(hyp.get("hypothesis_id") or hyp.get("id") or "")
            title = str(hyp.get("title") or hyp.get("name") or hid)
            desc = str(hyp.get("description") or hyp.get("mechanism") or hyp.get("summary") or "")
            hay = f"{hid} {title} {desc}".lower()
            if q_lower in hay:
                hits.append(
                    SearchHit(
                        kind="hypothesis",
                        id=hid or title,
                        title=title,
                        snippet=_excerpt(desc or title, q_lower),
                        route="/causal-constellation",
                        score=2.2 if q_lower in title.lower() else 1.4,
                        metadata={"confidence": hyp.get("confidence"), "status": hyp.get("status")},
                    )
                )

    if "patch" in allowed:
        for patch in report_data.get("patch_candidates") or []:
            if not isinstance(patch, dict):
                continue
            pid = str(patch.get("candidate_id") or patch.get("id") or "")
            title = str(patch.get("title") or patch.get("target_file") or pid)
            desc = str(patch.get("description") or patch.get("rationale") or patch.get("diff") or "")
            hay = f"{pid} {title} {desc}".lower()
            if q_lower in hay:
                hits.append(
                    SearchHit(
                        kind="patch",
                        id=pid or title,
                        title=title,
                        snippet=_excerpt(desc or title, q_lower),
                        route="/patch-forge",
                        score=2.1 if q_lower in title.lower() else 1.3,
                        metadata={"verified": patch.get("verified"), "target_file": patch.get("target_file")},
                    )
                )

    # 4. Timeline Events
    if "event" in allowed:
        events = getattr(incident, "timeline_events", None) or []
        for idx, ev in enumerate(events):
            if not isinstance(ev, dict):
                continue
            ev_id = str(ev.get("id") or ev.get("event_id") or f"ev-{idx}")
            title = str(ev.get("summary") or ev.get("event_type") or ev.get("component") or ev_id)
            msg = str(ev.get("message") or ev.get("details") or ev.get("raw") or "")
            hay = f"{ev_id} {title} {msg} {ev.get('component', '')}".lower()
            if q_lower in hay:
                scrubbed, _ = redact_secrets(_excerpt(msg or title, q_lower))
                hits.append(
                    SearchHit(
                        kind="event",
                        id=ev_id,
                        title=title[:140],
                        snippet=scrubbed,
                        route="/reality-rewind",
                        score=1.8 if q_lower in title.lower() else 1.1,
                        metadata={
                            "timestamp": ev.get("timestamp"),
                            "component": ev.get("component"),
                            "severity": ev.get("severity"),
                        },
                    )
                )

    # 5. Artifacts (filename + bounded content scan)
    if "artifact" in allowed:
        bundle_dir = _resolve_bundle_dir(incident)
        if bundle_dir is not None:
            scanned = 0
            for file_path in sorted(bundle_dir.rglob("*")):
                if not file_path.is_file():
                    continue
                if file_path.name.startswith(".cauveris-"):
                    continue
                rel = str(file_path.relative_to(bundle_dir)).replace("\\", "/")
                name_match = q_lower in rel.lower()
                content_snippet = ""
                matched_line: Optional[int] = None

                if (
                    not name_match
                    and scanned < MAX_SEARCH_FILES_SCANNED
                    and (file_path.suffix.lower() in TEXT_EXTENSIONS or file_path.suffix == "")
                ):
                    try:
                        if file_path.stat().st_size <= MAX_SEARCH_FILE_BYTES:
                            scanned += 1
                            raw = file_path.read_bytes()
                            if not _is_binary_sample(raw):
                                text = raw.decode("utf-8", errors="replace")
                                if q_lower in text.lower():
                                    for ln, line in enumerate(text.splitlines(), start=1):
                                        if q_lower in line.lower():
                                            matched_line = ln
                                            content_snippet, _ = redact_secrets(
                                                _excerpt(line, q_lower, 80)
                                            )
                                            break
                    except OSError:
                        pass

                if name_match or content_snippet:
                    hits.append(
                        SearchHit(
                            kind="artifact",
                            id=rel,
                            title=rel,
                            snippet=content_snippet or f"Evidence file ({file_path.stat().st_size} bytes)",
                            route="/evidence-vault",
                            score=2.4 if name_match else 1.2,
                            metadata={
                                "relative_path": rel,
                                "line_number": matched_line,
                                "size_bytes": file_path.stat().st_size,
                            },
                        )
                    )

    hits.sort(key=lambda h: (-h.score, h.title.lower()))
    trimmed = hits[: max(1, min(limit, 100))]
    return {
        "incident_id": incident.id,
        "query": q,
        "count": len(trimmed),
        "total_matches": len(hits),
        "hits": [h.to_dict() for h in trimmed],
    }
