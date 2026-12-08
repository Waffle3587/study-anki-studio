import { normalizeTags } from "./utils.js";

const CLOZE_RE = /\{\{c\d+::/;
const SLIDE_RE = /(?:Slide|Folie|S\.)\s*(\d+)/i;
const KLAUSUR_RE = /\b(?:KLAUSURRELEVANT|HIGH\s+YIELD|Klausurrelevant|Klausur)\b/i;

const SEP_MAP = {
  semicolon: ";",
  ";": ";",
  comma: ",",
  ",": ",",
  tab: "\t",
  "\\t": "\t",
  pipe: "|",
  "|": "|",
};

export function stripMarkdownFences(text) {
  const s = String(text || "").trim();
  if (s.startsWith("```")) {
    const lines = s.split(/\r?\n/);
    if (lines.length && lines[0].startsWith("```")) lines.shift();
    if (lines.length && lines[lines.length - 1].trim() === "```") lines.pop();
    return lines.join("\n").trim();
  }
  return s;
}

export function extractSourcePage(...parts) {
  const m = parts.filter(Boolean).join(" ").match(SLIDE_RE);
  return m ? parseInt(m[1], 10) : null;
}

export function detectKlausurrelevant(...parts) {
  const joined = parts
    .flatMap((p) => (Array.isArray(p) ? p : p ? [String(p)] : []))
    .join(" ");
  return KLAUSUR_RE.test(joined);
}

function splitCsvLines(text, delimiter) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(cell);
        cell = "";
      } else if (ch === "\n") {
        row.push(cell);
        rows.push(row);
        row = [];
        cell = "";
      } else if (ch === "\r") {
        // skip CR
      } else {
        cell += ch;
      }
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

export function parseAnkiText(rawText, defaultTags = [], defaultDeck = "Master") {
  const cleaned = stripMarkdownFences(rawText || "");
  const lines = cleaned.split(/\r?\n/);

  let separator = ";";
  let globalNotetype = null;
  let notetypeCol = null;
  let globalTags = normalizeTags(defaultTags);
  let tagsCol = null;
  let globalDeck = defaultDeck || "Master";
  let deckCol = null;
  const warnings = [];
  const dataLines = [];
  let inHeader = true;

  for (const line of lines) {
    const s = line.trim();
    if (!s) continue;
    if (inHeader && s.startsWith("#")) {
      const low = s.toLowerCase();
      if (low.startsWith("#separator:")) {
        const val = s.split(":", 2)[1]?.trim().toLowerCase() || ";";
        separator = SEP_MAP[val] || ";";
      } else if (low.startsWith("#notetype column:")) {
        const n = parseInt(s.split(":")[1], 10);
        if (!Number.isNaN(n)) notetypeCol = n - 1;
      } else if (low.startsWith("#notetype:")) {
        globalNotetype = s.split(":", 2)[1]?.trim() || null;
      } else if (low.startsWith("#tags column:")) {
        const n = parseInt(s.split(":")[1], 10);
        if (!Number.isNaN(n)) tagsCol = n - 1;
      } else if (low.startsWith("#tags:")) {
        globalTags = normalizeTags([...globalTags, ...normalizeTags(s.slice(6))]);
      } else if (low.startsWith("#deck column:")) {
        const n = parseInt(s.split(":")[1], 10);
        if (!Number.isNaN(n)) deckCol = n - 1;
      } else if (low.startsWith("#deck:")) {
        const val = s.split(":", 2)[1]?.trim();
        if (val) globalDeck = val;
      }
      continue;
    }
    inHeader = false;
    if (!s.startsWith("#")) dataLines.push(line);
  }

  if (!dataLines.length) {
    return {
      cards: [],
      headers: { separator, notetype: globalNotetype, tags: globalTags, deck: globalDeck },
      warnings: [...warnings, "Keine Kartenzeilen im Text gefunden."],
    };
  }

  const rows = splitCsvLines(dataLines.join("\n"), separator);
  const cards = [];

  rows.forEach((row, idx) => {
    if (!row.length || row.every((c) => !c.trim())) return;
    const special = new Set([notetypeCol, tagsCol, deckCol].filter((x) => x !== null));

    let rowNt = globalNotetype;
    if (notetypeCol !== null && notetypeCol >= 0 && notetypeCol < row.length) {
      rowNt = row[notetypeCol].trim();
    }

    let rowTags = [...globalTags];
    if (tagsCol !== null && tagsCol >= 0 && tagsCol < row.length) {
      rowTags = normalizeTags([...rowTags, ...normalizeTags(row[tagsCol])]);
    }

    let rowDeck = globalDeck;
    if (deckCol !== null && deckCol >= 0 && deckCol < row.length && row[deckCol].trim()) {
      rowDeck = row[deckCol].trim();
    }

    const fields = row.filter((_, colIdx) => !special.has(colIdx)).map((c) => c.trim());
    const front = fields[0] || "";
    const back = fields[1] || "";
    const extra = fields[2] || "";

    if (!front) {
      warnings.push(`Zeile ${idx + 1}: Leere Vorderseite übersprungen.`);
      return;
    }

    const noteType = rowNt
      ? rowNt.toLowerCase().includes("cloze")
        ? "Cloze"
        : "Basic"
      : CLOZE_RE.test(front)
        ? "Cloze"
        : "Basic";

    if (noteType === "Basic" && !back) {
      warnings.push(`Zeile ${idx + 1}: Basic-Karte ohne Rückseite.`);
    }

    const isKlausur = detectKlausurrelevant(front, back, extra, rowTags);
    if (isKlausur && !rowTags.some((t) => t.toLowerCase() === "klausurrelevant")) {
      rowTags.push("klausurrelevant");
    }

    cards.push({
      note_type: noteType,
      front,
      back,
      extra: noteType === "Basic" ? extra : "",
      tags: normalizeTags(rowTags),
      deck_name: rowDeck,
      source_page: extractSourcePage(front, back, extra),
      klausurrelevant: isKlausur,
    });
  });

  return {
    cards,
    headers: { separator, notetype: globalNotetype, tags: globalTags, deck: globalDeck },
    warnings,
  };
}

export function exportCardsToAnkiText(cards, defaultDeck = "Master") {
  const formatHtml = (v) => String(v || "").replace(/\r\n/g, "\n").replace(/\n/g, "<br>");
  const csvEsc = (v) => {
    const s = formatHtml(v);
    return s.includes(";") || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [
    "#separator:Semicolon",
    "#html:true",
    "#notetype column:1",
    "#deck column:4",
    "#tags column:5",
  ];
  for (const c of cards) {
    const nt = String(c.note_type || "Basic").toLowerCase() === "cloze" ? "Cloze" : "Basic";
    const backCombined =
      nt === "Basic" && (c.extra || "").trim()
        ? `${c.back}<br><div class="extra">${c.extra.trim()}</div>`
        : c.back;
    const deck = String(c.deck_name || defaultDeck || "Master").trim();
    const tags = normalizeTags(c.tags || []).join(" ");
    lines.push([nt, csvEsc(c.front), csvEsc(backCombined), csvEsc(deck), csvEsc(tags)].join(";"));
  }
  return lines.join("\n") + "\n";
}
