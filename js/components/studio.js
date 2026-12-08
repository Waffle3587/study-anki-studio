import { buildSkillPrompt, generateCardsWithGemini } from "../aiClient.js";
import { mountAnkiPreview } from "../ankiPreview.js";
import { detectKlausurrelevant, extractSourcePage, parseAnkiText } from "../ankiParser.js";
import { checkCandidate } from "../duplicateChecker.js";
import { getAuthState } from "../googleAuth.js";
import { lintCard } from "../qualityLinter.js";
import {
  commitMutation,
  fetchDrivePdfBlobCached,
  getActiveSkillMarkdown,
  getCachedPdfRecord,
  getLocalConfig,
  getState,
  putCachedPdfRecord,
  removeManualDocument,
} from "../storage.js";
import {
  DOC_STATUS_LABELS,
  drivePreviewUrl,
  driveViewUrl,
  escapeHtml,
  generateAnkiGuid,
  isLocalDocumentId,
  normalizeTag,
  normalizeTags,
  showToast,
} from "../utils.js";

export async function renderStudio(root, ctx, params = {}) {
  const appState = getState();
  const modules = appState.modules.filter((m) => !m.archived);

  const state = {
    moduleId: params.moduleId || (modules[0] ? modules[0].id : null),
    documentId: params.documentId || null,
    editingCardId: params.cardId || null,
    noteType: "Basic",
    front: "",
    back: "",
    extra: "",
    deckName: "Master",
    tags: [],
    sourcePage: "",
    klausurrelevant: false,
    pdfPage: 1,
    activeBlobUrl: null,
  };

  ctx.setViewCleanup(() => {
    if (state.activeBlobUrl) {
      URL.revokeObjectURL(state.activeBlobUrl);
      state.activeBlobUrl = null;
    }
  });

  function docsForCurrentModule() {
    return appState.documents.filter((d) => d.module_id === state.moduleId);
  }
  function currentModule() {
    return modules.find((m) => m.id === state.moduleId) || null;
  }
  function currentDocument() {
    return appState.documents.find((d) => d.id === state.documentId) || null;
  }

  function syncDefaultsFromSelection() {
    const mod = currentModule();
    const docs = docsForCurrentModule();
    if (!docs.some((d) => d.id === state.documentId)) {
      const pref = docs.find((d) => d.category === "Vorlesung") || docs[0] || null;
      state.documentId = pref ? pref.id : null;
    }
    const doc = currentDocument();
    if (!state.editingCardId) {
      state.deckName = (mod && mod.deck_name) || "Master";
      if (doc && doc.suggested_tag) state.tags = [doc.suggested_tag];
      else if (mod) state.tags = [`${mod.tag_prefix}::allgemein`];
    }
  }

  if (params.cardId) {
    const existing = appState.cards.find((c) => c.id === Number(params.cardId));
    if (existing) {
      state.moduleId = existing.module_id || state.moduleId;
      state.documentId = existing.document_id || state.documentId;
      state.noteType = existing.note_type;
      state.front = existing.front;
      state.back = existing.back;
      state.extra = existing.extra || "";
      state.deckName = existing.deck_name;
      state.tags = [...existing.tags];
      state.sourcePage = existing.source_page ? String(existing.source_page) : "";
      state.klausurrelevant = Boolean(existing.klausurrelevant);
    }
  }
  syncDefaultsFromSelection();

  root.innerHTML = `
    <div class="view-head">
      <div>
        <h1>Karten schreiben &amp; prüfen</h1>
        <p class="view-sub">Lies deine Google Drive Folien direkt neben der realistischen Anki Vorschau und Qualitätsprüfung.</p>
      </div>
      <div class="segmented">
        <button type="button" class="seg-item active" data-studio-tab="manual">Manuell schreiben</button>
        <button type="button" class="seg-item" data-studio-tab="ai">KI &amp; Skill Prompt</button>
      </div>
    </div>

    <div class="studio-layout">
      <section class="surface-panel pdf-panel">
        <div style="display:flex;justify-content:space-between;align-items:baseline;gap:10px;flex-wrap:wrap;">
          <h2>Vorlesungsmaterial</h2>
          <div style="display:flex;align-items:center;gap:10px;">
            <span class="text-sm muted" id="studio-doc-cat">Vorlesung</span>
            <button type="button" class="btn btn-secondary btn-sm" id="studio-add-doc-btn">+ Dokument</button>
          </div>
        </div>

        <div class="grid-2">
          <div>
            <label class="field-label" for="studio-module-select">Modul</label>
            <select class="select input-compact" id="studio-module-select">
              ${modules
                .map(
                  (m) =>
                    `<option value="${m.id}" ${m.id === state.moduleId ? "selected" : ""}>${escapeHtml(m.short_name)}: ${escapeHtml(m.name)}</option>`
                )
                .join("")}
            </select>
          </div>
          <div>
            <label class="field-label" for="studio-doc-select">PDF oder Dokument</label>
            <select class="select input-compact" id="studio-doc-select"></select>
          </div>
        </div>

        <div class="surface-tint" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <select class="select input-compact" id="studio-doc-status" style="width:auto;">
              ${Object.entries(DOC_STATUS_LABELS)
                .map(([k, v]) => `<option value="${k}">${v}</option>`)
                .join("")}
            </select>
            <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;" class="text-sm">
              <input type="checkbox" id="studio-doc-klausur" />
              <span>Klausurrelevant</span>
            </label>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <label class="text-sm muted" for="studio-pdf-page">Folie</label>
            <input type="number" min="1" class="input input-compact tabular" id="studio-pdf-page" value="1" style="width:66px;" />
            <button type="button" class="btn btn-secondary btn-sm" id="studio-pdf-jump">Springen</button>
            <a class="btn-link" id="studio-drive-open" href="#" target="_blank" rel="noopener noreferrer">Drive öffnen</a>
          </div>
        </div>

        <div class="pdf-frame-wrap" id="studio-pdf-wrap">
          <div class="pdf-empty">Lade Dokumentansicht…</div>
        </div>
        <div class="pdf-hint-bar text-sm muted" id="studio-pdf-hint"></div>
      </section>

      <section class="composer-stack">
        <div class="surface-panel">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:14px;">
            <h2 id="studio-edit-indicator">Neue Karte</h2>
            <div class="segmented" id="card-notetype-seg">
              <button type="button" class="seg-item active" data-notetype="Basic">Basic</button>
              <button type="button" class="seg-item" data-notetype="Cloze">Cloze</button>
            </div>
          </div>

          <div id="studio-tab-manual">
            <div class="grid-2" style="margin-bottom:12px;">
              <div>
                <label class="field-label" for="card-deck">Anki Deck</label>
                <input class="input input-compact" id="card-deck" placeholder="Master::01 TIM" />
              </div>
              <div>
                <label class="field-label" for="card-slide">Folie oder Seite (optional)</label>
                <input type="number" min="1" class="input input-compact tabular" id="card-slide" placeholder="z. B. 19" />
              </div>
            </div>

            <div style="margin-bottom:12px;">
              <label class="field-label" for="studio-tag-input">Tags (Pflicht für klare Zuordnung, z. B. tim::ch02)</label>
              <div class="tag-chip-row" id="studio-tags-chips" style="margin-bottom:8px;"></div>
              <div style="display:flex;gap:8px;align-items:center;">
                <input class="input input-compact" id="studio-tag-input" placeholder="Tag eingeben und Enter drücken" />
                <button type="button" class="btn btn-secondary btn-sm" id="studio-tag-add">Hinzufügen</button>
              </div>
              <div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:6px;">
                <button type="button" class="btn-link" data-quick-tag="klausurrelevant">+ klausurrelevant</button>
                <button type="button" class="btn-link" data-quick-tag="empirical">+ empirical</button>
                <button type="button" class="btn-link" data-quick-tag="definition">+ definition</button>
                <button type="button" class="btn-link" data-quick-tag="case_study">+ case_study</button>
              </div>
            </div>

            <div style="margin-bottom:12px;">
              <label class="field-label" id="label-front" for="card-front">Vorderseite (Frage)</label>
              <div class="toolbar-row">
                <button type="button" class="tool-chip" data-fmt="cloze1">{{c1::…}}</button>
                <button type="button" class="tool-chip" data-fmt="cloze2">{{c2::…}}</button>
                <button type="button" class="tool-chip" data-fmt="bold">&lt;b&gt;Fett&lt;/b&gt;</button>
                <button type="button" class="tool-chip" data-fmt="italic">&lt;i&gt;Kursiv&lt;/i&gt;</button>
                <button type="button" class="tool-chip" data-fmt="br">&lt;br&gt;</button>
                <button type="button" class="tool-chip" data-fmt="klausur">Klausur-Hinweis</button>
                <button type="button" class="tool-chip" data-fmt="fixbr">Zeilen zu &lt;br&gt;</button>
              </div>
              <textarea class="textarea" id="card-front" rows="4" placeholder="[TIM Kap.2 | Folie 7] ..."></textarea>
            </div>

            <div style="margin-bottom:12px;">
              <label class="field-label" id="label-back" for="card-back">Rückseite (Antwort)</label>
              <textarea class="textarea" id="card-back" rows="3" placeholder="Präzise Antwort (oder Back Extra bei Cloze)…"></textarea>
            </div>

            <div id="extra-field-wrap" style="margin-bottom:14px;">
              <label class="field-label" for="card-extra">Extra, Merkhilfe oder Quelle (optional)</label>
              <input class="input input-compact" id="card-extra" placeholder="z. B. Folie 19 Notiz oder Praxisbeispiel" />
            </div>

            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;">
              <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;" class="text-sm">
                <input type="checkbox" id="card-klausur" />
                <span>Als klausurrelevant markieren</span>
              </label>

              <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
                <button type="button" class="btn btn-ghost btn-sm" id="btn-reset-card">Leeren</button>
                <button type="button" class="btn btn-secondary btn-sm" id="btn-save-draft">Als Entwurf speichern</button>
                <button type="button" class="btn btn-primary btn-sm" id="btn-save-approved">Speichern &amp; freigeben</button>
              </div>
            </div>
          </div>

          <div id="studio-tab-ai" hidden>
            <p class="text-sm muted prose-cap" style="margin-bottom:12px;">
              Erstellt Kartensätze exakt nach deinem Skill inklusive Prüfung auf Handschrift-Notizen und Klausur-Marker. Lokal hochgeladene PDFs (oder per Drive Sync geladene Folien) können mit einem optionalen Gemini-Key direkt im Browser analysiert werden.
            </p>
            <div class="grid-2" style="margin-bottom:10px;">
              <div>
                <label class="field-label" for="ai-slide-focus">Folien Fokus (optional)</label>
                <input class="input input-compact" id="ai-slide-focus" placeholder="z. B. Folien 10 bis 25" />
              </div>
              <div>
                <label class="field-label" for="ai-extra-inst">Zusatzhinweis (optional)</label>
                <input class="input input-compact" id="ai-extra-inst" placeholder="z. B. Fokus auf empirische Studien" />
              </div>
            </div>
            <div style="margin-bottom:12px;">
              <label class="field-label" for="ai-source-notes">Zusätzliche Notizen oder Textauszug (optional)</label>
              <textarea class="textarea" id="ai-source-notes" rows="3" placeholder="Optionaler Text oder Vorlesungsnotizen…"></textarea>
            </div>
            <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:14px;">
              <button type="button" class="btn btn-primary btn-sm" id="btn-ai-generate">Karten mit KI generieren</button>
              <button type="button" class="btn-link" id="btn-copy-prompt">Skill Prompt kopieren</button>
            </div>
            <div id="ai-prompt-box" hidden style="margin-bottom:14px;">
              <label class="field-label" for="ai-prompt-text">Kopierfertiger Skill Prompt</label>
              <textarea class="textarea code-text" id="ai-prompt-text" rows="5" readonly style="font-size:0.8125rem;"></textarea>
            </div>
            <div style="border-top:1px solid var(--border);padding-top:12px;">
              <label class="field-label" for="ai-paste-output">Skill Ausgabe (Semicolon Block) direkt einlesen:</label>
              <textarea class="textarea code-text" id="ai-paste-output" rows="4" placeholder="#separator:Semicolon&#10;&quot;Basic&quot;;&quot;[TIM Kap.2 | S. 4] Frage&quot;;&quot;Antwort&quot;;&quot;tim::ch02&quot;" style="font-size:0.8125rem;"></textarea>
              <div style="display:flex;justify-content:flex-end;margin-top:8px;">
                <button type="button" class="btn btn-secondary btn-sm" id="btn-ai-import-paste">Als Entwürfe speichern</button>
              </div>
            </div>
          </div>
        </div>

        <div id="studio-preview-mount"></div>

        <div id="studio-dup-panel" hidden class="surface-panel" style="border-left:3px solid var(--danger);">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <h3 class="status-danger">Mögliche Duplikate gefunden</h3>
            <span class="text-sm status-danger tabular" id="studio-dup-count">0</span>
          </div>
          <div id="studio-dup-list" class="line-list"></div>
        </div>

        <div class="surface-panel">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <h3>Skill Qualitätscheck (20 Regeln)</h3>
            <span class="text-sm" id="studio-lint-badge">OK</span>
          </div>
          <div class="lint-list" id="studio-lint-list"></div>
        </div>
      </section>
    </div>
  `;

  const elModSelect = root.querySelector("#studio-module-select");
  const elDocSelect = root.querySelector("#studio-doc-select");
  const elDocStatus = root.querySelector("#studio-doc-status");
  const elDocKlausur = root.querySelector("#studio-doc-klausur");
  const elDocCat = root.querySelector("#studio-doc-cat");
  const elPdfPage = root.querySelector("#studio-pdf-page");
  const elDriveOpen = root.querySelector("#studio-drive-open");
  const elPdfWrap = root.querySelector("#studio-pdf-wrap");
  const elPdfHint = root.querySelector("#studio-pdf-hint");

  const elDeck = root.querySelector("#card-deck");
  const elSlide = root.querySelector("#card-slide");
  const elFront = root.querySelector("#card-front");
  const elBack = root.querySelector("#card-back");
  const elExtra = root.querySelector("#card-extra");
  const elKlausur = root.querySelector("#card-klausur");
  const elTagInput = root.querySelector("#studio-tag-input");
  const elTagsChips = root.querySelector("#studio-tags-chips");
  const elEditIndicator = root.querySelector("#studio-edit-indicator");

  const previewCtrl = mountAnkiPreview(
    root.querySelector("#studio-preview-mount"),
    {},
    {
      onJumpToSlide: (page) => {
        elPdfPage.value = page;
        if (state.activeBlobUrl) {
          elPdfWrap.innerHTML = `<iframe class="pdf-iframe" src="${state.activeBlobUrl}#page=${page}"></iframe>`;
        }
      },
    }
  );

  function countCardsForDoc(docId) {
    return appState.cards.filter((c) => c.document_id === docId && c.status !== "rejected").length;
  }

  function populateDocSelect() {
    const docs = docsForCurrentModule();
    elDocSelect.innerHTML = docs.length
      ? docs
          .map(
            (d) =>
              `<option value="${d.id}" ${d.id === state.documentId ? "selected" : ""}>[${escapeHtml(d.category)}] ${escapeHtml(d.name)} (${countCardsForDoc(d.id)})</option>`
          )
          .join("")
      : `<option value="">Keine Dokumente in diesem Modul</option>`;

    const doc = currentDocument();
    if (doc) {
      elDocCat.textContent = doc.category;
      elDocStatus.value = doc.status || "offen";
      elDocKlausur.checked = Boolean(doc.klausurrelevant);
      const isLocal = isLocalDocumentId(doc.drive_file_id);
      elDriveOpen.hidden = isLocal;
      if (!isLocal) {
        elDriveOpen.href = driveViewUrl(doc.drive_file_id);
      }
      loadPdfViewer(state.pdfPage || 1);
    } else {
      elDocCat.textContent = "Keine Datei";
      elDriveOpen.hidden = true;
      elPdfHint.innerHTML = "";
      elPdfWrap.innerHTML = `<div class="pdf-empty">Keine Datei in diesem Modul gefunden.</div>`;
    }
  }

  function renderPdfHintBar(text, doc) {
    if (!elPdfHint) return;
    const canRemove = doc && (doc.source === "local" || doc.source === "manual_drive");
    elPdfHint.innerHTML = `
      <span>${escapeHtml(text)}</span>
      ${canRemove ? `<button type="button" class="btn-link" id="studio-remove-doc">Dokument entfernen</button>` : ""}
    `;
    if (canRemove) {
      elPdfHint.querySelector("#studio-remove-doc")?.addEventListener("click", async () => {
        await removeManualDocument(doc.id);
        state.documentId = null;
        showToast(`"${doc.name}" entfernt.`, "info");
        syncDefaultsFromSelection();
        populateDocSelect();
        syncInputsFromState();
        triggerChecks();
      });
    }
  }

  function renderDrivePreviewEmbed(doc) {
    elPdfWrap.innerHTML = `<iframe class="pdf-iframe" title="${escapeHtml(doc.name)}" src="${drivePreviewUrl(doc.drive_file_id)}" allow="autoplay"></iframe>`;
    renderPdfHintBar(
      "Direkte Google Drive Vorschau über deine Browser Anmeldung. Falls blockiert: Drive öffnen oder per + Dokument lokal laden.",
      doc
    );
  }

  async function loadPdfViewer(page = 1) {
    const doc = currentDocument();
    if (!doc) return;
    state.pdfPage = page;

    if (state.activeBlobUrl) {
      URL.revokeObjectURL(state.activeBlobUrl);
      state.activeBlobUrl = null;
    }

    const cached = await getCachedPdfRecord(doc.drive_file_id);
    if (cached && cached.blob) {
      state.activeBlobUrl = URL.createObjectURL(cached.blob);
      elPdfWrap.innerHTML = `<iframe class="pdf-iframe" title="${escapeHtml(doc.name)}" src="${state.activeBlobUrl}#page=${page}"></iframe>`;
      renderPdfHintBar("Lokal im Browser gespeichert (offline verfügbar, Seitensprung aktiv).", doc);
      return;
    }

    if (isLocalDocumentId(doc.drive_file_id)) {
      elPdfWrap.innerHTML = `
        <div class="pdf-empty">
          <div class="prose-cap">
            <h3>Lokale PDF Datei verknüpfen</h3>
            <p class="text-sm muted" style="margin-top:6px;">
              Die Datei ${escapeHtml(doc.name)} ist auf diesem Gerät noch nicht im Browser Speicher. Wähle sie einmalig aus.
            </p>
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center;">
            <label class="btn btn-primary btn-sm" style="cursor:pointer;">PDF Datei auswählen<input type="file" id="studio-reattach-pdf" accept="application/pdf,.pdf" hidden /></label>
          </div>
        </div>
      `;
      renderPdfHintBar("Lokales Dokument noch nicht auf diesem Browser hinterlegt.", doc);
      elPdfWrap.querySelector("#studio-reattach-pdf")?.addEventListener("change", async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        await putCachedPdfRecord(doc.drive_file_id, doc.modified_time || new Date().toISOString(), f);
        loadPdfViewer(state.pdfPage || 1);
      });
      return;
    }

    const auth = getAuthState();
    if (auth.isSignedIn) {
      elPdfWrap.innerHTML = `<div class="pdf-empty">Lade PDF aus Google Drive…</div>`;
      try {
        const { blob } = await fetchDrivePdfBlobCached(doc.drive_file_id, doc.modified_time || "");
        state.activeBlobUrl = URL.createObjectURL(blob);
        elPdfWrap.innerHTML = `<iframe class="pdf-iframe" title="${escapeHtml(doc.name)}" src="${state.activeBlobUrl}#page=${page}"></iframe>`;
        renderPdfHintBar("Aus Google Drive geladen und offline zwischengespeichert (Seitensprung aktiv).", doc);
        return;
      } catch {
        // Fallback to direct Drive /preview embed
      }
    }

    renderDrivePreviewEmbed(doc);
  }

  function setNoteType(nt) {
    state.noteType = nt === "Cloze" ? "Cloze" : "Basic";
    root.querySelectorAll("[data-notetype]").forEach((b) =>
      b.classList.toggle("active", b.dataset.notetype === state.noteType)
    );
    const isCloze = state.noteType === "Cloze";
    root.querySelector("#label-front").textContent = isCloze ? "Cloze Text (mit {{c1::...}})" : "Vorderseite (Frage)";
    root.querySelector("#label-back").textContent = isCloze
      ? "Back Extra (Zusatz, Quelle oder Folienhinweis)"
      : "Rückseite (Antwort)";
    root.querySelector("#extra-field-wrap").hidden = isCloze;
  }

  function renderTags() {
    elTagsChips.innerHTML = state.tags.length
      ? state.tags
          .map(
            (t) =>
              `<span class="tag-chip">${escapeHtml(t)}<button type="button" data-remove-tag="${escapeHtml(t)}" aria-label="Tag entfernen">×</button></span>`
          )
          .join("")
      : `<span class="text-sm status-danger">Mindestens 1 Tag nötig</span>`;

    elTagsChips.querySelectorAll("[data-remove-tag]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.tags = state.tags.filter((t) => t !== btn.dataset.removeTag);
        renderTags();
        triggerChecks();
      });
    });
  }

  function addTag(raw) {
    const clean = normalizeTag(raw);
    if (!clean) return;
    if (!state.tags.some((t) => t.toLowerCase() === clean.toLowerCase())) {
      state.tags.push(clean);
      renderTags();
      triggerChecks();
    }
  }

  function currentCardDraft() {
    return {
      id: state.editingCardId || undefined,
      module_id: state.moduleId,
      document_id: state.documentId,
      note_type: state.noteType,
      front: elFront.value,
      back: elBack.value,
      extra: state.noteType === "Cloze" ? "" : elExtra.value,
      tags: [...state.tags],
      deck_name: elDeck.value.trim() || "Master",
      source_page: elSlide.value ? parseInt(elSlide.value, 10) : null,
      klausurrelevant: elKlausur.checked,
    };
  }

  function syncInputsFromState() {
    setNoteType(state.noteType);
    elDeck.value = state.deckName;
    elSlide.value = state.sourcePage;
    elFront.value = state.front;
    elBack.value = state.back;
    elExtra.value = state.extra;
    elKlausur.checked = state.klausurrelevant;
    elEditIndicator.textContent = state.editingCardId ? `Bearbeite Karte #${state.editingCardId}` : "Neue Karte";
    renderTags();
  }

  function triggerChecks() {
    const draft = currentCardDraft();
    previewCtrl.update(draft);

    const lint = lintCard(draft);
    const badge = root.querySelector("#studio-lint-badge");
    const list = root.querySelector("#studio-lint-list");
    if (!lint.issues.length) {
      badge.className = "text-sm status-approved";
      badge.textContent = "Skill konform";
      list.innerHTML = `<div class="text-sm muted">Keine Regelverstöße gefunden.</div>`;
    } else {
      badge.className = lint.errors > 0 ? "text-sm status-danger" : "text-sm status-draft";
      badge.textContent = lint.errors > 0 ? `${lint.errors} Fehler` : `${lint.warnings} Hinweise`;
      list.innerHTML = lint.issues
        .map(
          (i) =>
            `<div class="lint-item lint-${escapeHtml(i.severity)}">${escapeHtml(i.message)}</div>`
        )
        .join("");
    }

    const dismissed = new Set(appState.dismissedPairs || []);
    const matches =
      draft.front.trim().length >= 8
        ? checkCandidate(draft, appState.cards, appState.baselineCards, dismissed)
        : [];
    const dupPanel = root.querySelector("#studio-dup-panel");
    if (!matches.length) {
      dupPanel.hidden = true;
    } else {
      dupPanel.hidden = false;
      root.querySelector("#studio-dup-count").textContent = `${matches.length} Treffer`;
      root.querySelector("#studio-dup-list").innerHTML = matches
        .map(
          (m) => `
          <div class="line-row" style="flex-direction:column;align-items:flex-start;gap:4px;">
            <div style="display:flex;justify-content:space-between;width:100%;" class="text-sm">
              <strong class="status-danger tabular">${Math.round(m.score * 100)}% Ähnlichkeit: ${escapeHtml(m.reason)}</strong>
              <span class="subtle">${m.source === "baseline" ? "Anki Referenz" : `Karte #${m.card.id}`}</span>
            </div>
            <div class="text-sm muted">${escapeHtml((m.card.front || "").replace(/<[^>]+>/g, " ").slice(0, 180))}</div>
          </div>`
        )
        .join("");
    }
  }

  function saveCard(targetStatus) {
    const draft = currentCardDraft();
    const noteType = draft.note_type === "Cloze" ? "Cloze" : "Basic";
    if (!draft.front.trim()) return showToast("Vorderseite darf nicht leer sein.", "error");
    if (noteType === "Basic" && !draft.back.trim()) return showToast("Rückseite darf bei Basic Karten nicht leer sein.", "error");
    const tags = normalizeTags(draft.tags);
    if (!tags.length) return showToast("Bitte mindestens einen Tag angeben (z. B. tim::ch02).", "error");

    const isKlausur =
      draft.klausurrelevant || detectKlausurrelevant(draft.front, draft.back, draft.extra, tags);
    if (isKlausur && !tags.some((t) => t.toLowerCase() === "klausurrelevant")) {
      tags.push("klausurrelevant");
    }
    const sourcePage = draft.source_page || extractSourcePage(draft.front, draft.back, draft.extra);
    const now = new Date().toISOString();

    commitMutation((s) => {
      if (state.editingCardId) {
        const idx = s.cards.findIndex((c) => c.id === state.editingCardId);
        if (idx >= 0) {
          s.cards[idx] = {
            ...s.cards[idx],
            module_id: draft.module_id,
            document_id: draft.document_id,
            note_type: noteType,
            front: draft.front.trim(),
            back: draft.back.trim(),
            extra: draft.extra.trim(),
            tags,
            deck_name: draft.deck_name,
            source_page: sourcePage,
            klausurrelevant: isKlausur,
            status: targetStatus,
            updated_at: now,
          };
        }
      } else {
        const nextId = s.nextIds.card++;
        s.cards.unshift({
          id: nextId,
          anki_guid: generateAnkiGuid(),
          module_id: draft.module_id,
          document_id: draft.document_id,
          note_type: noteType,
          front: draft.front.trim(),
          back: draft.back.trim(),
          extra: draft.extra.trim(),
          tags,
          deck_name: draft.deck_name,
          source_page: sourcePage,
          klausurrelevant: isKlausur,
          status: targetStatus,
          created_at: now,
          updated_at: now,
        });
        if (draft.document_id) {
          const doc = s.documents.find((d) => d.id === draft.document_id);
          if (doc && doc.status === "offen") doc.status = "in_arbeit";
        }
      }
    });

    showToast(
      state.editingCardId
        ? "Karte aktualisiert."
        : targetStatus === "approved"
          ? "Karte gespeichert und freigegeben."
          : "Karte als Entwurf gespeichert.",
      "success"
    );

    state.editingCardId = null;
    state.front = "";
    state.back = "";
    state.extra = "";
    state.sourcePage = "";
    state.klausurrelevant = false;
    syncInputsFromState();
    triggerChecks();
    ctx.refreshShellBadges();
  }

  elModSelect.addEventListener("change", () => {
    state.moduleId = Number(elModSelect.value);
    state.editingCardId = null;
    syncDefaultsFromSelection();
    populateDocSelect();
    syncInputsFromState();
    triggerChecks();
  });

  elDocSelect.addEventListener("change", () => {
    state.documentId = elDocSelect.value ? Number(elDocSelect.value) : null;
    state.pdfPage = 1;
    elPdfPage.value = 1;
    if (!state.editingCardId) {
      const doc = currentDocument();
      if (doc && doc.suggested_tag) state.tags = [doc.suggested_tag];
    }
    populateDocSelect();
    syncInputsFromState();
    triggerChecks();
  });

  elDocStatus.addEventListener("change", () => {
    const doc = currentDocument();
    if (!doc) return;
    commitMutation((s) => {
      const target = s.documents.find((d) => d.id === doc.id);
      if (target) target.status = elDocStatus.value;
    });
    showToast(`Dokumentstatus: ${DOC_STATUS_LABELS[elDocStatus.value]}`, "success");
  });

  elDocKlausur.addEventListener("change", () => {
    const doc = currentDocument();
    if (!doc) return;
    commitMutation((s) => {
      const target = s.documents.find((d) => d.id === doc.id);
      if (target) target.klausurrelevant = elDocKlausur.checked;
    });
  });

  root.querySelector("#studio-add-doc-btn").addEventListener("click", () => {
    ctx.openAddDocumentModal({
      defaultModuleId: state.moduleId,
      onAdded(newDoc) {
        state.moduleId = newDoc.module_id;
        state.documentId = newDoc.id;
        state.pdfPage = 1;
        elPdfPage.value = 1;
        elModSelect.value = String(state.moduleId);
        state.editingCardId = null;
        syncDefaultsFromSelection();
        populateDocSelect();
        syncInputsFromState();
        triggerChecks();
      },
    });
  });

  root.querySelector("#studio-pdf-jump").addEventListener("click", () => {
    const p = parseInt(elPdfPage.value || "1", 10) || 1;
    state.pdfPage = p;
    if (state.activeBlobUrl) {
      elPdfWrap.innerHTML = `<iframe class="pdf-iframe" src="${state.activeBlobUrl}#page=${p}"></iframe>`;
    } else {
      showToast("Seitensprung gilt für lokal geladene PDFs. In der Drive Vorschau direkt scrollen.", "info");
    }
  });

  root.querySelectorAll("[data-studio-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.studioTab;
      root.querySelectorAll("[data-studio-tab]").forEach((b) => b.classList.toggle("active", b === btn));
      root.querySelector("#studio-tab-manual").hidden = tab !== "manual";
      root.querySelector("#studio-tab-ai").hidden = tab !== "ai";
    });
  });

  root.querySelectorAll("[data-notetype]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setNoteType(btn.dataset.notetype);
      triggerChecks();
    });
  });

  elFront.addEventListener("input", () => {
    if (/\{\{c\d+::/.test(elFront.value) && state.noteType !== "Cloze") {
      setNoteType("Cloze");
    }
    triggerChecks();
  });
  [elBack, elExtra, elDeck, elSlide].forEach((el) => {
    el.addEventListener("input", triggerChecks);
  });
  elKlausur.addEventListener("change", triggerChecks);

  root.querySelector("#studio-tag-add").addEventListener("click", () => {
    addTag(elTagInput.value);
    elTagInput.value = "";
  });
  elTagInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      addTag(elTagInput.value);
      elTagInput.value = "";
    }
  });
  root.querySelectorAll("[data-quick-tag]").forEach((btn) => {
    btn.addEventListener("click", () => addTag(btn.dataset.quickTag));
  });

  root.querySelectorAll("[data-fmt]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const fmt = btn.dataset.fmt;
      const start = elFront.selectionStart || 0;
      const end = elFront.selectionEnd || 0;
      const val = elFront.value;
      const sel = val.slice(start, end);

      let insert = "";
      if (fmt === "cloze1") {
        insert = `{{c1::${sel || "Begriff"}}}`;
        setNoteType("Cloze");
      } else if (fmt === "cloze2") {
        insert = `{{c2::${sel || "Begriff"}}}`;
        setNoteType("Cloze");
      } else if (fmt === "bold") insert = `<b>${sel || "Text"}</b>`;
      else if (fmt === "italic") insert = `<i>${sel || "Text"}</i>`;
      else if (fmt === "br") insert = "<br>";
      else if (fmt === "klausur") {
        const mod = currentModule();
        const doc = currentDocument();
        const isSlides = !doc || doc.category === "Vorlesung";
        const ortTxt = elSlide.value
          ? `${isSlides ? "Folie" : "S."} ${elSlide.value} Note`
          : `${isSlides ? "Folie" : "S."} X Note`;
        insert = `[${mod ? mod.short_name : "Modul"} | KLAUSURRELEVANT | ${ortTxt}] ${sel}`;
        elKlausur.checked = true;
        addTag("klausurrelevant");
      } else if (fmt === "fixbr") {
        const normBr = (s) => String(s || "").replace(/\r\n/g, "\n").replace(/\n/g, "<br>");
        elFront.value = normBr(elFront.value);
        elBack.value = normBr(elBack.value);
        elExtra.value = normBr(elExtra.value);
        triggerChecks();
        return;
      }
      elFront.value = val.slice(0, start) + insert + val.slice(end);
      elFront.focus();
      triggerChecks();
    });
  });

  root.querySelector("#btn-reset-card").addEventListener("click", () => {
    state.editingCardId = null;
    state.noteType = "Basic";
    state.front = "";
    state.back = "";
    state.extra = "";
    state.sourcePage = "";
    state.klausurrelevant = false;
    syncDefaultsFromSelection();
    syncInputsFromState();
    triggerChecks();
  });

  root.querySelector("#btn-save-draft").addEventListener("click", () => saveCard("draft"));
  root.querySelector("#btn-save-approved").addEventListener("click", () => saveCard("approved"));

  function mapDocTypeForSkill(category) {
    if (category === "Vorlesung") return "Folien";
    if (category === "Literatur") return "Paper";
    if (category === "Zusammenfassung") return "Mitschrift";
    return "Skript";
  }

  root.querySelector("#btn-copy-prompt").addEventListener("click", async () => {
    const mod = currentModule();
    const doc = currentDocument();
    const prompt = buildSkillPrompt({
      moduleName: mod?.name || "Master",
      moduleShortName: mod?.short_name || "",
      documentName: doc?.name || "Vorlesung",
      documentType: mapDocTypeForSkill(doc?.category),
      targetTag: state.tags[0] || doc?.suggested_tag || "studium::allgemein",
      deckName: elDeck.value.trim() || mod?.deck_name || "Master",
      slideFocus: root.querySelector("#ai-slide-focus").value,
      extraInstructions: root.querySelector("#ai-extra-inst").value,
      skillMarkdown: getActiveSkillMarkdown(),
    });
    root.querySelector("#ai-prompt-box").hidden = false;
    root.querySelector("#ai-prompt-text").value = prompt;
    await navigator.clipboard?.writeText(prompt).catch(() => {});
    showToast("Skill Prompt erstellt und kopiert.", "success");
  });

  root.querySelector("#btn-ai-generate").addEventListener("click", async () => {
    const btn = root.querySelector("#btn-ai-generate");
    const cfg = getLocalConfig();
    const mod = currentModule();
    const doc = currentDocument();
    btn.disabled = true;
    btn.textContent = "Generiere Karten…";

    try {
      let pdfBlob = null;
      if (doc) {
        const cached = await getCachedPdfRecord(doc.drive_file_id);
        if (cached && cached.blob) {
          pdfBlob = cached.blob;
        } else if (getAuthState().isSignedIn) {
          try {
            const res = await fetchDrivePdfBlobCached(doc.drive_file_id, doc.modified_time || "");
            pdfBlob = res.blob;
          } catch {
            // fallback
          }
        }
      }

      const result = await generateCardsWithGemini({
        apiKey: cfg.geminiApiKey,
        model: cfg.geminiModel,
        moduleName: mod?.name || "Master",
        moduleShortName: mod?.short_name || "",
        documentName: doc?.name || "Notizen",
        documentType: mapDocTypeForSkill(doc?.category),
        targetTag: state.tags[0] || doc?.suggested_tag || "studium::allgemein",
        deckName: elDeck.value.trim() || mod?.deck_name || "Master",
        pdfBlob,
        sourceNotes: root.querySelector("#ai-source-notes").value,
        slideFocus: root.querySelector("#ai-slide-focus").value,
        extraInstructions: root.querySelector("#ai-extra-inst").value,
        skillMarkdown: getActiveSkillMarkdown(),
      });

      const now = new Date().toISOString();
      commitMutation((s) => {
        for (const c of result.cards) {
          s.cards.unshift({
            id: s.nextIds.card++,
            anki_guid: generateAnkiGuid(),
            module_id: state.moduleId,
            document_id: state.documentId,
            ...c,
            status: "draft",
            created_at: now,
            updated_at: now,
          });
        }
        if (state.documentId) {
          const d = s.documents.find((x) => x.id === state.documentId);
          if (d && (d.status === "offen" || d.status === "in_arbeit")) d.status = "karten_erstellt";
        }
      });

      showToast(`${result.cards.length} Karten als Entwürfe generiert.`, "success");
      ctx.refreshShellBadges();
      ctx.navigate("review", { moduleId: state.moduleId });
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Karten mit KI generieren";
    }
  });

  root.querySelector("#btn-ai-import-paste").addEventListener("click", () => {
    const raw = root.querySelector("#ai-paste-output").value;
    if (!raw.trim()) return showToast("Bitte zuerst den Karten Text einfügen.", "error");
    const parsed = parseAnkiText(raw, state.tags, elDeck.value.trim() || "Master");
    if (!parsed.cards.length) return showToast("Keine Kartenzeilen erkannt.", "error");

    const now = new Date().toISOString();
    commitMutation((s) => {
      for (const c of parsed.cards) {
        s.cards.unshift({
          id: s.nextIds.card++,
          anki_guid: generateAnkiGuid(),
          module_id: state.moduleId,
          document_id: state.documentId,
          ...c,
          tags: c.tags.length ? c.tags : [...state.tags],
          status: "draft",
          created_at: now,
          updated_at: now,
        });
      }
      if (state.documentId) {
        const d = s.documents.find((x) => x.id === state.documentId);
        if (d && (d.status === "offen" || d.status === "in_arbeit")) d.status = "karten_erstellt";
      }
    });
    root.querySelector("#ai-paste-output").value = "";
    ctx.refreshShellBadges();
    showToast(`${parsed.cards.length} Karten als Entwürfe eingelesen.`, "success");
  });

  populateDocSelect();
  syncInputsFromState();
  triggerChecks();
}
