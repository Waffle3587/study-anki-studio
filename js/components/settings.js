import { getAuthState } from "../googleAuth.js";
import { SEED_DATA } from "../seedData.js";
import {
  clearPdfCache,
  commitMutation,
  createInitialState,
  getActiveSkillMarkdown,
  getLocalConfig,
  getPdfCacheStats,
  getState,
  pushStateToDriveNow,
  replaceEntireState,
  saveLocalConfig,
} from "../storage.js";
import { escapeHtml, showToast } from "../utils.js";

export async function renderSettings(root, ctx) {
  const cfg = getLocalConfig();
  const auth = getAuthState();
  const state = getState();
  const cacheStats = await getPdfCacheStats();
  const cacheMb = (cacheStats.totalBytes / (1024 * 1024)).toFixed(1);
  const currentOrigin = window.location.origin;
  const activeSkill = getActiveSkillMarkdown();
  const isCustomSkill = Boolean(cfg.customSkillMarkdown && cfg.customSkillMarkdown.trim());

  root.innerHTML = `
    <div class="view-head">
      <div>
        <h1>Einstellungen, Google Drive &amp; Skill</h1>
        <p class="view-sub">Verbinde Google OAuth für deinen privaten Cloud Speicher, verwalte Tag Präfixe und prüfe die aktiven Anki Regeln.</p>
      </div>
      <button type="button" class="btn btn-secondary btn-sm" id="btn-reset-app">Demo Daten zurücksetzen</button>
    </div>

    <div class="composer-stack">
      <div class="grid-2">
        <section class="surface-panel">
          <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px;">
            <h2>Optional: Google Cloud Sync</h2>
            <span class="text-sm ${auth.isSignedIn ? "status-approved" : "muted"}">${auth.isSignedIn ? "Verbunden" : "Nicht nötig"}</span>
          </div>
          <p class="text-sm muted" style="margin-bottom:14px;">
            Google Drive Vorschauen und lokale PDF Uploads funktionieren auch direkt ohne Google Cloud Console. Optional ermöglicht eine eigene OAuth Client ID automatisches Cloud Sync zwischen Geräten.
          </p>

          <div style="display:flex;flex-direction:column;gap:12px;">
            <div>
              <label class="field-label" for="set-client-id">Google OAuth 2.0 Web Client ID</label>
              <input class="input input-compact" id="set-client-id" value="${escapeHtml(cfg.googleClientId)}" placeholder="1234567890-abc....apps.googleusercontent.com" />
            </div>

            <div class="surface-tint text-sm">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                <span>Aktuelle App URL (Origin): <strong>${escapeHtml(currentOrigin)}</strong></span>
                <button type="button" class="btn-link" id="btn-copy-origin">Origin kopieren</button>
              </div>
              <div class="subtle" style="margin-top:4px;">
                Diese URL trägst du in der Google Cloud Console unter Autorisierte JavaScript Quellen ein.
              </div>
            </div>

            <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;">
              <button type="button" class="btn btn-primary btn-sm" id="btn-save-oauth">Client ID speichern</button>
              ${
                auth.isSignedIn
                  ? `<button type="button" class="btn btn-secondary btn-sm" id="btn-force-sync">Drive jetzt synchronisieren</button>
                     <button type="button" class="btn-link" id="btn-do-logout">Abmelden</button>`
                  : `<button type="button" class="btn-link" id="btn-do-signin">Mit Google anmelden</button>`
              }
            </div>

            <details style="border-top:1px solid var(--border);padding-top:12px;">
              <summary style="cursor:pointer;font-weight:600;" class="text-sm">Anleitung: Google OAuth Client ID einmalig anlegen</summary>
              <ol class="step-list text-sm" style="margin-top:10px;">
                <li>Öffne console.cloud.google.com und lege ein neues Projekt an (z. B. StudyAnki).</li>
                <li>Aktiviere unter APIs &amp; Dienste die Google Drive API.</li>
                <li>Konfiguriere den OAuth Zustimmungsbildschirm als Extern und füge dich selbst als Testnutzer hinzu.</li>
                <li>Erstelle unter Clients eine neue Webanwendung.</li>
                <li>Trage unter Autorisierte JavaScript Quellen exakt ${escapeHtml(currentOrigin)} ein.</li>
                <li>Kopiere die Client ID hier oben in das Feld und klicke auf Speichern.</li>
              </ol>
            </details>
          </div>
        </section>

        <section class="surface-panel">
          <h2 style="margin-bottom:14px;">Drive Ordner, Cache &amp; optionale KI</h2>

          <div style="display:flex;flex-direction:column;gap:12px;">
            <div>
              <label class="field-label" for="set-gn-id">Ordner ID GoodNotes Master</label>
              <input class="input input-compact" id="set-gn-id" value="${escapeHtml(cfg.goodnotesMasterFolderId)}" />
            </div>
            <div>
              <label class="field-label" for="set-uni-id">Ordner ID 1. Uni Master</label>
              <input class="input input-compact" id="set-uni-id" value="${escapeHtml(cfg.uniMasterFolderId)}" />
            </div>

            <div class="surface-tint text-sm" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <span class="tabular">Offline PDF Cache: <strong>${cacheStats.count} PDFs</strong> (${cacheMb} MB)</span>
              <button type="button" class="btn-link" id="btn-clear-cache">Cache leeren</button>
            </div>

            <div style="border-top:1px solid var(--border);padding-top:12px;">
              <label class="field-label" for="set-gemini-key">Optionaler Gemini API Key (direkte PDF Analyse)</label>
              <div class="grid-2">
                <input type="password" class="input input-compact" id="set-gemini-key" value="${escapeHtml(cfg.geminiApiKey)}" placeholder="AIza… (optional)" />
                <input class="input input-compact" id="set-gemini-model" value="${escapeHtml(cfg.geminiModel)}" placeholder="gemini-2.5-flash" />
              </div>
            </div>

            <div style="display:flex;justify-content:flex-end;">
              <button type="button" class="btn btn-primary btn-sm" id="btn-save-other">Ordner &amp; KI speichern</button>
            </div>
          </div>
        </section>
      </div>

      <section class="surface-panel">
        <div class="section-head">
          <div>
            <h2>Modul Tagging &amp; Anki Decks</h2>
            <p class="text-sm muted">Standard Präfixe und Ziel Decks für alle synchronisierten Google Drive Module.</p>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Modul</th>
                <th>Kürzel</th>
                <th>Tag Präfix</th>
                <th>Anki Deck</th>
                <th>Ziel / VL</th>
                <th>Farbe</th>
                <th>Archiv</th>
              </tr>
            </thead>
            <tbody>
              ${state.modules
                .map(
                  (m) => `
                <tr>
                  <td style="font-weight:500;">${escapeHtml(m.name)}</td>
                  <td><input class="input input-compact" data-set-short="${m.id}" value="${escapeHtml(m.short_name)}" style="width:68px;" /></td>
                  <td><input class="input input-compact" data-set-prefix="${m.id}" value="${escapeHtml(m.tag_prefix)}" style="width:86px;" /></td>
                  <td><input class="input input-compact" data-set-deck="${m.id}" value="${escapeHtml(m.deck_name)}" style="min-width:340px;width:100%;" /></td>
                  <td><input type="number" min="1" max="100" class="input input-compact tabular" data-set-target="${m.id}" value="${m.target_cards_per_lecture}" style="width:62px;" /></td>
                  <td><input type="color" data-set-color="${m.id}" value="${escapeHtml(m.color)}" style="width:32px;height:28px;border:none;background:none;cursor:pointer;" /></td>
                  <td><input type="checkbox" data-set-arch="${m.id}" ${m.archived ? "checked" : ""} /></td>
                </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </section>

      <section class="surface-panel">
        <div class="section-head">
          <div>
            <h2>Aktiver Anki Skill (anki-flashcard-creator)</h2>
            <p class="text-sm muted">Qualitätsregeln, Header Vorgaben und Handschrift Prüfung. Änderungen wirken direkt im KI Prompt.</p>
          </div>
          <span class="text-sm ${isCustomSkill ? "status-approved" : "muted"}" id="set-skill-status">${isCustomSkill ? "Angepasster Skill aktiv" : "Überarbeiteter Standard-Skill aktiv"}</span>
        </div>
        <textarea class="textarea code-text text-sm" id="set-skill-markdown" rows="16" style="line-height:1.5;">${escapeHtml(activeSkill)}</textarea>
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-top:12px;">
          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
            <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
              Datei laden (.md / .skill)
              <input type="file" id="input-load-skill-file" accept=".md,.txt,.skill,.zip" hidden />
            </label>
            <button type="button" class="btn-link" id="btn-reset-skill">Standard wiederherstellen</button>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="btn-save-skill">Skill speichern</button>
        </div>
      </section>
    </div>
  `;

  root.querySelector("#btn-copy-origin").addEventListener("click", async () => {
    await navigator.clipboard?.writeText(currentOrigin).catch(() => {});
    showToast(`Origin kopiert: ${currentOrigin}`, "success");
  });

  root.querySelector("#btn-save-oauth").addEventListener("click", () => {
    const cid = root.querySelector("#set-client-id").value.trim();
    saveLocalConfig({ googleClientId: cid });
    ctx.refreshAuthUI?.();
    showToast(cid ? "OAuth Client ID gespeichert." : "Client ID geleert.", "success");
    renderSettings(root, ctx);
  });

  root.querySelector("#btn-do-signin")?.addEventListener("click", () => {
    const cid = root.querySelector("#set-client-id").value.trim();
    if (cid) saveLocalConfig({ googleClientId: cid });
    ctx.triggerGoogleSignIn();
  });

  root.querySelector("#btn-do-logout")?.addEventListener("click", () => ctx.triggerGoogleSignOut());

  root.querySelector("#btn-force-sync")?.addEventListener("click", async () => {
    await ctx.triggerFullDriveSync();
    await pushStateToDriveNow().catch(() => {});
    renderSettings(root, ctx);
  });

  root.querySelector("#btn-clear-cache").addEventListener("click", async () => {
    await clearPdfCache();
    showToast("Offline PDF Cache geleert.", "success");
    renderSettings(root, ctx);
  });

  root.querySelector("#btn-save-other").addEventListener("click", () => {
    saveLocalConfig({
      goodnotesMasterFolderId: root.querySelector("#set-gn-id").value.trim(),
      uniMasterFolderId: root.querySelector("#set-uni-id").value.trim(),
      geminiApiKey: root.querySelector("#set-gemini-key").value.trim(),
      geminiModel: root.querySelector("#set-gemini-model").value.trim() || "gemini-2.5-flash",
    });
    showToast("Ordner und KI Einstellungen gespeichert.", "success");
  });

  root.querySelector("#btn-reset-app").addEventListener("click", () => {
    replaceEntireState(createInitialState(), { syncDrive: false });
    ctx.refreshShellBadges();
    showToast("Lokaler Stand auf Standard zurückgesetzt.", "success");
    renderSettings(root, ctx);
  });

  root.querySelector("#btn-save-skill").addEventListener("click", () => {
    const val = root.querySelector("#set-skill-markdown").value.trim();
    if (!val) {
      showToast("Skill Text darf nicht leer sein.", "error");
      return;
    }
    const storeVal = val === SEED_DATA.skillMarkdown.trim() ? "" : val;
    saveLocalConfig({ customSkillMarkdown: storeVal });
    showToast(storeVal ? "Angepasster Skill gespeichert." : "Standard-Skill gespeichert.", "success");
    renderSettings(root, ctx);
  });

  root.querySelector("#btn-reset-skill").addEventListener("click", () => {
    saveLocalConfig({ customSkillMarkdown: "" });
    showToast("Überarbeiteter Standard-Skill wiederhergestellt.", "success");
    renderSettings(root, ctx);
  });

  root.querySelector("#input-load-skill-file").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      let loadedText = "";
      if (/\.(skill|zip)$/i.test(file.name)) {
        if (!window.JSZip) {
          throw new Error("JSZip ist noch nicht geladen.");
        }
        const zip = await window.JSZip.loadAsync(file);
        const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
        const target =
          names.find((n) => n.endsWith("SKILL.md")) || names.find((n) => /\.md$/i.test(n));
        if (!target) {
          throw new Error("Keine SKILL.md im Archiv gefunden.");
        }
        loadedText = await zip.files[target].async("string");
      } else {
        loadedText = await file.text();
      }
      const trimmed = loadedText.trim();
      if (!trimmed) {
        throw new Error("Die geladene Datei ist leer.");
      }
      root.querySelector("#set-skill-markdown").value = trimmed;
      const storeVal = trimmed === SEED_DATA.skillMarkdown.trim() ? "" : trimmed;
      saveLocalConfig({ customSkillMarkdown: storeVal });
      showToast(`Skill aus "${file.name}" geladen und gespeichert.`, "success");
      renderSettings(root, ctx);
    } catch (err) {
      showToast(`Skill konnte nicht geladen werden: ${err.message}`, "error");
    }
  });

  function patchMod(id, mutator) {
    commitMutation((s) => {
      const m = s.modules.find((x) => x.id === Number(id));
      if (m) mutator(m);
    });
    showToast("Modul Einstellung gespeichert.", "success");
  }

  root.querySelectorAll("[data-set-short]").forEach((el) =>
    el.addEventListener("change", () => patchMod(el.dataset.setShort, (m) => (m.short_name = el.value.trim())))
  );
  root.querySelectorAll("[data-set-prefix]").forEach((el) =>
    el.addEventListener("change", () =>
      patchMod(el.dataset.setPrefix, (m) => (m.tag_prefix = el.value.trim().toLowerCase().replace(/\s+/g, "_")))
    )
  );
  root.querySelectorAll("[data-set-deck]").forEach((el) =>
    el.addEventListener("change", () => patchMod(el.dataset.setDeck, (m) => (m.deck_name = el.value.trim())))
  );
  root.querySelectorAll("[data-set-target]").forEach((el) =>
    el.addEventListener("change", () =>
      patchMod(el.dataset.setTarget, (m) => (m.target_cards_per_lecture = Math.max(1, parseInt(el.value || "15", 10))))
    )
  );
  root.querySelectorAll("[data-set-color]").forEach((el) =>
    el.addEventListener("change", () => patchMod(el.dataset.setColor, (m) => (m.color = el.value)))
  );
  root.querySelectorAll("[data-set-arch]").forEach((el) =>
    el.addEventListener("change", () => patchMod(el.dataset.setArch, (m) => (m.archived = el.checked)))
  );
}
