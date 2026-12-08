import { SEED_DATA } from "./seedData.js";
import { ensureValidToken, getAuthState, onAuthChange } from "./googleAuth.js";
import {
  downloadDriveFileBlob,
  listUniMasterFiles,
  loadStateFromDrive,
  saveStateToDrive,
  syncStudyFoldersFromDrive,
} from "./driveApi.js";
import { classifyDocument, isLocalDocumentId, normalizeTags, suggestDocumentTag } from "./utils.js";

const STATE_KEY = "study_anki_pwa_state_v1";
const SETTINGS_KEY = "study_anki_pwa_local_settings_v1";
const PDF_DB_NAME = "study_anki_pdf_cache";
const PDF_STORE = "pdfs";

let memStateFallback = null;
let driveAppFileId = null;
let syncTimer = null;
let syncState = { status: "idle", message: "Lokal gespeichert", lastDriveSync: "" };
const syncListeners = new Set();

function emitSyncStatus(patch) {
  syncState = { ...syncState, ...patch };
  syncListeners.forEach((fn) => {
    try {
      fn(syncState);
    } catch {
      // ignore
    }
  });
}

export function onSyncStatusChange(fn) {
  syncListeners.add(fn);
  fn(syncState);
  return () => syncListeners.delete(fn);
}

export function getSyncStatus() {
  return syncState;
}

export function getLocalConfig() {
  const globalCfg = window.STUDY_ANKI_CONFIG || {};
  let stored = {};
  try {
    stored = JSON.parse(window.localStorage.getItem(SETTINGS_KEY) || "{}");
  } catch {
    stored = {};
  }
  return {
    googleClientId: (stored.googleClientId || globalCfg.googleClientId || "").trim(),
    goodnotesMasterFolderId: (
      stored.goodnotesMasterFolderId ||
      globalCfg.goodnotesMasterFolderId ||
      "1K37Cl__anIanrTcvI_jPP5rVXligiA9b"
    ).trim(),
    uniMasterFolderId: (
      stored.uniMasterFolderId ||
      globalCfg.uniMasterFolderId ||
      "1nRKNAHDvUb3xb2Q5YH5MIrPNL4rzmSpR"
    ).trim(),
    geminiApiKey: (stored.geminiApiKey || "").trim(),
    geminiModel: (stored.geminiModel || "gemini-2.5-flash").trim(),
    customSkillMarkdown: String(stored.customSkillMarkdown || ""),
  };
}

export function saveLocalConfig(patch) {
  const cur = getLocalConfig();
  const next = { ...cur, ...patch };
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

export function getActiveSkillMarkdown() {
  const custom = getLocalConfig().customSkillMarkdown.trim();
  return custom || SEED_DATA.skillMarkdown;
}

export function createInitialState() {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    modules: JSON.parse(JSON.stringify(SEED_DATA.modules)),
    documents: JSON.parse(JSON.stringify(SEED_DATA.documents)),
    uniFiles: JSON.parse(JSON.stringify(SEED_DATA.uniFiles)),
    cards: JSON.parse(JSON.stringify(SEED_DATA.cards)).map((c) => ({
      ...c,
      tags: normalizeTags(c.tags || []),
    })),
    baselineCards: [],
    dismissedPairs: [],
    exportHistory: [],
    plannerConfig: {
      daily_hours: 3.0,
      study_days_per_week: 5,
      review_buffer_days: 5,
    },
    lastDriveFolderSync: "",
    nextIds: { card: 100, baseline: 1000 },
  };
}

export function loadAppState() {
  try {
    const raw = window.localStorage.getItem(STATE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.modules) && Array.isArray(parsed.cards)) {
        return parsed;
      }
    }
  } catch {
    // ignore
  }
  return memStateFallback || createInitialState();
}

let appState = loadAppState();

export function getState() {
  return appState;
}

function persistLocalOnly() {
  memStateFallback = appState;
  try {
    window.localStorage.setItem(STATE_KEY, JSON.stringify(appState));
  } catch {
    // ignore quota errors
  }
}

export function commitMutation(mutatorFn, { syncDrive = true } = {}) {
  mutatorFn(appState);
  appState.updatedAt = new Date().toISOString();
  persistLocalOnly();

  if (syncDrive && getAuthState().isSignedIn) {
    scheduleDriveSave();
  }
  return appState;
}

export function replaceEntireState(newState, { syncDrive = true } = {}) {
  appState = newState;
  appState.updatedAt = new Date().toISOString();
  persistLocalOnly();
  if (syncDrive && getAuthState().isSignedIn) {
    scheduleDriveSave();
  }
  return appState;
}

function scheduleDriveSave() {
  clearTimeout(syncTimer);
  emitSyncStatus({ status: "syncing", message: "Speichere in Google Drive…" });
  syncTimer = setTimeout(() => {
    pushStateToDriveNow().catch(() => {});
  }, 1600);
}

export async function pushStateToDriveNow() {
  const auth = getAuthState();
  if (!auth.isSignedIn) return null;
  emitSyncStatus({ status: "syncing", message: "Speichere in Google Drive…" });
  try {
    const res = await saveStateToDrive(auth.accessToken, appState, driveAppFileId);
    driveAppFileId = res.id || driveAppFileId;
    const nowLabel = new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
    emitSyncStatus({
      status: "synced",
      message: `Google Drive Sync (${nowLabel})`,
      lastDriveSync: res.modifiedTime || new Date().toISOString(),
    });
    return res;
  } catch (err) {
    emitSyncStatus({ status: "error", message: `Drive-Sync Fehler: ${err.message}` });
    throw err;
  }
}

export async function hydrateFromDriveOnLogin() {
  const auth = getAuthState();
  if (!auth.isSignedIn) return { source: "local" };

  emitSyncStatus({ status: "syncing", message: "Lade Daten aus Google Drive…" });
  try {
    const remote = await loadStateFromDrive(auth.accessToken);
    if (!remote || !remote.state || !Array.isArray(remote.state.cards)) {
      await pushStateToDriveNow();
      return { source: "uploaded_local" };
    }

    driveAppFileId = remote.fileId;
    const remoteTime = new Date(remote.state.updatedAt || remote.modifiedTime || 0).getTime();
    const localTime = new Date(appState.updatedAt || 0).getTime();

    // Only overwrite local if remote has real user edits or is newer
    if (remoteTime > localTime || (appState.cards.length <= 3 && remote.state.cards.length > 3)) {
      appState = remote.state;
      persistLocalOnly();
      emitSyncStatus({
        status: "synced",
        message: "Aus Google Drive geladen ✓",
        lastDriveSync: remote.modifiedTime || new Date().toISOString(),
      });
      return { source: "loaded_remote" };
    }

    await pushStateToDriveNow();
    return { source: "kept_local_and_pushed" };
  } catch (err) {
    emitSyncStatus({ status: "error", message: `Drive-Sync Fehler: ${err.message}` });
    throw err;
  }
}

export async function syncDriveFolderTree() {
  const cfg = getLocalConfig();
  const token = await ensureValidToken(cfg.googleClientId);
  emitSyncStatus({ status: "syncing", message: "Synchronisiere Drive-Ordner…" });

  const [folderRes, uniRes] = await Promise.all([
    syncStudyFoldersFromDrive(token, cfg.goodnotesMasterFolderId, appState),
    listUniMasterFiles(token, cfg.uniMasterFolderId).catch(() => appState.uniFiles),
  ]);

  commitMutation(
    (s) => {
      s.modules = folderRes.modules;
      s.documents = folderRes.documents;
      s.uniFiles = uniRes;
      s.lastDriveFolderSync = new Date().toISOString();
    },
    { syncDrive: true }
  );

  return folderRes;
}

onAuthChange((auth) => {
  if (!auth.isSignedIn) {
    driveAppFileId = null;
    emitSyncStatus({ status: "idle", message: "Lokal gespeichert" });
  }
});

// ---- IndexedDB Offline Cache for Drive PDFs ----

function openPdfDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB nicht verfügbar"));
      return;
    }
    const req = indexedDB.open(PDF_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PDF_STORE)) {
        db.createObjectStore(PDF_STORE, { keyPath: "drive_file_id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getCachedPdfRecord(driveFileId) {
  try {
    const db = await openPdfDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(PDF_STORE, "readonly");
      const req = tx.objectStore(PDF_STORE).get(driveFileId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function putCachedPdfRecord(driveFileId, modifiedTime, blob) {
  try {
    const db = await openPdfDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(PDF_STORE, "readwrite");
      tx.objectStore(PDF_STORE).put({
        drive_file_id: driveFileId,
        modified_time: modifiedTime || "",
        size: blob.size,
        blob,
        cached_at: new Date().toISOString(),
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore IDB failures
  }
}

export async function clearPdfCache() {
  try {
    const db = await openPdfDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(PDF_STORE, "readwrite");
      tx.objectStore(PDF_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

export async function getPdfCacheStats() {
  try {
    const db = await openPdfDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(PDF_STORE, "readonly");
      const req = tx.objectStore(PDF_STORE).getAll();
      req.onsuccess = () => {
        const rows = req.result || [];
        const totalBytes = rows.reduce((acc, r) => acc + (r.size || r.blob?.size || 0), 0);
        resolve({ count: rows.length, totalBytes });
      };
      req.onerror = () => resolve({ count: 0, totalBytes: 0 });
    });
  } catch {
    return { count: 0, totalBytes: 0 };
  }
}

export async function fetchDrivePdfBlobCached(driveFileId, modifiedTime = "") {
  const cached = await getCachedPdfRecord(driveFileId);
  if (cached && cached.blob && (!modifiedTime || !cached.modified_time || cached.modified_time === modifiedTime)) {
    return { blob: cached.blob, fromCache: true };
  }
  const cfg = getLocalConfig();
  const token = await ensureValidToken(cfg.googleClientId);
  const blob = await downloadDriveFileBlob(token, driveFileId);
  await putCachedPdfRecord(driveFileId, modifiedTime, blob);
  return { blob, fromCache: false };
}

export async function deleteCachedPdfRecord(driveFileId) {
  try {
    const db = await openPdfDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(PDF_STORE, "readwrite");
      tx.objectStore(PDF_STORE).delete(driveFileId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore IDB failures
  }
}

export function addManualDocument({
  moduleId,
  name,
  driveFileId,
  source = "local",
  category = "auto",
  klausurrelevant = false,
  size = 0,
  estimatedMinutes = 45,
}) {
  let createdDoc = null;
  commitMutation((s) => {
    const mod = s.modules.find((m) => m.id === Number(moduleId)) || s.modules[0];
    const nextId = Math.max(0, ...s.documents.map((d) => Number(d.id) || 0)) + 1;
    const cleanName = String(name || "Dokument.pdf").trim() || "Dokument.pdf";
    const resolvedCategory = category && category !== "auto" ? category : classifyDocument(cleanName);
    const suggestedTag = suggestDocumentTag(mod?.tag_prefix || "studium", cleanName);
    createdDoc = {
      id: nextId,
      module_id: mod ? mod.id : Number(moduleId),
      drive_file_id: driveFileId,
      name: cleanName,
      mime_type: "application/pdf",
      size: Number(size) || 0,
      modified_time: new Date().toISOString(),
      subfolder: source === "local" ? "Lokal" : "Google Drive",
      category: resolvedCategory,
      suggested_tag: suggestedTag,
      status: "offen",
      klausurrelevant: Boolean(klausurrelevant),
      estimated_minutes: Number(estimatedMinutes) || 45,
      source,
    };
    s.documents.push(createdDoc);
  });
  return createdDoc;
}

export async function removeManualDocument(documentId) {
  const doc = appState.documents.find((d) => d.id === Number(documentId));
  if (!doc) return false;
  commitMutation((s) => {
    s.documents = s.documents.filter((d) => d.id !== doc.id);
    s.cards.forEach((c) => {
      if (c.document_id === doc.id) c.document_id = null;
    });
  });
  if (isLocalDocumentId(doc.drive_file_id)) {
    await deleteCachedPdfRecord(doc.drive_file_id);
  }
  return true;
}
