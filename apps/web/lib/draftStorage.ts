/**
 * Crash-recovery draft storage for active engineering projects.
 *
 * Uses IndexedDB (`cauveris-drafts` database) when available and falls back
 * transparently to `localStorage` in restricted browsers or jsdom unit tests.
 */

export interface ProjectDraft {
  incidentId: string;
  baseRevision: number;
  updatedAt: string;
  dirtyFields: string[];
  patch: Record<string, unknown>;
}

const DB_NAME = "cauveris-drafts";
const STORE_NAME = "project_drafts";
const DB_VERSION = 1;
const LS_PREFIX = "cauveris:project-draft:";

function hasIndexedDb(): boolean {
  return typeof window !== "undefined" && typeof window.indexedDB !== "undefined";
}

function openDraftDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const request = window.indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "incidentId" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function writeLocalFallback(draft: ProjectDraft): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`${LS_PREFIX}${draft.incidentId}`, JSON.stringify(draft));
  } catch {
    // Ignore quota or privacy errors
  }
}

function readLocalFallback(incidentId: string): ProjectDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(`${LS_PREFIX}${incidentId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as ProjectDraft) : null;
  } catch {
    return null;
  }
}

function deleteLocalFallback(incidentId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(`${LS_PREFIX}${incidentId}`);
  } catch {
    // Ignore storage errors
  }
}

export async function saveProjectDraft(draft: ProjectDraft): Promise<void> {
  writeLocalFallback(draft);
  const db = await openDraftDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(draft);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function loadProjectDraft(incidentId: string): Promise<ProjectDraft | null> {
  const db = await openDraftDb();
  if (!db) return readLocalFallback(incidentId);
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(incidentId);
      req.onsuccess = () => {
        const res = req.result as ProjectDraft | undefined;
        db.close();
        resolve(res ?? readLocalFallback(incidentId));
      };
      req.onerror = () => {
        db.close();
        resolve(readLocalFallback(incidentId));
      };
    } catch {
      db.close();
      resolve(readLocalFallback(incidentId));
    }
  });
}

export async function clearProjectDraft(incidentId: string): Promise<void> {
  deleteLocalFallback(incidentId);
  const db = await openDraftDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(incidentId);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}
