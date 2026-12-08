import { parseAnkiText } from "./ankiParser.js";
import { SEED_DATA } from "./seedData.js";
import { normalizeTags } from "./utils.js";

export function buildSkillPrompt({
  moduleName,
  documentName,
  targetTag,
  deckName,
  extraInstructions = "",
  slideFocus = "",
}) {
  const focusLine = slideFocus.trim() ? `- Fokus-Seiten / Folien: ${slideFocus.trim()}\n` : "";
  const extraLine = extraInstructions.trim() ? `- Zusätzliche Hinweise: ${extraInstructions.trim()}\n` : "";

  return (
    "Du erstellst hochwertige Anki-Lernkarten exakt nach dem folgenden Skill (`anki-flashcard-creator`):\n\n" +
    "=== SKILL-REGELN ===\n" +
    `${SEED_DATA.skillMarkdown.trim()}\n` +
    "=== ENDE SKILL-REGELN ===\n\n" +
    "KONTEXT FÜR DIESEN AUFTRAG:\n" +
    `- Modul: ${moduleName}\n` +
    `- Dokument / Vorlesung: ${documentName}\n` +
    `- Pflicht-Tag (muss auf jede Karte!): ${targetTag}\n` +
    `- Ziel-Deck: ${deckName}\n` +
    focusLine +
    extraLine +
    "- Scanne jede Seite auf handschriftliche GoodNotes-Notizen, Unterstreichungen, 'Klausur', 'Klausurrelevant', 'Wichtig' oder '!'. " +
    "Markiere solche Karten mit `[... - KLAUSURRELEVANT | Slide X Note]` im Prompt und füge den Tag `klausurrelevant` hinzu.\n" +
    "- Gib ZUERST eine kurze 3-Satz-Zusammenfassung (Big Picture) und DANACH alle Karten in EINEM einzigen ```text Codeblock mit:\n" +
    "  #separator:Semicolon\n" +
    "  #html:true\n" +
    "  #notetype column:1\n" +
    `  #deck:${deckName}\n` +
    "  #tags column:4\n" +
    `  und pro Zeile: Notetype;Front_or_Text;Back_or_Extra;Tags (z. B. ${targetTag} oder ${targetTag} klausurrelevant).\n` +
    "- Keine rohen Zeilenumbrüche innerhalb eines Feldes (nutze `<br>`). Semikolons im Text mit `\"...\"` quoten."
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
  documentName,
  targetTag,
  deckName,
  pdfBlob = null,
  sourceNotes = "",
  extraInstructions = "",
  slideFocus = "",
}) {
  const key = String(apiKey || "").trim();
  if (!key) {
    throw new Error(
      "Kein Gemini-API-Key eingetragen. Du kannst ihn optional unter „Einstellungen & Skill“ hinterlegen, oder den „Skill-Prompt kopieren“-Button nutzen."
    );
  }

  const promptText = buildSkillPrompt({
    moduleName,
    documentName,
    targetTag,
    deckName,
    extraInstructions,
    slideFocus,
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
