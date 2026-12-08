import { generateStudyPlan } from "../planner.js";
import { commitMutation, getState } from "../storage.js";
import { DOC_STATUS_LABELS, escapeHtml, formatDateDe, showToast } from "../utils.js";

export async function renderPlanner(root, ctx) {
  let selectedDocModule = "";
  let selectedDocStatus = "all";

  function render() {
    const state = getState();
    const plan = generateStudyPlan(state);
    const modules = plan.modules.filter((m) => !m.archived);
    const cfg = plan.config;

    const modShortById = new Map(state.modules.map((m) => [m.id, m.short_name]));
    const cardsByDoc = new Map();
    for (const c of state.cards) {
      if (c.document_id && c.status !== "rejected") {
        cardsByDoc.set(c.document_id, (cardsByDoc.get(c.document_id) || 0) + 1);
      }
    }

    const filteredDocs = state.documents.filter((d) => {
      if (selectedDocModule && String(d.module_id) !== selectedDocModule) return false;
      if (selectedDocStatus !== "all" && d.status !== selectedDocStatus) return false;
      return true;
    });

    root.innerHTML = `
      <div class="view-head">
        <div>
          <h1>Klausurtermine &amp; Lernplan</h1>
          <p class="view-sub">Offene Vorlesungen werden nach Prüfungstermin und Priorität automatisch auf deine Lerntage verteilt.</p>
        </div>
        <button type="button" class="btn btn-primary" id="plan-save-cfg">Kapazität speichern</button>
      </div>

      <div class="surface-panel" style="margin-bottom:20px;">
        <div class="grid-3">
          <div>
            <label class="field-label" for="plan-hours">Lernstunden pro Tag</label>
            <input type="number" step="0.5" min="0.5" max="12" class="input input-compact tabular" id="plan-hours" value="${cfg.daily_hours}" />
          </div>
          <div>
            <label class="field-label" for="plan-days">Lerntage pro Woche (Mo bis So)</label>
            <select class="select input-compact" id="plan-days">
              ${[3, 4, 5, 6, 7]
                .map((d) => `<option value="${d}" ${d === cfg.study_days_per_week ? "selected" : ""}>${d} Tage pro Woche</option>`)
                .join("")}
            </select>
          </div>
          <div>
            <label class="field-label" for="plan-buffer">Wiederholungspuffer vor Klausur (Tage)</label>
            <input type="number" min="0" max="21" class="input input-compact tabular" id="plan-buffer" value="${cfg.review_buffer_days}" />
          </div>
        </div>
      </div>

      ${
        plan.alerts.length
          ? `<div style="display:flex;flex-direction:column;gap:8px;margin-bottom:20px;">
              ${plan.alerts
                .map(
                  (a) =>
                    `<div class="notice-strip ${a.level === "warning" ? "notice-warning" : "notice-accent"}" style="margin-bottom:0;">
                      <span class="text-sm">${escapeHtml(a.message)}</span>
                    </div>`
                )
                .join("")}
            </div>`
          : ""
      }

      <section class="surface-panel" style="margin-bottom:24px;">
        <div class="section-head">
          <h2>Module und Klausurtermine</h2>
          <span class="text-sm muted">Änderungen aktualisieren den Plan sofort</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Modul</th>
                <th>Klausurtermin</th>
                <th>Countdown</th>
                <th>ECTS</th>
                <th>Priorität</th>
                <th>Abdeckung</th>
                <th>Readiness</th>
                <th>Karten</th>
              </tr>
            </thead>
            <tbody>
              ${modules
                .map((m) => {
                  const cd =
                    m.days_until_exam === null
                      ? `<span class="subtle">Offen</span>`
                      : m.days_until_exam < 0
                        ? `<span class="muted">Vorbei</span>`
                        : m.days_until_exam <= 14
                          ? `<span class="semantic-pill pill-danger tabular">${m.days_until_exam} Tage</span>`
                          : `<span class="semantic-pill pill-success tabular">${m.days_until_exam} Tage</span>`;
                  return `
                    <tr>
                      <td>
                        <div style="font-weight:600;">
                          <span class="module-swatch" style="background:${escapeHtml(m.color)}"></span>
                          ${escapeHtml(m.name)}
                        </div>
                        <div class="text-sm subtle">${escapeHtml(m.tag_prefix)}:: · ${escapeHtml(m.deck_name)}</div>
                      </td>
                      <td>
                        <input type="date" class="input input-compact" data-mod-exam="${m.id}" value="${escapeHtml(m.exam_date || "")}" style="width:146px;" />
                      </td>
                      <td>${cd}</td>
                      <td>
                        <input type="number" step="0.5" min="1" max="30" class="input input-compact tabular" data-mod-ects="${m.id}" value="${m.ects}" style="width:68px;" />
                      </td>
                      <td>
                        <select class="select input-compact" data-mod-prio="${m.id}" style="width:102px;">
                          <option value="hoch" ${m.priority === "hoch" ? "selected" : ""}>Hoch</option>
                          <option value="mittel" ${m.priority === "mittel" ? "selected" : ""}>Mittel</option>
                          <option value="niedrig" ${m.priority === "niedrig" ? "selected" : ""}>Niedrig</option>
                        </select>
                      </td>
                      <td class="tabular"><strong>${m.coverage_pct}%</strong> <span class="subtle">(${m.processed_documents}/${m.relevant_documents})</span></td>
                      <td class="tabular"><strong>${m.readiness_pct}%</strong></td>
                      <td class="tabular">${m.cards_approved + m.cards_exported} bereit, ${m.cards_draft} Entw.</td>
                    </tr>
                  `;
                })
                .join("")}
            </tbody>
          </table>
        </div>
      </section>

      <section class="section-block" style="margin-top:0;padding-top:20px;">
        <div class="section-head">
          <div>
            <h2>Automatischer Wochen- und Tageslernplan</h2>
            <p class="text-sm muted">Vorlesungen und Übungen vor Literatur</p>
          </div>
          <span class="text-sm tabular ${plan.overflow_documents.length ? "status-danger" : "status-approved"}">
            ${plan.overflow_documents.length ? `${plan.overflow_documents.length} Dokumente nach Horizont` : "Alle offenen Dokumente eingeplant"}
          </span>
        </div>
        <div class="schedule-grid">
          ${plan.schedule_days
            .map((day) => {
              const hasExam = day.exams && day.exams.length > 0;
              return `
                <div class="day-card ${hasExam ? "exam-day" : ""}">
                  <div style="display:flex;justify-content:space-between;align-items:center;">
                    <strong>${escapeHtml(day.weekday)}, ${formatDateDe(day.date)}</strong>
                    <span class="text-sm subtle tabular">${day.planned_minutes} Min.</span>
                  </div>
                  ${(day.exams || [])
                    .map((ex) => `<div class="text-sm status-danger" style="font-weight:700;">Klausur: ${escapeHtml(ex.short_name)}</div>`)
                    .join("")}
                  ${(day.review_buffers || [])
                    .map(
                      (rb) =>
                        `<div class="text-sm status-draft tabular">Wiederholung ${escapeHtml(rb.short_name)} (noch ${rb.days_to_exam} Tage)</div>`
                    )
                    .join("")}
                  ${
                    day.tasks.length
                      ? day.tasks
                          .map(
                            (t) => `
                            <div class="day-task-row">
                              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;" class="text-sm">
                                <strong style="color:${escapeHtml(t.module_color)}">${escapeHtml(t.module_short)} · ${escapeHtml(t.category)}</strong>
                                <span class="subtle tabular">${t.minutes} Min.</span>
                              </div>
                              <div class="text-sm" style="font-weight:500;">${escapeHtml(t.name)}</div>
                              <div style="display:flex;justify-content:space-between;align-items:center;">
                                <span class="text-sm subtle">${escapeHtml(t.suggested_tag)}</span>
                                <button type="button" class="btn-link" data-jump-studio-mod="${t.module_id}" data-jump-studio-doc="${t.document_id}">Öffnen</button>
                              </div>
                            </div>`
                          )
                          .join("")
                      : `<div class="text-sm subtle">${day.is_study_day ? "Freier Lerntag" : "Ruhetag"}</div>`
                  }
                </div>
              `;
            })
            .join("")}
        </div>
      </section>

      <section class="surface-panel" style="margin-top:24px;">
        <div class="section-head">
          <h2>Vorlesungs- und Dokumentmatrix</h2>
          <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
            <select class="select input-compact" id="plan-doc-mod" style="width:170px;">
              <option value="">Alle Module</option>
              ${modules.map((m) => `<option value="${m.id}" ${String(m.id) === selectedDocModule ? "selected" : ""}>${escapeHtml(m.short_name)}</option>`).join("")}
            </select>
            <select class="select input-compact" id="plan-doc-status" style="width:165px;">
              <option value="all" ${selectedDocStatus === "all" ? "selected" : ""}>Alle Status</option>
              ${Object.entries(DOC_STATUS_LABELS)
                .map(([k, v]) => `<option value="${k}" ${selectedDocStatus === k ? "selected" : ""}>${v}</option>`)
                .join("")}
            </select>
            <button type="button" class="btn btn-secondary btn-sm" id="plan-add-doc-btn">+ Dokument</button>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Modul</th>
                <th>Dokument</th>
                <th>Kategorie</th>
                <th>Empfohlener Tag</th>
                <th>Status</th>
                <th>Klausur</th>
                <th>Aufwand (Min)</th>
                <th>Karten</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${filteredDocs
                .map(
                  (d) => `
                  <tr>
                    <td><strong>${escapeHtml(modShortById.get(d.module_id) || "Unbekannt")}</strong></td>
                    <td style="font-weight:500;max-width:260px;overflow-wrap:anywhere;">${escapeHtml(d.name)}</td>
                    <td>${escapeHtml(d.category)}</td>
                    <td class="muted" style="max-width:200px;overflow-wrap:anywhere;">${escapeHtml(d.suggested_tag)}</td>
                    <td>
                      <select class="select input-compact" data-doc-status="${d.id}" style="width:142px;">
                        ${Object.entries(DOC_STATUS_LABELS)
                          .map(([k, v]) => `<option value="${k}" ${d.status === k ? "selected" : ""}>${v}</option>`)
                          .join("")}
                      </select>
                    </td>
                    <td><input type="checkbox" data-doc-klausur="${d.id}" ${d.klausurrelevant ? "checked" : ""} /></td>
                    <td><input type="number" min="10" step="10" class="input input-compact tabular" data-doc-min="${d.id}" value="${d.estimated_minutes}" style="width:72px;" /></td>
                    <td class="tabular">${cardsByDoc.get(d.id) || 0}</td>
                    <td><button type="button" class="btn-link" data-jump-studio-mod="${d.module_id}" data-jump-studio-doc="${d.id}">Studio</button></td>
                  </tr>
                `
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </section>
    `;

    root.querySelector("#plan-save-cfg").addEventListener("click", () => {
      commitMutation((s) => {
        s.plannerConfig = {
          daily_hours: parseFloat(root.querySelector("#plan-hours").value || "3"),
          study_days_per_week: parseInt(root.querySelector("#plan-days").value || "5", 10),
          review_buffer_days: parseInt(root.querySelector("#plan-buffer").value || "5", 10),
        };
      });
      showToast("Lernkapazität aktualisiert.", "success");
      render();
    });

    root.querySelectorAll("[data-mod-exam]").forEach((el) => {
      el.addEventListener("change", () => {
        commitMutation((s) => {
          const m = s.modules.find((x) => x.id === Number(el.dataset.modExam));
          if (m) m.exam_date = el.value || null;
        });
        showToast("Klausurtermin gespeichert.", "success");
        render();
      });
    });

    root.querySelectorAll("[data-mod-ects]").forEach((el) => {
      el.addEventListener("change", () => {
        commitMutation((s) => {
          const m = s.modules.find((x) => x.id === Number(el.dataset.modEcts));
          if (m) m.ects = parseFloat(el.value || "6");
        });
        showToast("ECTS gespeichert.", "success");
      });
    });

    root.querySelectorAll("[data-mod-prio]").forEach((el) => {
      el.addEventListener("change", () => {
        commitMutation((s) => {
          const m = s.modules.find((x) => x.id === Number(el.dataset.modPrio));
          if (m) m.priority = el.value;
        });
        showToast("Priorität aktualisiert.", "success");
        render();
      });
    });

    root.querySelectorAll("[data-doc-status]").forEach((el) => {
      el.addEventListener("change", () => {
        commitMutation((s) => {
          const d = s.documents.find((x) => x.id === Number(el.dataset.docStatus));
          if (d) d.status = el.value;
        });
        showToast("Dokumentstatus gespeichert.", "success");
        render();
      });
    });

    root.querySelectorAll("[data-doc-klausur]").forEach((el) => {
      el.addEventListener("change", () => {
        commitMutation((s) => {
          const d = s.documents.find((x) => x.id === Number(el.dataset.docKlausur));
          if (d) d.klausurrelevant = el.checked;
        });
      });
    });

    root.querySelectorAll("[data-doc-min]").forEach((el) => {
      el.addEventListener("change", () => {
        commitMutation((s) => {
          const d = s.documents.find((x) => x.id === Number(el.dataset.docMin));
          if (d) d.estimated_minutes = Math.max(10, parseInt(el.value || "60", 10));
        });
      });
    });

    root.querySelector("#plan-doc-mod").addEventListener("change", (e) => {
      selectedDocModule = e.target.value;
      render();
    });
    root.querySelector("#plan-doc-status").addEventListener("change", (e) => {
      selectedDocStatus = e.target.value;
      render();
    });
    root.querySelector("#plan-add-doc-btn").addEventListener("click", () => {
      ctx.openAddDocumentModal({
        defaultModuleId: selectedDocModule ? Number(selectedDocModule) : modules[0]?.id,
        onAdded() {
          render();
        },
      });
    });
    root.querySelectorAll("[data-jump-studio-doc]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ctx.navigate("studio", {
          moduleId: Number(btn.dataset.jumpStudioMod),
          documentId: Number(btn.dataset.jumpStudioDoc),
        });
      });
    });
  }

  render();
}
