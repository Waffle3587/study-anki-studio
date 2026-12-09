import { mountAnkiPreview } from "../ankiPreview.js";
import { canonicalPairKey, scanAllDuplicates } from "../duplicateChecker.js";
import { commitMutation, getState } from "../storage.js";
import {
  CARD_STATUS_LABELS,
  escapeHtml,
  normalizeTag,
  normalizeTags,
  showToast,
} from "../utils.js";

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, "&");
}

function cardPlainSnippet(frontHtml) {
  const stripped = String(frontHtml || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\{\{c\d+::([^}:]+)(?:::[^}]+)?\}\}/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return decodeHtmlEntities(stripped);
}

export async function renderReview(root, ctx, params = {}) {
  const appState = getState();
  const modules = appState.modules.filter((m) => !m.archived);

  const initialTab =
    params.tab === "approved"
      ? "approved"
      : params.tab === "duplicates"
        ? "duplicates"
        : params.tab === "trash"
          ? "trash"
          : "queue";

  const hasApprovedReady = appState.cards.some((c) => c.status === "approved");
  const hasExportedOnly = !hasApprovedReady && appState.cards.some((c) => c.status === "exported");

  const state = {
    subTab: initialTab,
    moduleId: params.moduleId ? String(params.moduleId) : "",
    approvedScope: hasExportedOnly ? "all_approved" : "approved",
    tag: "",
    search: "",
    klausurOnly: false,
    cards: [],
    selectedId: null,
    checkedIds: new Set(),
    editingInline: false,
    duplicates: [],
    trashCards: [],
    trashSelectedId: null,
    trashCheckedIds: new Set(),
    confirmEmptyTrash: false,
  };

  let previewCtrl = null;
  let trashPreviewCtrl = null;
  let keyHandler = null;
  ctx.setViewCleanup(() => {
    if (keyHandler) {
      window.removeEventListener("keydown", keyHandler);
      keyHandler = null;
    }
  });

  function isCardInCurrentBucket(c) {
    if (state.subTab === "approved") {
      if (state.approvedScope === "approved") return c.status === "approved";
      if (state.approvedScope === "exported") return c.status === "exported";
      return c.status === "approved" || c.status === "exported";
    }
    return c.status === "draft";
  }

  function collectBucketTags() {
    const counts = new Map();
    for (const c of appState.cards) {
      if (!isCardInCurrentBucket(c)) continue;
      for (const t of c.tags || []) counts.set(t, (counts.get(t) || 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  root.innerHTML = `
    <div class="view-head">
      <div>
        <h1>Karten prüfen &amp; verwalten</h1>
        <p class="view-sub" id="rev-shortcuts-sub">Tastenkürzel: Leertaste (Umdrehen), A (Freigeben), E (Bearbeiten), D (In Papierkorb), Pfeile (Navigation).</p>
      </div>
      <div class="segmented">
        <button type="button" class="seg-item ${state.subTab === "queue" ? "active" : ""}" data-rev-tab="queue">Entwürfe <span id="rev-draft-pill" class="tabular">(0)</span></button>
        <button type="button" class="seg-item ${state.subTab === "approved" ? "active" : ""}" data-rev-tab="approved">Freigegeben <span id="rev-approved-pill" class="tabular">(0)</span></button>
        <button type="button" class="seg-item ${state.subTab === "duplicates" ? "active" : ""}" data-rev-tab="duplicates">Duplikate <span id="rev-dup-pill" class="tabular">(0)</span></button>
        <button type="button" class="seg-item ${state.subTab === "trash" ? "active" : ""}" data-rev-tab="trash">Papierkorb <span id="rev-trash-pill" class="tabular">(0)</span></button>
      </div>
    </div>

    <div id="rev-pane-queue">
      <div id="rev-approved-banner" class="notice-strip" hidden style="margin-bottom:14px;">
        <div class="text-sm" id="rev-approved-banner-text"></div>
        <button type="button" class="btn btn-primary btn-sm" id="rev-go-export">Als .apkg exportieren</button>
      </div>

      <div class="surface-panel filter-bar" style="padding:12px 16px;">
        <select class="select input-compact" id="rev-filter-mod" style="width:190px;">
          <option value="">Alle Module</option>
          ${modules
            .map(
              (m) =>
                `<option value="${m.id}" ${String(m.id) === state.moduleId ? "selected" : ""}>${escapeHtml(m.short_name)}: ${escapeHtml(m.name)}</option>`
            )
            .join("")}
        </select>
        <select class="select input-compact" id="rev-filter-approved-scope" style="width:185px;" hidden>
          <option value="approved" ${state.approvedScope === "approved" ? "selected" : ""}>Bereit für Export</option>
          <option value="exported" ${state.approvedScope === "exported" ? "selected" : ""}>Bereits exportiert</option>
          <option value="all_approved" ${state.approvedScope === "all_approved" ? "selected" : ""}>Alle freigegebenen</option>
        </select>
        <select class="select input-compact" id="rev-filter-tag" style="width:175px;">
          <option value="">Alle Tags</option>
        </select>
        <input class="input input-compact" id="rev-filter-search" placeholder="Suchen in Karten und Tags…" style="width:220px;" />
        <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;" class="text-sm">
          <input type="checkbox" id="rev-filter-klausur" />
          <span>Nur Klausurrelevant</span>
        </label>
      </div>

      <div id="rev-batch-bar" class="notice-strip notice-accent" hidden>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <strong class="text-sm tabular" id="rev-batch-count">0 ausgewählt</strong>
          <input class="input input-compact" id="rev-batch-tag-input" placeholder="Tag, z. B. tim::ch02" style="width:175px;" />
          <button type="button" class="btn btn-secondary btn-sm" id="rev-batch-addtag">Tag vergeben</button>
        </div>
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
          <button type="button" class="btn btn-primary btn-sm" id="rev-batch-approve">Ausgewählte freigeben</button>
          <button type="button" class="btn btn-secondary btn-sm" id="rev-batch-unapprove" hidden>Zurück zu Entwürfe</button>
          <button type="button" class="btn btn-danger btn-sm" id="rev-batch-reject">In Papierkorb</button>
          <button type="button" class="btn-link" id="rev-batch-clear">Auswahl aufheben</button>
        </div>
      </div>

      <div id="rev-empty-bucket" hidden></div>

      <div class="review-split" id="rev-main-split">
        <div class="surface-panel" style="padding:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <strong class="text-sm tabular" id="rev-list-count">0 Karten</strong>
            <button type="button" class="btn-link" id="rev-select-all">Alle markieren</button>
          </div>
          <div class="card-queue-list" id="rev-queue-list"></div>
        </div>

        <div id="rev-detail-area" class="composer-stack"></div>
      </div>
    </div>

    <div id="rev-pane-duplicates" hidden>
      <div id="rev-dups-container"></div>
    </div>

    <div id="rev-pane-trash" hidden>
      <div id="rev-trash-container"></div>
    </div>
  `;

  function decorateCardMeta(c) {
    const mod = appState.modules.find((m) => m.id === c.module_id);
    const doc = appState.documents.find((d) => d.id === c.document_id);
    return {
      ...c,
      module_short: mod?.short_name || "",
      document_name: doc?.name || "",
      document_drive_id: doc?.drive_file_id || "",
    };
  }

  function refreshTabCounters() {
    const draftCount = appState.cards.filter((c) => c.status === "draft").length;
    const approvedReadyCount = appState.cards.filter((c) => c.status === "approved").length;
    const exportedCount = appState.cards.filter((c) => c.status === "exported").length;
    const approvedTabTotal = approvedReadyCount + exportedCount;

    root.querySelector("#rev-draft-pill").textContent = `(${draftCount})`;
    root.querySelector("#rev-approved-pill").textContent = `(${approvedTabTotal})`;

    const banner = root.querySelector("#rev-approved-banner");
    const bannerText = root.querySelector("#rev-approved-banner-text");
    if (state.subTab === "approved" && approvedTabTotal > 0) {
      banner.hidden = false;
      const expNote = exportedCount > 0 ? ` · ${exportedCount} bereits exportiert` : "";
      bannerText.innerHTML = `<strong class="tabular">${approvedReadyCount} ${approvedReadyCount === 1 ? "Karte" : "Karten"} bereit für den Anki Export</strong><span class="muted tabular">${expNote}</span>`;
    } else {
      banner.hidden = true;
    }
  }

  function refreshTagOptions() {
    const tagSel = root.querySelector("#rev-filter-tag");
    if (!tagSel) return;
    const updatedTags = collectBucketTags();
    if (state.tag && !updatedTags.some((t) => t.tag.toLowerCase() === state.tag.toLowerCase())) {
      state.tag = "";
    }
    tagSel.innerHTML =
      `<option value="">Alle Tags</option>` +
      updatedTags
        .map(
          (t) =>
            `<option value="${escapeHtml(t.tag)}" ${t.tag === state.tag ? "selected" : ""}>${escapeHtml(t.tag)} (${t.count})</option>`
        )
        .join("");
  }

  function getFilteredCards() {
    return appState.cards
      .filter((c) => {
        if (!isCardInCurrentBucket(c)) return false;
        if (state.moduleId && String(c.module_id) !== state.moduleId) return false;
        if (state.klausurOnly && !c.klausurrelevant) return false;
        if (state.tag) {
          const tl = state.tag.toLowerCase();
          if (!(c.tags || []).some((t) => t.toLowerCase() === tl || t.toLowerCase().startsWith(tl + "::"))) return false;
        }
        if (state.search.trim()) {
          const q = state.search.trim().toLowerCase();
          if (!`${c.front} ${c.back} ${c.extra || ""} ${(c.tags || []).join(" ")}`.toLowerCase().includes(q)) return false;
        }
        return true;
      })
      .map(decorateCardMeta);
  }

  function renderEmptyBucketState() {
    const emptyBox = root.querySelector("#rev-empty-bucket");
    const splitBox = root.querySelector("#rev-main-split");
    const hasFilter = Boolean(state.moduleId || state.tag || state.search.trim() || state.klausurOnly);

    if (state.cards.length > 0) {
      emptyBox.hidden = true;
      splitBox.hidden = false;
      return false;
    }

    splitBox.hidden = true;
    emptyBox.hidden = false;
    previewCtrl = null;

    const approvedReady = appState.cards.filter((c) => c.status === "approved").length;
    const exportedTotal = appState.cards.filter((c) => c.status === "exported").length;
    const approvedTotal = approvedReady + exportedTotal;
    const trashTotal = appState.cards.filter((c) => c.status === "rejected").length;

    if (hasFilter) {
      emptyBox.innerHTML = `
        <div class="surface-panel" style="text-align:center;padding:36px;">
          <h2>Keine passenden Karten für diesen Filter</h2>
          <p class="muted" style="margin-top:6px;">Setze die Filter zurück, um wieder alle Karten in diesem Bereich zu sehen.</p>
          <div style="display:flex;justify-content:center;gap:10px;margin-top:14px;">
            <button type="button" class="btn btn-secondary btn-sm" id="rev-reset-filters">Filter zurücksetzen</button>
          </div>
        </div>
      `;
      emptyBox.querySelector("#rev-reset-filters")?.addEventListener("click", () => {
        state.moduleId = "";
        state.tag = "";
        state.search = "";
        state.klausurOnly = false;
        root.querySelector("#rev-filter-mod").value = "";
        root.querySelector("#rev-filter-search").value = "";
        root.querySelector("#rev-filter-klausur").checked = false;
        refreshTagOptions();
        refreshQueue();
      });
      return true;
    }

    if (state.subTab === "queue") {
      emptyBox.innerHTML = `
        <div class="surface-panel" style="text-align:center;padding:36px;">
          <h2>Alle Entwürfe geprüft</h2>
          <p class="muted" style="margin-top:6px;">
            ${
              approvedTotal > 0
                ? `${approvedReady} ${approvedReady === 1 ? "Karte ist" : "Karten sind"} freigegeben und bereit für den Anki Export${exportedTotal > 0 ? ` (${exportedTotal} bereits exportiert)` : ""}.`
                : "Aktuell warten keine offenen Kartenentwürfe auf deine Prüfung."
            }
          </p>
          <div style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap;margin-top:16px;">
            ${
              approvedReady > 0
                ? `<button type="button" class="btn btn-primary btn-sm" id="rev-empty-export">Zum .apkg Export (${approvedReady})</button>`
                : `<button type="button" class="btn btn-primary btn-sm" id="rev-empty-studio">Neue Karten im Studio erstellen</button>`
            }
            ${
              approvedTotal > 0
                ? `<button type="button" class="btn btn-secondary btn-sm" id="rev-empty-show-approved">Freigegebene ansehen (${approvedTotal})</button>`
                : ""
            }
            ${
              trashTotal > 0
                ? `<button type="button" class="btn btn-ghost btn-sm" id="rev-empty-show-trash">Papierkorb (${trashTotal})</button>`
                : ""
            }
          </div>
        </div>
      `;
      emptyBox.querySelector("#rev-empty-export")?.addEventListener("click", () => ctx.navigate("importer"));
      emptyBox.querySelector("#rev-empty-studio")?.addEventListener("click", () => ctx.navigate("studio"));
      emptyBox.querySelector("#rev-empty-show-approved")?.addEventListener("click", () => switchSubTab("approved"));
      emptyBox.querySelector("#rev-empty-show-trash")?.addEventListener("click", () => switchSubTab("trash"));
      return true;
    }

    emptyBox.innerHTML = `
      <div class="surface-panel" style="text-align:center;padding:36px;">
        <h2>Noch keine freigegebenen Karten</h2>
        <p class="muted" style="margin-top:6px;">
          ${
            state.approvedScope === "approved" && exportedTotal > 0
              ? `Alle freigegebenen Karten wurden bereits exportiert (${exportedTotal}).`
              : "Gib geprüfte Entwürfe mit Freigeben (A) frei, damit sie hier für den Anki Export gesammelt werden."
          }
        </p>
        <div style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap;margin-top:16px;">
          ${
            state.approvedScope === "approved" && exportedTotal > 0
              ? `<button type="button" class="btn btn-secondary btn-sm" id="rev-show-exported">Exportierte Karten anzeigen (${exportedTotal})</button>`
              : `<button type="button" class="btn btn-secondary btn-sm" id="rev-back-to-drafts">Zu den Entwürfen wechseln</button>`
          }
        </div>
      </div>
    `;
    emptyBox.querySelector("#rev-show-exported")?.addEventListener("click", () => {
      state.approvedScope = "all_approved";
      root.querySelector("#rev-filter-approved-scope").value = "all_approved";
      refreshTagOptions();
      refreshQueue();
    });
    emptyBox.querySelector("#rev-back-to-drafts")?.addEventListener("click", () => switchSubTab("queue"));
    return true;
  }

  function refreshQueue() {
    refreshTabCounters();
    if (state.subTab !== "queue" && state.subTab !== "approved") return;

    state.cards = getFilteredCards();
    const visibleIds = new Set(state.cards.map((c) => c.id));
    for (const id of Array.from(state.checkedIds)) {
      if (!visibleIds.has(id)) state.checkedIds.delete(id);
    }
    if (!state.cards.some((c) => c.id === state.selectedId)) {
      state.selectedId = state.cards[0]?.id || null;
      state.editingInline = false;
    }

    renderBatchBar();
    if (renderEmptyBucketState()) return;
    renderQueueList();
    renderDetail();
  }

  function renderBatchBar() {
    const bar = root.querySelector("#rev-batch-bar");
    const isApprovedTab = state.subTab === "approved";
    bar.hidden = state.checkedIds.size === 0 || (state.subTab !== "queue" && state.subTab !== "approved");
    root.querySelector("#rev-batch-count").textContent = `${state.checkedIds.size} ausgewählt`;
    root.querySelector("#rev-batch-approve").hidden = isApprovedTab;
    root.querySelector("#rev-batch-unapprove").hidden = !isApprovedTab;
  }

  function renderQueueList() {
    const listEl = root.querySelector("#rev-queue-list");
    root.querySelector("#rev-list-count").textContent = `${state.cards.length} ${state.cards.length === 1 ? "Karte" : "Karten"}`;
    root.querySelector("#rev-select-all").textContent =
      state.cards.length > 0 && state.checkedIds.size === state.cards.length ? "Auswahl aufheben" : "Alle markieren";

    listEl.innerHTML = state.cards
      .map((c) => {
        const plain = cardPlainSnippet(c.front);
        const checked = state.checkedIds.has(c.id);
        const statusCls = `status-${c.status}`;
        return `
          <div class="queue-row ${c.id === state.selectedId ? "active" : ""}" data-card-id="${c.id}">
            <input type="checkbox" data-check-id="${c.id}" ${checked ? "checked" : ""} style="margin-top:3px;" />
            <div style="min-width:0;flex:1;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:3px;">
                <span class="status-text ${statusCls}">${CARD_STATUS_LABELS[c.status] || c.status}</span>
                <span class="text-sm subtle">${escapeHtml(c.module_short || c.note_type)}</span>
              </div>
              <div class="queue-row-title">${escapeHtml(plain)}</div>
              <div class="text-sm subtle" style="margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                ${escapeHtml((c.tags || []).slice(0, 3).join(" · "))}
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    listEl.querySelectorAll("[data-check-id]").forEach((cb) => {
      cb.addEventListener("click", (e) => {
        e.stopPropagation();
        const cid = Number(cb.dataset.checkId);
        if (cb.checked) state.checkedIds.add(cid);
        else state.checkedIds.delete(cid);
        renderBatchBar();
        root.querySelector("#rev-select-all").textContent =
          state.cards.length > 0 && state.checkedIds.size === state.cards.length ? "Auswahl aufheben" : "Alle markieren";
      });
    });

    listEl.querySelectorAll(".queue-row").forEach((row) => {
      row.addEventListener("click", () => {
        state.selectedId = Number(row.dataset.cardId);
        state.editingInline = false;
        renderQueueList();
        renderDetail();
      });
    });
  }

  function currentCard() {
    return state.cards.find((c) => c.id === state.selectedId) || null;
  }

  function renderDetail() {
    const area = root.querySelector("#rev-detail-area");
    const card = currentCard();
    if (!card) {
      area.innerHTML = "";
      return;
    }
    const idx = state.cards.findIndex((c) => c.id === card.id);
    const isApprovedTab = state.subTab === "approved";

    area.innerHTML = `
      <div class="surface-panel">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <strong class="tabular">Karte #${card.id}</strong>
            <span class="status-text status-${card.status}">${CARD_STATUS_LABELS[card.status] || card.status}</span>
            ${card.document_name ? `<span class="text-sm subtle">Quelle: ${escapeHtml(card.document_name)}</span>` : ""}
          </div>
          <div style="display:flex;gap:8px;">
            <button type="button" class="btn btn-secondary btn-sm" id="rev-prev" ${idx <= 0 ? "disabled" : ""}>Vorherige</button>
            <button type="button" class="btn btn-secondary btn-sm" id="rev-next" ${idx >= state.cards.length - 1 ? "disabled" : ""}>Nächste</button>
          </div>
        </div>

        <div id="rev-preview-mount"></div>

        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-top:16px;">
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            ${
              isApprovedTab
                ? `<button type="button" class="btn btn-secondary btn-sm" id="rev-unapprove">Zurück zu Entwürfe (U)</button>`
                : `<button type="button" class="btn btn-primary btn-sm" id="rev-approve">Freigeben (A)</button>`
            }
            <button type="button" class="btn btn-secondary btn-sm" id="rev-edit-toggle">${state.editingInline ? "Bearbeitung schließen" : "Bearbeiten (E)"}</button>
            <button type="button" class="btn btn-danger btn-sm" id="rev-reject">${isApprovedTab ? "In Papierkorb (D)" : "Verwerfen (D)"}</button>
          </div>
          ${card.document_id ? `<button type="button" class="btn-link" id="rev-open-studio">Im Studio öffnen</button>` : ""}
        </div>

        <div id="rev-inline-edit" ${state.editingInline ? "" : "hidden"} style="margin-top:16px;padding-top:16px;border-top:1px solid var(--border);">
          <div class="grid-3" style="margin-bottom:10px;">
            <div>
              <label class="field-label">Kartentyp</label>
              <select class="select input-compact" id="edit-notetype">
                <option value="Basic" ${card.note_type === "Basic" ? "selected" : ""}>Basic</option>
                <option value="Cloze" ${card.note_type === "Cloze" ? "selected" : ""}>Cloze</option>
              </select>
            </div>
            <div>
              <label class="field-label">Deck</label>
              <input class="input input-compact" id="edit-deck" value="${escapeHtml(card.deck_name)}" />
            </div>
            <div>
              <label class="field-label">Folie oder Seite</label>
              <input type="number" class="input input-compact tabular" id="edit-slide" value="${card.source_page || ""}" />
            </div>
          </div>
          <div style="margin-bottom:10px;">
            <label class="field-label">Tags (mindestens 1 Tag Pflicht)</label>
            <input class="input input-compact" id="edit-tags" value="${escapeHtml((card.tags || []).join(" "))}" />
          </div>
          <div style="margin-bottom:10px;">
            <label class="field-label">Vorderseite oder Cloze Text</label>
            <textarea class="textarea" id="edit-front" rows="4">${escapeHtml(card.front)}</textarea>
          </div>
          <div style="margin-bottom:10px;">
            <label class="field-label">Rückseite oder Back Extra</label>
            <textarea class="textarea" id="edit-back" rows="3">${escapeHtml(card.back)}</textarea>
          </div>
          <div style="margin-bottom:12px;">
            <label class="field-label">Extra (nur Basic)</label>
            <input class="input input-compact" id="edit-extra" value="${escapeHtml(card.extra || "")}" />
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;" class="text-sm">
              <input type="checkbox" id="edit-klausur" ${card.klausurrelevant ? "checked" : ""} />
              <span>Klausurrelevant</span>
            </label>
            <button type="button" class="btn btn-primary btn-sm" id="edit-save-btn">Änderungen speichern</button>
          </div>
        </div>
      </div>
    `;

    previewCtrl = mountAnkiPreview(area.querySelector("#rev-preview-mount"), card, {
      onJumpToSlide: card.document_drive_id
        ? () => ctx.openDriveFileModal(card.document_name || "Vorlesung", card.document_drive_id, card.source_page || 1)
        : null,
    });

    area.querySelector("#rev-prev").addEventListener("click", () => moveSelection(-1));
    area.querySelector("#rev-next").addEventListener("click", () => moveSelection(1));
    area.querySelector("#rev-approve")?.addEventListener("click", () => setCardsStatus([card.id], "approved", true));
    area.querySelector("#rev-unapprove")?.addEventListener("click", () => setCardsStatus([card.id], "draft", true));
    area.querySelector("#rev-reject").addEventListener("click", () => moveCardsToTrash([card.id], true));
    area.querySelector("#rev-edit-toggle").addEventListener("click", () => {
      state.editingInline = !state.editingInline;
      area.querySelector("#rev-inline-edit").hidden = !state.editingInline;
      area.querySelector("#rev-edit-toggle").textContent = state.editingInline ? "Bearbeitung schließen" : "Bearbeiten (E)";
    });
    area.querySelector("#rev-open-studio")?.addEventListener("click", () => {
      ctx.navigate("studio", { moduleId: card.module_id, documentId: card.document_id, cardId: card.id });
    });

    area.querySelector("#edit-save-btn")?.addEventListener("click", () => {
      const tags = normalizeTags(area.querySelector("#edit-tags").value);
      const nt = area.querySelector("#edit-notetype").value;
      const front = area.querySelector("#edit-front").value.trim();
      const back = area.querySelector("#edit-back").value.trim();
      if (!front) return showToast("Vorderseite darf nicht leer sein.", "error");
      if (nt === "Basic" && !back) return showToast("Rückseite fehlt.", "error");
      if (!tags.length) return showToast("Mindestens 1 Tag ist Pflicht.", "error");

      commitMutation((s) => {
        const target = s.cards.find((c) => c.id === card.id);
        if (target) {
          target.note_type = nt;
          target.deck_name = area.querySelector("#edit-deck").value.trim() || "Master";
          target.source_page = area.querySelector("#edit-slide").value
            ? parseInt(area.querySelector("#edit-slide").value, 10)
            : null;
          target.tags = tags;
          target.front = front;
          target.back = back;
          target.extra = area.querySelector("#edit-extra").value.trim();
          target.klausurrelevant = area.querySelector("#edit-klausur").checked;
          target.updated_at = new Date().toISOString();
        }
      });
      showToast("Karte gespeichert.", "success");
      state.editingInline = false;
      syncAllViews();
    });
  }

  function moveSelection(delta) {
    if (!state.cards.length) return;
    const curIdx = state.cards.findIndex((c) => c.id === state.selectedId);
    const nextIdx = Math.max(0, Math.min(state.cards.length - 1, curIdx + delta));
    state.selectedId = state.cards[nextIdx].id;
    state.editingInline = false;
    renderQueueList();
    renderDetail();
  }

  function moveTrashSelection(delta) {
    if (!state.trashCards.length) return;
    const curIdx = state.trashCards.findIndex((c) => c.id === state.trashSelectedId);
    const nextIdx = Math.max(0, Math.min(state.trashCards.length - 1, curIdx + delta));
    state.trashSelectedId = state.trashCards[nextIdx].id;
    renderTrashPane();
  }

  function syncAllViews() {
    refreshTabCounters();
    refreshTagOptions();
    refreshQueue();
    refreshDuplicates();
    refreshTrash();
    ctx.refreshShellBadges();
  }

  function setCardsStatus(cardIds, newStatus, advanceSingle = false) {
    const ids = new Set((cardIds || []).map(Number));
    if (!ids.size) return;

    if (newStatus === "approved") {
      const missingTagCard = appState.cards.find((c) => ids.has(c.id) && !normalizeTags(c.tags).length);
      if (missingTagCard && ids.size === 1) {
        return showToast("Karte hat keinen Tag und kann nicht freigegeben werden.", "error");
      }
    }

    if (advanceSingle && ids.size === 1) {
      const onlyId = Array.from(ids)[0];
      const curIdx = state.cards.findIndex((c) => c.id === onlyId);
      if (curIdx >= 0) {
        const nextCard = state.cards[curIdx + 1] || state.cards[curIdx - 1] || null;
        state.selectedId = nextCard ? nextCard.id : null;
      }
      state.editingInline = false;
    }

    const now = new Date().toISOString();
    let changedCount = 0;
    commitMutation((s) => {
      for (const c of s.cards) {
        if (!ids.has(c.id)) continue;
        if (newStatus === "approved" && !normalizeTags(c.tags).length) continue;
        if (c.status !== newStatus) {
          c.status = newStatus;
          c.updated_at = now;
          changedCount += 1;
        }
      }
    });

    ids.forEach((id) => state.checkedIds.delete(id));

    if (changedCount > 0) {
      if (newStatus === "approved") {
        showToast(
          changedCount === 1
            ? "Karte freigegeben (unter Freigegeben gespeichert)."
            : `${changedCount} Karten freigegeben.`,
          "success"
        );
      } else if (newStatus === "draft") {
        showToast(
          changedCount === 1
            ? "Karte zurück zu Entwürfe verschoben."
            : `${changedCount} Karten zurück zu Entwürfe verschoben.`,
          "info"
        );
      }
    }
    syncAllViews();
  }

  function moveCardsToTrash(cardIds, advanceSingle = false) {
    const ids = new Set((cardIds || []).map(Number));
    if (!ids.size) return;

    if (advanceSingle && ids.size === 1) {
      const onlyId = Array.from(ids)[0];
      const curIdx = state.cards.findIndex((c) => c.id === onlyId);
      if (curIdx >= 0) {
        const nextCard = state.cards[curIdx + 1] || state.cards[curIdx - 1] || null;
        state.selectedId = nextCard ? nextCard.id : null;
      }
      state.editingInline = false;
    }

    const now = new Date().toISOString();
    let movedCount = 0;
    commitMutation((s) => {
      for (const c of s.cards) {
        if (ids.has(c.id) && c.status !== "rejected") {
          c.previous_status = c.status || "draft";
          c.status = "rejected";
          c.rejected_at = now;
          c.updated_at = now;
          movedCount += 1;
        }
      }
    });

    ids.forEach((id) => state.checkedIds.delete(id));
    state.confirmEmptyTrash = false;

    if (movedCount > 0) {
      showToast(
        movedCount === 1
          ? "Karte in den Papierkorb verschoben."
          : `${movedCount} Karten in den Papierkorb verschoben.`,
        "info"
      );
    }
    syncAllViews();
  }

  function restoreCardsFromTrash(cardIds, { forceDraft = false, openInStudio = false } = {}) {
    const ids = new Set((cardIds || []).map(Number));
    if (!ids.size) return;

    if (ids.size === 1) {
      const onlyId = Array.from(ids)[0];
      const curIdx = state.trashCards.findIndex((c) => c.id === onlyId);
      if (curIdx >= 0) {
        const nextTrash = state.trashCards[curIdx + 1] || state.trashCards[curIdx - 1] || null;
        state.trashSelectedId = nextTrash ? nextTrash.id : null;
      }
    }

    const now = new Date().toISOString();
    let restoredCard = null;
    let restoredCount = 0;
    commitMutation((s) => {
      for (const c of s.cards) {
        if (ids.has(c.id) && c.status === "rejected") {
          const prev =
            !forceDraft && c.previous_status && c.previous_status !== "rejected"
              ? c.previous_status
              : "draft";
          c.status = prev;
          delete c.rejected_at;
          delete c.previous_status;
          c.updated_at = now;
          restoredCard = c;
          restoredCount += 1;
        }
      }
    });

    ids.forEach((id) => state.trashCheckedIds.delete(id));
    state.confirmEmptyTrash = false;

    if (openInStudio && restoredCard) {
      ctx.refreshShellBadges();
      showToast("Karte wiederhergestellt.", "success");
      ctx.navigate("studio", {
        moduleId: restoredCard.module_id,
        documentId: restoredCard.document_id,
        cardId: restoredCard.id,
      });
      return;
    }

    if (restoredCount > 0) {
      const statusLabel = restoredCard ? CARD_STATUS_LABELS[restoredCard.status] || restoredCard.status : "Entwurf";
      showToast(
        restoredCount === 1
          ? `Karte wiederhergestellt (${statusLabel}).`
          : `${restoredCount} Karten wiederhergestellt.`,
        "success"
      );
    }
    syncAllViews();
  }

  function permanentlyDeleteCards(cardIds) {
    const ids = new Set((cardIds || []).map(Number));
    if (!ids.size) return;

    if (ids.size === 1) {
      const onlyId = Array.from(ids)[0];
      const curIdx = state.trashCards.findIndex((c) => c.id === onlyId);
      if (curIdx >= 0) {
        const nextTrash = state.trashCards[curIdx + 1] || state.trashCards[curIdx - 1] || null;
        state.trashSelectedId = nextTrash ? nextTrash.id : null;
      }
    }

    let deletedCount = 0;
    commitMutation((s) => {
      const before = s.cards.length;
      s.cards = s.cards.filter((c) => !ids.has(c.id));
      deletedCount = before - s.cards.length;
    });

    ids.forEach((id) => {
      state.trashCheckedIds.delete(id);
      state.checkedIds.delete(id);
    });
    state.confirmEmptyTrash = false;

    if (deletedCount > 0) {
      showToast(
        deletedCount === 1
          ? "Karte endgültig gelöscht."
          : `${deletedCount} Karten endgültig gelöscht.`,
        "info"
      );
    }
    syncAllViews();
  }

  function refreshTrash() {
    state.trashCards = appState.cards
      .filter((c) => c.status === "rejected")
      .sort((a, b) => String(b.rejected_at || b.updated_at || "").localeCompare(String(a.rejected_at || a.updated_at || "")))
      .map(decorateCardMeta);

    const trashIds = new Set(state.trashCards.map((c) => c.id));
    for (const id of Array.from(state.trashCheckedIds)) {
      if (!trashIds.has(id)) state.trashCheckedIds.delete(id);
    }
    if (!state.trashCards.some((c) => c.id === state.trashSelectedId)) {
      state.trashSelectedId = state.trashCards[0]?.id || null;
    }
    if (!state.trashCards.length) {
      state.confirmEmptyTrash = false;
    }

    root.querySelector("#rev-trash-pill").textContent = `(${state.trashCards.length})`;
    renderTrashPane();
  }

  function renderTrashPane() {
    const container = root.querySelector("#rev-trash-container");
    if (!container) return;

    if (!state.trashCards.length) {
      trashPreviewCtrl = null;
      container.innerHTML = `
        <div class="surface-panel" style="text-align:center;padding:36px;">
          <h2>Der Papierkorb ist leer</h2>
          <p class="muted" style="margin-top:6px;">Verworfene Karten landen hier und können jederzeit wiederhergestellt oder endgültig gelöscht werden.</p>
        </div>
      `;
      return;
    }

    const activeTrashCard =
      state.trashCards.find((c) => c.id === state.trashSelectedId) || state.trashCards[0];
    const tIdx = state.trashCards.findIndex((c) => c.id === activeTrashCard.id);
    const prevStatusLabel =
      CARD_STATUS_LABELS[
        activeTrashCard.previous_status && activeTrashCard.previous_status !== "rejected"
          ? activeTrashCard.previous_status
          : "draft"
      ] || "Entwurf";

    container.innerHTML = `
      <div class="notice-strip" style="margin-bottom:16px;">
        <div class="text-sm">
          <strong class="tabular">${state.trashCards.length} ${state.trashCards.length === 1 ? "Karte" : "Karten"} im Papierkorb</strong>
          <span class="muted"> (werden beim Anki Export und Duplikat Check ignoriert).</span>
        </div>
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
          ${
            state.confirmEmptyTrash
              ? `
                <span class="text-sm status-danger" style="font-weight:600;">Alle ${state.trashCards.length} endgültig löschen?</span>
                <button type="button" class="btn btn-danger btn-sm" id="trash-empty-confirm">Ja, Papierkorb leeren</button>
                <button type="button" class="btn btn-ghost btn-sm" id="trash-empty-cancel">Abbrechen</button>
              `
              : `
                <button type="button" class="btn btn-secondary btn-sm" id="trash-restore-all">Alle wiederherstellen</button>
                <button type="button" class="btn btn-danger btn-sm" id="trash-empty-ask">Papierkorb leeren</button>
              `
          }
        </div>
      </div>

      <div id="trash-batch-bar" class="notice-strip notice-accent" ${state.trashCheckedIds.size === 0 ? "hidden" : ""} style="margin-bottom:16px;">
        <strong class="text-sm tabular">${state.trashCheckedIds.size} ausgewählt</strong>
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
          <button type="button" class="btn btn-primary btn-sm" id="trash-batch-restore">Ausgewählte wiederherstellen</button>
          <button type="button" class="btn btn-danger btn-sm" id="trash-batch-delete">Endgültig löschen</button>
          <button type="button" class="btn-link" id="trash-batch-clear">Auswahl aufheben</button>
        </div>
      </div>

      <div class="review-split">
        <div class="surface-panel" style="padding:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <strong class="text-sm tabular">${state.trashCards.length} im Papierkorb</strong>
            <button type="button" class="btn-link" id="trash-select-all">${state.trashCheckedIds.size === state.trashCards.length ? "Auswahl aufheben" : "Alle markieren"}</button>
          </div>
          <div class="card-queue-list" id="trash-queue-list">
            ${state.trashCards
              .map((c) => {
                const plain = cardPlainSnippet(c.front);
                const checked = state.trashCheckedIds.has(c.id);
                return `
                  <div class="queue-row ${c.id === activeTrashCard.id ? "active" : ""}" data-trash-card-id="${c.id}">
                    <input type="checkbox" data-trash-check-id="${c.id}" ${checked ? "checked" : ""} style="margin-top:3px;" />
                    <div style="min-width:0;flex:1;">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:3px;">
                        <span class="status-text status-rejected">Papierkorb</span>
                        <span class="text-sm subtle">${escapeHtml(c.module_short || c.note_type)}</span>
                      </div>
                      <div class="queue-row-title">${escapeHtml(plain)}</div>
                      <div class="text-sm subtle" style="margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                        ${escapeHtml((c.tags || []).slice(0, 3).join(" · "))}
                      </div>
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>
        </div>

        <div class="composer-stack">
          <div class="surface-panel">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
              <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                <strong class="tabular">Karte #${activeTrashCard.id}</strong>
                <span class="status-text status-rejected">Im Papierkorb</span>
                <span class="text-sm muted">Vorher: ${escapeHtml(prevStatusLabel)}</span>
                ${activeTrashCard.document_name ? `<span class="text-sm subtle">Quelle: ${escapeHtml(activeTrashCard.document_name)}</span>` : ""}
              </div>
              <div style="display:flex;gap:8px;">
                <button type="button" class="btn btn-secondary btn-sm" id="trash-prev" ${tIdx <= 0 ? "disabled" : ""}>Vorherige</button>
                <button type="button" class="btn btn-secondary btn-sm" id="trash-next" ${tIdx >= state.trashCards.length - 1 ? "disabled" : ""}>Nächste</button>
              </div>
            </div>

            <div id="trash-preview-mount"></div>

            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-top:16px;">
              <div style="display:flex;gap:10px;flex-wrap:wrap;">
                <button type="button" class="btn btn-primary btn-sm" id="trash-restore-one">Wiederherstellen (R)</button>
                <button type="button" class="btn btn-danger btn-sm" id="trash-delete-one">Endgültig löschen</button>
              </div>
              <button type="button" class="btn-link" id="trash-open-studio">Wiederherstellen &amp; im Studio öffnen</button>
            </div>
          </div>
        </div>
      </div>
    `;

    trashPreviewCtrl = mountAnkiPreview(container.querySelector("#trash-preview-mount"), activeTrashCard, {
      onJumpToSlide: activeTrashCard.document_drive_id
        ? () =>
            ctx.openDriveFileModal(
              activeTrashCard.document_name || "Vorlesung",
              activeTrashCard.document_drive_id,
              activeTrashCard.source_page || 1
            )
        : null,
    });

    container.querySelectorAll("[data-trash-check-id]").forEach((cb) => {
      cb.addEventListener("click", (e) => {
        e.stopPropagation();
        const cid = Number(cb.dataset.trashCheckId);
        if (cb.checked) state.trashCheckedIds.add(cid);
        else state.trashCheckedIds.delete(cid);
        renderTrashPane();
      });
    });

    container.querySelectorAll("[data-trash-card-id]").forEach((row) => {
      row.addEventListener("click", () => {
        state.trashSelectedId = Number(row.dataset.trashCardId);
        renderTrashPane();
      });
    });

    container.querySelector("#trash-select-all")?.addEventListener("click", () => {
      if (state.trashCheckedIds.size === state.trashCards.length) state.trashCheckedIds.clear();
      else state.trashCards.forEach((c) => state.trashCheckedIds.add(c.id));
      renderTrashPane();
    });

    container.querySelector("#trash-prev")?.addEventListener("click", () => moveTrashSelection(-1));
    container.querySelector("#trash-next")?.addEventListener("click", () => moveTrashSelection(1));

    container.querySelector("#trash-restore-one")?.addEventListener("click", () => {
      restoreCardsFromTrash([activeTrashCard.id]);
    });
    container.querySelector("#trash-open-studio")?.addEventListener("click", () => {
      restoreCardsFromTrash([activeTrashCard.id], { openInStudio: true });
    });
    container.querySelector("#trash-delete-one")?.addEventListener("click", () => {
      permanentlyDeleteCards([activeTrashCard.id]);
    });

    container.querySelector("#trash-restore-all")?.addEventListener("click", () => {
      restoreCardsFromTrash(state.trashCards.map((c) => c.id));
    });
    container.querySelector("#trash-empty-ask")?.addEventListener("click", () => {
      state.confirmEmptyTrash = true;
      renderTrashPane();
    });
    container.querySelector("#trash-empty-cancel")?.addEventListener("click", () => {
      state.confirmEmptyTrash = false;
      renderTrashPane();
    });
    container.querySelector("#trash-empty-confirm")?.addEventListener("click", () => {
      permanentlyDeleteCards(state.trashCards.map((c) => c.id));
    });

    container.querySelector("#trash-batch-restore")?.addEventListener("click", () => {
      restoreCardsFromTrash(Array.from(state.trashCheckedIds));
    });
    container.querySelector("#trash-batch-delete")?.addEventListener("click", () => {
      permanentlyDeleteCards(Array.from(state.trashCheckedIds));
    });
    container.querySelector("#trash-batch-clear")?.addEventListener("click", () => {
      state.trashCheckedIds.clear();
      renderTrashPane();
    });
  }

  function refreshDuplicates() {
    const dismissed = new Set(appState.dismissedPairs || []);
    state.duplicates = scanAllDuplicates(appState.cards, appState.baselineCards, dismissed, 0.58);
    root.querySelector("#rev-dup-pill").textContent = `(${state.duplicates.length})`;
    renderDuplicatesPane();
  }

  function renderDuplicatesPane() {
    const container = root.querySelector("#rev-dups-container");
    if (!state.duplicates.length) {
      container.innerHTML = `
        <div class="surface-panel" style="text-align:center;padding:36px;">
          <h2>Keine Duplikate erkannt</h2>
          <p class="muted" style="margin-top:6px;">Alle aktiven Karten und geladenen Anki Referenzdecks sind eindeutig.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = state.duplicates
      .map(
        (pair, idx) => `
        <article class="surface-panel" style="margin-bottom:16px;">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <span class="semantic-pill pill-danger tabular">${Math.round(pair.score * 100)}% Ähnlichkeit</span>
              <strong>${escapeHtml(pair.reason)}</strong>
              <span class="text-sm muted">${pair.source === "baseline" ? "Vergleich mit bestehendem Anki Deck" : "Innerhalb StudyAnki"}</span>
            </div>
            <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
              ${
                pair.source === "library"
                  ? `
                    <button type="button" class="btn btn-secondary btn-sm" data-dup-action="reject-b" data-idx="${idx}">Karte A behalten (#${pair.card_b.id} in Papierkorb)</button>
                    <button type="button" class="btn btn-secondary btn-sm" data-dup-action="reject-a" data-idx="${idx}">Karte B behalten (#${pair.card_a.id} in Papierkorb)</button>
                  `
                  : `<button type="button" class="btn btn-danger btn-sm" data-dup-action="reject-a" data-idx="${idx}">Entwurf #${pair.card_a.id} in Papierkorb</button>`
              }
              <button type="button" class="btn-link" data-dup-action="dismiss" data-idx="${idx}">Kein Duplikat</button>
            </div>
          </div>

          <div class="dup-compare-grid">
            <div>
              <div class="field-label">Karte A (#${pair.card_a.id}: ${escapeHtml(CARD_STATUS_LABELS[pair.card_a.status] || pair.card_a.status)})</div>
              <div id="dup-prev-a-${idx}"></div>
            </div>
            <div>
              <div class="field-label">${pair.source === "baseline" ? `Anki Referenz (${escapeHtml(pair.card_b.source_name || "Deck")})` : `Karte B (#${pair.card_b.id}: ${escapeHtml(CARD_STATUS_LABELS[pair.card_b.status] || pair.card_b.status)})`}</div>
              <div id="dup-prev-b-${idx}"></div>
            </div>
          </div>
        </article>
      `
      )
      .join("");

    state.duplicates.forEach((pair, idx) => {
      mountAnkiPreview(container.querySelector(`#dup-prev-a-${idx}`), pair.card_a, { compact: true, defaultRevealed: true });
      mountAnkiPreview(container.querySelector(`#dup-prev-b-${idx}`), pair.card_b, { compact: true, defaultRevealed: true });
    });

    container.querySelectorAll("[data-dup-action]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pair = state.duplicates[Number(btn.dataset.idx)];
        const action = btn.dataset.dupAction;
        if (action === "reject-a") {
          moveCardsToTrash([pair.card_a.id]);
          return;
        }
        if (action === "reject-b") {
          moveCardsToTrash([pair.card_b.id]);
          return;
        }
        if (action === "dismiss") {
          commitMutation((s) => {
            const pk = canonicalPairKey(pair.key_a, pair.key_b);
            if (!s.dismissedPairs.includes(pk)) s.dismissedPairs.push(pk);
          });
          showToast("Als kein Duplikat markiert.", "success");
          refreshDuplicates();
        }
      });
    });
  }

  function switchSubTab(tab) {
    const validTabs = ["queue", "approved", "duplicates", "trash"];
    state.subTab = validTabs.includes(tab) ? tab : "queue";
    state.confirmEmptyTrash = false;
    state.checkedIds.clear();
    state.selectedId = null;
    state.editingInline = false;

    root.querySelectorAll("[data-rev-tab]").forEach((b) => b.classList.toggle("active", b.dataset.revTab === state.subTab));

    const isCardBucket = state.subTab === "queue" || state.subTab === "approved";
    root.querySelector("#rev-pane-queue").hidden = !isCardBucket;
    root.querySelector("#rev-pane-duplicates").hidden = state.subTab !== "duplicates";
    root.querySelector("#rev-pane-trash").hidden = state.subTab !== "trash";
    root.querySelector("#rev-filter-approved-scope").hidden = state.subTab !== "approved";

    const subText = root.querySelector("#rev-shortcuts-sub");
    if (state.subTab === "approved") {
      subText.textContent =
        "Tastenkürzel: Leertaste (Umdrehen), U (Zurück zu Entwürfe), E (Bearbeiten), D (In Papierkorb), Pfeile (Navigation).";
    } else if (state.subTab === "trash") {
      subText.textContent =
        "Tastenkürzel im Papierkorb: Leertaste (Umdrehen), R (Wiederherstellen), Pfeile (Navigation).";
    } else {
      subText.textContent =
        "Tastenkürzel: Leertaste (Umdrehen), A (Freigeben), E (Bearbeiten), D (In Papierkorb), Pfeile (Navigation).";
    }

    if (isCardBucket) {
      refreshTagOptions();
      refreshQueue();
    } else if (state.subTab === "trash") {
      renderTrashPane();
    }
  }

  root.querySelectorAll("[data-rev-tab]").forEach((btn) => {
    btn.addEventListener("click", () => switchSubTab(btn.dataset.revTab));
  });
  root.querySelector("#rev-go-export").addEventListener("click", () => {
    ctx.navigate("importer", state.moduleId ? { moduleId: Number(state.moduleId) } : {});
  });
  root.querySelector("#rev-filter-mod").addEventListener("change", (e) => {
    state.moduleId = e.target.value;
    refreshQueue();
  });
  root.querySelector("#rev-filter-approved-scope").addEventListener("change", (e) => {
    state.approvedScope = e.target.value;
    state.checkedIds.clear();
    refreshTagOptions();
    refreshQueue();
  });
  root.querySelector("#rev-filter-tag").addEventListener("change", (e) => {
    state.tag = e.target.value;
    refreshQueue();
  });
  root.querySelector("#rev-filter-search").addEventListener("input", (e) => {
    state.search = e.target.value;
    refreshQueue();
  });
  root.querySelector("#rev-filter-klausur").addEventListener("change", (e) => {
    state.klausurOnly = e.target.checked;
    refreshQueue();
  });

  root.querySelector("#rev-select-all").addEventListener("click", () => {
    if (state.checkedIds.size === state.cards.length) state.checkedIds.clear();
    else state.cards.forEach((c) => state.checkedIds.add(c.id));
    renderQueueList();
    renderBatchBar();
  });
  root.querySelector("#rev-batch-clear").addEventListener("click", () => {
    state.checkedIds.clear();
    renderQueueList();
    renderBatchBar();
  });
  root.querySelector("#rev-batch-approve").addEventListener("click", () => {
    const ids = Array.from(state.checkedIds);
    state.checkedIds.clear();
    setCardsStatus(ids, "approved", false);
  });
  root.querySelector("#rev-batch-unapprove").addEventListener("click", () => {
    const ids = Array.from(state.checkedIds);
    state.checkedIds.clear();
    setCardsStatus(ids, "draft", false);
  });
  root.querySelector("#rev-batch-reject").addEventListener("click", () => {
    const ids = Array.from(state.checkedIds);
    state.checkedIds.clear();
    moveCardsToTrash(ids, false);
  });
  root.querySelector("#rev-batch-addtag").addEventListener("click", () => {
    const clean = normalizeTag(root.querySelector("#rev-batch-tag-input").value);
    if (!clean) return showToast("Bitte einen Tag eingeben.", "error");
    commitMutation((s) => {
      s.cards.forEach((c) => {
        if (state.checkedIds.has(c.id)) c.tags = normalizeTags([...(c.tags || []), clean]);
      });
    });
    root.querySelector("#rev-batch-tag-input").value = "";
    showToast(`Tag '${clean}' zu ${state.checkedIds.size} Karten hinzugefügt.`, "success");
    refreshTagOptions();
    refreshQueue();
  });

  keyHandler = (e) => {
    const tagName = (document.activeElement?.tagName || "").toUpperCase();
    if (["INPUT", "TEXTAREA", "SELECT"].includes(tagName)) return;

    if (state.subTab === "queue" || state.subTab === "approved") {
      const card = currentCard();
      if (!card) return;
      if (e.code === "Space") {
        e.preventDefault();
        previewCtrl?.toggleReveal();
      } else if ((e.key === "a" || e.key === "A") && state.subTab === "queue") {
        e.preventDefault();
        setCardsStatus([card.id], "approved", true);
      } else if ((e.key === "u" || e.key === "U") && state.subTab === "approved") {
        e.preventDefault();
        setCardsStatus([card.id], "draft", true);
      } else if (e.key === "d" || e.key === "D") {
        e.preventDefault();
        moveCardsToTrash([card.id], true);
      } else if (e.key === "e" || e.key === "E") {
        e.preventDefault();
        state.editingInline = !state.editingInline;
        const box = root.querySelector("#rev-inline-edit");
        const toggleBtn = root.querySelector("#rev-edit-toggle");
        if (box) box.hidden = !state.editingInline;
        if (toggleBtn) toggleBtn.textContent = state.editingInline ? "Bearbeitung schließen" : "Bearbeiten (E)";
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        moveSelection(1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        moveSelection(-1);
      }
    } else if (state.subTab === "trash") {
      const activeTrashCard = state.trashCards.find((c) => c.id === state.trashSelectedId);
      if (!activeTrashCard) return;
      if (e.code === "Space") {
        e.preventDefault();
        trashPreviewCtrl?.toggleReveal();
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        restoreCardsFromTrash([activeTrashCard.id]);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        moveTrashSelection(1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        moveTrashSelection(-1);
      }
    }
  };
  window.addEventListener("keydown", keyHandler);

  switchSubTab(state.subTab);
  refreshDuplicates();
  refreshTrash();
}
