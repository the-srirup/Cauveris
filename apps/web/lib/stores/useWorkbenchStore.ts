"use client";

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";

export type WorkbenchLayoutPreset = "triage" | "twin-split" | "forensic" | "zen";
export type WorkbenchDensity = "compact" | "comfortable";

export interface SelectedEntity {
  type: "node" | "event" | "artifact" | "hypothesis" | "patch";
  id: string;
  label?: string;
}

interface WorkbenchStoreState {
  // Resizable geometry & chrome toggles
  sidebarWidth: number;
  inspectorWidth: number;
  inspectorHeight: number;
  stageRailVisible: boolean;
  statusBarVisible: boolean;
  layoutPreset: WorkbenchLayoutPreset;
  density: WorkbenchDensity;

  // Auxiliary workbench drawers & modals
  checkpointDrawerOpen: boolean;
  notebookDrawerOpen: boolean;
  exportDialogOpen: boolean;

  // Cross-view synchronized investigation bus
  activeTimestampMs: number | null;
  selectedEntity: SelectedEntity | null;

  // Actions
  setSidebarWidth: (width: number) => void;
  setInspectorWidth: (width: number) => void;
  setInspectorHeight: (height: number) => void;
  setStageRailVisible: (visible: boolean) => void;
  setStatusBarVisible: (visible: boolean) => void;
  setLayoutPreset: (preset: WorkbenchLayoutPreset) => void;
  setDensity: (density: WorkbenchDensity) => void;
  toggleDensity: () => void;

  setCheckpointDrawerOpen: (open: boolean) => void;
  setNotebookDrawerOpen: (open: boolean) => void;
  setExportDialogOpen: (open: boolean) => void;

  setActiveTimestampMs: (ts: number | null) => void;
  setSelectedEntity: (entity: SelectedEntity | null) => void;
}

function applyDensityToDocument(density: WorkbenchDensity) {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("data-density", density);
}

export const useWorkbenchStore = create<WorkbenchStoreState>()(
  persist(
    (set, get) => ({
      sidebarWidth: 240,
      inspectorWidth: 360,
      inspectorHeight: 420,
      stageRailVisible: true,
      statusBarVisible: true,
      layoutPreset: "triage",
      density: "compact",

      checkpointDrawerOpen: false,
      notebookDrawerOpen: false,
      exportDialogOpen: false,

      activeTimestampMs: null,
      selectedEntity: null,

      setSidebarWidth: (width) =>
        set({ sidebarWidth: Math.min(340, Math.max(180, Math.round(width))) }),

      setInspectorWidth: (width) =>
        set({ inspectorWidth: Math.min(600, Math.max(280, Math.round(width))) }),

      setInspectorHeight: (height) =>
        set({ inspectorHeight: Math.min(760, Math.max(200, Math.round(height))) }),

      setStageRailVisible: (visible) => set({ stageRailVisible: visible }),
      setStatusBarVisible: (visible) => set({ statusBarVisible: visible }),

      setLayoutPreset: (preset) => {
        if (preset === "zen") {
          set({
            layoutPreset: "zen",
            stageRailVisible: false,
            checkpointDrawerOpen: false,
            notebookDrawerOpen: false,
          });
        } else {
          set({
            layoutPreset: preset,
            stageRailVisible: true,
          });
        }
      },

      setDensity: (density) => {
        applyDensityToDocument(density);
        set({ density });
      },

      toggleDensity: () => {
        const next: WorkbenchDensity = get().density === "compact" ? "comfortable" : "compact";
        applyDensityToDocument(next);
        set({ density: next });
      },

      setCheckpointDrawerOpen: (open) =>
        set({
          checkpointDrawerOpen: open,
          ...(open ? { notebookDrawerOpen: false } : {}),
        }),

      setNotebookDrawerOpen: (open) =>
        set({
          notebookDrawerOpen: open,
          ...(open ? { checkpointDrawerOpen: false } : {}),
        }),

      setExportDialogOpen: (open) => set({ exportDialogOpen: open }),

      setActiveTimestampMs: (ts) => set({ activeTimestampMs: ts }),
      setSelectedEntity: (entity) => set({ selectedEntity: entity }),
    }),
    {
      name: "cauveris-workbench-prefs",
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        sidebarWidth: state.sidebarWidth,
        inspectorWidth: state.inspectorWidth,
        inspectorHeight: state.inspectorHeight,
        stageRailVisible: state.stageRailVisible,
        statusBarVisible: state.statusBarVisible,
        layoutPreset: state.layoutPreset,
        density: state.density,
      }),
      onRehydrateStorage: () => (state) => {
        if (state?.density) {
          applyDensityToDocument(state.density);
        }
      },
    }
  )
);
