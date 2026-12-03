"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  Check,
  CheckCircle,
  ChevronLeft,
  ChevronRight,
  Cpu,
  FileArchive,
  Globe,
  Layers,
  NotebookPen,
  Radio,
  RotateCcw,
  Server,
  Upload,
} from "lucide-react";
import {
  api,
  INCIDENT_CATEGORIES,
  INCIDENT_ENVIRONMENTS,
  INCIDENT_SEVERITIES,
  type IncidentCategory,
  type IncidentEnvironment,
  type IncidentIntakeMethod,
  type IncidentSeverity,
} from "@/lib/api";
import { Badge, Button } from "@/components/ui";
import { WorkspaceShell } from "./WorkspaceShell";

/** The three ways evidence can arrive. */
type SourceKind = "archive" | "source" | "manual";

interface BlueprintTemplate {
  id: string;
  label: string;
  subtitle: string;
  icon: typeof Cpu;
  severity: IncidentSeverity;
  category: IncidentCategory;
  environment: IncidentEnvironment;
  tags: string;
  systemPlaceholder: string;
  descriptionPlaceholder: string;
}

const BLUEPRINT_TEMPLATES: BlueprintTemplate[] = [
  {
    id: "amr-control",
    label: "Warehouse AMR Fault",
    subtitle: "Thermal, actuator, or safety-interlock anomaly",
    icon: Cpu,
    severity: "high",
    category: "control",
    environment: "warehouse",
    tags: "amr, telemetry, control",
    systemPlaceholder: "warehouse-amr-07",
    descriptionPlaceholder: "Robot halted mid-pick at bay 7 with coolant loop spike while idle.",
  },
  {
    id: "ros2-nav",
    label: "ROS 2 / SLAM Drift",
    subtitle: "LiDAR localization, odometry, or planner divergence",
    icon: Radio,
    severity: "high",
    category: "navigation",
    environment: "outdoor",
    tags: "ros2, slam, lidar",
    systemPlaceholder: "rover-nav-stack",
    descriptionPlaceholder: "Localization pose diverged 1.4m after passing reflective loading bay.",
  },
  {
    id: "microservice-pool",
    label: "Service / Pool Exhaustion",
    subtitle: "Latency spike, timeout cascade, or config regression",
    icon: Server,
    severity: "critical",
    category: "communication",
    environment: "other",
    tags: "backend, latency, pool",
    systemPlaceholder: "payments-gateway",
    descriptionPlaceholder: "Checkout requests timed out at 5000ms under burst traffic.",
  },
  {
    id: "perception-regression",
    label: "Perception Pipeline",
    subtitle: "Missed obstacle, frame drop, or model threshold shift",
    icon: Layers,
    severity: "medium",
    category: "detection",
    environment: "lab",
    tags: "perception, camera, inference",
    systemPlaceholder: "vision-detector-v3",
    descriptionPlaceholder: "False negative obstacle detection under low-contrast aisle lighting.",
  },
];

const QUICK_PRESETS = [
  { label: "PyPI (requests)", value: "pypi:requests@2.32.3", title: "PyPI Intake: requests@2.32.3", system: "pypi-requests" },
  { label: "GitHub (Hello-World)", value: "github:octocat/Hello-World", title: "GitHub Repo: octocat/Hello-World", system: "github-codeload" },
  { label: "npm (lodash)", value: "npm:lodash@4.17.21", title: "npm Package: lodash@4.17.21", system: "node-worker" },
  { label: "crates (serde)", value: "crates:serde@1.0.200", title: "crates.io: serde@1.0.200", system: "rust-crates" },
  { label: "Go (sync)", value: "go:golang.org/x/sync@v0.7.0", title: "Go Module: sync@v0.7.0", system: "go-proxy" },
  { label: "Git clone", value: "git+https://github.com/octocat/Hello-World.git", title: "Git Clone: Hello-World", system: "git-shallow" },
];

const STEPS = [
  { id: 1, title: "Blueprint & Source", hint: "Template and evidence origin" },
  { id: 2, title: "Details", hint: "What went wrong, and impact" },
  { id: 3, title: "Review", hint: "Confirm and create" },
] as const;

const DRAFT_STORAGE_KEY = "cauveris:wizard-draft:v1";
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB default backend cap

interface WizardState {
  templateId: string | null;
  sourceKind: SourceKind;
  source: string;
  file: File | null;
  title: string;
  description: string;
  systemName: string;
  severity: IncidentSeverity;
  category: IncidentCategory;
  environment: IncidentEnvironment;
  tags: string;
  approximateTime: string;
}

const INITIAL_STATE: WizardState = {
  templateId: null,
  sourceKind: "archive",
  source: "",
  file: null,
  title: "",
  description: "",
  systemName: "",
  severity: "high",
  category: "detection",
  environment: "warehouse",
  tags: "",
  approximateTime: "",
};

function validateSourceSpecifier(raw: string): { valid: boolean; label: string } {
  const s = raw.trim();
  if (!s) return { valid: false, label: "Enter a package specifier or HTTPS URL" };
  if (/^github:[^/\s]+\/[^\s]+$/i.test(s)) return { valid: true, label: "GitHub repository specifier" };
  if (/^pypi:[^\s]+$/i.test(s)) return { valid: true, label: "PyPI package specifier" };
  if (/^npm:[^\s]+$/i.test(s)) return { valid: true, label: "npm package specifier" };
  if (/^crates:[^\s]+$/i.test(s)) return { valid: true, label: "crates.io package specifier" };
  if (/^go:[^\s]+$/i.test(s)) return { valid: true, label: "Go module specifier" };
  if (/^git\+https:\/\/[^\s]+$/i.test(s)) return { valid: true, label: "Git HTTPS clone URL" };
  if (/^https:\/\/[^\s]+$/i.test(s)) return { valid: true, label: "HTTPS remote archive URL" };
  return {
    valid: false,
    label: "Use github:owner/repo, pypi:pkg, npm:pkg, crates:pkg, go:mod, or https://...",
  };
}

function validateArchiveFile(file: File | null): { valid: boolean; message: string } {
  if (!file) return { valid: false, message: "No archive selected yet" };
  if (file.size === 0) return { valid: false, message: "Selected file is empty (0 bytes)" };
  if (file.size > MAX_UPLOAD_BYTES) {
    return {
      valid: false,
      message: `Archive exceeds 100 MB limit (${(file.size / (1024 * 1024)).toFixed(1)} MB)`,
    };
  }
  const lower = file.name.toLowerCase();
  const isArchive =
    lower.endsWith(".zip") ||
    lower.endsWith(".tar") ||
    lower.endsWith(".tar.gz") ||
    lower.endsWith(".tgz") ||
    lower.endsWith(".gz");
  return {
    valid: true,
    message: isArchive
      ? `Pre-flight OK · ${(file.size / 1024).toFixed(1)} KB archive ready for SHA-256 ingestion`
      : `Pre-flight OK · ${(file.size / 1024).toFixed(1)} KB single evidence file`,
  };
}

/**
 * Engineering Template Creation Studio (`/workspace/new`).
 *
 * Includes Engineering Blueprint Templates, client-side pre-flight validation,
 * and automatic `sessionStorage` draft persistence so operators never lose
 * typed triage metadata across accidental refreshes.
 */
export function CreateWorkspaceWizard({ initialMode }: { initialMode?: SourceKind | "upload" }) {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState(1);
  const [state, setState] = useState<WizardState>(INITIAL_STATE);
  const [draftRestored, setDraftRestored] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fileAccept, setFileAccept] = useState(".zip,.tar,.gz,.tgz");

  // Hydrate persisted wizard draft from sessionStorage once on mount
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(DRAFT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && parsed.state) {
          const restored: WizardState = {
            ...INITIAL_STATE,
            ...parsed.state,
            file: null, // Browser File handles cannot be serialized
          };
          const hasContent = Boolean(
            restored.title || restored.description || restored.source || restored.templateId
          );
          if (hasContent) {
            setState(restored);
            if (typeof parsed.step === "number" && parsed.step >= 1 && parsed.step <= 3) {
              setStep(restored.sourceKind === "archive" ? 1 : parsed.step);
            }
            setDraftRestored(true);
          }
        }
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  // Apply explicit deep-link source mode if supplied
  useEffect(() => {
    if (!initialMode) return;
    setState((prev) => ({
      ...prev,
      sourceKind: initialMode === "upload" ? "archive" : initialMode,
    }));
  }, [initialMode]);

  // Auto-persist non-file fields into sessionStorage
  useEffect(() => {
    try {
      const { file: _ignored, ...serializable } = state;
      const hasContent = Boolean(
        serializable.title ||
          serializable.description ||
          serializable.source ||
          serializable.templateId
      );
      if (hasContent) {
        sessionStorage.setItem(
          DRAFT_STORAGE_KEY,
          JSON.stringify({ step, state: serializable })
        );
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [state, step]);

  useEffect(() => {
    let cancelled = false;
    Promise.resolve(api.getIngestCapabilities?.())
      .then((caps) => {
        if (cancelled || !caps?.supported_archive_extensions?.length) return;
        setFileAccept(caps.supported_archive_extensions.join(","));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const update = useCallback(<K extends keyof WizardState>(key: K, value: WizardState[K]) => {
    setState((prev) => ({ ...prev, [key]: value }));
    setError(null);
  }, []);

  const clearDraft = () => {
    try {
      sessionStorage.removeItem(DRAFT_STORAGE_KEY);
    } catch {}
    setState(INITIAL_STATE);
    setStep(1);
    setDraftRestored(false);
    setError(null);
  };

  const applyBlueprint = (tpl: BlueprintTemplate) => {
    setState((prev) => ({
      ...prev,
      templateId: prev.templateId === tpl.id ? null : tpl.id,
      severity: tpl.severity,
      category: tpl.category,
      environment: tpl.environment,
      tags: tpl.tags,
      systemName: prev.systemName || tpl.systemPlaceholder,
    }));
    setError(null);
  };

  const activeTemplate = useMemo(
    () => BLUEPRINT_TEMPLATES.find((t) => t.id === state.templateId) || null,
    [state.templateId]
  );

  const tags = useMemo(
    () =>
      state.tags
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean),
    [state.tags]
  );

  const archiveCheck = useMemo(() => validateArchiveFile(state.file), [state.file]);
  const sourceCheck = useMemo(() => validateSourceSpecifier(state.source), [state.source]);

  const suggestTitle = useCallback(() => {
    if (state.title.trim()) return;
    if (state.sourceKind === "source" && state.source.trim()) {
      update("title", `Source Intake: ${state.source.trim()}`);
    } else if (state.sourceKind === "archive" && state.file) {
      update("title", `Uploaded Bundle: ${state.file.name}`);
    } else if (activeTemplate) {
      update("title", `${activeTemplate.label} Investigation`);
    }
  }, [state.title, state.sourceKind, state.source, state.file, activeTemplate, update]);

  const handlePreset = (preset: (typeof QUICK_PRESETS)[number]) => {
    setState((prev) => ({
      ...prev,
      sourceKind: "source",
      source: preset.value,
      title: prev.title || preset.title,
      systemName: prev.systemName || preset.system,
    }));
    setError(null);
  };

  const handleFile = (file: File | undefined | null) => {
    if (!file) return;
    setState((prev) => ({
      ...prev,
      sourceKind: "archive",
      file,
      title: prev.title || `Uploaded Bundle: ${file.name}`,
    }));
    setError(null);
  };

  const stepOneValid = useMemo(() => {
    if (state.sourceKind === "archive") return archiveCheck.valid;
    if (state.sourceKind === "source") return sourceCheck.valid;
    return true;
  }, [state.sourceKind, archiveCheck.valid, sourceCheck.valid]);

  const stepTwoValid = state.title.trim().length > 0 && state.description.trim().length > 0;

  const goNext = () => {
    if (step === 1) {
      if (!stepOneValid) {
        setError(
          state.sourceKind === "archive" ? archiveCheck.message : sourceCheck.label
        );
        return;
      }
      suggestTitle();
    }
    if (step === 2 && !stepTwoValid) {
      setError("A name and a description are both required.");
      return;
    }
    setError(null);
    setStep((s) => Math.min(3, s + 1));
  };

  const submit = async () => {
    if (!stepTwoValid) {
      setError("A name and a description are both required.");
      setStep(2);
      return;
    }
    setIsSubmitting(true);
    setError(null);

    const metadata = {
      title: state.title.trim(),
      description: state.description.trim(),
      system_name: state.systemName.trim() || undefined,
      severity: state.severity,
      category: state.category,
      environment: state.environment,
      tags,
      intake_method: (state.sourceKind === "archive"
        ? "archive"
        : state.sourceKind === "source"
          ? "source"
          : "manual") as IncidentIntakeMethod,
      approximate_time: state.approximateTime || undefined,
    };

    try {
      let incidentId = "";
      let jobId = "";

      if (state.sourceKind === "archive" && state.file) {
        const uploaded = await api.uploadPackage(state.file, metadata);
        incidentId = uploaded.incident_id;
        jobId = uploaded.job_id ?? "";
      } else if (state.sourceKind === "source" && state.source.trim()) {
        const job = await api.ingestFromSource(state.source.trim(), {
          title: metadata.title,
          description: metadata.description,
          systemName: metadata.system_name,
          severity: metadata.severity,
          category: metadata.category,
          environment: metadata.environment,
          tags: metadata.tags,
          intakeMethod: metadata.intake_method,
          approximateTime: metadata.approximate_time,
        });
        incidentId = job.incident_id;
        jobId = job.job_id;
      } else {
        const created = await api.create(false, metadata);
        incidentId = created.incident_id;
      }

      if (!incidentId) {
        throw new Error("The server did not return an incident id. Nothing was opened.");
      }

      try {
        sessionStorage.removeItem(DRAFT_STORAGE_KEY);
      } catch {}

      const params = new URLSearchParams({ incident: incidentId });
      if (jobId) params.set("job", jobId);
      router.push(`/workspace/loading?${params.toString()}`);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : "The incident could not be created. Nothing was saved."
      );
      setIsSubmitting(false);
    }
  };

  return (
    <WorkspaceShell
      title="New incident"
      subtitle="Three steps. Pick an engineering blueprint, attach evidence, and review before creation."
      backHref="/workspace"
      backLabel="Back to Project Studio"
      contentClassName="flex-1 flex flex-col justify-center mx-auto w-full max-w-4xl px-4 sm:px-6 py-8 sm:py-10"
    >
      <div className="w-full my-auto space-y-3">
        {draftRestored && (
          <div
            role="status"
            className="flex items-center justify-between gap-3 rounded-[var(--radius-md,6px)] border border-[var(--color-accent-muted)] bg-[var(--color-accent-subtle)] px-3.5 py-2 text-xs text-[var(--color-fg-default)]"
          >
            <span className="flex items-center gap-2">
              <RotateCcw className="h-3.5 w-3.5 text-[var(--color-accent-fg)]" />
              Restored in-progress form draft from this browser session.
            </span>
            <button
              type="button"
              onClick={clearDraft}
              className="font-medium text-[var(--color-accent-fg)] hover:underline"
            >
              Reset form
            </button>
          </div>
        )}

        <div className="rounded-[var(--radius-xl,12px)] bg-[var(--surface-card,var(--color-canvas-default))] shadow-[var(--elevation-card)] overflow-hidden">
          {/* Wizard Stepper Rail */}
          <div className="bg-[var(--surface-rail,var(--color-canvas-subtle))] px-4 py-3.5 sm:px-8">
            <ol className="grid grid-cols-3 gap-2 sm:gap-4" aria-label="Wizard progress">
              {STEPS.map((entry) => {
                const isCurrent = entry.id === step;
                const isDone = entry.id < step;
                return (
                  <li key={entry.id} className="flex items-center">
                    <button
                      type="button"
                      onClick={() => (isDone || isCurrent ? setStep(entry.id) : undefined)}
                      disabled={!isDone && !isCurrent}
                      aria-current={isCurrent ? "step" : undefined}
                      className={`w-full flex items-center gap-2.5 sm:gap-3 rounded-[var(--radius-md,6px)] px-2.5 py-1.5 sm:px-3 sm:py-2 text-left transition-colors ${
                        isCurrent
                          ? "bg-[var(--color-accent-subtle)] text-[var(--color-fg-default)]"
                          : isDone
                            ? "text-[var(--color-fg-muted)] hover:bg-[var(--surface-tile)]"
                            : "text-[var(--color-fg-subtle)] opacity-70"
                      }`}
                    >
                      <span
                        className={`flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
                          isCurrent
                            ? "bg-[var(--color-accent)] text-[var(--color-fg-on-emphasis)] shadow-xs"
                            : isDone
                              ? "bg-[var(--color-success-emphasis,#1a7f37)] text-[var(--color-fg-on-emphasis)]"
                              : "bg-[var(--surface-tile)] text-[var(--color-fg-subtle)]"
                        }`}
                      >
                        {isDone ? <Check className="h-3.5 w-3.5" /> : entry.id}
                      </span>
                      <span className="min-w-0">
                        <span className="block text-xs font-medium truncate">{entry.title}</span>
                        <span className="hidden md:block text-[11px] text-[var(--color-fg-subtle)] truncate">
                          {entry.hint}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </div>

          {/* Wizard Content Body */}
          <div className="p-6 sm:p-8 space-y-6">
            {step === 1 && (
              <section aria-labelledby="wizard-step-1" className="space-y-6">
                {/* Engineering Blueprint Templates */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h2
                      id="wizard-step-1"
                      className="text-sm font-semibold tracking-tight text-[var(--color-fg-default)]"
                    >
                      1. Engineering Blueprint (Optional)
                    </h2>
                    {activeTemplate && (
                      <button
                        type="button"
                        onClick={() => update("templateId", null)}
                        className="text-xs text-[var(--color-fg-muted)] hover:text-[var(--color-fg-default)]"
                      >
                        Clear template
                      </button>
                    )}
                  </div>
                  <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                    {BLUEPRINT_TEMPLATES.map((tpl) => {
                      const Icon = tpl.icon;
                      const selected = state.templateId === tpl.id;
                      return (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() => applyBlueprint(tpl)}
                          aria-pressed={selected}
                          className={`flex flex-col gap-1.5 rounded-[var(--radius-md,6px)] p-3 text-left transition-all shadow-[var(--elevation-tile)] ${
                            selected
                              ? "bg-[var(--color-accent-subtle)] ring-2 ring-[var(--color-accent)]/70"
                              : "bg-[var(--surface-tile)] hover:bg-[var(--surface-tile-hover)]"
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <Icon
                              className={`h-4 w-4 ${
                                selected ? "text-[var(--color-accent-fg)]" : "text-[var(--color-fg-subtle)]"
                              }`}
                            />
                            <Badge variant="muted" size="sm">
                              {tpl.severity}
                            </Badge>
                          </div>
                          <span className="text-xs font-semibold text-[var(--color-fg-default)]">
                            {tpl.label}
                          </span>
                          <span className="text-[11px] text-[var(--color-fg-muted)] leading-snug">
                            {tpl.subtitle}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Evidence Source Origin */}
                <div className="space-y-3">
                  <div>
                    <h3 className="text-sm font-semibold tracking-tight text-[var(--color-fg-default)]">
                      2. Where is the evidence?
                    </h3>
                    <p className="text-xs text-[var(--color-fg-muted)]">
                      Pick one. You can add more evidence after the project exists.
                    </p>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-3">
                    {(
                      [
                        {
                          kind: "archive" as const,
                          icon: Upload,
                          title: "Archive",
                          line: "A .zip or .tar.gz of logs, config, and telemetry.",
                          note: "Unpacked, checksummed, and inventoried on arrival.",
                        },
                        {
                          kind: "source" as const,
                          icon: Globe,
                          title: "Registry or Git",
                          line: "A GitHub repo, npm/PyPI/crates/Go package, or HTTPS URL.",
                          note: "Cauveris fetches and unpacks it for you.",
                        },
                        {
                          kind: "manual" as const,
                          icon: NotebookPen,
                          title: "Manual",
                          line: "No evidence yet.",
                          note: "An empty workspace you add files to later.",
                        },
                      ]
                    ).map((option) => {
                      const isSelected = state.sourceKind === option.kind;
                      const Icon = option.icon;
                      return (
                        <button
                          key={option.kind}
                          type="button"
                          onClick={() => update("sourceKind", option.kind)}
                          aria-pressed={isSelected}
                          className={`flex flex-col gap-1.5 rounded-[var(--radius-lg,8px)] p-4 text-left transition-all shadow-[var(--elevation-tile)] ${
                            isSelected
                              ? "bg-[var(--color-accent-subtle)] ring-2 ring-[var(--color-accent)]/70"
                              : "bg-[var(--surface-tile)] hover:bg-[var(--surface-tile-hover)]"
                          }`}
                        >
                          <Icon
                            className={`h-4.5 w-4.5 ${
                              isSelected
                                ? "text-[var(--color-accent-fg)]"
                                : "text-[var(--color-fg-subtle)]"
                            }`}
                          />
                          <span className="text-sm font-semibold text-[var(--color-fg-default)]">
                            {option.title}
                          </span>
                          <span className="text-xs text-[var(--color-fg-default)] leading-snug">
                            {option.line}
                          </span>
                          <span className="text-[11px] text-[var(--color-fg-subtle)]">
                            {option.note}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {state.sourceKind === "archive" && (
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDragging(true);
                    }}
                    onDragLeave={() => setIsDragging(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setIsDragging(false);
                      handleFile(e.dataTransfer.files?.[0]);
                    }}
                    className={`rounded-[var(--radius-lg,8px)] p-7 text-center transition-colors ${
                      isDragging
                        ? "ring-2 ring-[var(--color-accent)] bg-[var(--color-accent-subtle)]"
                        : "bg-[var(--surface-well)] hover:bg-[var(--surface-tile)]"
                    }`}
                  >
                    <FileArchive className="mx-auto h-7 w-7 text-[var(--color-fg-subtle)]" />
                    <p className="mt-2.5 text-sm font-medium text-[var(--color-fg-default)]">
                      {state.file ? state.file.name : "Drop an evidence archive here"}
                    </p>
                    {state.file ? (
                      <p
                        className={`mt-1 inline-flex items-center gap-1.5 text-xs ${
                          archiveCheck.valid
                            ? "text-[var(--color-success-fg)]"
                            : "text-[var(--color-danger-fg)]"
                        }`}
                      >
                        {archiveCheck.valid ? (
                          <CheckCircle className="h-3.5 w-3.5" />
                        ) : (
                          <AlertCircle className="h-3.5 w-3.5" />
                        )}
                        <span>{archiveCheck.message}</span>
                      </p>
                    ) : (
                      <p className="mx-auto mt-1 max-w-sm text-xs text-[var(--color-fg-muted)]">
                        Supports <code className="font-mono text-[var(--color-accent-fg)]">.zip</code>,{" "}
                        <code className="font-mono text-[var(--color-accent-fg)]">.tar.gz</code>, and
                        individual telemetry/log files up to 100 MB.
                      </p>
                    )}
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept={fileAccept}
                      className="sr-only"
                      aria-label="Choose an evidence archive"
                      onChange={(e) => {
                        handleFile(e.target.files?.[0]);
                        e.target.value = "";
                      }}
                    />
                    <div className="mt-4">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        {state.file ? "Replace file" : "Choose a file"}
                      </Button>
                    </div>
                  </div>
                )}

                {state.sourceKind === "source" && (
                  <div className="space-y-4 rounded-[var(--radius-lg,8px)] bg-[var(--surface-tile)] p-5 shadow-[var(--elevation-tile)]">
                    <div>
                      <label
                        htmlFor="wizard-source"
                        className="block text-xs font-medium text-[var(--color-fg-default)]"
                      >
                        Source Package or Repository
                      </label>
                      <input
                        id="wizard-source"
                        type="text"
                        value={state.source}
                        onChange={(e) => update("source", e.target.value)}
                        placeholder="github:owner/repo, npm:lodash@4.17.21, or https://..."
                        className={INPUT_CLASS}
                      />
                      {state.source.trim() && (
                        <p
                          className={`mt-1.5 inline-flex items-center gap-1.5 text-xs ${
                            sourceCheck.valid
                              ? "text-[var(--color-success-fg)]"
                              : "text-[var(--color-attention-fg)]"
                          }`}
                        >
                          {sourceCheck.valid ? (
                            <CheckCircle className="h-3.5 w-3.5" />
                          ) : (
                            <AlertCircle className="h-3.5 w-3.5" />
                          )}
                          <span>{sourceCheck.label}</span>
                        </p>
                      )}
                    </div>

                    <div className="pt-1">
                      <p className="text-xs font-medium text-[var(--color-fg-default)] mb-2">
                        Quick Presets
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {QUICK_PRESETS.map((preset) => (
                          <button
                            key={preset.value}
                            type="button"
                            onClick={() => handlePreset(preset)}
                            className="rounded-[var(--radius-sm,4px)] bg-[var(--surface-card)] px-2.5 py-1 text-xs text-[var(--color-fg-muted)] transition-colors hover:bg-[var(--color-accent-subtle)] hover:text-[var(--color-fg-default)]"
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {state.sourceKind === "manual" && (
                  <div className="rounded-[var(--radius-lg,8px)] bg-[var(--surface-tile)] p-5 text-center shadow-[var(--elevation-tile)]">
                    <NotebookPen className="mx-auto h-6 w-6 text-[var(--color-fg-subtle)] mb-2" />
                    <p className="text-sm font-medium text-[var(--color-fg-default)]">
                      Starting Without Initial Archive
                    </p>
                    <p className="mx-auto mt-1 max-w-md text-xs text-[var(--color-fg-muted)] leading-relaxed">
                      Initializes a persisted project workspace immediately. Drag and drop logs,
                      MCAP telemetry, or source bundles into the Evidence Vault at any time.
                    </p>
                  </div>
                )}
              </section>
            )}

            {step === 2 && (
              <section aria-labelledby="wizard-step-2" className="space-y-5">
                <div className="space-y-1">
                  <h2
                    id="wizard-step-2"
                    className="text-lg font-semibold tracking-tight text-[var(--color-fg-default)]"
                  >
                    What happened?
                  </h2>
                  <p className="text-xs sm:text-sm text-[var(--color-fg-muted)]">
                    Persisted in the Project Store, manifest.yaml, and exported session archives.
                  </p>
                </div>

                <div className="space-y-4">
                  <Field
                    id="wizard-title"
                    label="Incident name"
                    required
                    hint="Editable inline at any time from the top bar."
                  >
                    <input
                      id="wizard-title"
                      type="text"
                      value={state.title}
                      onChange={(e) => update("title", e.target.value)}
                      placeholder="Warehouse AMR thermal anomaly"
                      className={INPUT_CLASS}
                    />
                  </Field>

                  <Field
                    id="wizard-description"
                    label="What happened"
                    required
                    hint="The observed failure mode this investigation needs to explain."
                  >
                    <textarea
                      id="wizard-description"
                      value={state.description}
                      onChange={(e) => update("description", e.target.value)}
                      rows={4}
                      placeholder={
                        activeTemplate?.descriptionPlaceholder ||
                        "The robot stopped mid-pick at bay 7 and vented coolant while idle."
                      }
                      className={`${INPUT_CLASS} h-auto resize-y py-2.5 leading-relaxed`}
                    />
                  </Field>

                  <Field
                    id="wizard-system"
                    label="System"
                    hint="The robot, vehicle, or service implicated."
                  >
                    <input
                      id="wizard-system"
                      type="text"
                      value={state.systemName}
                      onChange={(e) => update("systemName", e.target.value)}
                      placeholder={activeTemplate?.systemPlaceholder || "warehouse-amr-07"}
                      className={`${INPUT_CLASS} font-mono`}
                    />
                  </Field>

                  <div className="grid gap-4 sm:grid-cols-3">
                    <SelectField
                      id="wizard-severity"
                      label="Severity"
                      value={state.severity}
                      options={INCIDENT_SEVERITIES.map((value) => ({ value, label: value }))}
                      onChange={(value) => update("severity", value as IncidentSeverity)}
                    />
                    <SelectField
                      id="wizard-category"
                      label="Category"
                      value={state.category}
                      options={INCIDENT_CATEGORIES.map((value) => ({ value, label: value }))}
                      onChange={(value) => update("category", value as IncidentCategory)}
                    />
                    <SelectField
                      id="wizard-environment"
                      label="Environment"
                      value={state.environment}
                      options={INCIDENT_ENVIRONMENTS.map((value) => ({ value, label: value }))}
                      onChange={(value) => update("environment", value as IncidentEnvironment)}
                    />
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field
                      id="wizard-tags"
                      label="Tags"
                      hint="Comma-separated labels for Studio filtering."
                    >
                      <input
                        id="wizard-tags"
                        type="text"
                        value={state.tags}
                        onChange={(e) => update("tags", e.target.value)}
                        placeholder="thermal, coolant, bay-7"
                        className={INPUT_CLASS}
                      />
                    </Field>

                    <Field id="wizard-time" label="When did it happen?" hint="Optional timestamp.">
                      <input
                        id="wizard-time"
                        type="datetime-local"
                        value={state.approximateTime}
                        onChange={(e) => update("approximateTime", e.target.value)}
                        className={INPUT_CLASS}
                      />
                    </Field>
                  </div>
                </div>
              </section>
            )}

            {step === 3 && (
              <section aria-labelledby="wizard-step-3" className="space-y-5">
                <div className="space-y-1">
                  <h2
                    id="wizard-step-3"
                    className="text-lg font-semibold tracking-tight text-[var(--color-fg-default)]"
                  >
                    Ready to create
                  </h2>
                  <p className="text-xs sm:text-sm text-[var(--color-fg-muted)]">
                    Creating a project initializes its workspace without auto-running the pipeline —
                    press Run when you are ready.
                  </p>
                </div>

                <dl className="space-y-1 overflow-hidden rounded-[var(--radius-lg,8px)] bg-[var(--surface-well)] p-2">
                  <SummaryRow label="Name" value={state.title} />
                  <SummaryRow label="Description" value={state.description} />
                  {activeTemplate && <SummaryRow label="Blueprint" value={activeTemplate.label} />}
                  {state.systemName && <SummaryRow label="System" value={state.systemName} mono />}
                  <SummaryRow
                    label="Source"
                    value={
                      state.sourceKind === "archive"
                        ? state.file
                          ? state.file.name
                          : "—"
                        : state.sourceKind === "source"
                          ? state.source
                          : "Manual — no evidence yet"
                    }
                    mono={state.sourceKind !== "manual"}
                  />
                  <SummaryRow
                    label="Severity"
                    value={
                      <Badge variant="default" size="sm">
                        {state.severity}
                      </Badge>
                    }
                  />
                  <SummaryRow label="Category" value={state.category} mono />
                  <SummaryRow label="Environment" value={state.environment} mono />
                  {tags.length > 0 && (
                    <SummaryRow
                      label="Tags"
                      value={
                        <span className="flex flex-wrap gap-1">
                          {tags.map((tag) => (
                            <Badge key={tag} variant="default" size="sm">
                              {tag}
                            </Badge>
                          ))}
                        </span>
                      }
                    />
                  )}
                  {state.approximateTime && (
                    <SummaryRow label="Approximate time" value={state.approximateTime} mono />
                  )}
                </dl>
              </section>
            )}

            {error && (
              <div
                className="flex items-start gap-2.5 rounded-[var(--radius-md,6px)] border border-[var(--color-danger-muted)] bg-[var(--color-danger-subtle)] px-4 py-3 text-xs text-[var(--color-danger-fg)]"
                role="alert"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                <span>{error}</span>
              </div>
            )}
          </div>

          {/* Wizard Action Footer */}
          <div className="bg-[var(--surface-rail)] px-6 py-4 sm:px-8 flex items-center justify-between gap-4">
            {step > 1 ? (
              <Button
                variant="ghost"
                size="md"
                onClick={() => setStep((s) => Math.max(1, s - 1))}
                leadingIcon={<ChevronLeft className="h-4 w-4" />}
              >
                Back
              </Button>
            ) : (
              <div />
            )}

            {step < 3 ? (
              <Button
                variant="primary"
                size="md"
                onClick={goNext}
                trailingIcon={<ChevronRight className="h-4 w-4" />}
              >
                Continue
              </Button>
            ) : (
              <Button
                variant="primary"
                size="md"
                onClick={() => void submit()}
                loading={isSubmitting}
                loadingText="Creating..."
              >
                Create &amp; open workspace
              </Button>
            )}
          </div>
        </div>
      </div>
    </WorkspaceShell>
  );
}

const INPUT_CLASS =
  "mt-1.5 h-10 w-full rounded-[var(--radius-sm,4px)] bg-[var(--surface-well,var(--color-canvas))] px-3 text-sm text-[var(--color-fg-default)] placeholder:text-[var(--color-fg-subtle)] shadow-[inset_0_1px_2px_rgba(0,0,0,0.2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] transition-colors";

function Field({
  id,
  label,
  hint,
  required,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-medium text-[var(--color-fg-default)]">
        {label}
        {required && (
          <span className="ml-1 text-[var(--color-danger-fg)]" aria-hidden="true">
            *
          </span>
        )}
        {required && <span className="sr-only"> (required)</span>}
      </label>
      {children}
      {hint && <p className="mt-1.5 text-xs text-[var(--color-fg-muted)]">{hint}</p>}
    </div>
  );
}

function SelectField({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-medium text-[var(--color-fg-default)]">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`${INPUT_CLASS} cursor-pointer`}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function SummaryRow({
  label,
  value,
  mono,
}: {
  label: string;
  value: React.ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="flex flex-col gap-1 px-4 py-2.5 sm:flex-row sm:items-baseline sm:gap-4">
      <dt className="w-36 flex-shrink-0 text-xs font-medium text-[var(--color-fg-muted)]">
        {label}
      </dt>
      <dd
        className={`min-w-0 flex-1 break-words text-sm text-[var(--color-fg-default)] ${
          mono ? "font-mono text-xs" : ""
        }`}
      >
        {value}
      </dd>
    </div>
  );
}

export default CreateWorkspaceWizard;
