import { scanAllDuplicates } from "../duplicateChecker.js";
import { getAuthState } from "../googleAuth.js";
import { computeModuleStats } from "../planner.js";
import { commitMutation, getLocalConfig, getState } from "../storage.js";
import { driveViewUrl, escapeHtml, formatDateDe, showToast } from "../utils.js";

export async function renderDashboard(root, ctx) {
  const state = getState();
  const cfg = getLocalConfig();
  const auth = getAuthState();
  const modules = computeModuleStats(state);
  const activeModules = modules.filter((m) => !m.archived);

  const activeCards = state.cards.filter((c) => c.status !== "rejected");
  const drafts = activeCards.filter((c) => c.status === "draft");
  const approved = activeCards.filter((c) => c.status === "approved");
  const exported = activeCards.filter((c) => c.status === "exported");
  const demoCards = activeCards.filter((c) => c.tags.some((t) => t.toLowerCase() === "beispiel"));

  const dismissedSet = new Set(state.dismissedPairs || []);
  const dupPairs = scanAllDuplicates(activeCards, state.baselineCards, dismissedSet, 0.58);

  const totalRelDocs = activeModules.reduce((acc, m) => acc + m.relevant_documents, 0);
  const totalDoneDocs = activeModules.reduce((acc, m) => acc + m.processed_documents, 0);

  const nextExam = activeModules
    .filter((m) => m.days_until_exam !== null && m.days_until_exam >= 0)
    .sort((a, b) => a.days_until_exam - b.days_until_exam)[0];

  root.innerHTML = `
    <div class="view-head">
      <div>
        <h1>Dein Studienüberblick</h1>
        <p class="view-sub">Alle Mastermodule, Google Drive Vorlesungen und Anki Kartenentwürfe an einem Ort.</p>
      </div>
      <button class="btn btn-primary" id="dash-go-export">Anki Paket exportieren (.apkg)</button>
    </div>

    ${
      !auth.isSignedIn
        ? `<div class="notice-strip notice-accent">
            <div class="prose-cap">
              <strong>${cfg.googleClientId ? "Google Drive verbinden" : "Google Drive Sync einrichten"}</strong>
              <p class="text-sm muted" style="margin-top:2px;">
                ${
                  cfg.googleClientId
                    ? "Melde dich mit deinem Google Konto an, um Vorlesungs PDFs direkt im Browser zu öffnen und deine Karten im versteckten App Ordner zu sichern."
                    : "Hinterlege einmalig deine Google OAuth Client ID unter Einstellungen, um Drive PDFs direkt zu laden und deine Karten automatisch in Google Drive zu speichern."
                }
              </p>
            </div>
            <button class="btn btn-secondary btn-sm" id="dash-oauth-btn">${cfg.googleClientId ? "Mit Google anmelden" : "Einrichtung öffnen"}</button>
          </div>`
        : ""
    }

    <section class="metrics-strip" aria-label="Kennzahlen">
      <div class="metric-cell">
        <div class="metric-label">Offene Entwürfe</div>
        <div class="metric-value">${drafts.length}</div>
        <div class="metric-note tabular">${activeCards.length} aktive Karten gesamt</div>
      </div>
      <div class="metric-cell">
        <div class="metric-label">Bereit für Anki</div>
        <div class="metric-value" style="color:var(--success)">${approved.length}</div>
        <div class="metric-note tabular">${exported.length} bereits exportiert</div>
      </div>
      <div class="metric-cell">
        <div class="metric-label">Duplikat Hinweise</div>
        <div class="metric-value" style="color:${dupPairs.length > 0 ? "var(--danger)" : "var(--ink)"}">${dupPairs.length}</div>
        <div class="metric-note tabular">${state.baselineCards.length} Anki Referenzkarten</div>
      </div>
      <div class="metric-cell">
        <div class="metric-label">Nächste Klausur</div>
        <div class="metric-value">${nextExam ? `${nextExam.days_until_exam} Tage` : "Offen"}</div>
        <div class="metric-note">${nextExam ? `${escapeHtml(nextExam.short_name)} (${formatDateDe(nextExam.exam_date)})` : "Termine im Lernplaner setzen"}</div>
      </div>
    </section>

    ${
      demoCards.length > 0
        ? `<div class="notice-strip">
            <div class="text-sm">
              <strong>${demoCards.length} Beispielkarten geladen</strong>
              <span class="muted"> (Multi-Cloze, empirische Studie und Duplikat-Beispiel aus deinem Skill).</span>
            </div>
            <div style="display:flex;gap:14px;align-items:center;">
              <button class="btn-link" id="dash-go-review">Im Review prüfen</button>
              <button class="btn btn-ghost btn-sm" id="dash-remove-demo">Beispielkarten entfernen</button>
            </div>
          </div>`
        : ""
    }

    ${
      dupPairs.length > 0
        ? `<div class="notice-strip notice-warning">
            <div class="text-sm">
              <strong>${dupPairs.length === 1 ? "1 mögliches Duplikat erkannt:" : `${dupPairs.length} mögliche Duplikate erkannt:`}</strong>
              <span class="muted"> Bereinige doppelte Karten vor dem Export nach Anki.</span>
            </div>
            <button class="btn-link" id="dash-go-dups">Duplikate prüfen</button>
          </div>`
        : ""
    }

    <section>
      <div class="section-head">
        <div>
          <h2>Deine Mastermodule</h2>
          <p class="text-sm muted tabular">${totalDoneDocs} von ${totalRelDocs} relevanten Dokumenten verarbeitet (${activeModules.length} aktive Module)</p>
        </div>
        <button class="btn-link" id="dash-go-planner">Klausurtermine &amp; Lernplan öffnen</button>
      </div>

      <div class="modules-grid">
        ${activeModules
          .map((m) => {
            const examLabel =
              m.days_until_exam === null
                ? "Kein Termin"
                : m.days_until_exam < 0
                  ? "Geschrieben"
                  : m.days_until_exam <= 14
                    ? `In ${m.days_until_exam} Tagen`
                    : `${formatDateDe(m.exam_date)} (${m.days_until_exam} Tage)`;
            const examClass =
              m.days_until_exam !== null && m.days_until_exam >= 0 && m.days_until_exam <= 14
                ? "status-danger"
                : "muted";

            return `
              <article class="module-item">
                <div class="module-title-row">
                  <div style="min-width:0;">
                    <h3>
                      <span class="module-swatch" style="background:${escapeHtml(m.color)}"></span>
                      ${escapeHtml(m.name)}
                    </h3>
                    <div class="text-sm muted" style="margin-top:3px;">
                      Tag: ${escapeHtml(m.tag_prefix)}:: · Deck: ${escapeHtml(m.deck_name)}
                    </div>
                  </div>
                  <span class="text-sm tabular ${examClass}" style="white-space:nowrap;font-weight:600;">${examLabel}</span>
                </div>

                <div>
                  <div style="display:flex;justify-content:space-between;margin-bottom:6px;" class="text-sm">
                    <span class="muted">Stoffabdeckung</span>
                    <span class="tabular" style="font-weight:600;">${m.coverage_pct}% (${m.processed_documents}/${m.relevant_documents})</span>
                  </div>
                  <div class="progress-track">
                    <div class="progress-fill" style="width:${m.coverage_pct}%;background:${escapeHtml(m.color)}"></div>
                  </div>
                </div>

                <div class="text-sm muted tabular">
                  ${m.cards_total} Karten (${m.cards_draft} Entwurf, ${m.cards_approved} bereit) · ${m.lecture_count} Vorlesungen · ${m.reading_count} Literatur
                </div>

                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding-top:4px;">
                  <button class="btn btn-primary btn-sm" data-open-studio="${m.id}">Im Studio öffnen</button>
                  <button class="btn-link" data-open-review="${m.id}">Review (${m.cards_draft})</button>
                </div>
              </article>
            `;
          })
          .join("")}
      </div>
    </section>

    <section class="section-block grid-2">
      <div>
        <div class="section-head">
          <h2>Studienunterlagen aus Google Drive</h2>
          <span class="text-sm muted">Master Ordner</span>
        </div>
        <div class="line-list">
          ${(state.uniFiles || [])
            .map(
              (f) => `
            <div class="line-row">
              <span class="text-sm" style="font-weight:500;">${escapeHtml(f.name)}</span>
              <div style="display:flex;gap:12px;align-items:center;">
                ${auth.isSignedIn ? `<button class="btn-link" data-view-uni-id="${escapeHtml(f.drive_file_id)}" data-view-uni-name="${escapeHtml(f.name)}">Vorschau</button>` : ""}
                <a class="btn-link" href="${driveViewUrl(f.drive_file_id)}" target="_blank" rel="noopener noreferrer">In Drive öffnen</a>
              </div>
            </div>`
            )
            .join("")}
        </div>
      </div>

      <div>
        <div class="section-head">
          <h2>Letzte .apkg Exporte</h2>
          <button class="btn-link" id="dash-go-importer">Zum Export Center</button>
        </div>
        ${
          state.exportHistory && state.exportHistory.length
            ? `<div class="line-list">
                ${state.exportHistory
                  .slice(0, 6)
                  .map(
                    (ex) => `
                  <div class="line-row">
                    <div>
                      <div class="text-sm" style="font-weight:500;">${escapeHtml(ex.filename)}</div>
                      <div class="text-sm subtle">${escapeHtml(ex.deck_filter)}</div>
                    </div>
                    <span class="text-sm muted tabular">${ex.card_count} Karten</span>
                  </div>`
                  )
                  .join("")}
              </div>`
            : `<p class="text-sm muted">Noch kein .apkg Export durchgeführt. Freigegebene Karten lassen sich direkt im Browser als Anki Paket erzeugen.</p>`
        }
      </div>
    </section>
  `;

  root.querySelector("#dash-go-export")?.addEventListener("click", () => ctx.navigate("importer"));
  root.querySelector("#dash-oauth-btn")?.addEventListener("click", () => {
    if (cfg.googleClientId) ctx.triggerGoogleSignIn();
    else ctx.navigate("settings");
  });
  root.querySelectorAll("[data-open-studio]").forEach((btn) => {
    btn.addEventListener("click", () => ctx.navigate("studio", { moduleId: Number(btn.dataset.openStudio) }));
  });
  root.querySelectorAll("[data-open-review]").forEach((btn) => {
    btn.addEventListener("click", () => ctx.navigate("review", { moduleId: Number(btn.dataset.openReview) }));
  });
  root.querySelectorAll("[data-view-uni-id]").forEach((btn) => {
    btn.addEventListener("click", () => ctx.openDriveFileModal(btn.dataset.viewUniName, btn.dataset.viewUniId));
  });

  root.querySelector("#dash-go-review")?.addEventListener("click", () => ctx.navigate("review"));
  root.querySelector("#dash-go-dups")?.addEventListener("click", () => ctx.navigate("review", { tab: "duplicates" }));
  root.querySelector("#dash-go-planner")?.addEventListener("click", () => ctx.navigate("planner"));
  root.querySelector("#dash-go-importer")?.addEventListener("click", () => ctx.navigate("importer"));
  root.querySelector("#dash-remove-demo")?.addEventListener("click", () => {
    let removed = 0;
    commitMutation((s) => {
      const before = s.cards.length;
      s.cards = s.cards.filter((c) => !c.tags.some((t) => t.toLowerCase() === "beispiel"));
      removed = before - s.cards.length;
    });
    showToast(`${removed} Beispielkarten entfernt.`, "success");
    ctx.refreshShellBadges();
    renderDashboard(root, ctx);
  });
}
