import { describe, it, expect, beforeEach, vi } from "vitest";
import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { WorkspaceLauncher } from "@/components/workspace/WorkspaceLauncher";
import { CreateWorkspaceWizard } from "@/components/workspace/CreateWorkspaceWizard";
import { api, type Incident } from "@/lib/api";
import { projectApi } from "@/lib/projectApi";
import { notify } from "@/components/Notification";

const mockPush = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mockPush,
    replace: vi.fn(),
  }),
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    INCIDENT_SEVERITIES: ["critical", "high", "medium", "low"],
    INCIDENT_CATEGORIES: ["detection", "navigation", "planning", "control", "communication", "other"],
    INCIDENT_ENVIRONMENTS: ["warehouse", "outdoor", "lab", "simulation", "other"],
    INCIDENT_INTAKE_METHODS: ["archive", "source", "manual", "url"],
  };
});

vi.mock("@/lib/projectApi", () => ({
  projectApi: {
    patchProject: vi.fn(),
    deleteProject: vi.fn(),
    restoreProject: vi.fn(),
    duplicateProject: vi.fn(),
  },
}));

function makeProjects(count: number): Incident[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `CAU-${String(1001 + idx)}`,
    title: idx === 0 ? "Pinned Thermal Spike" : `Investigation Project #${idx + 1}`,
    description: `Engineering telemetry bundle #${idx + 1}`,
    system_name: `amr-unit-${idx + 1}`,
    status: idx === 1 ? "RUNNING" : "OBSERVED",
    pipeline_state: idx === 1 ? "RUNNING" : "OBSERVED",
    severity: idx === 0 ? "critical" : "medium",
    environment: idx === 0 ? "warehouse" : "lab",
    tags: idx === 0 ? ["thermal", "bay-7"] : ["telemetry"],
    evidence_count: 10 + idx,
    pinned: idx === 0,
    archived: false,
    revision: idx + 1,
    checkpoint_count: idx === 0 ? 2 : 0,
    notebook_present: idx === 0,
    updated_at: new Date(Date.now() - idx * 60_000).toISOString(),
  }));
}

describe("Phase 3: Project Studio Hub & Template Creation Studio", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("renders more than 8 projects (removes legacy 8-item cap), supports search, view toggle, quick-peek, and Trash + Undo", async () => {
    const projects = makeProjects(12);
    vi.spyOn(api, "list").mockResolvedValue({ incidents: projects, count: projects.length });
    vi.mocked(projectApi.deleteProject).mockResolvedValue({
      status: "TRASHED",
      incident_id: "CAU-1001",
      recoverable: true,
    });
    vi.mocked(projectApi.restoreProject).mockResolvedValue({
      status: "RESTORED",
      incident_id: "CAU-1001",
      project: {
        incident_id: "CAU-1001",
        title: "Pinned Thermal Spike",
        description: "",
        tags: [],
        notebook_md: "",
        bookmarks: [],
        layout: {},
        sim_params: {},
        pinned: false,
        archived: false,
        revision: 2,
        created_at: "",
        updated_at: "",
        checkpoint_count: 2,
      },
    });

    render(<WorkspaceLauncher />);

    await waitFor(() => {
      expect(screen.getByText("Pinned Thermal Spike")).toBeInTheDocument();
      expect(screen.getByText("Investigation Project #12")).toBeInTheDocument();
    });

    // Switch to Grid view and back to Table view
    fireEvent.click(screen.getByLabelText("Grid view"));
    expect(screen.getByLabelText("Grid view")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByLabelText("Table view"));
    expect(screen.getByLabelText("Table view")).toHaveAttribute("aria-pressed", "true");

    // Search filters live
    const searchInput = screen.getByLabelText("Search projects");
    fireEvent.change(searchInput, { target: { value: "Project #12" } });
    expect(screen.getByText("Investigation Project #12")).toBeInTheDocument();
    expect(screen.queryByText("Pinned Thermal Spike")).not.toBeInTheDocument();

    // Clear search & click row to open Quick-Peek Inspector
    fireEvent.click(screen.getByLabelText("Clear project search"));
    fireEvent.click(screen.getByText("Pinned Thermal Spike").closest("tr")!);

    expect(screen.getByLabelText("Project quick-peek inspector")).toBeInTheDocument();
    expect(screen.getByText("Open in Workbench")).toBeInTheDocument();

    // Move to Trash triggers soft delete + actionable Undo toast
    fireEvent.click(screen.getByText("Move to Trash"));
    await waitFor(() => {
      expect(projectApi.deleteProject).toHaveBeenCalledWith("CAU-1001", false);
      expect(notify).toHaveBeenCalledWith(
        "Moved CAU-1001 to Trash",
        "info",
        expect.objectContaining({
          action: expect.objectContaining({ label: "Undo" }),
        })
      );
    });

    // Trigger the Undo toast action callback and verify restoreProject runs
    const notifyCalls = vi.mocked(notify).mock.calls;
    const trashCall = notifyCalls.find((c) => c[0] === "Moved CAU-1001 to Trash");
    const undoAction = (trashCall?.[2] as any)?.action;
    expect(undoAction).toBeDefined();
    await undoAction.onClick();
    expect(projectApi.restoreProject).toHaveBeenCalledWith("CAU-1001");
  });

  it("applies Engineering Blueprint Templates, validates sources pre-flight, and persists drafts in sessionStorage", async () => {
    const { unmount } = render(<CreateWorkspaceWizard initialMode="source" />);

    // Select a Blueprint Template
    fireEvent.click(screen.getByText("Service / Pool Exhaustion"));

    // Enter a valid GitHub source specifier and check pre-flight feedback
    const sourceInput = screen.getByLabelText("Source Package or Repository");
    fireEvent.change(sourceInput, { target: { value: "github:octocat/Hello-World" } });
    expect(screen.getByText("GitHub repository specifier")).toBeInTheDocument();

    // Advance to step 2 and confirm template populated severity & tags
    fireEvent.click(screen.getByText("Continue"));
    await waitFor(() => {
      expect(screen.getByLabelText(/Severity/i)).toHaveValue("critical");
      expect(screen.getByLabelText(/Tags/i)).toHaveValue("backend, latency, pool");
    });

    // Unmount and remount -> sessionStorage draft restores cleanly
    unmount();
    render(<CreateWorkspaceWizard />);
    await waitFor(() => {
      expect(
        screen.getByText(/Restored in-progress form draft from this browser session/i)
      ).toBeInTheDocument();
    });
  });
});
