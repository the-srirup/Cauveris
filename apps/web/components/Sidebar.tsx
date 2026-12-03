"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  ChevronRight,
  ChevronLeft,
  X,
  LayoutDashboard,
  Clock,
  GitBranch,
  Eye,
  FlaskConical,
  Wrench,
  RotateCcw,
  Database,
  FileText,
  Settings,
  FolderOpen,
} from "lucide-react";
import { Tooltip } from "./ui/Tooltip";
import { useShell } from "@/lib/useShell";
import { useActiveIncident } from "@/lib/useIncident";
import { useWorkbenchStore } from "@/lib/stores/useWorkbenchStore";
import { APP_VERSION_TAG, APP_FULL_VERSION } from "@/lib/version";

export interface NavItem {
  href: string;
  label: string;
  altLabel?: string;
  icon: React.ComponentType<{ className?: string }>;
}

export interface NavSection {
  title: string;
  items: NavItem[];
}

export const NAV_SECTIONS: NavSection[] = [
  {
    title: "Investigation",
    items: [
      { href: "/", label: "Overview", altLabel: "Mission Control", icon: LayoutDashboard },
      { href: "/reality-rewind", label: "Timeline", altLabel: "Reality Rewind", icon: Clock },
      { href: "/causal-constellation", label: "Hypotheses", altLabel: "Causal Constellation", icon: GitBranch },
    ],
  },
  {
    title: "Analysis",
    items: [
      { href: "/holographic-reconstruction", label: "Digital Twin", altLabel: "Holographic Reconstruction", icon: Eye },
      { href: "/ghost-lab", label: "Experiments", altLabel: "Ghost Lab", icon: FlaskConical },
      { href: "/patch-forge", label: "Patch", altLabel: "Patch Forge", icon: Wrench },
    ],
  },
  {
    title: "Operations",
    items: [
      { href: "/victory-replay", label: "Verification", altLabel: "Victory Replay", icon: RotateCcw },
      { href: "/evidence-vault", label: "Evidence", altLabel: "Evidence Vault", icon: Database },
      { href: "/reports", label: "Reports", altLabel: "Dossier Reports", icon: FileText },
      { href: "/settings", label: "System Status", altLabel: "Settings", icon: Settings },
    ],
  },
];

export const MAIN_NAV: NavItem[] = NAV_SECTIONS.flatMap((s) => s.items);

export default function Sidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const { state, setNavDrawer, toggleNavCollapse, setWorkspacePrompt } = useShell();
  const { incidentId } = useActiveIncident();
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const sidebarWidth = useWorkbenchStore((s) => s.sidebarWidth);
  const statusBarVisible = useWorkbenchStore((s) => s.statusBarVisible);

  const handleBackToWorkspace = () => {
    handleDrawerToggle(false);
    const activeId = incidentId || state.incidentContext?.id;
    if (activeId && typeof setWorkspacePrompt === "function") {
      setWorkspacePrompt(true);
    } else {
      router.push("/workspace");
    }
  };

  useEffect(() => {
    setIsDrawerOpen(state.isNavDrawerOpen);
  }, [state.isNavDrawerOpen]);

  const handleDrawerToggle = (open: boolean) => {
    setIsDrawerOpen(open);
    setNavDrawer(open);
  };

  const isNavActive = (href: string) => {
    if (href === "/") return pathname === "/";
    return pathname?.startsWith(href);
  };

  const collapsedWidth = "w-16"; // 64px
  const expandedWidth = "w-60"; // 240px

  return (
    <>
      {/* Mobile Drawer Backdrop */}
      {state.isNavDrawerOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/40 lg:hidden"
          onClick={() => handleDrawerToggle(false)}
          aria-hidden="true"
        />
      )}

      {/* Main Sidebar (defaults to slim icon rail on desktop with hover label popovers) */}
      <aside
        className={`
          fixed top-0 bottom-0 lg:top-[var(--topbar-height,56px)] left-0 z-40 lg:z-[var(--z-nav-sidebar)]
          flex flex-col
          bg-[var(--surface-well,var(--color-canvas-inset))]
          shadow-[2px_0_12px_rgba(0,0,0,0.2)]
          transition-all duration-150 ease-out motion-reduce:transition-none
          select-none font-sans
          ${state.isNavCollapsed ? collapsedWidth : expandedWidth}
          ${state.isNavDrawerOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0"}
        `}
        style={
          !state.isNavCollapsed && !state.isNavDrawerOpen
            ? {
                width: `${sidebarWidth}px`,
                bottom: statusBarVisible ? "var(--workbench-statusbar-height, 30px)" : "0px",
              }
            : statusBarVisible && !state.isNavDrawerOpen
              ? { bottom: "var(--workbench-statusbar-height, 30px)" }
              : undefined
        }
        aria-label="Sidebar"
        data-collapsed={state.isNavCollapsed}
        data-drawer={state.isNavDrawerOpen}
      >
        {/* Mobile Brand Header (hidden on desktop since navbar spans full top width) */}
        <div className="flex lg:hidden items-center justify-between h-[var(--topbar-height,56px)] px-3 bg-[var(--surface-well,var(--color-canvas-inset))]">
          <Link href="/workspace" className="flex items-center gap-2.5 min-w-0" aria-label="Cauveris Home">
            <div className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-accent)] text-[var(--color-fg-on-emphasis)] shrink-0 shadow-[var(--shadow-sm)] ring-1 ring-[var(--color-accent-hover)]/30">
              <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2.2} viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7Z" />
              </svg>
            </div>
            <div className="leading-tight min-w-0">
              <span className="text-base font-semibold tracking-tight text-[var(--color-fg-default)] block truncate">
                Cauveris
              </span>
              <span className="text-xs text-[var(--color-fg-muted)] block truncate">
                Incident Engineering
              </span>
              <span className="sr-only">Reality Debugger</span>
            </div>
          </Link>
        </div>

        {/* Desktop Sidebar Utility Header (below navbar) */}
        <div className={`hidden lg:flex items-center h-10 px-2.5 ${state.isNavCollapsed ? "justify-center" : "justify-between"}`}>
          {!state.isNavCollapsed && (
            <span className="px-1 text-xs font-semibold uppercase tracking-wider text-[var(--color-fg-muted)]">
              Navigation
            </span>
          )}

          {/* Collapse/Expand Toggle */}
          <Tooltip
            content={state.isNavCollapsed ? "Expand sidebar labels" : "Collapse to icon rail"}
            position="right"
            delay={40}
            offset={10}
          >
            <button
              onClick={toggleNavCollapse}
              className="p-2 rounded-[var(--radius-md,6px)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg-default)] hover:bg-[var(--surface-tile,var(--color-canvas-subtle))] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
              aria-label={state.isNavCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            >
              {state.isNavCollapsed ? (
                <ChevronRight className="h-4.5 w-4.5" />
              ) : (
                <ChevronLeft className="h-4.5 w-4.5" />
              )}
            </button>
          </Tooltip>
        </div>

        {/* Mobile Drawer Close */}
        {state.isNavDrawerOpen && (
          <div className="p-2 lg:hidden">
            <button
              onClick={() => handleDrawerToggle(false)}
              className="w-full flex items-center justify-center gap-2 p-2 text-xs text-[var(--color-fg-muted)] hover:bg-[var(--surface-tile)] rounded-[var(--radius-sm,4px)] transition-colors"
            >
              <X className="h-4 w-4" />
              <span>Close menu</span>
            </button>
          </div>
        )}

        {/* Navigation Links grouped by section */}
        <nav className="flex-1 overflow-y-auto overflow-x-hidden px-2 py-2 space-y-3" aria-label="Navigation sections">
          {/* Switch Workspace / Back to Workspace Hub */}
          <div className="pb-1">
            {state.isNavCollapsed ? (
              <Tooltip
                content="Workspace Hub"
                position="right"
                delay={40}
                offset={10}
                wrapperClassName="w-full"
              >
                <button
                  type="button"
                  onClick={handleBackToWorkspace}
                  aria-label="Back to workspace"
                  className="flex items-center justify-center h-10 w-full rounded-[var(--radius-md,6px)] text-[var(--color-accent-fg)] bg-[var(--surface-card)]/60 hover:bg-[var(--surface-tile)] transition-colors duration-100 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                >
                  <FolderOpen className="h-5 w-5 shrink-0" aria-hidden="true" />
                </button>
              </Tooltip>
            ) : (
              <button
                type="button"
                onClick={handleBackToWorkspace}
                aria-label="Back to workspace"
                className="flex items-center gap-2.5 w-full h-9.5 px-2.5 rounded-[var(--radius-md,6px)] text-sm font-medium text-[var(--color-fg-default)] bg-[var(--color-canvas-muted)]/65 dark:bg-[var(--color-canvas-muted)] hover:bg-[var(--color-canvas-muted)] dark:hover:bg-[var(--color-border-default)] transition-colors duration-100 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
              >
                <FolderOpen className="h-4.5 w-4.5 shrink-0 text-[var(--color-accent-fg)]" aria-hidden="true" />
                <span className="truncate">Workspace Hub</span>
              </button>
            )}
          </div>

          {NAV_SECTIONS.map((section, sIdx) => (
            <div key={section.title} className="space-y-1">
              {state.isNavCollapsed ? (
                sIdx > 0 && (
                  <div
                    className="mx-auto my-2 h-px w-6 bg-[var(--color-border-muted)]"
                    aria-hidden="true"
                  />
                )
              ) : (
                <div className="px-2.5 pt-1 text-xs font-semibold text-[var(--color-fg-muted)] uppercase tracking-wider">
                  {section.title}
                </div>
              )}
              <ul className="space-y-1" role="list">
                {section.items.map((item) => {
                  const active = isNavActive(item.href);
                  const Icon = item.icon;
                  const accessibleName = item.altLabel
                    ? `${item.label} (${item.altLabel})`
                    : item.label;

                  return (
                    <li key={item.href}>
                      {state.isNavCollapsed ? (
                        <Tooltip
                          content={item.label}
                          position="right"
                          delay={40}
                          offset={10}
                          wrapperClassName="w-full"
                        >
                          <Link
                            href={item.href}
                            aria-label={accessibleName}
                            className={`
                              flex items-center justify-center h-10 w-full rounded-[var(--radius-md,6px)]
                              transition-all duration-120 ease-out
                              focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]
                              ${
                                active
                                  ? "bg-[var(--color-accent-muted)] text-[var(--color-accent-fg)] shadow-[var(--shadow-sm)]"
                                  : "text-[var(--color-fg-muted)] hover:bg-[var(--surface-tile)] hover:text-[var(--color-fg-default)]"
                              }
                            `}
                            aria-current={active ? "page" : undefined}
                            onClick={() => handleDrawerToggle(false)}
                          >
                            <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                          </Link>
                        </Tooltip>
                      ) : (
                        <Link
                          href={item.href}
                          aria-label={accessibleName}
                          className={`
                            flex items-center gap-2.5 h-9.5 px-2.5 rounded-[var(--radius-md,6px)] text-sm font-medium
                            transition-colors duration-100 ease-out
                            focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]
                            ${
                              active
                                ? "bg-[var(--color-accent-muted)] text-[var(--color-accent-fg)] font-semibold shadow-[var(--shadow-sm)]"
                                : "text-[var(--color-fg-muted)] hover:bg-[var(--color-canvas-subtle)] hover:text-[var(--color-fg-default)]"
                            }
                          `}
                          aria-current={active ? "page" : undefined}
                          onClick={() => handleDrawerToggle(false)}
                        >
                          <Icon
                            className={`h-4.5 w-4.5 shrink-0 ${
                              active ? "text-[var(--color-accent-fg)]" : "text-[var(--color-fg-muted)]"
                            }`}
                            aria-hidden="true"
                          />
                          <span className="truncate">{item.label}</span>
                        </Link>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        {/* Footer Status */}
        {state.isNavCollapsed ? (
          <div className="py-3 flex items-center justify-center bg-[var(--surface-well,var(--color-canvas-inset))]">
            <Tooltip
              content={`Systems Nominal • ${APP_FULL_VERSION}`}
              position="right"
              delay={40}
              offset={10}
            >
              <span
                className="inline-flex h-6 w-6 items-center justify-center rounded-full"
                aria-label="Systems Nominal"
              >
                <span className="w-2.5 h-2.5 rounded-full bg-[var(--color-success-emphasis,#1a7f37)]" />
              </span>
            </Tooltip>
          </div>
        ) : (
          <div className="p-3 bg-[var(--surface-well,var(--color-canvas-inset))]">
            <div className="flex items-center justify-between text-xs text-[var(--color-fg-muted)]">
              <div className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-[var(--color-success-emphasis,#1a7f37)] shrink-0" />
                <span>Systems Nominal</span>
              </div>
              <span
                className="font-mono text-[var(--color-fg-subtle)]"
                title={`Cauveris ${APP_FULL_VERSION}`}
              >
                {APP_VERSION_TAG}
              </span>
            </div>
          </div>
        )}
      </aside>
    </>
  );
}
