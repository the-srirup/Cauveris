import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import * as React from "react";
import { vi, describe, it, expect, beforeEach } from "vitest";

// Mock lucide-react icons
vi.mock('lucide-react', () => ({
  Zap: (props: any) => <svg data-testid="icon-zap" {...props} />,
  Database: (props: any) => <svg data-testid="icon-database" {...props} />,
  GitBranch: (props: any) => <svg data-testid="icon-git-branch" {...props} />,
  FlaskConical: (props: any) => <svg data-testid="icon-flask" {...props} />,
  Wrench: (props: any) => <svg data-testid="icon-wrench" {...props} />,
  Eye: (props: any) => <svg data-testid="icon-eye" {...props} />,
  FileText: (props: any) => <svg data-testid="icon-file-text" {...props} />,
  FileArchive: (props: any) => <svg data-testid="icon-file-archive" {...props} />,
  RotateCcw: (props: any) => <svg data-testid="icon-rotate-ccw" {...props} />,
  Download: (props: any) => <svg data-testid="icon-download" {...props} />,
  AlertTriangle: (props: any) => <svg data-testid="icon-alert-triangle" {...props} />,
  Plus: (props: any) => <svg data-testid="icon-plus" {...props} />,
  Upload: (props: any) => <svg data-testid="icon-upload" {...props} />,
  Play: (props: any) => <svg data-testid="icon-play" {...props} />,
  Square: (props: any) => <svg data-testid="icon-square" {...props} />,
  ExternalLink: (props: any) => <svg data-testid="icon-external-link" {...props} />,
  Clock: (props: any) => <svg data-testid="icon-clock" {...props} />,
  ChevronRight: (props: any) => <svg data-testid="icon-chevron-right" {...props} />,
  ChevronLeft: (props: any) => <svg data-testid="icon-chevron-left" {...props} />,
  Menu: (props: any) => <svg data-testid="icon-menu" {...props} />,
  X: (props: any) => <svg data-testid="icon-x" {...props} />,
  LayoutDashboard: (props: any) => <svg data-testid="icon-layout-dashboard" {...props} />,
  Search: (props: any) => <svg data-testid="icon-search" {...props} />,
  Bot: (props: any) => <svg data-testid="icon-bot" {...props} />,
  Scale: (props: any) => <svg data-testid="icon-scale" {...props} />,
  Shield: (props: any) => <svg data-testid="icon-shield" {...props} />,
  Link: (props: any) => <svg data-testid="icon-link" {...props} />,
  Check: (props: any) => <svg data-testid="icon-check" {...props} />,
  HelpCircle: (props: any) => <svg data-testid="icon-help-circle" {...props} />,
  Info: (props: any) => <svg data-testid="icon-info" {...props} />,
  Loader2: (props: any) => <svg data-testid="icon-loader-2" {...props} />,
  Terminal: (props: any) => <svg data-testid="icon-terminal" {...props} />,
  WifiOff: (props: any) => <svg data-testid="icon-wifi-off" {...props} />,
  AlertCircle: (props: any) => <svg data-testid="icon-alert-circle" {...props} />,
  CheckCircle: (props: any) => <svg data-testid="icon-check-circle" {...props} />,
  XCircle: (props: any) => <svg data-testid="icon-x-circle" {...props} />,
  ChevronUp: (props: any) => <svg data-testid="icon-chevron-up" {...props} />,
  ChevronDown: (props: any) => <svg data-testid="icon-chevron-down" {...props} />,
  Filter: (props: any) => <svg data-testid="icon-filter" {...props} />,
  Trash2: (props: any) => <svg data-testid="icon-trash-2" {...props} />,
  User: (props: any) => <svg data-testid="icon-user" {...props} />,
  LogOut: (props: any) => <svg data-testid="icon-logout" {...props} />,
  Settings: (props: any) => <svg data-testid="icon-settings" {...props} />,
  FolderOpen: (props: any) => <svg data-testid="icon-folder-open" {...props} />,
  Activity: (props: any) => <svg data-testid="icon-activity" {...props} />,
  Sun: (props: any) => <svg data-testid="icon-sun" {...props} />,
  Moon: (props: any) => <svg data-testid="icon-moon" {...props} />,
}));

const { mockSetCommandPalette, mockRouterPush, mockSetWorkspacePrompt } = vi.hoisted(() => ({
  mockSetCommandPalette: vi.fn(),
  mockRouterPush: vi.fn(),
  mockSetWorkspacePrompt: vi.fn(),
}));

vi.mock("@/lib/useShell", () => ({
  useShell: () => ({
    state: {
      incidentContext: {
        id: "CAU-0001",
        title: "Test Incident",
        state: "RUNNING",
        pipelineStage: "INGEST",
        evidenceCoverage: 75,
        modelProvider: "Local Fixtures",
        backendStatus: "online",
        processingMode: "autonomous",
      },
      commandPaletteOpen: false,
    },
    setIncidentContext: vi.fn(),
    addActivity: vi.fn(),
    setNavDrawer: vi.fn(),
    setCommandPalette: mockSetCommandPalette,
    setWorkspacePrompt: mockSetWorkspacePrompt,
  }),
  ShellProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("@/lib/useIncident", () => ({
  useActiveIncident: () => ({
    incident: { id: "CAU-0001", title: "Test Incident" },
    incidentId: "CAU-0001",
    judgeMode: false,
    engineerMode: false,
    loadIncident: vi.fn(),
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mockRouterPush,
  }),
}));

vi.mock("@/lib/api", () => ({
  api: {
    create: vi.fn(),
    reconstruct: vi.fn(),
    cancel: vi.fn(),
    exportReport: vi.fn(),
    resetDemo: vi.fn(),
  },
}));

vi.mock("@/lib/projectApi", () => ({
  projectApi: {
    getProjectDetail: vi.fn().mockResolvedValue({
      id: "CAU-0001",
      title: "Test Incident",
      description: "",
      revision: 1,
      tags: [],
      notebook_md: "",
      bookmarks: [],
      layout: {},
      sim_params: {},
      pinned: false,
      archived: false,
      checkpoint_count: 0,
    }),
    patchProject: vi.fn().mockResolvedValue({
      status: "SAVED",
      incident_id: "CAU-0001",
      revision: 2,
      updated_at: "2026-12-02T12:00:00Z",
      project: {
        incident_id: "CAU-0001",
        title: "Test Incident",
        description: "",
        revision: 2,
        tags: [],
        notebook_md: "Saved notes",
        bookmarks: [],
        layout: {},
        sim_params: {},
        pinned: false,
        archived: false,
        checkpoint_count: 0,
        created_at: "2026-12-02T11:00:00Z",
        updated_at: "2026-12-02T12:00:00Z",
      },
    }),
  },
}));

import { TopContextBar } from "@/components/TopContextBar";
import { ShellProvider } from "@/lib/useShell";
import { useProjectStore } from "@/lib/stores/useProjectStore";
import { useWorkbenchStore } from "@/lib/stores/useWorkbenchStore";
import { projectApi } from "@/lib/projectApi";

describe("TopContextBar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useProjectStore.getState().clearProject();
    useWorkbenchStore.getState().setExportDialogOpen(false);
  });

  it("renders incident ID and title", () => {
    render(
      <ShellProvider>
        <TopContextBar />
      </ShellProvider>
    );
    expect(screen.getByText("CAU-0001")).toBeInTheDocument();
    expect(screen.getByText("Test Incident")).toBeInTheDocument();
  });

  it("shows incident state badge", () => {
    render(
      <ShellProvider>
        <TopContextBar />
      </ShellProvider>
    );
    expect(screen.getByText("RUNNING")).toBeInTheDocument();
  });

  it("shows pipeline stage pill", () => {
    render(
      <ShellProvider>
        <TopContextBar />
      </ShellProvider>
    );
    expect(screen.getByText("INGEST")).toBeInTheDocument();
  });

  it("shows evidence coverage progress ring", () => {
    render(
      <ShellProvider>
        <TopContextBar />
      </ShellProvider>
    );
    const progress = screen.getByRole("progressbar");
    expect(progress).toHaveAttribute("aria-valuenow", "75");
  });

  it("shows processing mode badge", () => {
    render(
      <ShellProvider>
        <TopContextBar />
      </ShellProvider>
    );
    expect(screen.getByText("Autonomous")).toBeInTheDocument();
  });

  it("shows model provider and backend status", () => {
    render(
      <ShellProvider>
        <TopContextBar />
      </ShellProvider>
    );
    expect(screen.getByText("Local Fixtures")).toBeInTheDocument();
    expect(screen.getByText("online")).toBeInTheDocument();
  });

  it("renders global action buttons with decoupled Save and Export", () => {
    render(
      <ShellProvider>
        <TopContextBar />
      </ShellProvider>
    );
    expect(screen.getByLabelText("Switch active incident")).toBeInTheDocument();
    expect(screen.getByLabelText("Back to workspace")).toBeInTheDocument();
    expect(screen.getByLabelText("Stop investigation pipeline")).toBeInTheDocument();
    expect(screen.getByLabelText("Toggle forensic console")).toBeInTheDocument();
    expect(screen.getByLabelText("Save project")).toBeInTheDocument();
    expect(screen.getByLabelText("Export session archive")).toBeInTheDocument();
  });

  it("opens the command palette when the search bar is clicked", () => {
    render(
      <ShellProvider>
        <TopContextBar />
      </ShellProvider>
    );
    fireEvent.click(screen.getByLabelText("Open command palette"));
    expect(mockSetCommandPalette).toHaveBeenCalledWith(true);
  });

  it("navigates directly to /workspace when clean and prompts only when dirty", () => {
    render(
      <ShellProvider>
        <TopContextBar />
      </ShellProvider>
    );
    // Clean state: navigates straight to /workspace without opening save prompt
    fireEvent.click(screen.getByLabelText("Back to workspace"));
    expect(mockRouterPush).toHaveBeenCalledWith("/workspace");
    expect(mockSetWorkspacePrompt).not.toHaveBeenCalled();

    // Dirty state: opens SwitchWorkspaceDialog
    act(() => {
      useProjectStore.getState().updateField("notebook_md", "Unsaved note");
    });
    fireEvent.click(screen.getByLabelText("Back to workspace"));
    expect(mockSetWorkspacePrompt).toHaveBeenCalledWith(true);
  });

  it("commits dirty changes in-place when Save button is clicked without triggering export dialog", async () => {
    render(
      <ShellProvider>
        <TopContextBar />
      </ShellProvider>
    );
    act(() => {
      useProjectStore.getState().updateField("notebook_md", "Saved notes");
    });
    expect(screen.getByTestId("dirty-indicator")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Save project"));

    await waitFor(() => {
      expect(projectApi.patchProject).toHaveBeenCalled();
    });
    expect(useWorkbenchStore.getState().exportDialogOpen).toBe(false);
  });

  it("opens File, Edit, View, Investigation dropdowns without overflow clipping", () => {
    render(
      <ShellProvider>
        <TopContextBar />
      </ShellProvider>
    );
    const identityZone = screen.getByLabelText("Incident identity");
    expect(identityZone).not.toHaveClass("overflow-hidden");

    fireEvent.click(screen.getByRole("menuitem", { name: "File" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Save Project" })).toBeInTheDocument();

    fireEvent.mouseEnter(screen.getByRole("menuitem", { name: "View" }));
    expect(screen.getByRole("menuitem", { name: /Density:/ })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});
