import { addManualDocument, getState, putCachedPdfRecord } from "../storage.js";
import { escapeHtml, extractDriveFileId, showToast } from "../utils.js";

function formatFileSize(bytes) {
  const b = Number(bytes) || 0;
  if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  if (b >= 1024) return `${Math.round(b / 1024)} KB`;
  return `${b} B`;
}

export function openAddDocumentModal({ defaultModuleId = null, onAdded = null, onClose = null } = {}) {
  const backdrop = document.getElementById("modal-backdrop");
  const titleEl = document.getElementById("modal-title");
  const bodyEl = document.getElementById("modal-body");
  if (!backdrop || !titleEl || !bodyEl) return;

  const state = getState();
  const activeModules = state.modules.filter((m) => !m.archived);
  const modules = activeModules.length ? activeModules : state.modules;
  const initialModuleId = modules.some((m) => m.id === Number(defaultModuleId))
    ? Number(defaultModuleId)
    : modules[0]?.id || "";

  let activeMode = "local";
  let selectedFiles = [];

  titleEl.textContent = "Dokument hinzufügen";
  bodyEl.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:16px;">
      <div class="grid-2">
        <div>
          <label class="field-label" for="add-doc-module">Modul</label>
          <select class="select input-compact" id="add-doc-module">
            ${modules
              .map(
                (m) =>
                  `<option value="${m.id}" ${m.id === initialModuleId ? "selected" : ""}>${escapeHtml(m.short_name)}: ${escapeHtml(m.name)}</option>`
              )
              .join("")}
          </select>
        </div>
        <div>
          <label class="field-label" for="add-doc-category">Kategorie</label>
          <select class="select input-compact" id="add-doc-category">
            <option value="auto">Automatisch erkennen</option>
            <option value="Vorlesung">Vorlesung</option>
            <option value="Übung">Übung</option>
            <option value="Altklausur">Altklausur</option>
            <option value="Zusammenfassung">Zusammenfassung</option>
            <option value="Literatur">Literatur</option>
          </select>
        </div>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;">
        <div class="segmented" id="add-doc-mode-seg">
          <button type="button" class="seg-item active" data-add-mode="local">PDF vom Gerät</button>
          <button type="button" class="seg-item" data-add-mode="drive">Google Drive Link</button>
        </div>
        <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;" class="text-sm">
          <input type="checkbox" id="add-doc-klausur" />
          <span>Als klausurrelevant markieren</span>
        </label>
      </div>

      <div id="add-doc-panel-local" style="display:flex;flex-direction:column;gap:14px;">
        <label class="upload-dropzone" id="add-doc-dropzone" for="add-doc-files">
          <input type="file" id="add-doc-files" accept="application/pdf,.pdf" multiple hidden />
          <div style="font-weight:600;">PDF Datei(en) auswählen oder hierher ziehen</div>
          <p class="text-sm muted" style="margin-top:6px;">
            Werden dauerhaft im Browser gespeichert (offline verfügbar, direkter Folien Seitensprung).
          </p>
        </label>
        <div id="add-doc-file-list" class="text-sm muted">Noch keine Datei ausgewählt.</div>
        <div style="display:flex;justify-content:flex-end;gap:10px;">
          <button type="button" class="btn btn-primary" id="btn-add-doc-local">PDF hinzufügen</button>
        </div>
      </div>

      <div id="add-doc-panel-drive" style="display:flex;flex-direction:column;gap:14px;" hidden>
        <div>
          <label class="field-label" for="add-doc-drive-url">Google Drive Link</label>
          <input class="input" id="add-doc-drive-url" placeholder="https://drive.google.com/file/d/..." />
          <p class="text-sm muted" style="margin-top:6px;">
            In Google Drive Rechtsklick auf die Datei, Link kopieren und hier einfügen.
          </p>
        </div>
        <div>
          <label class="field-label" for="add-doc-drive-name">Dokumentname</label>
          <input class="input" id="add-doc-drive-name" placeholder="z. B. VL 08 Innovation Strategy.pdf" />
        </div>
        <div style="display:flex;justify-content:flex-end;gap:10px;">
          <button type="button" class="btn btn-primary" id="btn-add-doc-drive">Drive Dokument hinzufügen</button>
        </div>
      </div>
    </div>
  `;

  backdrop.hidden = false;

  const elModule = bodyEl.querySelector("#add-doc-module");
  const elCategory = bodyEl.querySelector("#add-doc-category");
  const elKlausur = bodyEl.querySelector("#add-doc-klausur");
  const panelLocal = bodyEl.querySelector("#add-doc-panel-local");
  const panelDrive = bodyEl.querySelector("#add-doc-panel-drive");
  const dropzone = bodyEl.querySelector("#add-doc-dropzone");
  const fileInput = bodyEl.querySelector("#add-doc-files");
  const fileListEl = bodyEl.querySelector("#add-doc-file-list");
  const btnLocal = bodyEl.querySelector("#btn-add-doc-local");
  const elDriveUrl = bodyEl.querySelector("#add-doc-drive-url");
  const elDriveName = bodyEl.querySelector("#add-doc-drive-name");
  const btnDrive = bodyEl.querySelector("#btn-add-doc-drive");

  function setMode(mode) {
    activeMode = mode === "drive" ? "drive" : "local";
    panelLocal.hidden = activeMode !== "local";
    panelDrive.hidden = activeMode !== "drive";
    bodyEl.querySelectorAll("[data-add-mode]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.addMode === activeMode);
    });
  }

  function renderSelectedFiles() {
    if (!selectedFiles.length) {
      fileListEl.innerHTML = `<span class="muted">Noch keine Datei ausgewählt.</span>`;
      return;
    }
    fileListEl.innerHTML = selectedFiles
      .map(
        (f) => `
        <div class="surface-tint" style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 12px;margin-top:6px;">
          <span style="font-weight:500;overflow-wrap:anywhere;">${escapeHtml(f.name)}</span>
          <span class="subtle tabular" style="flex-shrink:0;">${formatFileSize(f.size)}</span>
        </div>`
      )
      .join("");
  }

  function acceptFiles(fileList) {
    const incoming = Array.from(fileList || []).filter(
      (f) => f && (/\.pdf$/i.test(f.name) || f.type === "application/pdf")
    );
    if (!incoming.length) {
      showToast("Bitte mindestens eine PDF Datei auswählen.", "error");
      return;
    }
    selectedFiles = incoming;
    renderSelectedFiles();
  }

  bodyEl.querySelectorAll("[data-add-mode]").forEach((btn) => {
    btn.addEventListener("click", () => setMode(btn.dataset.addMode));
  });

  fileInput.addEventListener("change", (e) => acceptFiles(e.target.files));

  dropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropzone.classList.add("is-dragover");
  });
  dropzone.addEventListener("dragleave", () => {
    dropzone.classList.remove("is-dragover");
  });
  dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("is-dragover");
    if (e.dataTransfer?.files?.length) {
      acceptFiles(e.dataTransfer.files);
    }
  });

  btnLocal.addEventListener("click", async () => {
    if (!selectedFiles.length) {
      showToast("Bitte zuerst mindestens eine PDF Datei auswählen.", "error");
      return;
    }
    btnLocal.disabled = true;
    btnLocal.textContent = "Speichere PDF…";
    try {
      const moduleId = Number(elModule.value);
      const category = elCategory.value;
      const klausurrelevant = Boolean(elKlausur.checked);
      const nowIso = new Date().toISOString();
      const created = [];

      for (let idx = 0; idx < selectedFiles.length; idx += 1) {
        const file = selectedFiles[idx];
        const localId = `local_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`;
        await putCachedPdfRecord(localId, nowIso, file);
        const doc = addManualDocument({
          moduleId,
          name: file.name,
          driveFileId: localId,
          source: "local",
          category,
          klausurrelevant,
          size: file.size || 0,
        });
        if (doc) created.push(doc);
      }

      if (typeof onClose === "function") onClose();
      else backdrop.hidden = true;

      showToast(`${created.length} PDF(s) gespeichert.`, "success");
      if (typeof onAdded === "function" && created.length) {
        onAdded(created[0], created);
      }
    } catch (err) {
      showToast(`PDF konnte nicht gespeichert werden: ${err.message}`, "error");
    } finally {
      btnLocal.disabled = false;
      btnLocal.textContent = "PDF hinzufügen";
    }
  });

  btnDrive.addEventListener("click", () => {
    const driveUrl = elDriveUrl.value.trim();
    const docName = elDriveName.value.trim();
    const driveFileId = extractDriveFileId(driveUrl);
    if (!driveFileId) {
      showToast("Ungültiger Google Drive Link oder fehlende Datei ID.", "error");
      return;
    }
    if (!docName) {
      showToast("Bitte einen Dokumentnamen eingeben.", "error");
      return;
    }
    const created = addManualDocument({
      moduleId: Number(elModule.value),
      name: docName,
      driveFileId,
      source: "manual_drive",
      category: elCategory.value,
      klausurrelevant: Boolean(elKlausur.checked),
      size: 0,
    });

    if (typeof onClose === "function") onClose();
    else backdrop.hidden = true;

    showToast(`Drive Dokument "${created.name}" hinzugefügt.`, "success");
    if (typeof onAdded === "function" && created) {
      onAdded(created, [created]);
    }
  });
}
