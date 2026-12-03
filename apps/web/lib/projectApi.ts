/**
 * Engineering Project Lifecycle, Checkpoints, and Unified Search API Client.
 *
 * Connects directly to the Phase 1 FastAPI router (`cauveris/projects/api_router.py`)
 * and extended `GET /api/v1/incidents` studio endpoints.
 */

import { authenticatedFetch } from "./auth";

export interface TimelineBookmark {
  id: string;
  label: string;
  note?: string;
  color?: string;
  timestamp_ms?: number | null;
  artifact_path?: string | null;
  line_number?: number | null;
  created_at?: string;
}

export interface ProjectRecord {
  incident_id: string;
  title: string;
  description: string;
  system_name?: string | null;
  severity?: string | null;
  category?: string | null;
  environment?: string | null;
  tags: string[];
  notebook_md: string;
  bookmarks: TimelineBookmark[];
  layout: Record<string, unknown>;
  sim_params: Record<string, unknown>;
  selected_hyp_id?: string | null;
  selected_patch_id?: string | null;
  pinned: boolean;
  archived: boolean;
  deleted_at?: string | null;
  revision: number;
  owner_user_id?: string;
  owner_org_id?: string;
  created_at: string;
  updated_at: string;
  checkpoint_count: number;
}

export interface ProjectListItem {
  id: string;
  title: string;
  description?: string;
  system_name?: string | null;
  status: string;
  pipeline_state?: string;
  severity?: string | null;
  category?: string | null;
  environment?: string | null;
  tags?: string[];
  intake_method?: string | null;
  evidence_count: number;
  timeline_events_count?: number;
  is_demonstration?: boolean;
  approximate_time?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  pinned?: boolean;
  archived?: boolean;
  deleted_at?: string | null;
  revision?: number;
  checkpoint_count?: number;
  notebook_present?: boolean;
  bookmark_count?: number;
}

export interface ProjectListQuery {
  q?: string;
  severity?: string;
  status?: string;
  environment?: string;
  tag?: string;
  pinned?: boolean;
  archived?: boolean;
  trashed?: boolean;
  sort?: "created_at_desc" | "updated_at_desc" | "severity_desc" | "title_asc";
  limit?: number;
  offset?: number;
}

export interface ProjectListResponse {
  incidents: ProjectListItem[];
  count: number;
  total?: number;
}

export interface ProjectPatchPayload {
  title?: string;
  description?: string;
  system_name?: string | null;
  severity?: string | null;
  category?: string | null;
  environment?: string | null;
  tags?: string[];
  notebook_md?: string;
  bookmarks?: TimelineBookmark[];
  layout?: Record<string, unknown>;
  sim_params?: Record<string, unknown>;
  selected_hyp_id?: string | null;
  selected_patch_id?: string | null;
  pinned?: boolean;
  archived?: boolean;
  expected_revision?: number;
}

export interface ProjectSaveResponse {
  status: "SAVED";
  incident_id: string;
  revision: number;
  updated_at: string;
  project: ProjectRecord;
}

export interface ProjectCheckpoint {
  checkpoint_id: string;
  incident_id: string;
  revision: number;
  label: string;
  notes: string;
  kind: "manual" | "auto_stage" | "pre_restore" | string;
  pipeline_state: string;
  active_stage_id?: string | null;
  snapshot: Record<string, unknown>;
  created_by: string;
  created_at: string;
}

export interface ProjectSearchHit {
  kind: "artifact" | "event" | "hypothesis" | "patch" | "bookmark" | "notebook" | string;
  id: string;
  title: string;
  snippet: string;
  route: string;
  score: number;
  metadata: Record<string, unknown>;
}

export interface ProjectSearchResponse {
  incident_id: string;
  query: string;
  count: number;
  total_matches?: number;
  hits: ProjectSearchHit[];
}

export const projectApi = {
  async listProjects(query: ProjectListQuery = {}): Promise<ProjectListResponse> {
    const params = new URLSearchParams();
    if (query.q) params.set("q", query.q);
    if (query.severity) params.set("severity", query.severity);
    if (query.status) params.set("status", query.status);
    if (query.environment) params.set("environment", query.environment);
    if (query.tag) params.set("tag", query.tag);
    if (query.pinned !== undefined) params.set("pinned", String(query.pinned));
    if (query.archived !== undefined) params.set("archived", String(query.archived));
    if (query.trashed !== undefined) params.set("trashed", String(query.trashed));
    if (query.sort) params.set("sort", query.sort);
    if (query.limit !== undefined) params.set("limit", String(query.limit));
    if (query.offset !== undefined) params.set("offset", String(query.offset));
    const qs = params.toString();
    return authenticatedFetch<ProjectListResponse>(`/incidents${qs ? `?${qs}` : ""}`);
  },

  async getProjectDetail(incidentId: string): Promise<any> {
    return authenticatedFetch<any>(`/incidents/${encodeURIComponent(incidentId)}`);
  },

  async patchProject(
    incidentId: string,
    payload: ProjectPatchPayload
  ): Promise<ProjectSaveResponse> {
    return authenticatedFetch<ProjectSaveResponse>(
      `/incidents/${encodeURIComponent(incidentId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      }
    );
  },

  async deleteProject(
    incidentId: string,
    permanent: boolean = false
  ): Promise<{ status: string; incident_id: string; recoverable: boolean; deleted_at?: string }> {
    return authenticatedFetch(
      `/incidents/${encodeURIComponent(incidentId)}${permanent ? "?permanent=true" : ""}`,
      { method: "DELETE" }
    );
  },

  async restoreProject(
    incidentId: string
  ): Promise<{ status: "RESTORED"; incident_id: string; project: ProjectRecord }> {
    return authenticatedFetch(`/incidents/${encodeURIComponent(incidentId)}/restore`, {
      method: "POST",
    });
  },

  async duplicateProject(
    incidentId: string,
    options: {
      title?: string;
      include_pipeline_state?: boolean;
      from_checkpoint_id?: string;
    } = {}
  ): Promise<{
    status: "DUPLICATED";
    incident_id: string;
    source_incident_id: string;
    branched_from_checkpoint_id?: string | null;
    copied_files: number;
    project: ProjectRecord;
  }> {
    return authenticatedFetch(`/incidents/${encodeURIComponent(incidentId)}/duplicate`, {
      method: "POST",
      body: JSON.stringify(options),
    });
  },

  async listCheckpoints(
    incidentId: string
  ): Promise<{ incident_id: string; count: number; checkpoints: ProjectCheckpoint[] }> {
    return authenticatedFetch(`/incidents/${encodeURIComponent(incidentId)}/checkpoints`);
  },

  async createCheckpoint(
    incidentId: string,
    payload: { label: string; notes?: string; kind?: "manual" | "auto_stage" | "pre_restore" }
  ): Promise<{ status: "CREATED"; incident_id: string; checkpoint: ProjectCheckpoint }> {
    return authenticatedFetch(`/incidents/${encodeURIComponent(incidentId)}/checkpoints`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  async restoreCheckpoint(
    incidentId: string,
    checkpointId: string
  ): Promise<{
    status: "RESTORED";
    incident_id: string;
    restored_checkpoint: ProjectCheckpoint;
    safety_checkpoint: ProjectCheckpoint;
    project: ProjectRecord;
  }> {
    return authenticatedFetch(
      `/incidents/${encodeURIComponent(incidentId)}/checkpoints/${encodeURIComponent(checkpointId)}/restore`,
      { method: "POST" }
    );
  },

  async deleteCheckpoint(
    incidentId: string,
    checkpointId: string
  ): Promise<{ status: "DELETED"; checkpoint_id: string }> {
    return authenticatedFetch(
      `/incidents/${encodeURIComponent(incidentId)}/checkpoints/${encodeURIComponent(checkpointId)}`,
      { method: "DELETE" }
    );
  },

  async searchProject(
    incidentId: string,
    query: string,
    options: { types?: string[]; limit?: number; signal?: AbortSignal } = {}
  ): Promise<ProjectSearchResponse> {
    const params = new URLSearchParams({ q: query });
    if (options.types?.length) params.set("types", options.types.join(","));
    if (options.limit) params.set("limit", String(options.limit));
    return authenticatedFetch<ProjectSearchResponse>(
      `/incidents/${encodeURIComponent(incidentId)}/search?${params.toString()}`,
      { signal: options.signal }
    );
  },
};
