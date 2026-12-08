import { parseAnkiText } from "./ankiParser.js";
import { SEED_DATA } from "./seedData.js";
import { normalizeTags } from "./utils.js";

export function buildSkillPrompt({
  moduleName,
  moduleShortName = "",
  documentName,
  documentType = "",
  targetTag,
  deckName = "",
  extraInstructions = "",
  slideFocus = "",
  skillMarkdown = "",
}) {
  const activeSkill = (skillMarkdown || SEED_DATA.skillMarkdown || "").trim();
  const focusLine = slideFocus.trim() ? `- Fokus-Seiten / Folien: ${slideFocus.trim()}\n` : "";
  const extraLine = extraInstructions.trim() ? `- Zusätzliche Hinweise: ${extraInstructions.trim()}\n` : "";
  const deckLine = deckName.trim() ? `- DECK: ${deckName.trim()}\n` : "";
  const docTypeLine = documentType.trim() ? `- DOKUMENTTYP: ${documentType.trim()}\n` : "";
  const shortLine = moduleShortName.trim() ? `- KÜRZEL: ${moduleShortName.trim()}\n` : "";

  return (
    "Du erstellst hochwertige Anki-Lernkarten exakt nach dem folgenden Skill (`anki-flashcard-creator`):\n\n" +
    "=== SKILL-REGELN ===\n" +
    `${activeSkill}\n` +
    "=== ENDE SKILL-REGELN ===\n\n" +
    "KONTEXT FÜR DIESEN AUFTRAG:\n" +
    `- Modul: ${moduleName}\n` +
    `- Quelle / Dokument: ${documentName}\n` +
    `- TAG (Pflicht auf jeder Karte): ${targetTag}\n` +
    deckLine +
    docTypeLine +
    shortLine +
    "- EXAM_TAG: klausurrelevant\n" +
    "- NOTETYPE_BASIC: Basic\n" +
    "- NOTETYPE_CLOZE: Cloze\n" +
    "- MAX_KARTEN: 30\n" +
    focusLine +
    extraLine +
    "- Kontext-Cue pro Karte: [KÜRZEL Kap./Thema | Ort] bzw. bei Klausurhinweisen [... | KLAUSURRELEVANT | <Ort> Note].\n" +
    "- Gib alles in EINEM ```text-Codeblock aus (`#separator:Semicolon`, `#html:true`, `#notetype column:1`, `#tags column:4`, plus `#deck:` falls oben angegeben) mit genau 4 in doppelte Anführungszeichen gesetzten Spalten: \"Notetype\";\"Front/Text\";\"Back/Extra\";\"Tags\"."
  );
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || "");
      const idx = res.indexOf(",");
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function extractCodeBlockOrText(raw) {
  if (!raw.includes("```")) return raw;
  const blocks = [];
  let inBlock = false;
  let current = [];
  for (const line of raw.split(/\r?\n/)) {
    if (line.trim().startsWith("```")) {
      if (inBlock) {
        blocks.push(current.join("\n"));
        current = [];
        inBlock = false;
      } else {
        inBlock = true;
      }
      continue;
    }
    if (inBlock) current.push(line);
  }
  if (blocks.length) {
    return blocks.find((b) => b.includes("#separator:") || b.includes(";")) || blocks[blocks.length - 1];
  }
  return raw;
}

export async function generateCardsWithGemini({
  apiKey,
  model = "gemini-2.5-flash",
  moduleName,
  moduleShortName = "",
  documentName,
  documentType = "",
  targetTag,
  deckName,
  pdfBlob = null,
  sourceNotes = "",
  extraInstructions = "",
  slideFocus = "",
  skillMarkdown = "",
}) {
  const key = String(apiKey || "").trim();
  if (!key) {
    throw new Error(
      "Kein Gemini-API-Key eingetragen. Du kannst ihn optional unter Einstellungen hinterlegen, oder den Skill-Prompt-Button nutzen."
    );
  }

  const promptText = buildSkillPrompt({
    moduleName,
    moduleShortName,
    documentName,
    documentType,
    targetTag,
    deckName,
    extraInstructions,
    slideFocus,
    skillMarkdown,
  });

  const parts = [];
  if (pdfBlob) {
    const sizeMb = pdfBlob.size / (1024 * 1024);
    if (sizeMb > 18.0) {
      throw new Error(
        `Die PDF-Datei ist ${sizeMb.toFixed(1)} MB groß (Browser-Inline-Limit 18 MB). Nutze stattdessen den kopierbaren Skill-Prompt oder Textauszüge.`
      );
    }
    const b64 = await blobToBase64(pdfBlob);
    parts.push({ inline_data: { mime_type: "application/pdf", data: b64 } });
  }

  let fullPrompt = promptText;
  if (sourceNotes.trim()) {
    fullPrompt += `\n\n=== EINGEFÜGTE VORLESUNGSNOTIZEN / TEXT ===\n${sourceNotes.trim()}`;
  }
  parts.push({ text: fullPrompt });

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts }],
      generationConfig: { temperature: 0.25 },
    }),
  });

  if (!res.ok) {
    const errTxt = await res.text().catch(() => "");
    throw new Error(`Gemini API Fehler (${res.status}): ${errTxt.slice(0, 260)}`);
  }

  const data = await res.json();
  const candidates = data.candidates || [];
  if (!candidates.length) {
    throw new Error("Gemini hat keine Antwort zurückgegeben.");
  }

  const rawText = (candidates[0]?.content?.parts || [])
    .map((p) => p.text || "")
    .join("\n")
    .trim();

  const block = extractCodeBlockOrText(rawText);
  const parsed = parseAnkiText(block, normalizeTags([targetTag]), deckName);
  const reqTags = normalizeTags([targetTag]);
  for (const c of parsed.cards) {
    c.tags = normalizeTags([...reqTags, ...c.tags]);
  }

  return { raw_response: rawText, cards: parsed.cards, warnings: parsed.warnings };
}
