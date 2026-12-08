import { mountAnkiPreview } from "../ankiPreview.js";
import { canonicalPairKey, scanAllDuplicates } from "../duplicateChecker.js";
import { getAuthState } from "../googleAuth.js";
import { commitMutation, getState } from "../storage.js";
import {
  CARD_STATUS_LABELS,
  escapeHtml,
  normalizeTag,
  normalizeTags,
  showToast,
} from "../utils.js";

export async function renderReview(root, ctx, params = {}) {
  const appState = getState();
  const modules = appState.modules.filter((m) => !m.archived);

  function collectTags() {
    const counts = new Map();
    for (const c of appState.cards) {
      if (c.status === "rejected") continue;
      for (const t of c.tags) counts.set(t, (counts.get(t) || 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  const state = {
    subTab: params.tab === "duplicates" ? "duplicates" : "queue",
    moduleId: params.moduleId ? String(params.moduleId) : "",
    status: appState.cards.some((c) => c.status === "draft") ? "draft" : "all",
    tag: "",
    search: "",
    klausurOnly: false,
    cards: [],
    selectedId: null,
    checkedIds: new Set(),
    editingInline: false,
    duplicates: [],
  };

  let previewCtrl = null;
  let keyHandler = null;
  ctx.setViewCleanup(() => {
    if (keyHandler) {
      window.removeEventListener("keydown", keyHandler);
      keyHandler = null;
    }
  });

  const allTags = collectTags();

  root.innerHTML = `
    <div class="view-head">
      <div>
        <h1>Karten prüfen &amp; Duplikate klären</h1>
        <p class="view-sub">Tastenkürzel im Review: Leertaste (Umdrehen), A (Freigeben), E (Bearbeiten), D (Verwerfen), Pfeile (Navigation).</p>
      </div>
      <div class="segmented">
        <button type="button" class="seg-item ${state.subTab === "queue" ? "active" : ""}" data-rev-tab="queue">Karten prüfen</button>
        <button type="button" class="seg-item ${state.subTab === "duplicates" ? "active" : ""}" data-rev-tab="duplicates">Duplikate <span id="rev-dup-pill" class="tabular">(0)</span></button>
      </div>
    </div>

    <div id="rev-pane-queue">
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
        <select class="select input-compact" id="rev-filter-status" style="width:155px;">
          <option value="draft" ${state.status === "draft" ? "selected" : ""}>Entwürfe</option>
          <option value="approved" ${state.status === "approved" ? "selected" : ""}>Freigegeben</option>
          <option value="exported" ${state.status === "exported" ? "selected" : ""}>Exportiert</option>
          <option value="rejected" ${state.status === "rejected" ? "selected" : ""}>Verworfen</option>
          <option value="all" ${state.status === "all" ? "selected" : ""}>Alle Status</option>
        </select>
        <select class="select input-compact" id="rev-filter-tag" style="width:175px;">
          <option value="">Alle Tags</option>
          ${allTags
            .map((t) => `<option value="${escapeHtml(t.tag)}">${escapeHtml(t.tag)} (${t.count})</option>`)
            .join("")}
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
          <button type="button" class="btn btn-danger btn-sm" id="rev-batch-reject">Verwerfen</button>
          <button type="button" class="btn-link" id="rev-batch-clear">Auswahl aufheben</button>
        </div>
      </div>

      <div class="review-split">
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
  `;

  function getFilteredCards() {
    const modById = new Map(appState.modules.map((m) => [m.id, m]));
    const docById = new Map(appState.documents.map((d) => [d.id, d]));

    return appState.cards
      .filter((c) => {
        if (state.moduleId && String(c.module_id) !== state.moduleId) return false;
        if (state.status !== "all" && c.status !== state.status) return false;
        if (state.klausurOnly && !c.klausurrelevant) return false;
        if (state.tag) {
          const tl = state.tag.toLowerCase();
          if (!c.tags.some((t) => t.toLowerCase() === tl || t.toLowerCase().startsWith(tl + "::"))) return false;
        }
        if (state.search.trim()) {
          const q = state.search.trim().toLowerCase();
          if (!`${c.front} ${c.back} ${c.extra || ""} ${c.tags.join(" ")}`.toLowerCase().includes(q)) return false;
        }
        return true;
      })
      .map((c) => {
        const mod = modById.get(c.module_id);
        const doc = docById.get(c.document_id);
        return {
          ...c,
          module_short: mod?.short_name || "",
          document_name: doc?.name || "",
          document_drive_id: doc?.drive_file_id || "",
        };
      });
  }

  function refreshQueue() {
    state.cards = getFilteredCards();
    if (!state.cards.some((c) => c.id === state.selectedId)) {
      state.selectedId = state.cards[0]?.id || null;
      state.editingInline = false;
    }
    renderQueueList();
    renderDetail();
    renderBatchBar();
  }

  function renderBatchBar() {
    const bar = root.querySelector("#rev-batch-bar");
    bar.hidden = state.checkedIds.size === 0;
    root.querySelector("#rev-batch-count").textContent = `${state.checkedIds.size} ausgewählt`;
  }

  function renderQueueList() {
    const listEl = root.querySelector("#rev-queue-list");
    root.querySelector("#rev-list-count").textContent = `${state.cards.length} Karten`;
    if (!state.cards.length) {
      listEl.innerHTML = `<div class="text-sm muted" style="padding:20px;text-align:center;">Keine Karten für diesen Filter gefunden.</div>`;
      return;
    }
    listEl.innerHTML = state.cards
      .map((c) => {
        const plain = (c.front || "").replace(/<[^>]+>/g, " ").replace(/\{\{c\d+::([^}:]+)(?:::[^}]+)?\}\}/g, "$1");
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
                ${escapeHtml(c.tags.slice(0, 3).join(" · "))}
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
      area.innerHTML = `<div class="surface-panel"><p class="muted">Wähle links eine Karte aus oder erstelle neue Karten im Karten-Studio.</p></div>`;
      return;
    }
    const idx = state.cards.findIndex((c) => c.id === card.id);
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
            <button type="button" class="btn btn-primary btn-sm" id="rev-approve">Freigeben (A)</button>
            <button type="button" class="btn btn-secondary btn-sm" id="rev-edit-toggle">${state.editingInline ? "Bearbeitung schließen" : "Bearbeiten (E)"}</button>
            <button type="button" class="btn btn-danger btn-sm" id="rev-reject">Verwerfen (D)</button>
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
      onJumpToSlide:
        card.document_drive_id && getAuthState().isSignedIn
          ? () => ctx.openDriveFileModal(card.document_name || "Vorlesung", card.document_drive_id, card.source_page || 1)
          : null,
    });

    area.querySelector("#rev-prev").addEventListener("click", () => moveSelection(-1));
    area.querySelector("#rev-next").addEventListener("click", () => moveSelection(1));
    area.querySelector("#rev-approve").addEventListener("click", () => setCardStatus(card.id, "approved", true));
    area.querySelector("#rev-reject").addEventListener("click", () => setCardStatus(card.id, "rejected", true));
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
      refreshQueue();
      refreshDuplicates();
      ctx.refreshShellBadges();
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

  function setCardStatus(cardId, newStatus, advance = false) {
    const target = appState.cards.find((c) => c.id === cardId);
    if (!target) return;
    if (newStatus === "approved" && !normalizeTags(target.tags).length) {
      return showToast("Karte hat keinen Tag und kann nicht freigegeben werden.", "error");
    }
    if (advance) {
      const curIdx = state.cards.findIndex((c) => c.id === cardId);
      const nextCard = state.cards[curIdx + 1] || state.cards[curIdx - 1] || null;
      if (nextCard) state.selectedId = nextCard.id;
    }
    commitMutation((s) => {
      const c = s.cards.find((x) => x.id === cardId);
      if (c) {
        c.status = newStatus;
        c.updated_at = new Date().toISOString();
      }
    });
    showToast(newStatus === "approved" ? "Karte freigegeben." : "Karte verworfen.", "success");
    refreshQueue();
    refreshDuplicates();
    ctx.refreshShellBadges();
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
                    <button type="button" class="btn btn-secondary btn-sm" data-dup-action="reject-b" data-idx="${idx}">Karte A behalten (#${pair.card_b.id} verwerfen)</button>
                    <button type="button" class="btn btn-secondary btn-sm" data-dup-action="reject-a" data-idx="${idx}">Karte B behalten (#${pair.card_a.id} verwerfen)</button>
                  `
                  : `<button type="button" class="btn btn-danger btn-sm" data-dup-action="reject-a" data-idx="${idx}">Entwurf #${pair.card_a.id} verwerfen</button>`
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
        commitMutation((s) => {
          if (action === "reject-a") {
            const c = s.cards.find((x) => x.id === pair.card_a.id);
            if (c) c.status = "rejected";
          } else if (action === "reject-b") {
            const c = s.cards.find((x) => x.id === pair.card_b.id);
            if (c) c.status = "rejected";
          } else if (action === "dismiss") {
            const pk = canonicalPairKey(pair.key_a, pair.key_b);
            if (!s.dismissedPairs.includes(pk)) s.dismissedPairs.push(pk);
          }
        });
        showToast("Duplikat Status aktualisiert.", "success");
        refreshDuplicates();
        refreshQueue();
        ctx.refreshShellBadges();
      });
    });
  }

  function switchSubTab(tab) {
    state.subTab = tab;
    root.querySelectorAll("[data-rev-tab]").forEach((b) => b.classList.toggle("active", b.dataset.revTab === tab));
    root.querySelector("#rev-pane-queue").hidden = tab !== "queue";
    root.querySelector("#rev-pane-duplicates").hidden = tab !== "duplicates";
  }

  root.querySelectorAll("[data-rev-tab]").forEach((btn) => {
    btn.addEventListener("click", () => switchSubTab(btn.dataset.revTab));
  });
  root.querySelector("#rev-filter-mod").addEventListener("change", (e) => {
    state.moduleId = e.target.value;
    refreshQueue();
  });
  root.querySelector("#rev-filter-status").addEventListener("change", (e) => {
    state.status = e.target.value;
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
    commitMutation((s) => {
      s.cards.forEach((c) => {
        if (state.checkedIds.has(c.id) && normalizeTags(c.tags).length) c.status = "approved";
      });
    });
    showToast(`${state.checkedIds.size} Karten freigegeben.`, "success");
    state.checkedIds.clear();
    refreshQueue();
    ctx.refreshShellBadges();
  });
  root.querySelector("#rev-batch-reject").addEventListener("click", () => {
    commitMutation((s) => {
      s.cards.forEach((c) => {
        if (state.checkedIds.has(c.id)) c.status = "rejected";
      });
    });
    showToast(`${state.checkedIds.size} Karten verworfen.`, "success");
    state.checkedIds.clear();
    refreshQueue();
    refreshDuplicates();
    ctx.refreshShellBadges();
  });
  root.querySelector("#rev-batch-addtag").addEventListener("click", () => {
    const clean = normalizeTag(root.querySelector("#rev-batch-tag-input").value);
    if (!clean) return showToast("Bitte einen Tag eingeben.", "error");
    commitMutation((s) => {
      s.cards.forEach((c) => {
        if (state.checkedIds.has(c.id)) c.tags = normalizeTags([...c.tags, clean]);
      });
    });
    root.querySelector("#rev-batch-tag-input").value = "";
    showToast(`Tag '${clean}' zu ${state.checkedIds.size} Karten hinzugefügt.`, "success");
    refreshQueue();
  });

  keyHandler = (e) => {
    if (state.subTab !== "queue") return;
    const tagName = (document.activeElement?.tagName || "").toUpperCase();
    if (["INPUT", "TEXTAREA", "SELECT"].includes(tagName)) return;
    const card = currentCard();
    if (!card) return;
    if (e.code === "Space") {
      e.preventDefault();
      previewCtrl?.toggleReveal();
    } else if (e.key === "a" || e.key === "A") {
      e.preventDefault();
      setCardStatus(card.id, "approved", true);
    } else if (e.key === "d" || e.key === "D") {
      e.preventDefault();
      setCardStatus(card.id, "rejected", true);
    } else if (e.key === "e" || e.key === "E") {
      e.preventDefault();
      state.editingInline = !state.editingInline;
      const box = root.querySelector("#rev-inline-edit");
      if (box) box.hidden = !state.editingInline;
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      moveSelection(1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      moveSelection(-1);
    }
  };
  window.addEventListener("keydown", keyHandler);

  switchSubTab(state.subTab);
  refreshQueue();
  refreshDuplicates();
}
