import { describe, it, expect, beforeEach, vi } from "vitest";
import React from "react";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { PipelineStageRail } from "@/components/workbench/PipelineStageRail";
import { WorkbenchStatusBar } from "@/components/workbench/WorkbenchStatusBar";
import { CheckpointDrawer } from "@/components/workbench/CheckpointDrawer";
import { LabNotebookDrawer } from "@/components/workbench/LabNotebookDrawer";
import { useProjectStore } from "@/lib/stores/useProjectStore";
import { useWorkbenchStore } from "@/lib/stores/useWorkbenchStore";
import { projectApi } from "@/lib/projectApi";

vi.mock("next/navigation", () => ({
  usePathname: () => "/causal-constellation",
  useRouter: () => ({
    push: vi.fn(),
  }),
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
    [key: string]: any;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/lib/useShell", () => ({
  useShell: () => ({
    state: {
      incidentContext: {
        id: "CAU-5001",
        title: "Thermal Spike",
        state: "RUNNING",
        pipelineStage: "CAUSAL_GRAPH",
        backendStatus: "online",
      },
    },
  }),
}));

vi.mock("@/lib/useIncident", () => ({
  useActiveIncident: () => ({
    incidentId: "CAU-5001",
    setIncidentId: vi.fn(),
  }),
}));

vi.mock("@/lib/projectApi", () => ({
  projectApi: {
    getProjectDetail: vi.fn(),
    patchProject: vi.fn(),
    listCheckpoints: vi.fn(),
    createCheckpoint: vi.fn(),
    restoreCheckpoint: vi.fn(),
    deleteCheckpoint: vi.fn(),
    duplicateProject: vi.fn(),
  },
}));

describe("Phase 4 & 5: Engineering Workbench Chrome, Checkpoints & Lab Notebook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useProjectStore.getState().clearProject();
    useProjectStore.getState().hydrateFromIncident({
      id: "CAU-5001",
      title: "Thermal Spike",
      description: "Coolant fault",
      revision: 3,
      checkpoint_count: 1,
      notebook_md: "# Initial Notes",
      bookmarks: [{ id: "bm-1", label: "Valve closed", timestamp_ms: 42000 }],
    });
    useWorkbenchStore.setState({
      stageRailVisible: true,
      statusBarVisible: true,
      checkpointDrawerOpen: false,
      notebookDrawerOpen: false,
      layoutPreset: "triage",
      density: "compact",
      activeTimestampMs: 42500,
      selectedEntity: { type: "artifact", id: "logs/thermal.log", label: "thermal.log" },
    });
  });

  it("renders the 6-stage Pipeline Sequence Rail and toggles Notebook / Checkpoint drawers", () => {
    render(<PipelineStageRail />);
    expect(screen.getByTestId("pipeline-stage-rail")).toBeInTheDocument();
    expect(screen.getByText("INTAKE")).toBeInTheDocument();
    expect(screen.getByText("TIMELINE")).toBeInTheDocument();
    expect(screen.getByText("CAUSALITY")).toBeInTheDocument();
    expect(screen.getByText("TWIN")).toBeInTheDocument();
    expect(screen.getByText("PATCH")).toBeInTheDocument();
    expect(screen.getByText("VERIFY")).toBeInTheDocument();

    fireEvent.click(screen.getByText("NOTEBOOK"));
    expect(useWorkbenchStore.getState().notebookDrawerOpen).toBe(true);

    fireEvent.click(screen.getByText(/CHECKPOINTS/i));
    expect(useWorkbenchStore.getState().checkpointDrawerOpen).toBe(true);
    expect(useWorkbenchStore.getState().notebookDrawerOpen).toBe(false);
  });

  it("renders calibrated telemetry on WorkbenchStatusBar and cycles layout & density", () => {
    render(<WorkbenchStatusBar />);
    expect(screen.getByText("CAU-5001 · r3")).toBeInTheDocument();
    expect(screen.getByText("CP:1")).toBeInTheDocument();
    expect(screen.getByText("BM:1")).toBeInTheDocument();
    expect(screen.getByText("CURSOR T+00:42.500")).toBeInTheDocument();
    expect(screen.getByText("SEL [ARTIFACT] thermal.log")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Layout preset: TRIAGE"));
    expect(useWorkbenchStore.getState().layoutPreset).toBe("twin-split");

    fireEvent.click(screen.getByLabelText("UI density: compact"));
    expect(useWorkbenchStore.getState().density).toBe("comfortable");
  });

  it("captures and restores named checkpoints in CheckpointDrawer", async () => {
    vi.mocked(projectApi.listCheckpoints).mockResolvedValue({
      incident_id: "CAU-5001",
      count: 1,
      checkpoints: [
        {
          checkpoint_id: "cp-1",
          incident_id: "CAU-5001",
          revision: 3,
          label: "Pre-patch baseline",
          notes: "Verified fan stall",
          kind: "manual",
          pipeline_state: "RUNNING",
          snapshot: { bookmarks: [{ id: "bm-1" }], notebook_md: "Notes" },
          created_by: "eng",
          created_at: "2026-12-02T10:00:00Z",
        },
      ],
    });
    vi.mocked(projectApi.createCheckpoint).mockResolvedValue({
      status: "CREATED",
      incident_id: "CAU-5001",
      checkpoint: {
        checkpoint_id: "cp-2",
        incident_id: "CAU-5001",
        revision: 3,
        label: "After thermal sim",
        notes: "",
        kind: "manual",
        pipeline_state: "RUNNING",
        snapshot: {},
        created_by: "eng",
        created_at: "2026-12-02T10:05:00Z",
      },
    });

    act(() => {
      useWorkbenchStore.getState().setCheckpointDrawerOpen(true);
    });

    render(<CheckpointDrawer />);

    await waitFor(() => {
      expect(screen.getByText("Pre-patch baseline")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText("Checkpoint label"), {
      target: { value: "After thermal sim" },
    });
    fireEvent.click(screen.getByText("Save Named Checkpoint"));

    await waitFor(() => {
      expect(projectApi.createCheckpoint).toHaveBeenCalledWith("CAU-5001", {
        label: "After thermal sim",
        notes: "",
        kind: "manual",
      });
    });
  });

  it("edits Lab Notebook with cursor/entity stamps and commits in-place", async () => {
    vi.mocked(projectApi.patchProject).mockResolvedValue({
      status: "SAVED",
      incident_id: "CAU-5001",
      revision: 4,
      updated_at: "2026-12-02T10:10:00Z",
      project: {
        ...useProjectStore.getState().activeProject!,
        revision: 4,
        notebook_md: "# Initial Notes\n- [T+00:42.500] Observation: \n",
      },
    });

    act(() => {
      useWorkbenchStore.getState().setNotebookDrawerOpen(true);
    });

    render(<LabNotebookDrawer />);

    // Insert active cursor timestamp stamp
    fireEvent.click(screen.getByText("+ Stamp"));
    expect(useProjectStore.getState().isDirty).toBe(true);
    expect(useProjectStore.getState().activeProject?.notebook_md).toContain("[T+00:42.500]");

    // Switch to READ preview mode
    fireEvent.click(screen.getByText("READ"));
    expect(screen.getByText("Initial Notes")).toBeInTheDocument();

    // Commit via Save button
    fireEvent.click(screen.getByText("Save"));
    await waitFor(() => {
      expect(projectApi.patchProject).toHaveBeenCalled();
    });
  });
});
