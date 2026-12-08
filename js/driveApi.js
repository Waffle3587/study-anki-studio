import { classifyDocument, inferModuleProfile, suggestDocumentTag } from "./utils.js";

const DRIVE_API = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const APPDATA_FILENAME = "study_anki_state.json";

async function driveFetch(url, token, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });
  if (res.status === 401) {
    throw new Error("Google-Sitzung abgelaufen (HTTP 401). Bitte kurz neu anmelden.");
  }
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`Google Drive API Fehler (${res.status}): ${txt.slice(0, 220)}`);
  }
  return res;
}

// ---- Hidden appDataFolder State Sync ----

export async function findAppDataFile(token) {
  const q = encodeURIComponent(`name='${APPDATA_FILENAME}' and trashed=false`);
  const url = `${DRIVE_API}/files?spaces=appDataFolder&q=${q}&fields=files(id,name,modifiedTime)&pageSize=5`;
  const res = await driveFetch(url, token);
  const data = await res.json();
  return data.files?.[0] || null;
}

export async function loadStateFromDrive(token) {
  const meta = await findAppDataFile(token);
  if (!meta) return null;
  const res = await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(meta.id)}?alt=media`, token);
  const state = await res.json();
  return { fileId: meta.id, modifiedTime: meta.modifiedTime, state };
}

export async function saveStateToDrive(token, stateObj, existingFileId = null) {
  const bodyJson = JSON.stringify(stateObj);
  if (existingFileId) {
    const res = await driveFetch(
      `${DRIVE_UPLOAD}/files/${encodeURIComponent(existingFileId)}?uploadType=media&fields=id,modifiedTime`,
      token,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json; charset=UTF-8" },
        body: bodyJson,
      }
    );
    return res.json();
  }

  const existing = await findAppDataFile(token);
  if (existing) {
    return saveStateToDrive(token, stateObj, existing.id);
  }

  const boundary = "study_anki_boundary_" + Math.random().toString(36).slice(2);
  const metadata = JSON.stringify({
    name: APPDATA_FILENAME,
    parents: ["appDataFolder"],
    mimeType: "application/json",
  });
  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${metadata}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${bodyJson}\r\n` +
    `--${boundary}--`;

  const res = await driveFetch(
    `${DRIVE_UPLOAD}/files?uploadType=multipart&fields=id,modifiedTime`,
    token,
    {
      method: "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body: multipartBody,
    }
  );
  return res.json();
}

// ---- Read-Only Drive Folder Scanning & PDF Downloads ----

export async function listFolder(token, folderId) {
  const all = [];
  let pageToken = "";
  do {
    const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
    const pt = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "";
    const url = `${DRIVE_API}/files?q=${q}&fields=nextPageToken,files(id,name,mimeType,size,modifiedTime)&pageSize=200${pt}`;
    const res = await driveFetch(url, token);
    const data = await res.json();
    if (Array.isArray(data.files)) all.push(...data.files);
    pageToken = data.nextPageToken || "";
  } while (pageToken);
  return all;
}

async function listFolderRecursive(token, folderId, subfolderPath = "", depth = 0, maxDepth = 3) {
  const items = await listFolder(token, folderId);
  const files = [];
  const subfolders = [];

  for (const item of items) {
    if (item.mimeType === FOLDER_MIME) {
      if (depth < maxDepth) {
        const nextPath = subfolderPath ? `${subfolderPath}/${item.name}` : item.name;
        subfolders.push({ id: item.id, path: nextPath });
      }
    } else {
      files.push({ item, subfolder: subfolderPath });
    }
  }

  for (const sf of subfolders) {
    const subFiles = await listFolderRecursive(token, sf.id, sf.path, depth + 1, maxDepth);
    files.push(...subFiles);
  }
  return files;
}

export async function syncStudyFoldersFromDrive(token, goodnotesFolderId, currentState) {
  const rootItems = await listFolder(token, goodnotesFolderId);
  const folderItems = rootItems
    .filter((i) => i.mimeType === FOLDER_MIME)
    .sort((a, b) => a.name.localeCompare(b.name));

  const existingModByDriveId = new Map((currentState.modules || []).map((m) => [m.drive_folder_id, m]));
  const existingDocByDriveId = new Map((currentState.documents || []).map((d) => [d.drive_file_id, d]));

  let nextModId = Math.max(10, ...((currentState.modules || []).map((m) => m.id || 0))) + 1;
  let nextDocId = Math.max(100, ...((currentState.documents || []).map((d) => d.id || 0))) + 1;

  const updatedModules = [];
  const updatedDocs = [];
  let addedDocs = 0;

  const modFilesEntries = await Promise.all(
    folderItems.map(async (fld) => ({
      fld,
      files: await listFolderRecursive(token, fld.id, "", 0, 3),
    }))
  );

  modFilesEntries.forEach(({ fld, files }, idx) => {
    const existingMod = existingModByDriveId.get(fld.id);
    const profile = inferModuleProfile(fld.name, idx);
    const archived = fld.name.trim().toLowerCase() === "sonstiges";

    const modObj = existingMod
      ? { ...existingMod, name: fld.name }
      : {
          id: nextModId++,
          drive_folder_id: fld.id,
          name: fld.name,
          short_name: profile.short_name,
          tag_prefix: profile.tag_prefix,
          deck_name: profile.deck_name,
          color: profile.color,
          ects: profile.ects,
          exam_date: null,
          priority: "mittel",
          target_cards_per_lecture: 15,
          archived,
        };
    updatedModules.push(modObj);

    for (const { item, subfolder } of files) {
      const existingDoc = existingDocByDriveId.get(item.id);
      const category = classifyDocument(item.name, subfolder);
      const suggestedTag = suggestDocumentTag(modObj.tag_prefix, item.name, category);
      const estMinutes = category === "Lesen" || category === "Gastvortrag" ? 45 : category === "Notizen" ? 20 : 60;

      if (existingDoc) {
        updatedDocs.push({
          ...existingDoc,
          module_id: modObj.id,
          name: item.name,
          subfolder,
          mime_type: item.mimeType || "application/pdf",
          size_bytes: Number(item.size || 0),
          modified_time: item.modifiedTime || "",
          category,
        });
      } else {
        addedDocs++;
        updatedDocs.push({
          id: nextDocId++,
          drive_file_id: item.id,
          module_id: modObj.id,
          name: item.name,
          subfolder,
          mime_type: item.mimeType || "application/pdf",
          size_bytes: Number(item.size || 0),
          modified_time: item.modifiedTime || "",
          category,
          suggested_tag: suggestedTag,
          status: "offen",
          klausurrelevant: false,
          estimated_minutes: estMinutes,
        });
      }
    }
  });

  // Preserve any custom/non-Drive modules if present
  for (const m of currentState.modules || []) {
    if (!updatedModules.some((um) => um.id === m.id)) {
      updatedModules.push(m);
    }
  }

  return {
    modules: updatedModules,
    documents: updatedDocs,
    addedDocs,
    totalFolders: folderItems.length,
  };
}

export async function listUniMasterFiles(token, uniFolderId) {
  const items = await listFolder(token, uniFolderId);
  return items
    .filter((i) => i.mimeType !== FOLDER_MIME)
    .map((i) => ({
      drive_file_id: i.id,
      name: i.name,
      mime_type: i.mimeType || "application/pdf",
      modified_time: i.modifiedTime || "",
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function downloadDriveFileBlob(token, driveFileId) {
  const res = await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(driveFileId)}?alt=media`, token);
  return res.blob();
}
