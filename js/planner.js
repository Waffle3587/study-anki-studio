const PRIORITY_RANK = { hoch: 0, mittel: 1, niedrig: 2 };
const CATEGORY_RANK = { Vorlesung: 0, Übung: 1, Gastvortrag: 2, Lesen: 3, Notizen: 4, Sonstiges: 5 };
const DONE_STATUSES = new Set(["karten_erstellt", "exportiert", "gelernt"]);
const WEEKDAY_DE = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];

function parseIsoDate(str) {
  if (!str) return null;
  const m = String(str).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  d.setHours(0, 0, 0, 0);
  return Number.isNaN(d.getTime()) ? null : d;
}

function toIso(dt) {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function isStudyDay(dt, daysPerWeek) {
  if (daysPerWeek >= 7) return true;
  if (daysPerWeek <= 0) return false;
  const monBased = (dt.getDay() + 6) % 7; // Mon=0 .. Sun=6
  return monBased < daysPerWeek;
}

export function computeModuleStats(state, todayOverride = null) {
  const today = todayOverride ? new Date(todayOverride) : new Date();
  today.setHours(0, 0, 0, 0);

  const docs = state.documents || [];
  const cards = state.cards || [];

  return (state.modules || [])
    .slice()
    .sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name))
    .map((m) => {
      const mDocs = docs.filter((d) => d.module_id === m.id);
      const relevant = mDocs.filter((d) => d.category !== "Notizen");
      const relList = relevant.length ? relevant : mDocs;
      const lectures = mDocs.filter((d) => d.category === "Vorlesung" || d.category === "Übung");
      const readings = mDocs.filter((d) => d.category === "Lesen" || d.category === "Gastvortrag");

      const done = relList.filter((d) => DONE_STATUSES.has(d.status)).length;
      const coverage = relList.length ? Math.round((done / relList.length) * 100) : 0;

      const mCards = cards.filter((c) => c.module_id === m.id && c.status !== "rejected");
      const drafts = mCards.filter((c) => c.status === "draft").length;
      const approved = mCards.filter((c) => c.status === "approved").length;
      const exported = mCards.filter((c) => c.status === "exported").length;

      const targetTotal = Math.max(1, (lectures.length || relList.length || 1) * (m.target_cards_per_lecture || 15));
      const cardRatio = Math.min(1, (approved + exported) / targetTotal);
      const readiness = relList.length ? Math.round(coverage * 0.6 + cardRatio * 40) : 0;

      const edt = parseIsoDate(m.exam_date);
      const daysLeft = edt ? Math.round((edt.getTime() - today.getTime()) / 86400000) : null;
      const remainingMinutes = relList
        .filter((d) => !DONE_STATUSES.has(d.status))
        .reduce((acc, d) => acc + (Number(d.estimated_minutes) || 60), 0);

      return {
        ...m,
        total_documents: mDocs.length,
        relevant_documents: relList.length,
        processed_documents: done,
        lecture_count: lectures.length,
        reading_count: readings.length,
        coverage_pct: coverage,
        readiness_pct: readiness,
        cards_draft: drafts,
        cards_approved: approved,
        cards_exported: exported,
        cards_total: mCards.length,
        days_until_exam: daysLeft,
        remaining_minutes: remainingMinutes,
      };
    });
}

export function generateStudyPlan(state, todayOverride = null) {
  const today = todayOverride ? new Date(todayOverride) : new Date();
  today.setHours(0, 0, 0, 0);

  const cfg = state.plannerConfig || { daily_hours: 3.0, study_days_per_week: 5, review_buffer_days: 5 };
  const dailyHours = Math.max(0.5, Number(cfg.daily_hours) || 3.0);
  const dailyCap = Math.round(dailyHours * 60);
  const daysPerWeek = Math.max(1, Math.min(7, Number(cfg.study_days_per_week) || 5));
  const bufferDays = Math.max(0, Number(cfg.review_buffer_days) || 5);

  const modules = computeModuleStats(state, today);
  const activeModules = modules.filter((m) => !m.archived);
  const modById = new Map(activeModules.map((m) => [m.id, m]));

  const openDocs = (state.documents || [])
    .filter((d) => modById.has(d.module_id) && (d.status === "offen" || d.status === "in_arbeit"))
    .map((d) => {
      const mod = modById.get(d.module_id);
      return {
        ...d,
        mod,
        _examDt: parseIsoDate(mod.exam_date),
        _prioRank: PRIORITY_RANK[mod.priority] ?? 1,
        _catRank: CATEGORY_RANK[d.category] ?? 5,
      };
    })
    .sort((a, b) => {
      const aHas = a._examDt ? 0 : 1;
      const bHas = b._examDt ? 0 : 1;
      if (aHas !== bHas) return aHas - bHas;
      if (a._examDt && b._examDt && a._examDt.getTime() !== b._examDt.getTime()) {
        return a._examDt.getTime() - b._examDt.getTime();
      }
      if (a._prioRank !== b._prioRank) return a._prioRank - b._prioRank;
      if (Boolean(a.klausurrelevant) !== Boolean(b.klausurrelevant)) return a.klausurrelevant ? -1 : 1;
      if (a._catRank !== b._catRank) return a._catRank - b._catRank;
      return a.name.localeCompare(b.name);
    });

  let maxHorizon = 35;
  const futureExams = activeModules.map((m) => parseIsoDate(m.exam_date)).filter((d) => d && d >= today);
  if (futureExams.length) {
    const furthestDays = Math.max(...futureExams.map((d) => Math.round((d - today) / 86400000))) + 1;
    maxHorizon = Math.min(56, Math.max(21, furthestDays));
  }

  const scheduleDays = [];
  for (let off = 0; off < maxHorizon; off++) {
    const dt = new Date(today.getTime() + off * 86400000);
    const iso = toIso(dt);
    const examsToday = activeModules.filter((m) => m.exam_date === iso);
    const reviewBuffers = activeModules
      .map((m) => {
        const edt = parseIsoDate(m.exam_date);
        if (!edt) return null;
        const diff = Math.round((edt - dt) / 86400000);
        return diff > 0 && diff <= bufferDays
          ? { module_id: m.id, short_name: m.short_name, color: m.color, days_to_exam: diff }
          : null;
      })
      .filter(Boolean);

    const study = isStudyDay(dt, daysPerWeek);
    scheduleDays.push({
      date: iso,
      _dt: dt,
      weekday: WEEKDAY_DE[dt.getDay()],
      is_study_day: study,
      exams: examsToday,
      review_buffers: reviewBuffers,
      tasks: [],
      planned_minutes: 0,
      remaining_cap: study && examsToday.length === 0 ? dailyCap : 0,
    });
  }

  const overflow = [];
  for (const doc of openDocs) {
    const est = Math.max(20, Number(doc.estimated_minutes) || 60);
    const cutoff = doc._examDt ? new Date(doc._examDt.getTime() - bufferDays * 86400000) : null;
    let placed = false;

    for (const day of scheduleDays) {
      if (cutoff && day._dt >= cutoff) break;
      if (day.remaining_cap >= Math.min(est, 45) || (day.remaining_cap > 0 && day.planned_minutes === 0)) {
        day.tasks.push({
          document_id: doc.id,
          drive_file_id: doc.drive_file_id,
          name: doc.name,
          category: doc.category,
          module_id: doc.module_id,
          module_short: doc.mod.short_name,
          module_color: doc.mod.color,
          suggested_tag: doc.suggested_tag,
          klausurrelevant: Boolean(doc.klausurrelevant),
          minutes: est,
          status: doc.status,
        });
        day.planned_minutes += est;
        day.remaining_cap = Math.max(0, day.remaining_cap - est);
        placed = true;
        break;
      }
    }

    if (!placed) {
      overflow.push({
        document_id: doc.id,
        name: doc.name,
        module_short: doc.mod.short_name,
        minutes: est,
        reason: "Kein freier Slot vor Wiederholungspuffer / Planungshorizont",
      });
    }
  }

  const alerts = [];
  for (const m of activeModules) {
    const edt = parseIsoDate(m.exam_date);
    if (!edt) continue;
    if (edt < today) {
      alerts.push({
        level: "info",
        module_id: m.id,
        short_name: m.short_name,
        message: `${m.short_name}: Klausurtermin (${m.exam_date}) liegt in der Vergangenheit.`,
      });
      continue;
    }
    const cutoffDays = Math.max(0, Math.round((edt - today) / 86400000) - bufferDays);
    let availMins = 0;
    for (let i = 0; i < cutoffDays; i++) {
      const dt = new Date(today.getTime() + i * 86400000);
      if (isStudyDay(dt, daysPerWeek)) availMins += dailyCap;
    }
    if (m.remaining_minutes > availMins) {
      alerts.push({
        level: "warning",
        module_id: m.id,
        short_name: m.short_name,
        message: `Zeitdruck bei ${m.short_name}: Noch ${Math.floor(m.remaining_minutes / 60)}h ${m.remaining_minutes % 60}m Stoff offen, aber nur ca. ${Math.floor(availMins / 60)}h Lernzeit vor dem Wiederholungspuffer.`,
      });
    }
  }

  const visibleDays = scheduleDays.filter(
    (d, idx) => idx < 14 || d.tasks.length || d.exams.length || d.review_buffers.length
  );

  return {
    config: { daily_hours: dailyHours, study_days_per_week: daysPerWeek, review_buffer_days: bufferDays },
    modules,
    exam_timeline: activeModules.filter((m) => m.exam_date).sort((a, b) => a.exam_date.localeCompare(b.exam_date)),
    schedule_days: visibleDays,
    overflow_documents: overflow,
    alerts,
  };
}
