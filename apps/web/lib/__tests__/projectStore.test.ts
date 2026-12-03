import { describe, it, expect, beforeEach, vi } from "vitest";
import { useProjectStore } from "@/lib/stores/useProjectStore";
import { projectApi } from "@/lib/projectApi";
import { saveProjectDraft, clearProjectDraft } from "@/lib/draftStorage";

vi.mock("@/lib/projectApi", () => ({
  projectApi: {
    getProjectDetail: vi.fn(),
    patchProject: vi.fn(),
    listCheckpoints: vi.fn(),
    createCheckpoint: vi.fn(),
    restoreCheckpoint: vi.fn(),
    deleteCheckpoint: vi.fn(),
  },
}));

const BASE_DETAIL = {
  id: "CAU-4001",
  title: "AMR Thermal Spike",
  description: "Coolant loop stalled",
  severity: "high",
  category: "control",
  environment: "warehouse",
  tags: ["thermal"],
  revision: 1,
  pinned: false,
  archived: false,
  notebook_md: "",
  bookmarks: [],
  layout: {},
  sim_params: {},
  checkpoint_count: 0,
  updated_at: "2026-12-02T10:00:00Z",
};

describe("useProjectStore (Phase 2 reactive dirty-state & save engine)", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    useProjectStore.getState().clearProject();
    await clearProjectDraft("CAU-4001");
  });

  it("tracks dirty state, supports undo/redo, and commits via Ctrl+S saveProject", async () => {
    vi.mocked(projectApi.getProjectDetail).mockResolvedValue(BASE_DETAIL);
    vi.mocked(projectApi.patchProject).mockResolvedValue({
      status: "SAVED",
      incident_id: "CAU-4001",
      revision: 2,
      updated_at: "2026-12-02T10:05:00Z",
      project: {
        ...BASE_DETAIL,
        incident_id: "CAU-4001",
        title: "AMR Thermal Spike (Triaged)",
        notebook_md: "Fan stalled at T+42s",
        revision: 2,
        created_at: "2026-12-02T10:00:00Z",
        updated_at: "2026-12-02T10:05:00Z",
      },
    });

    await useProjectStore.getState().loadProject("CAU-4001");
    expect(useProjectStore.getState().isDirty).toBe(false);
    expect(useProjectStore.getState().revision).toBe(1);

    // Edit title & notebook
    useProjectStore.getState().updateField("title", "AMR Thermal Spike (Triaged)");
    useProjectStore.getState().updateField("notebook_md", "Fan stalled at T+42s");

    expect(useProjectStore.getState().isDirty).toBe(true);
    expect(useProjectStore.getState().dirtyFields).toEqual(["title", "notebook_md"]);

    // Undo / Redo check
    useProjectStore.getState().undo();
    expect(useProjectStore.getState().activeProject?.notebook_md).toBe("");
    expect(useProjectStore.getState().dirtyFields).toEqual(["title"]);

    useProjectStore.getState().redo();
    expect(useProjectStore.getState().activeProject?.notebook_md).toBe("Fan stalled at T+42s");
    expect(useProjectStore.getState().dirtyFields).toContain("notebook_md");

    // Save commits only dirty fields + expected_revision
    const saved = await useProjectStore.getState().saveProject();
    expect(saved).not.toBeNull();
    expect(projectApi.patchProject).toHaveBeenCalledWith("CAU-4001", {
      title: "AMR Thermal Spike (Triaged)",
      notebook_md: "Fan stalled at T+42s",
      expected_revision: 1,
    });
    expect(useProjectStore.getState().isDirty).toBe(false);
    expect(useProjectStore.getState().revision).toBe(2);
    expect(useProjectStore.getState().saveState).toBe("saved");
  });

  it("handles 409 optimistic revision conflict cleanly without dropping edits", async () => {
    vi.mocked(projectApi.getProjectDetail).mockResolvedValue(BASE_DETAIL);
    vi.mocked(projectApi.patchProject).mockRejectedValue({
      status: 409,
      details: {
        error: "revision_conflict",
        current_revision: 4,
        message: "Expected revision 1, current is 4",
      },
    });

    await useProjectStore.getState().loadProject("CAU-4001");
    useProjectStore.getState().updateField("title", "Local Edit");

    const res = await useProjectStore.getState().saveProject();
    expect(res).toBeNull();
    expect(useProjectStore.getState().saveState).toBe("conflict");
    expect(useProjectStore.getState().conflictInfo?.currentRevision).toBe(4);
    expect(useProjectStore.getState().isDirty).toBe(true);
    expect(useProjectStore.getState().activeProject?.title).toBe("Local Edit");
  });

  it("detects and restores a crash-recovered draft on loadProject", async () => {
    await saveProjectDraft({
      incidentId: "CAU-4001",
      baseRevision: 1,
      updatedAt: "2026-12-02T10:02:00Z",
      dirtyFields: ["notebook_md"],
      patch: { notebook_md: "Recovered crash notes" },
    });

    vi.mocked(projectApi.getProjectDetail).mockResolvedValue(BASE_DETAIL);
    await useProjectStore.getState().loadProject("CAU-4001");

    expect(useProjectStore.getState().recoveredDraft).not.toBeNull();
    expect(useProjectStore.getState().isDirty).toBe(false);

    useProjectStore.getState().restoreRecoveredDraft();
    expect(useProjectStore.getState().recoveredDraft).toBeNull();
    expect(useProjectStore.getState().isDirty).toBe(true);
    expect(useProjectStore.getState().activeProject?.notebook_md).toBe("Recovered crash notes");
  });

  it("adds and removes timeline bookmarks with dirty tracking", async () => {
    vi.mocked(projectApi.getProjectDetail).mockResolvedValue(BASE_DETAIL);
    await useProjectStore.getState().loadProject("CAU-4001");

    useProjectStore.getState().addBookmark({
      id: "bm-1",
      label: "Coolant valve closed",
      timestamp_ms: 42000,
    });
    expect(useProjectStore.getState().activeProject?.bookmarks).toHaveLength(1);
    expect(useProjectStore.getState().isDirty).toBe(true);

    useProjectStore.getState().removeBookmark("bm-1");
    expect(useProjectStore.getState().activeProject?.bookmarks).toHaveLength(0);
  });
});
