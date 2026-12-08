import { detectKlausurrelevant } from "./ankiParser.js";
import { normalizeTags } from "./utils.js";

const CLOZE_TAG_RE = /\{\{c\d+::/;
const CONTEXT_PREFIX_RE = /^\s*\[[^\]]+\]/;
const UNORDERED_SET_RE = /\b(?:nenne|nennen\s+sie|was\s+sind|zähle|list|what\s+are|name)\s+(?:die\s+|the\s+)?(?:\d+|all|alle)\b/i;

function stripHtmlPlain(val) {
  return String(val || "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").trim();
}

export function lintCard(card) {
  const issues = [];
  const noteType = String(card.note_type || "Basic").toLowerCase() === "cloze" ? "Cloze" : "Basic";
  const front = String(card.front || "");
  const back = String(card.back || "");
  const extra = String(card.extra || "");
  const tags = normalizeTags(card.tags || []);

  const plainFront = stripHtmlPlain(front);
  const plainBack = stripHtmlPlain(back);

  if (!tags.length) {
    issues.push({ severity: "error", code: "missing_tags", message: "Mindestens ein Tag ist erforderlich (z. B. tim::ch02)." });
  }
  if (!plainFront) {
    issues.push({ severity: "error", code: "empty_front", message: "Vorderseite / Cloze-Text darf nicht leer sein." });
  }
  if (noteType === "Basic" && !plainBack) {
    issues.push({ severity: "error", code: "empty_back", message: "Bei Basic-Karten darf die Rückseite nicht leer sein." });
  }
  if (noteType === "Cloze") {
    if (!CLOZE_TAG_RE.test(front)) {
      issues.push({ severity: "error", code: "missing_cloze_markup", message: "Cloze-Karte benötigt mindestens eine Lücke im Format {{c1::Antwort}}." });
    }
    const openCount = (front.match(/\{\{/g) || []).length;
    const closeCount = (front.match(/\}\}/g) || []).length;
    if (openCount !== closeCount) {
      issues.push({ severity: "error", code: "unbalanced_cloze_braces", message: "Unausgeglichene geschweifte Klammern {{ / }} in Cloze-Lücke." });
    }
  }

  if (tags.length && !tags.some((t) => t.includes("::"))) {
    issues.push({ severity: "warning", code: "non_hierarchical_tag", message: "Empfehlung laut Skill: Nutze hierarchische Tags wie modul::kapitel (z. B. tim::ch02)." });
  }
  if (noteType === "Cloze" && front.includes("\n")) {
    issues.push({ severity: "warning", code: "raw_newline_in_cloze", message: "Rohe Zeilenumbrüche in Cloze-Karten besser durch <br> ersetzen (nutze den '<br>-Fix')." });
  }
  if (noteType === "Basic" && UNORDERED_SET_RE.test(plainFront)) {
    issues.push({ severity: "warning", code: "unordered_set_prompt", message: "Regel 3 (Avoid Sets): Offene Listenfragen besser als nummerierte Cloze-Karte oder Einzelkarten formulieren." });
  }
  if (plainFront.length > 380 || plainBack.length > 500) {
    issues.push({ severity: "warning", code: "card_too_long", message: "Regel 1 (Minimum Information): Karte wirkt sehr lang, ggf. in mehrere atomare Karten aufteilen." });
  }

  if (plainFront && !CONTEXT_PREFIX_RE.test(front)) {
    issues.push({ severity: "info", code: "missing_context_cue", message: "Regel 4 (Combat Interference): Ein kurzer Kontext Hinweis in Klammern wie [TIM Ch.2] verhindert Verwechslungen." });
  }
  if (detectKlausurrelevant(front, back, extra) && !tags.some((t) => t.toLowerCase() === "klausurrelevant")) {
    issues.push({ severity: "info", code: "suggest_klausur_tag", message: "Hinweis: Text erwähnt Klausurrelevanz, Tag 'klausurrelevant' empfohlen." });
  }

  const errors = issues.filter((i) => i.severity === "error").length;
  const warnings = issues.filter((i) => i.severity === "warning").length;
  return { valid: errors === 0, errors, warnings, issues };
}
