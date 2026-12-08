import { exportCardsToAnkiText, parseAnkiText } from "../ankiParser.js";
import { exportCardsToApkgBlob, parseApkgArrayBuffer } from "../apkgEngine.js";
import { checkCandidate } from "../duplicateChecker.js";
import { lintCard } from "../qualityLinter.js";
import { commitMutation, getState, replaceEntireState } from "../storage.js";
import {
  escapeHtml,
  formatDateDe,
  generateAnkiGuid,
  normalizeTags,
  showToast,
  triggerDownload,
} from "../utils.js";

export async function renderImporter(root, ctx, params = {}) {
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

  const tags = collectTags();
  const exportState = {
    moduleId: params.moduleId ? String(params.moduleId) : "",
    tag: "",
    includeApproved: true,
    includeDraft: false,
    includeExported: false,
  };

  root.innerHTML = `
    <div class="view-head">
      <div>
        <h1>Anki Pakete exportieren &amp; Decks importieren</h1>
        <p class="view-sub">Erzeuge fertige .apkg Pakete direkt im Browser oder lade bestehende Decks für den Duplikat Check.</p>
      </div>
      <div style="display:flex;gap:12px;align-items:center;">
        <button type="button" class="btn btn-secondary btn-sm" id="btn-backup-dl">Backup speichern (.json)</button>
        <label class="btn-link" style="cursor:pointer;">Backup laden<input type="file" id="btn-backup-up" accept="application/json" hidden /></label>
      </div>
    </div>

    <div class="grid-2" style="align-items:start;">
      <section class="surface-panel">
        <div style="display:flex;justify-content:space-between;align-items:baseline;gap:10px;margin-bottom:14px;">
          <h2>Anki .apkg Export</h2>
          <span class="text-sm status-approved tabular" id="exp-count-badge">0 Karten</span>
        </div>

        <div class="grid-2" style="margin-bottom:12px;">
          <div>
            <label class="field-label" for="exp-module">Modul filtern</label>
            <select class="select input-compact" id="exp-module">
              <option value="">Alle Module</option>
              ${modules
                .map(
                  (m) =>
                    `<option value="${m.id}" ${String(m.id) === exportState.moduleId ? "selected" : ""}>${escapeHtml(m.short_name)}: ${escapeHtml(m.name)}</option>`
                )
                .join("")}
            </select>
          </div>
          <div>
            <label class="field-label" for="exp-tag">Nach Tag filtern</label>
            <select class="select input-compact" id="exp-tag">
              <option value="">Alle Tags</option>
              ${tags.map((t) => `<option value="${escapeHtml(t.tag)}">${escapeHtml(t.tag)} (${t.count})</option>`).join("")}
            </select>
          </div>
        </div>

        <div style="margin-bottom:12px;">
          <label class="field-label">Status für Export auswählen</label>
          <div style="display:flex;gap:16px;flex-wrap:wrap;" class="text-sm">
            <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
              <input type="checkbox" id="exp-st-approved" checked />
              <span>Freigegeben</span>
            </label>
            <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
              <input type="checkbox" id="exp-st-draft" />
              <span>Entwürfe mitnehmen</span>
            </label>
            <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
              <input type="checkbox" id="exp-st-exported" />
              <span>Bereits exportierte erneut</span>
            </label>
          </div>
        </div>

        <div class="grid-2" style="margin-bottom:14px;">
          <div>
            <label class="field-label" for="exp-filename">Dateiname (optional)</label>
            <input class="input input-compact" id="exp-filename" placeholder="z. B. TIM_Kapitel2.apkg" />
          </div>
          <div style="display:flex;align-items:flex-end;padding-bottom:6px;">
            <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;" class="text-sm">
              <input type="checkbox" id="exp-mark-exported" checked />
              <span>Danach als exportiert markieren</span>
            </label>
          </div>
        </div>

        <div id="exp-preview-summary" class="surface-tint text-sm" style="margin-bottom:14px;"></div>

        <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;">
          <button type="button" class="btn btn-primary" id="btn-download-apkg">.apkg herunterladen</button>
          <button type="button" class="btn-link" id="btn-download-txt">Stattdessen als .txt speichern</button>
        </div>

        <div class="section-block" style="margin-top:22px;padding-top:16px;">
          <h3 style="margin-bottom:8px;">Letzte Exporte</h3>
          <div id="exp-history-list" class="line-list"></div>
        </div>
      </section>

      <section class="composer-stack">
        <div class="surface-panel">
          <h2 style="margin-bottom:4px;">Skill Text oder CSV importieren</h2>
          <p class="text-sm muted" style="margin-bottom:14px;">Importiert Ausgaben deines Anki Skills mit vorheriger Qualitäts- und Duplikatprüfung.</p>

          <div class="grid-2" style="margin-bottom:10px;">
            <div>
              <label class="field-label" for="imp-module">Modul zuordnen</label>
              <select class="select input-compact" id="imp-module">
                <option value="">Automatisch oder kein Modul</option>
                ${modules.map((m) => `<option value="${m.id}">${escapeHtml(m.short_name)}: ${escapeHtml(m.name)}</option>`).join("")}
              </select>
            </div>
            <div>
              <label class="field-label" for="imp-doc">Dokument zuordnen</label>
              <select class="select input-compact" id="imp-doc">
                <option value="">Optionales Dokument wählen…</option>
              </select>
            </div>
          </div>

          <div class="grid-2" style="margin-bottom:10px;">
            <div>
              <label class="field-label" for="imp-default-tags">Standard Tags</label>
              <input class="input input-compact" id="imp-default-tags" placeholder="z. B. tim::ch02" />
            </div>
            <div>
              <label class="field-label" for="imp-file-txt">Oder .txt/.csv Datei wählen</label>
              <input type="file" class="input input-compact" id="imp-file-txt" accept=".txt,.csv,.md" />
            </div>
          </div>

          <div style="margin-bottom:12px;">
            <label class="field-label" for="imp-raw-text">Anki Text einfügen</label>
            <textarea class="textarea code-text" id="imp-raw-text" rows="5" placeholder="#separator:Semicolon&#10;#html:true&#10;#notetype column:1&#10;#tags:tim::ch02&#10;Basic;Frage;Antwort" style="font-size:0.8125rem;"></textarea>
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
            <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;" class="text-sm">
              <input type="checkbox" id="imp-skip-dups" checked />
              <span>Hohe Duplikate (ab 72%) überspringen</span>
            </label>
            <div style="display:flex;gap:10px;align-items:center;">
              <button type="button" class="btn btn-secondary btn-sm" id="btn-imp-preview">Vorschau prüfen</button>
              <button type="button" class="btn btn-primary btn-sm" id="btn-imp-commit">Karten importieren</button>
            </div>
          </div>

          <div id="imp-preview-area" style="margin-top:14px;"></div>
        </div>

        <div class="surface-panel">
          <div style="display:flex;justify-content:space-between;align-items:baseline;gap:10px;margin-bottom:6px;">
            <h2>Bestehende .apkg Datei einlesen</h2>
            <span class="text-sm muted tabular" id="imp-baseline-badge">${appState.baselineCards.length} Referenzkarten</span>
          </div>
          <p class="text-sm muted" style="margin-bottom:12px;">Prüft neue Entwürfe gegen deine bisherigen Anki Decks oder übernimmt Karten direkt zur Überarbeitung.</p>

          <div class="grid-2" style="margin-bottom:12px;">
            <div>
              <label class="field-label" for="apkg-mode">Import Modus</label>
              <select class="select input-compact" id="apkg-mode">
                <option value="baseline">Als Duplikat Referenz speichern</option>
                <option value="cards">Als bearbeitbare Entwürfe laden</option>
              </select>
            </div>
            <div>
              <label class="field-label" for="apkg-module">Modul (bei Entwürfen)</label>
              <select class="select input-compact" id="apkg-module">
                <option value="">Kein Modul</option>
                ${modules.map((m) => `<option value="${m.id}">${escapeHtml(m.short_name)}</option>`).join("")}
              </select>
            </div>
          </div>

          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
            <input type="file" class="input input-compact" id="apkg-file-input" accept=".apkg" style="flex:1;" />
            <button type="button" class="btn btn-secondary btn-sm" id="btn-apkg-upload">.apkg einlesen</button>
          </div>
        </div>
      </section>
    </div>
  `;

  function matchingExportCards() {
    const allowed = new Set();
    if (exportState.includeApproved) allowed.add("approved");
    if (exportState.includeDraft) allowed.add("draft");
    if (exportState.includeExported) allowed.add("exported");

    return getState().cards.filter((c) => {
      if (!allowed.has(c.status)) return false;
      if (exportState.moduleId && String(c.module_id) !== exportState.moduleId) return false;
      if (exportState.tag) {
        const tl = exportState.tag.toLowerCase();
        if (!c.tags.some((t) => t.toLowerCase() === tl || t.toLowerCase().startsWith(tl + "::"))) return false;
      }
      return true;
    });
  }

  function renderExportHistory() {
    const list = getState().exportHistory || [];
    const el = root.querySelector("#exp-history-list");
    el.innerHTML = list.length
      ? list
          .slice(0, 8)
          .map(
            (ex) => `
          <div class="line-row text-sm">
            <span>${escapeHtml(ex.filename)}</span>
            <span class="muted tabular">${ex.card_count} Karten · ${formatDateDe(ex.created_at)}</span>
          </div>`
          )
          .join("")
      : `<p class="text-sm muted">Noch keine Exporte protokolliert.</p>`;
  }

  function updateExportSummary() {
    const matched = matchingExportCards();
    const untagged = matched.filter((c) => !normalizeTags(c.tags).length);
    const badge = root.querySelector("#exp-count-badge");
    badge.textContent = `${matched.length} Karten`;
    badge.className = `text-sm tabular ${matched.length > 0 ? "status-approved" : "muted"}`;

    const sumEl = root.querySelector("#exp-preview-summary");
    if (!matched.length) {
      sumEl.innerHTML = `<span class="muted">Keine Karten entsprechen diesen Filtern. Gebe zuerst Entwürfe im Review frei oder aktiviere Entwürfe.</span>`;
      root.querySelector("#btn-download-apkg").disabled = true;
      root.querySelector("#btn-download-txt").disabled = true;
      renderExportHistory();
      return;
    }

    const decks = Array.from(new Set(matched.map((c) => c.deck_name || "Master")));
    const clozeCount = matched.filter((c) => c.note_type === "Cloze").length;
    const basicCount = matched.length - clozeCount;

    sumEl.innerHTML = `
      <div><strong>${matched.length} Karten bereit</strong> (${basicCount} Basic, ${clozeCount} Cloze) · Decks: ${escapeHtml(decks.join(", "))}</div>
      ${
        untagged.length
          ? `<div class="status-danger" style="margin-top:4px;">${untagged.length} Karte(n) ohne Tag gefunden. Bitte zuerst im Review taggen.</div>`
          : `<div class="status-approved" style="margin-top:4px;">Alle ausgewählten Karten sind vollständig getaggt.</div>`
      }
    `;
    root.querySelector("#btn-download-apkg").disabled = untagged.length > 0;
    root.querySelector("#btn-download-txt").disabled = untagged.length > 0;
    renderExportHistory();
  }

  function populateImpDocs() {
    const modId = root.querySelector("#imp-module").value;
    const docs = modId ? appState.documents.filter((d) => String(d.module_id) === modId) : appState.documents;
    const modById = new Map(appState.modules.map((m) => [m.id, m.short_name]));
    root.querySelector("#imp-doc").innerHTML =
      `<option value="">Optionales Dokument wählen…</option>` +
      docs
        .map(
          (d) =>
            `<option value="${d.id}">${escapeHtml(modById.get(d.module_id) || "")}: ${escapeHtml(d.name)} (${escapeHtml(d.suggested_tag)})</option>`
        )
        .join("");
  }

  root.querySelector("#exp-module").addEventListener("change", (e) => {
    exportState.moduleId = e.target.value;
    updateExportSummary();
  });
  root.querySelector("#exp-tag").addEventListener("change", (e) => {
    exportState.tag = e.target.value;
    updateExportSummary();
  });
  root.querySelector("#exp-st-approved").addEventListener("change", (e) => {
    exportState.includeApproved = e.target.checked;
    updateExportSummary();
  });
  root.querySelector("#exp-st-draft").addEventListener("change", (e) => {
    exportState.includeDraft = e.target.checked;
    updateExportSummary();
  });
  root.querySelector("#exp-st-exported").addEventListener("change", (e) => {
    exportState.includeExported = e.target.checked;
    updateExportSummary();
  });

  root.querySelector("#btn-download-apkg").addEventListener("click", async () => {
    const matched = matchingExportCards();
    if (!matched.length) return;
    const btn = root.querySelector("#btn-download-apkg");
    btn.disabled = true;
    btn.textContent = "Erzeuge .apkg…";
    try {
      const blob = await exportCardsToApkgBlob(matched, "Master");
      const stamp = new Date().toISOString().slice(0, 16).replace("T", "_").replace(":", "");
      let fname = root.querySelector("#exp-filename").value.trim() || `StudyAnki_Export_${stamp}.apkg`;
      if (!fname.toLowerCase().endsWith(".apkg")) fname += ".apkg";
      fname = fname.replace(/[^A-Za-z0-9._-]/g, "_");

      triggerDownload(fname, blob, "application/octet-stream");

      const markExported = root.querySelector("#exp-mark-exported").checked;
      const now = new Date().toISOString();
      const idSet = new Set(matched.map((c) => c.id));
      const docIds = new Set(matched.map((c) => c.document_id).filter(Boolean));

      commitMutation((s) => {
        if (markExported) {
          s.cards.forEach((c) => {
            if (idSet.has(c.id)) {
              c.status = "exported";
              c.exported_at = now;
              c.updated_at = now;
            }
          });
          s.documents.forEach((d) => {
            if (docIds.has(d.id) && ["offen", "in_arbeit", "karten_erstellt"].includes(d.status)) {
              d.status = "exportiert";
            }
          });
        }
        s.exportHistory.unshift({
          filename: fname,
          deck_filter: exportState.tag || (exportState.moduleId ? `Modul #${exportState.moduleId}` : "Alle ausgewählten"),
          card_count: matched.length,
          created_at: now,
        });
      });

      showToast(`.apkg heruntergeladen: ${fname}`, "success");
      ctx.refreshShellBadges();
      updateExportSummary();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = ".apkg herunterladen";
    }
  });

  root.querySelector("#btn-download-txt").addEventListener("click", () => {
    const matched = matchingExportCards();
    if (!matched.length) return;
    const txt = exportCardsToAnkiText(matched, "Master");
    const stamp = new Date().toISOString().slice(0, 10);
    triggerDownload(`StudyAnki_Export_${stamp}.txt`, txt, "text/plain;charset=utf-8");
    showToast(`.txt mit ${matched.length} Karten heruntergeladen.`, "success");
  });

  root.querySelector("#imp-module").addEventListener("change", () => {
    populateImpDocs();
    const mod = modules.find((m) => String(m.id) === root.querySelector("#imp-module").value);
    if (mod && !root.querySelector("#imp-default-tags").value.trim()) {
      root.querySelector("#imp-default-tags").value = `${mod.tag_prefix}::allgemein`;
    }
  });
  root.querySelector("#imp-doc").addEventListener("change", (e) => {
    const doc = appState.documents.find((d) => String(d.id) === e.target.value);
    if (doc) {
      root.querySelector("#imp-module").value = String(doc.module_id);
      root.querySelector("#imp-default-tags").value = doc.suggested_tag;
    }
  });
  root.querySelector("#imp-file-txt").addEventListener("change", async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    root.querySelector("#imp-raw-text").value = await f.text();
    showToast(`Datei '${f.name}' geladen. Klicke auf Vorschau prüfen.`, "info");
  });

  function runTextImport(commit) {
    const raw = root.querySelector("#imp-raw-text").value;
    if (!raw.trim()) return showToast("Bitte zuerst Anki Text einfügen oder Datei wählen.", "error");

    const modVal = root.querySelector("#imp-module").value;
    const docVal = root.querySelector("#imp-doc").value;
    const mod = modules.find((m) => String(m.id) === modVal);
    const doc = appState.documents.find((d) => String(d.id) === docVal);

    let defTags = normalizeTags(root.querySelector("#imp-default-tags").value);
    if (!defTags.length && doc?.suggested_tag) defTags = [doc.suggested_tag];
    else if (!defTags.length && mod) defTags = [`${mod.tag_prefix}::allgemein`];

    const defDeck = mod?.deck_name || "Master";
    const parsed = parseAnkiText(raw, defTags, defDeck);
    const curState = getState();
    const dismissed = new Set(curState.dismissedPairs || []);
    const skipDups = root.querySelector("#imp-skip-dups").checked;

    const previewItems = parsed.cards.map((item) => {
      const cardTags = item.tags.length ? item.tags : [...defTags];
      const enriched = { ...item, tags: cardTags };
      const lint = lintCard(enriched);
      const dups = checkCandidate(enriched, curState.cards, curState.baselineCards, dismissed, 0.58, 3);
      return {
        ...enriched,
        lint,
        duplicates: dups,
        has_high_duplicate: dups.some((m) => m.score >= 0.72),
      };
    });

    const area = root.querySelector("#imp-preview-area");
    if (!previewItems.length) {
      area.innerHTML = `<div class="lint-item lint-warning">Keine gültigen Kartenzeilen erkannt.</div>`;
      return;
    }

    area.innerHTML = `
      <div class="text-sm" style="margin-bottom:8px;">
        <strong>${previewItems.length} Karten erkannt</strong>
        ${parsed.warnings.length ? ` · <span class="status-draft">${escapeHtml(parsed.warnings.join(" | "))}</span>` : ""}
      </div>
      <div class="table-wrap" style="max-height:240px;overflow-y:auto;border:1px solid var(--border);border-radius:8px;">
        <table class="data-table">
          <thead><tr><th>Typ</th><th>Vorderseite</th><th>Tags</th><th>Prüfung</th></tr></thead>
          <tbody>
            ${previewItems
              .map(
                (it) => `<tr>
                <td>${escapeHtml(it.note_type)}</td>
                <td style="max-width:250px;">${escapeHtml((it.front || "").replace(/<[^>]+>/g, " ").slice(0, 90))}</td>
                <td class="muted">${escapeHtml(it.tags.join(" "))}</td>
                <td>${
                  it.has_high_duplicate
                    ? `<span class="semantic-pill pill-danger tabular">Duplikat (${Math.round(it.duplicates[0].score * 100)}%)</span>`
                    : it.lint.errors > 0
                      ? `<span class="semantic-pill pill-danger">Fehler</span>`
                      : `<span class="semantic-pill pill-success">OK</span>`
                }</td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    `;

    if (commit) {
      if (previewItems.some((it) => !it.tags.length)) {
        return showToast("Mindestens eine Karte hat keinen Tag. Bitte Modul wählen oder #tags: angeben.", "error");
      }
      let created = 0;
      let skipped = 0;
      const now = new Date().toISOString();
      commitMutation((s) => {
        for (const it of previewItems) {
          if (skipDups && it.has_high_duplicate) {
            skipped++;
            continue;
          }
          s.cards.unshift({
            id: s.nextIds.card++,
            anki_guid: generateAnkiGuid(),
            module_id: modVal ? Number(modVal) : null,
            document_id: docVal ? Number(docVal) : null,
            note_type: it.note_type,
            front: it.front,
            back: it.back,
            extra: it.extra || "",
            tags: it.tags,
            deck_name: it.deck_name || defDeck,
            source_page: it.source_page,
            klausurrelevant: Boolean(it.klausurrelevant),
            status: "draft",
            created_at: now,
            updated_at: now,
          });
          created++;
        }
        if (docVal && created > 0) {
          const d = s.documents.find((x) => x.id === Number(docVal));
          if (d && (d.status === "offen" || d.status === "in_arbeit")) d.status = "karten_erstellt";
        }
      });
      root.querySelector("#imp-raw-text").value = "";
      ctx.refreshShellBadges();
      updateExportSummary();
      showToast(`${created} Karten importiert (${skipped} Duplikate übersprungen).`, "success");
    }
  }

  root.querySelector("#btn-imp-preview").addEventListener("click", () => runTextImport(false));
  root.querySelector("#btn-imp-commit").addEventListener("click", () => runTextImport(true));

  root.querySelector("#btn-apkg-upload").addEventListener("click", async () => {
    const fileInput = root.querySelector("#apkg-file-input");
    const file = fileInput.files?.[0];
    if (!file) return showToast("Bitte eine .apkg Datei auswählen.", "error");
    try {
      const buf = await file.arrayBuffer();
      const parsed = await parseApkgArrayBuffer(buf);
      const mode = root.querySelector("#apkg-mode").value;
      const modVal = root.querySelector("#apkg-module").value;
      const mod = modules.find((m) => String(m.id) === modVal);
      const now = new Date().toISOString();

      commitMutation((s) => {
        if (mode === "baseline") {
          for (const c of parsed.cards) {
            s.baselineCards.push({
              id: s.nextIds.baseline++,
              source_name: file.name,
              note_type: c.note_type,
              front: c.front,
              back: c.back,
              tags: c.tags,
              deck_name: c.deck_name,
              created_at: now,
            });
          }
        } else {
          const fallbackTag = mod ? `${mod.tag_prefix}::import` : "anki::import";
          for (const c of parsed.cards) {
            const cTags = normalizeTags([...(c.tags || []), ...(c.tags?.length ? [] : [fallbackTag])]);
            s.cards.unshift({
              id: s.nextIds.card++,
              anki_guid: generateAnkiGuid(),
              module_id: modVal ? Number(modVal) : null,
              document_id: null,
              note_type: c.note_type,
              front: c.front,
              back: c.back,
              extra: c.extra || "",
              tags: cTags.length ? cTags : [fallbackTag],
              deck_name: c.deck_name || mod?.deck_name || "Master",
              source_page: c.source_page,
              klausurrelevant: Boolean(c.klausurrelevant),
              status: "draft",
              created_at: now,
              updated_at: now,
            });
          }
        }
      });

      fileInput.value = "";
      root.querySelector("#imp-baseline-badge").textContent = `${getState().baselineCards.length} Referenzkarten`;
      ctx.refreshShellBadges();
      updateExportSummary();
      showToast(
        mode === "baseline"
          ? `${parsed.total} Karten aus '${file.name}' als Duplikat Referenz gespeichert.`
          : `${parsed.total} Karten aus '${file.name}' als Entwürfe importiert.`,
        "success"
      );
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  root.querySelector("#btn-backup-dl").addEventListener("click", () => {
    const stamp = new Date().toISOString().slice(0, 10);
    triggerDownload(`StudyAnki_Backup_${stamp}.json`, JSON.stringify(getState(), null, 2), "application/json");
    showToast("Backup heruntergeladen.", "success");
  });

  root.querySelector("#btn-backup-up").addEventListener("change", async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const parsed = JSON.parse(await f.text());
      if (!Array.isArray(parsed.modules) || !Array.isArray(parsed.cards)) {
        throw new Error("Ungültiges Backup Format.");
      }
      replaceEntireState(parsed);
      ctx.refreshShellBadges();
      renderImporter(root, ctx, params);
      showToast("Backup wiederhergestellt.", "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  populateImpDocs();
  updateExportSummary();
}
