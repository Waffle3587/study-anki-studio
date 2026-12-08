import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const initSqlJs = require(path.join(ROOT, "vendor", "sql-wasm.js"));
const JSZip = require(path.join(ROOT, "vendor", "jszip.min.js"));

import { buildSkillPrompt } from "../js/aiClient.js";
import { parseAnkiText, exportCardsToAnkiText } from "../js/ankiParser.js";
import {
  configureApkgEngine,
  exportCardsToApkgBytes,
  parseApkgArrayBuffer,
  sha1Hex,
} from "../js/apkgEngine.js";
import { checkCandidate, scanAllDuplicates } from "../js/duplicateChecker.js";
import { generateStudyPlan } from "../js/planner.js";
import { lintCard } from "../js/qualityLinter.js";
import { SEED_DATA } from "../js/seedData.js";
import { drivePreviewUrl, extractDriveFileId, isLocalDocumentId } from "../js/utils.js";

configureApkgEngine({
  initSqlJsFn: initSqlJs,
  wasmLocateFile: (file) => path.join(ROOT, "vendor", file),
  JSZipCtor: JSZip,
});

// 1. Verify pure-JS SHA-1 matches Node's native crypto SHA-1 on UTF-8 umlauts
for (const sample of ["Hello", "Überprüfung äöüß €", "Hauschildt et al. (2016)"]) {
  const expected = crypto.createHash("sha1").update(sample, "utf8").digest("hex");
  assert.equal(sha1Hex(sample), expected, `SHA-1 mismatch for ${sample}`);
}
console.log("✓ Pure-JS SHA-1 matches native SHA-1 (UTF-8)");

// 2. Verify Anki text parser on exact SKILL.md template example
const skillTemplate = `\`\`\`text
#separator:Semicolon
#html:true
#notetype column:1
#tags:tim::ch02
Cloze;[TIM Ch.2 - KLAUSURRELEVANT | Slide 19 Note] According to <b>Hauschildt et al. (2016)</b>, the 6 hierarchical <b>evaluation areas of innovation success</b> are:<br>1. {{c1::Micro level (single project)}}<br>2. {{c1::Semi-micro level ("project family")}}<br>3. {{c2::Macro level (summary of several projects)}}<br>4. {{c2::Company (program, portfolio)}}<br>5. {{c3::Industry sector}}<br>6. {{c3::Nation}};Marked as Klausurrelevant on Slide 19. <i>Tip: Paste screenshot of Slide 19 pyramid here if desired.</i>
Basic;[TIM Ch.2 - Empirical Research] According to <b>Kaufmann &amp; Kock (2022)</b>, how does project management effort (X) affect project profitability/margin (Y), and how does project complexity moderate this?;<b>Finding:</b> PM effort has a positive causal effect on project margin (with diminishing marginal returns), and this positive effect is significantly stronger under <b>high project complexity</b>.
\`\`\``;
const parsedText = parseAnkiText(skillTemplate, [], "Master::01 TIM");
assert.equal(parsedText.cards.length, 2);
assert.equal(parsedText.cards[0].note_type, "Cloze");
assert.equal(parsedText.cards[0].source_page, 19);
assert.equal(parsedText.cards[0].klausurrelevant, true);
assert.ok(parsedText.cards[0].tags.includes("tim::ch02"));
assert.ok(parsedText.cards[0].tags.includes("klausurrelevant"));
assert.equal(parsedText.cards[1].note_type, "Basic");
console.log("✓ Anki text parser passed SKILL.md template & quoting checks");

// 3. Verify binary .apkg export & round-trip via sql.js + JSZip
const exportCards = [
  {
    anki_guid: "pwa1234567",
    note_type: "Cloze",
    front: "Übung: 1. {{c1::Erste Lücke}}<br>2. {{c2::Zweite Lücke}}<br>3. {{c3::Dritte Lücke}}",
    back: "Hinweis äöüß",
    extra: "",
    tags: ["tim::ch02", "klausurrelevant"],
    deck_name: "Master::01 TIM",
  },
  {
    anki_guid: "pwa7654321",
    note_type: "Basic",
    front: "Was ist der Kapitalwert (NPV)?",
    back: "Summe aller diskontierten Zahlungsströme minus Investition.",
    extra: "Folie 4",
    tags: ["vv::ch02_dcf"],
    deck_name: "Master::03 Venture Valuation",
  },
];

const apkgBytes = await exportCardsToApkgBytes(exportCards);
assert.ok(apkgBytes instanceof Uint8Array && apkgBytes.length > 500);
fs.writeFileSync("/tmp/test_pwa_export.apkg", apkgBytes);

const parsedApkg = await parseApkgArrayBuffer(apkgBytes.buffer.slice(apkgBytes.byteOffset, apkgBytes.byteOffset + apkgBytes.byteLength));
assert.equal(parsedApkg.total, 2);
assert.equal(parsedApkg.cards[0].note_type, "Cloze");
assert.deepEqual(parsedApkg.cards[0].tags, ["tim::ch02", "klausurrelevant"]);
assert.equal(parsedApkg.cards[1].deck_name, "Master::03 Venture Valuation");
console.log("✓ Client-side binary .apkg export & round-trip parse passed");

// 4. Verify text exporter
const txtExport = exportCardsToAnkiText(exportCards);
assert.ok(txtExport.includes("#separator:Semicolon"));
assert.ok(txtExport.includes("Master::03 Venture Valuation"));
console.log("✓ Anki auto-header text exporter passed");

// 5. Verify duplicate checker (including cross Basic <-> Cloze on seed cards)
const c1 = SEED_DATA.cards.find((c) => c.note_type === "Cloze");
const c3 = SEED_DATA.cards.find((c) => c.id === 3);
const dups = scanAllDuplicates(SEED_DATA.cards, []);
assert.ok(dups.length >= 1, "Expected duplicate pair between seeded Hauschildt Cloze & Basic cards");
assert.ok(dups[0].score >= 0.7, `Expected >=0.70 score, got ${dups[0].score}`);

const candMatches = checkCandidate(c3, [c1], []);
assert.ok(candMatches.length === 1 && candMatches[0].score >= 0.7);
console.log("✓ Duplicate checker passed (score:", dups[0].score + ")");

// 6. Verify quality linter
const badLint = lintCard({ note_type: "Cloze", front: "Zeile 1\nZeile 2", back: "", tags: [] });
assert.equal(badLint.valid, false);
assert.ok(badLint.issues.some((i) => i.code === "missing_tags"));
assert.ok(badLint.issues.some((i) => i.code === "missing_cloze_markup"));
assert.ok(badLint.issues.some((i) => i.code === "raw_newline_in_cloze"));
console.log("✓ Quality linter passed");

// 7. Verify planner on real seeded Drive modules
const testState = {
  modules: JSON.parse(JSON.stringify(SEED_DATA.modules)),
  documents: JSON.parse(JSON.stringify(SEED_DATA.documents)),
  cards: JSON.parse(JSON.stringify(SEED_DATA.cards)),
  plannerConfig: { daily_hours: 3.0, study_days_per_week: 5, review_buffer_days: 5 },
};
testState.modules[0].exam_date = "2027-02-15";
const plan = generateStudyPlan(testState, new Date("2026-12-08T00:00:00"));
assert.ok(plan.schedule_days.length >= 14);
assert.ok(plan.schedule_days[0].tasks.length >= 1);
console.log("✓ Study planner passed");

// 8. Verify Drive preview URL, link extractor & local ID helpers
assert.equal(
  extractDriveFileId("https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWx/view?usp=sharing"),
  "1AbCdEfGhIjKlMnOpQrStUvWx"
);
assert.equal(
  extractDriveFileId("https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQrStUvWx"),
  "1AbCdEfGhIjKlMnOpQrStUvWx"
);
assert.equal(
  extractDriveFileId("1AbCdEfGhIjKlMnOpQrStUvWx"),
  "1AbCdEfGhIjKlMnOpQrStUvWx"
);
assert.equal(extractDriveFileId("https://example.com/no-drive-id"), "");
assert.equal(
  drivePreviewUrl("1AbCdEfGhIjKlMnOpQrStUvWx"),
  "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWx/preview"
);
assert.equal(isLocalDocumentId("local_12345"), true);
assert.equal(isLocalDocumentId("1AbCdEfGhIjKlMnOpQrStUvWx"), false);
console.log("✓ Drive URL helpers & local document ID checks passed");

// 9. Verify revised SKILL.md seed update & 4-column quoted parser (with Big Picture prose + German Lückentext)
assert.ok(SEED_DATA.skillMarkdown.includes("max. 4 Lücken pro Note"), "SEED_DATA should use revised SKILL.md");
assert.ok(SEED_DATA.skillMarkdown.includes("#tags column:4"));

const aiResponseWithProse = `Satz 1 Big Picture. Satz 2 Zusammenhang. Satz 3 Klausurfokus.

\`\`\`text
#separator:Semicolon
#html:true
#notetype column:1
#deck:Master::01 TIM
#tags column:4
"Lückentext";"[TIM Kap.2 | KLAUSURRELEVANT | Folie 19 Note] Phasen: 1. {{c1::Idee}}, 2. {{c2::Prüfung}}.";"Handschriftlich markiert.";"tim::ch02 klausurrelevant"
"Basic";"[TIM Kap.2 | S. 4] Was unterscheidet <b>Push</b> &amp; <b>Pull</b>?";"<b>Push:</b> Technologie.<br><b>Pull:</b> Bedarf.";"tim::ch02"
\`\`\`

Teil 1/2, sage 'weiter' für Teil 2`;

const parsedRevised = parseAnkiText(aiResponseWithProse, [], "Master::Fallback");
assert.equal(parsedRevised.cards.length, 2);
assert.equal(parsedRevised.cards[0].note_type, "Cloze");
assert.equal(parsedRevised.cards[0].source_page, 19);
assert.equal(parsedRevised.cards[0].klausurrelevant, true);
assert.equal(parsedRevised.cards[0].deck_name, "Master::01 TIM");
assert.equal(parsedRevised.cards[1].note_type, "Basic");
assert.ok(parsedRevised.cards[1].front.includes("&amp;"));
console.log("✓ Revised 4-column quoted Skill parser & Lückentext support passed");

// 10. Verify exportCardsToAnkiText quotes every field & omits <div class="extra">
const skillTxtExport = exportCardsToAnkiText([
  {
    note_type: "Basic",
    front: "[TIM Kap.1 | S. 4] Forschung &amp; Entwicklung?",
    back: "Antwort",
    extra: "Quelle: Muster (2024)",
    tags: ["tim::ch01"],
    deck_name: "Master::01 TIM",
  },
]);
assert.ok(skillTxtExport.includes("#deck:Master::01 TIM"));
assert.ok(skillTxtExport.includes("#tags column:4"));
assert.ok(!skillTxtExport.includes('<div class="extra">'));
assert.ok(skillTxtExport.includes('"Basic";"[TIM Kap.1 | S. 4] Forschung &amp; Entwicklung?";"Antwort<br><i>Quelle: Muster (2024)</i>";"tim::ch01"'));
console.log("✓ Revised Anki text exporter passed");

// 11. Verify new linter rules: too_many_clozes, disallowed_html, raw_newline_in_field, unescaped_ampersand
const strictLint = lintCard({
  note_type: "Cloze",
  front: "1. {{c1::a}} 2. {{c2::b}} 3. {{c3::c}} 4. {{c4::d}} 5. {{c5::e}} & Mehr",
  back: '<div class="bad">\nExtra</div>',
  extra: "",
  tags: ["tim::ch02"],
});
assert.ok(strictLint.issues.some((i) => i.code === "too_many_clozes"));
assert.ok(strictLint.issues.some((i) => i.code === "disallowed_html"));
assert.ok(strictLint.issues.some((i) => i.code === "raw_newline_in_field"));
assert.ok(strictLint.issues.some((i) => i.code === "unescaped_ampersand"));
console.log("✓ Revised Skill quality linter rules passed");

// 12. Verify buildSkillPrompt includes new Skill parameters and custom skill override
const builtPrompt = buildSkillPrompt({
  moduleName: "01 TIM",
  moduleShortName: "TIM",
  documentName: "VL02.pdf",
  documentType: "Folien",
  targetTag: "tim::ch02",
  deckName: "Master::01 TIM",
  skillMarkdown: "CUSTOM_SKILL_TEXT",
});
assert.ok(builtPrompt.includes("CUSTOM_SKILL_TEXT"));
assert.ok(builtPrompt.includes("DOKUMENTTYP: Folien"));
assert.ok(builtPrompt.includes("KÜRZEL: TIM"));
assert.ok(builtPrompt.includes("MAX_KARTEN: 30"));
console.log("✓ Skill prompt builder & custom Skill override passed");
