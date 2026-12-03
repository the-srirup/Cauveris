"use client";

import { create } from "zustand";
import {
  projectApi,
  type ProjectCheckpoint,
  type ProjectPatchPayload,
  type ProjectRecord,
  type TimelineBookmark,
} from "@/lib/projectApi";
import {
  clearProjectDraft,
  loadProjectDraft,
  saveProjectDraft,
  type ProjectDraft,
} from "@/lib/draftStorage";

export type MutableProjectField =
  | "title"
  | "description"
  | "system_name"
  | "severity"
  | "category"
  | "environment"
  | "tags"
  | "notebook_md"
  | "bookmarks"
  | "layout"
  | "sim_params"
  | "selected_hyp_id"
  | "selected_patch_id"
  | "pinned"
  | "archived";

export type SaveState = "idle" | "saving" | "saved" | "conflict" | "error";

export interface UndoEntry {
  field: MutableProjectField;
  previousValue: unknown;
  nextValue: unknown;
  timestamp: number;
}

export interface ProjectConflictInfo {
  expectedRevision: number;
  currentRevision?: number;
  message: string;
}

interface ProjectStoreState {
  activeProject: ProjectRecord | null;
  baselineProject: ProjectRecord | null;
  revision: number;
  dirtyFields: MutableProjectField[];
  isDirty: boolean;
  saveState: SaveState;
  saveError: string | null;
  conflictInfo: ProjectConflictInfo | null;
  lastSavedAt: string | null;
  isLoadingProject: boolean;

  checkpoints: ProjectCheckpoint[];
  isLoadingCheckpoints: boolean;
  recoveredDraft: ProjectDraft | null;

  undoStack: UndoEntry[];
  redoStack: UndoEntry[];

  // Actions
  loadProject: (incidentId: string) => Promise<ProjectRecord | null>;
  hydrateFromIncident: (detail: any) => void;
  updateField: <K extends MutableProjectField>(field: K, value: ProjectRecord[K]) => void;
  saveProject: (options?: { force?: boolean }) => Promise<ProjectRecord | null>;
  discardChanges: () => Promise<void>;
  restoreRecoveredDraft: () => void;
  dismissRecoveredDraft: () => Promise<void>;

  addBookmark: (bookmark: Omit<TimelineBookmark, "id" | "created_at"> & { id?: string }) => void;
  removeBookmark: (bookmarkId: string) => void;

  loadCheckpoints: (incidentId?: string) => Promise<ProjectCheckpoint[]>;
  createCheckpoint: (label: string, notes?: string) => Promise<ProjectCheckpoint | null>;
  restoreCheckpoint: (checkpointId: string) => Promise<ProjectRecord | null>;
  deleteCheckpoint: (checkpointId: string) => Promise<boolean>;

  undo: () => void;
  redo: () => void;
  clearProject: () => void;
}

const MAX_UNDO_HISTORY = 50;
let draftDebounceTimer: ReturnType<typeof setTimeout> | null = null;

function buildProjectRecordFromDetail(detail: any): ProjectRecord | null {
  if (!detail) return null;
  if (detail.project && typeof detail.project === "object") {
    return {
      ...detail.project,
      incident_id: detail.project.incident_id || detail.id,
      title: detail.project.title || detail.title || `Incident ${detail.id}`,
      description: detail.project.description ?? detail.description ?? "",
      tags: Array.isArray(detail.project.tags) ? detail.project.tags : [],
      notebook_md: detail.project.notebook_md ?? "",
      bookmarks: Array.isArray(detail.project.bookmarks) ? detail.project.bookmarks : [],
      layout: detail.project.layout && typeof detail.project.layout === "object" ? detail.project.layout : {},
      sim_params: detail.project.sim_params && typeof detail.project.sim_params === "object" ? detail.project.sim_params : {},
      pinned: Boolean(detail.project.pinned),
      archived: Boolean(detail.project.archived),
      revision: Number(detail.project.revision || detail.revision || 1),
      checkpoint_count: Number(detail.project.checkpoint_count ?? detail.checkpoint_count ?? 0),
    };
  }
  const id = detail.incident_id || detail.id;
  if (!id) return null;
  return {
    incident_id: id,
    title: detail.title || `Incident ${id}`,
    description: detail.description || "",
    system_name: detail.system_name ?? null,
    severity: detail.severity ?? null,
    category: detail.category ?? null,
    environment: detail.environment ?? null,
    tags: Array.isArray(detail.tags) ? detail.tags : [],
    notebook_md: detail.notebook_md ?? "",
    bookmarks: Array.isArray(detail.bookmarks) ? detail.bookmarks : [],
    layout: detail.layout && typeof detail.layout === "object" ? detail.layout : {},
    sim_params: detail.sim_params && typeof detail.sim_params === "object" ? detail.sim_params : {},
    selected_hyp_id: detail.selected_hyp_id ?? null,
    selected_patch_id: detail.selected_patch_id ?? null,
    pinned: Boolean(detail.pinned),
    archived: Boolean(detail.archived),
    deleted_at: detail.deleted_at ?? null,
    revision: Number(detail.revision || 1),
    created_at: detail.created_at || new Date().toISOString(),
    updated_at: detail.updated_at || detail.created_at || new Date().toISOString(),
    checkpoint_count: Number(detail.checkpoint_count || 0),
  };
}

function scheduleDraftSave(
  project: ProjectRecord,
  dirtyFields: MutableProjectField[],
  baseRevision: number
) {
  if (draftDebounceTimer) {
    clearTimeout(draftDebounceTimer);
    draftDebounceTimer = null;
  }
  if (dirtyFields.length === 0) {
    void clearProjectDraft(project.incident_id);
    return;
  }
  const patch: Record<string, unknown> = {};
  for (const field of dirtyFields) {
    patch[field] = project[field];
  }
  draftDebounceTimer = setTimeout(() => {
    void saveProjectDraft({
      incidentId: project.incident_id,
      baseRevision,
      updatedAt: new Date().toISOString(),
      dirtyFields: [...dirtyFields],
      patch,
    });
  }, 1500);
}

export const useProjectStore = create<ProjectStoreState>((set, get) => ({
  activeProject: null,
  baselineProject: null,
  revision: 1,
  dirtyFields: [],
  isDirty: false,
  saveState: "idle",
  saveError: null,
  conflictInfo: null,
  lastSavedAt: null,
  isLoadingProject: false,

  checkpoints: [],
  isLoadingCheckpoints: false,
  recoveredDraft: null,

  undoStack: [],
  redoStack: [],

  hydrateFromIncident: (detail: any) => {
    const record = buildProjectRecordFromDetail(detail);
    if (!record) return;
    const current = get().activeProject;
    // Avoid overwriting local dirty edits or triggering redundant renders for the same project revision
    if (current && current.incident_id === record.incident_id) {
      if (get().isDirty) return;
      if (
        current.revision === record.revision &&
        current.title === record.title &&
        current.notebook_md === record.notebook_md &&
        current.pinned === record.pinned &&
        current.archived === record.archived
      ) {
        return;
      }
    }
    set({
      activeProject: record,
      baselineProject: structuredClone(record),
      revision: record.revision,
      dirtyFields: [],
      isDirty: false,
      saveState: "idle",
      saveError: null,
      conflictInfo: null,
      lastSavedAt: record.updated_at,
      undoStack: [],
      redoStack: [],
    });
  },

  loadProject: async (incidentId: string) => {
    if (!incidentId) return null;
    set({ isLoadingProject: true, saveError: null, conflictInfo: null });
    try {
      const detail = await projectApi.getProjectDetail(incidentId);
      const record = buildProjectRecordFromDetail(detail);
      if (!record) {
        set({ isLoadingProject: false });
        return null;
      }

      const draft = await loadProjectDraft(incidentId);
      const validDraft =
        draft && draft.dirtyFields.length > 0 && draft.incidentId === incidentId ? draft : null;

      const latest = get();
      if (
        latest.isDirty &&
        latest.activeProject &&
        latest.activeProject.incident_id === incidentId
      ) {
        const merged: ProjectRecord = { ...record };
        for (const field of latest.dirtyFields) {
          (merged as unknown as Record<string, unknown>)[field] = latest.activeProject[field];
        }
        set({
          activeProject: merged,
          baselineProject: structuredClone(record),
          revision: record.revision,
          lastSavedAt: record.updated_at,
          recoveredDraft: validDraft,
          isLoadingProject: false,
        });
        return merged;
      }

      set({
        activeProject: record,
        baselineProject: structuredClone(record),
        revision: record.revision,
        dirtyFields: [],
        isDirty: false,
        saveState: "idle",
        saveError: null,
        conflictInfo: null,
        lastSavedAt: record.updated_at,
        recoveredDraft: validDraft,
        isLoadingProject: false,
        undoStack: [],
        redoStack: [],
      });

      return record;
    } catch (err: unknown) {
      set({
        isLoadingProject: false,
        saveError: err instanceof Error ? err.message : "Could not load project details.",
      });
      return null;
    }
  },

  updateField: (field, value) => {
    const state = get();
    const project = state.activeProject;
    if (!project) return;

    const previousValue = project[field];
    if (JSON.stringify(previousValue) === JSON.stringify(value)) {
      return;
    }

    const updated: ProjectRecord = {
      ...project,
      [field]: value,
    };
    const nextDirty = state.dirtyFields.includes(field)
      ? state.dirtyFields
      : [...state.dirtyFields, field];

    const entry: UndoEntry = {
      field,
      previousValue: structuredClone(previousValue),
      nextValue: structuredClone(value),
      timestamp: Date.now(),
    };

    set({
      activeProject: updated,
      dirtyFields: nextDirty,
      isDirty: nextDirty.length > 0,
      saveState: "idle",
      saveError: null,
      undoStack: [...state.undoStack, entry].slice(-MAX_UNDO_HISTORY),
      redoStack: [],
    });

    scheduleDraftSave(updated, nextDirty, state.revision);
  },

  saveProject: async (options = {}) => {
    const state = get();
    const project = state.activeProject;
    if (!project) return null;

    if (!state.isDirty && !options.force) {
      set({ saveState: "saved" });
      return project;
    }

    const payload: ProjectPatchPayload = {};
    const fieldsToSend =
      state.dirtyFields.length > 0
        ? state.dirtyFields
        : (["title", "description", "notebook_md", "bookmarks"] as MutableProjectField[]);

    for (const field of fieldsToSend) {
      (payload as Record<string, unknown>)[field] = project[field];
    }
    if (!options.force) {
      payload.expected_revision = state.revision;
    }

    set({ saveState: "saving", saveError: null, conflictInfo: null });
    try {
      const response = await projectApi.patchProject(project.incident_id, payload);
      const saved = response.project;

      if (draftDebounceTimer) {
        clearTimeout(draftDebounceTimer);
        draftDebounceTimer = null;
      }
      await clearProjectDraft(project.incident_id);

      set({
        activeProject: saved,
        baselineProject: structuredClone(saved),
        revision: response.revision,
        dirtyFields: [],
        isDirty: false,
        saveState: "saved",
        saveError: null,
        conflictInfo: null,
        recoveredDraft: null,
        lastSavedAt: response.updated_at,
      });
      return saved;
    } catch (err: any) {
      const status = err?.status ?? err?.statusCode;
      const detail = err?.details ?? err?.detail;
      if (status === 409 || detail?.error === "revision_conflict") {
        set({
          saveState: "conflict",
          conflictInfo: {
            expectedRevision: state.revision,
            currentRevision: detail?.current_revision,
            message:
              detail?.message ||
              "This project was modified elsewhere. Overwrite with your changes or reload the latest revision.",
          },
          saveError: "Revision conflict detected while saving.",
        });
        return null;
      }

      set({
        saveState: "error",
        saveError: err instanceof Error ? err.message : "Could not save project.",
      });
      return null;
    }
  },

  discardChanges: async () => {
    const state = get();
    if (draftDebounceTimer) {
      clearTimeout(draftDebounceTimer);
      draftDebounceTimer = null;
    }
    if (state.activeProject) {
      await clearProjectDraft(state.activeProject.incident_id);
    }
    if (!state.baselineProject) return;
    set({
      activeProject: structuredClone(state.baselineProject),
      dirtyFields: [],
      isDirty: false,
      saveState: "idle",
      saveError: null,
      conflictInfo: null,
      recoveredDraft: null,
      undoStack: [],
      redoStack: [],
    });
  },

  restoreRecoveredDraft: () => {
    const state = get();
    const project = state.activeProject;
    const draft = state.recoveredDraft;
    if (!project || !draft) return;

    const merged: ProjectRecord = { ...project };
    const nextDirty = new Set<MutableProjectField>(state.dirtyFields);

    for (const field of draft.dirtyFields as MutableProjectField[]) {
      if (field in draft.patch) {
        (merged as unknown as Record<string, unknown>)[field] = draft.patch[field];
        nextDirty.add(field);
      }
    }

    set({
      activeProject: merged,
      dirtyFields: Array.from(nextDirty),
      isDirty: nextDirty.size > 0,
      recoveredDraft: null,
      saveState: "idle",
    });
  },

  dismissRecoveredDraft: async () => {
    const draft = get().recoveredDraft;
    if (draft) {
      await clearProjectDraft(draft.incidentId);
    }
    set({ recoveredDraft: null });
  },

  addBookmark: (bookmark) => {
    const project = get().activeProject;
    if (!project) return;
    const nextBookmark: TimelineBookmark = {
      id: bookmark.id || `bm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      label: bookmark.label,
      note: bookmark.note || "",
      color: bookmark.color || "accent",
      timestamp_ms: bookmark.timestamp_ms ?? null,
      artifact_path: bookmark.artifact_path ?? null,
      line_number: bookmark.line_number ?? null,
      created_at: new Date().toISOString(),
    };
    get().updateField("bookmarks", [...project.bookmarks, nextBookmark]);
  },

  removeBookmark: (bookmarkId) => {
    const project = get().activeProject;
    if (!project) return;
    get().updateField(
      "bookmarks",
      project.bookmarks.filter((bm) => bm.id !== bookmarkId)
    );
  },

  loadCheckpoints: async (incidentId) => {
    const targetId = incidentId || get().activeProject?.incident_id;
    if (!targetId) return [];
    set({ isLoadingCheckpoints: true });
    try {
      const res = await projectApi.listCheckpoints(targetId);
      const list = res.checkpoints ?? [];
      set({ checkpoints: list, isLoadingCheckpoints: false });
      return list;
    } catch {
      set({ isLoadingCheckpoints: false });
      return [];
    }
  },

  createCheckpoint: async (label, notes = "") => {
    const state = get();
    const project = state.activeProject;
    if (!project) return null;

    // Commit any dirty changes first so the checkpoint captures exact current work
    if (state.isDirty) {
      const saved = await get().saveProject();
      if (!saved) return null;
    }

    const res = await projectApi.createCheckpoint(project.incident_id, {
      label: label.trim(),
      notes: notes.trim(),
      kind: "manual",
    });
    const cp = res.checkpoint;
    set((prev) => ({
      checkpoints: [cp, ...prev.checkpoints],
      activeProject: prev.activeProject
        ? { ...prev.activeProject, checkpoint_count: prev.activeProject.checkpoint_count + 1 }
        : prev.activeProject,
    }));
    return cp;
  },

  restoreCheckpoint: async (checkpointId) => {
    const project = get().activeProject;
    if (!project) return null;

    const res = await projectApi.restoreCheckpoint(project.incident_id, checkpointId);
    const updated = res.project;
    await clearProjectDraft(project.incident_id);
    set((prev) => ({
      activeProject: updated,
      baselineProject: structuredClone(updated),
      revision: updated.revision,
      dirtyFields: [],
      isDirty: false,
      saveState: "saved",
      lastSavedAt: updated.updated_at,
      checkpoints: [res.safety_checkpoint, ...prev.checkpoints],
      undoStack: [],
      redoStack: [],
    }));
    return updated;
  },

  deleteCheckpoint: async (checkpointId) => {
    const project = get().activeProject;
    if (!project) return false;
    await projectApi.deleteCheckpoint(project.incident_id, checkpointId);
    set((prev) => ({
      checkpoints: prev.checkpoints.filter((c) => c.checkpoint_id !== checkpointId),
      activeProject: prev.activeProject
        ? {
            ...prev.activeProject,
            checkpoint_count: Math.max(0, prev.activeProject.checkpoint_count - 1),
          }
        : prev.activeProject,
    }));
    return true;
  },

  undo: () => {
    const state = get();
    const project = state.activeProject;
    if (!project || state.undoStack.length === 0) return;

    const entry = state.undoStack[state.undoStack.length - 1];
    const updated: ProjectRecord = {
      ...project,
      [entry.field]: structuredClone(entry.previousValue),
    };
    const nextUndo = state.undoStack.slice(0, -1);
    const nextRedo = [...state.redoStack, entry].slice(-MAX_UNDO_HISTORY);

    const baseline = state.baselineProject;
    const nextDirty = state.dirtyFields.filter((f) => {
      if (!baseline) return true;
      return JSON.stringify(updated[f]) !== JSON.stringify(baseline[f]);
    });
    if (
      baseline &&
      JSON.stringify(updated[entry.field]) !== JSON.stringify(baseline[entry.field]) &&
      !nextDirty.includes(entry.field)
    ) {
      nextDirty.push(entry.field);
    }

    set({
      activeProject: updated,
      dirtyFields: nextDirty,
      isDirty: nextDirty.length > 0,
      undoStack: nextUndo,
      redoStack: nextRedo,
    });
    scheduleDraftSave(updated, nextDirty, state.revision);
  },

  redo: () => {
    const state = get();
    const project = state.activeProject;
    if (!project || state.redoStack.length === 0) return;

    const entry = state.redoStack[state.redoStack.length - 1];
    const updated: ProjectRecord = {
      ...project,
      [entry.field]: structuredClone(entry.nextValue),
    };
    const nextRedo = state.redoStack.slice(0, -1);
    const nextUndo = [...state.undoStack, entry].slice(-MAX_UNDO_HISTORY);

    const baseline = state.baselineProject;
    const nextDirty = new Set<MutableProjectField>(state.dirtyFields);
    if (
      baseline &&
      JSON.stringify(updated[entry.field]) === JSON.stringify(baseline[entry.field])
    ) {
      nextDirty.delete(entry.field);
    } else {
      nextDirty.add(entry.field);
    }
    const dirtyArr = Array.from(nextDirty);

    set({
      activeProject: updated,
      dirtyFields: dirtyArr,
      isDirty: dirtyArr.length > 0,
      undoStack: nextUndo,
      redoStack: nextRedo,
    });
    scheduleDraftSave(updated, dirtyArr, state.revision);
  },

  clearProject: () => {
    if (draftDebounceTimer) {
      clearTimeout(draftDebounceTimer);
      draftDebounceTimer = null;
    }
    set({
      activeProject: null,
      baselineProject: null,
      revision: 1,
      dirtyFields: [],
      isDirty: false,
      saveState: "idle",
      saveError: null,
      conflictInfo: null,
      lastSavedAt: null,
      checkpoints: [],
      recoveredDraft: null,
      undoStack: [],
      redoStack: [],
    });
  },
}));
