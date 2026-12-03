/**
 * Forensic Artifact Inspection API helpers.
 *
 * Keeps artifact preview and bounded server-side grep calls isolated so the
 * Forensic Console (`RightInspector`) always renders real backend bytes and
 * never falls back to fabricated file contents or checksums.
 */

import { authenticatedFetch } from "./auth";

export interface ArtifactPreviewResponse {
  artifact_id: string;
  relative_path: string;
  preview_available: boolean;
  classification: "text" | "binary" | string;
  preview?: string;
  truncated?: boolean;
  size_bytes?: number;
  redaction_count?: number;
  reason?: string;
}

export interface ArtifactGrepMatch {
  line_number: number;
  line: string;
}

export interface ArtifactGrepResponse {
  artifact_id: string;
  relative_path: string;
  pattern: string;
  total_lines_scanned: number;
  match_count: number;
  truncated: boolean;
  matches: ArtifactGrepMatch[];
}

/**
 * Unescape HTML entities produced by Python's `html.escape()` on the preview
 * endpoint. React escapes all text nodes on render, so decoding entities here
 * restores clean code/log symbols (`->`, `<`, `>`, `&`, `"`, `'`) safely.
 */
export function decodePreviewEntities(input: string): string {
  if (!input) return "";
  return input
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

export async function fetchArtifactPreview(
  incidentId: string,
  artifactKey: string,
  signal?: AbortSignal
): Promise<ArtifactPreviewResponse> {
  const safeIncident = encodeURIComponent(incidentId);
  const safeArtifact = encodeURIComponent(artifactKey);
  return authenticatedFetch<ArtifactPreviewResponse>(
    `/incidents/${safeIncident}/artifacts/${safeArtifact}/preview`,
    { method: "GET", signal }
  );
}

export async function grepArtifactContent(
  incidentId: string,
  artifactKey: string,
  params: {
    pattern: string;
    case_sensitive?: boolean;
    regex?: boolean;
    max_matches?: number;
  },
  signal?: AbortSignal
): Promise<ArtifactGrepResponse> {
  const safeIncident = encodeURIComponent(incidentId);
  const safeArtifact = encodeURIComponent(artifactKey);
  return authenticatedFetch<ArtifactGrepResponse>(
    `/incidents/${safeIncident}/artifacts/${safeArtifact}/grep`,
    {
      method: "POST",
      body: JSON.stringify(params),
      signal,
    }
  );
}
