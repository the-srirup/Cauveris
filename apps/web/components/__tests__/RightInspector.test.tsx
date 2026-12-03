import { render, screen, fireEvent } from "@testing-library/react";
import * as React from "react";
import { vi, describe, it, expect, beforeEach } from "vitest";

// Mock lucide-react icons - all icons used by RightInspector
vi.mock('lucide-react', () => {
  const icons = [
    'X', 'FileText', 'Shield', 'Link', 'AlertTriangle', 'Database', 'Zap',
    'Search', 'Eye', 'ExternalLink', 'Clock', 'GitBranch', 'FlaskConical',
    'Wrench', 'Check', 'ChevronRight', 'ChevronLeft', 'Menu', 'LayoutDashboard',
    'Bot', 'Scale', 'Plus', 'Upload', 'Play', 'Square', 'RotateCcw', 'Download',
    'AlertCircle', 'CheckCircle', 'XCircle', 'HelpCircle', 'Info', 'Loader2',
    'Terminal', 'WifiOff', 'ChevronUp', 'ChevronDown', 'Filter', 'Trash2', 'Settings'
  ];
  const mocks: Record<string, any> = {};
  icons.forEach(name => {
    mocks[name] = (props: any) => <svg data-testid={`icon-${name.toLowerCase()}`} {...props} />;
  });
  return mocks;
});

const defaultShellState = {
  inspectorOpen: true,
  inspectorMode: "evidence" as const,
  inspectorData: {
    mode: "evidence" as const,
    evidenceId: "ev-001",
    evidenceData: {
      id: "ev-001",
      name: "config/inference.yaml",
      type: "YAML",
      path: "config/inference.yaml",
      size: 1024,
      checksum: "abc123def456",
      status: "OBSERVED",
      is_required: true,
      ingested_at: new Date().toISOString(),
      confidence: 0.9,
    },
  },
};

let mockShellState: any = defaultShellState;

// Mock all dependencies before importing the component
vi.mock("@/lib/useShell", () => ({
  useShell: () => ({
    state: mockShellState,
    closeInspector: vi.fn(),
    setInspectorDockPosition: vi.fn(),
  }),
  ShellProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// Mock useShellLayout
vi.mock("@/hooks/useMediaQuery", () => ({
  useShellLayout: () => ({
    isInspectorDrawer: false,
    isSidebarDrawer: false,
  }),
}));

// Mock Tabs component - compound export structure
vi.mock("@/components/Tabs", () => {
  const TabsRoot = ({ children, defaultValue }: { children: React.ReactNode; defaultValue: string }) => (
    <div data-testid="tabs" data-default-value={defaultValue}>{children}</div>
  );
  const TabsList = ({ children }: { children: React.ReactNode }) => (
    <div role="tablist" data-testid="tabs-list">{children}</div>
  );
  const TabsTrigger = ({ children, value, className = "", ...props }: { children: React.ReactNode; value: string; className?: string }) => (
    <button role="tab" className={className} data-value={value} {...props}>{children}</button>
  );
  const TabsContent = ({ children, value, className = "", forceMount, ...props }: { children: React.ReactNode; value: string; className?: string; forceMount?: boolean }) => (
    <div role="tabpanel" className={className} data-value={value} {...props}>{children}</div>
  );
  const Tabs = Object.assign(TabsRoot, { List: TabsList, Trigger: TabsTrigger, Content: TabsContent });
  return { Tabs, TabsRoot, TabsList, TabsTrigger, TabsContent };
});

// Mock Divider component
vi.mock("@/components/Divider", () => ({
  Divider: ({ orientation = "horizontal", children }: { orientation?: string; children?: React.ReactNode }) => (
    <div role="separator" aria-orientation={orientation} data-testid="divider">
      {children}
    </div>
  ),
}));

// Mock Tooltip component
vi.mock("@/components/Tooltip", () => ({
  Tooltip: ({ children, content }: { children: React.ReactNode; content: React.ReactNode }) => (
    <div className="relative inline-block" data-testid="tooltip">
      {children}
      <div className="absolute invisible group-hover:visible">{content}</div>
    </div>
  ),
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// Import after mocks
import { RightInspector } from "@/components/RightInspector";
import { ShellProvider } from "@/lib/useShell";

describe("RightInspector", () => {
  beforeEach(() => {
    mockShellState = defaultShellState;
  });

  it("renders when inspector is open", () => {
    render(
      <ShellProvider>
        <RightInspector />
      </ShellProvider>
    );
    expect(screen.getByRole("complementary")).toBeInTheDocument();
  });

  it("shows correct mode label", () => {
    render(
      <ShellProvider>
        <RightInspector />
      </ShellProvider>
    );
    expect(screen.getByText("Evidence Item")).toBeInTheDocument();
  });

  it("renders inspector tabs", () => {
    render(
      <ShellProvider>
        <RightInspector />
      </ShellProvider>
    );
    expect(screen.getByRole("tab", { name: /provenance/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /confidence/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /related/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /evidence/i })).toBeInTheDocument();
  });

  it("shows provenance panel sections", () => {
    render(
      <ShellProvider>
        <RightInspector />
      </ShellProvider>
    );
    expect(screen.getByText("Source Artifacts")).toBeInTheDocument();
    expect(screen.getByText("Lineage")).toBeInTheDocument();
    expect(screen.getByText("Timestamps")).toBeInTheDocument();
    expect(screen.getByText("Checksums")).toBeInTheDocument();
  });

  it("switches tabs without error", () => {
    render(
      <ShellProvider>
        <RightInspector />
      </ShellProvider>
    );
    fireEvent.click(screen.getByRole("tab", { name: /confidence/i }));
    expect(screen.getByRole("tab", { name: /confidence/i })).toBeInTheDocument();
  });

  it("shows real evidence data in provenance and header", () => {
    render(
      <ShellProvider>
        <RightInspector />
      </ShellProvider>
    );
    expect(screen.getAllByText("config/inference.yaml").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("YAML").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("abc123def456")).toBeInTheDocument();
  });

  it("has close button", () => {
    render(
      <ShellProvider>
        <RightInspector />
      </ShellProvider>
    );
    expect(screen.getByLabelText("Close inspector")).toBeInTheDocument();
  });

  it("does not fabricate checksums, confidence, related entities, or file contents when absent", () => {
    mockShellState = {
      inspectorOpen: true,
      inspectorMode: "evidence",
      inspectorData: {
        mode: "evidence",
        evidenceId: "ev-empty",
        evidenceData: {
          id: "ev-empty",
          name: "config/payments.toml",
        },
      },
    };
    const { container } = render(
      <ShellProvider>
        <RightInspector />
      </ShellProvider>
    );
    const text = container.textContent || "";
    expect(text).not.toContain("40b88cd6d42e047a51a6f6ce704ab493");
    expect(text).not.toContain("payments-gateway");
    expect(text).not.toContain("pg-orders.internal");
    expect(text).not.toContain("98.5%");
    expect(text).not.toContain("max_connections = 10");
    expect(screen.getByText(/SHA-256: UNRECORDED/i)).toBeInTheDocument();
  });

  it("does not render when inspector is closed", () => {
    mockShellState = {
      ...defaultShellState,
      inspectorOpen: false,
    };
    render(
      <ShellProvider>
        <RightInspector />
      </ShellProvider>
    );
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  });
});
