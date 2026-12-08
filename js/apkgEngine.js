import { generateAnkiGuid, normalizeTags } from "./utils.js";

export const MODEL_BASIC_ID = 1607392319;
export const MODEL_CLOZE_ID = 1607392320;

const CARD_CSS = `
.card {
  font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
  font-size: 18px;
  line-height: 1.55;
  text-align: left;
  color: #1A1917;
  background-color: #FFFFFF;
  padding: 24px;
  max-width: 720px;
  margin: 0 auto;
}
.nightMode .card, .card.nightMode {
  color: #F3F2EE;
  background-color: #1F1E1B;
}
.cloze {
  font-weight: 700;
  color: #2563EB;
}
.nightMode .cloze {
  color: #60A5FA;
}
hr#answer {
  border: 0;
  border-top: 1px solid #E5E2DC;
  margin: 18px 0;
}
.nightMode hr#answer {
  border-top-color: #3A3833;
}
.extra {
  margin-top: 14px;
  padding: 12px 14px;
  border-left: 3px solid #2563EB;
  background: #F8F7F4;
  color: #4A4843;
  font-size: 15px;
  border-radius: 4px;
}
.nightMode .extra {
  background: #2A2925;
  color: #D4D1C9;
  border-left-color: #60A5FA;
}
`.trim();

const LATEX_PRE =
  "\\documentclass[12pt]{article}\n" +
  "\\special{papersize=3in,5in}\n" +
  "\\usepackage[utf8]{inputenc}\n" +
  "\\usepackage{amssymb,amsmath}\n" +
  "\\pagestyle{empty}\n" +
  "\\setlength{\\parindent}{0in}\n" +
  "\\begin{document}\n";
const LATEX_POST = "\\end{document}";

let engineOverrides = {
  initSqlJsFn: null,
  wasmLocateFile: null,
  JSZipCtor: null,
};
let cachedSqlPromise = null;

export function configureApkgEngine(opts = {}) {
  engineOverrides = { ...engineOverrides, ...opts };
  cachedSqlPromise = null;
}

async function getSqlInstance() {
  if (!cachedSqlPromise) {
    const initFn = engineOverrides.initSqlJsFn || globalThis.initSqlJs;
    if (typeof initFn !== "function") {
      throw new Error("SQL.js (sql-wasm.js) wurde nicht geladen.");
    }
    const locate =
      engineOverrides.wasmLocateFile ||
      ((file) => (file.endsWith(".wasm") ? "./vendor/sql-wasm.wasm" : `./vendor/${file}`));
    cachedSqlPromise = initFn({ locateFile: locate });
  }
  return cachedSqlPromise;
}

function getJSZip() {
  const Ctor = engineOverrides.JSZipCtor || globalThis.JSZip;
  if (!Ctor) {
    throw new Error("JSZip wurde nicht geladen.");
  }
  return Ctor;
}

/** Pure-JS RFC 3174 SHA-1 (works in HTTP, HTTPS, and Node without crypto.subtle). */
export function sha1Hex(inputStr) {
  const bytes = new TextEncoder().encode(String(inputStr || ""));
  const len = bytes.length;
  const words = [];
  for (let i = 0; i < len; i++) {
    words[i >> 2] = (words[i >> 2] || 0) | (bytes[i] << (24 - (i % 4) * 8));
  }
  words[len >> 2] = (words[len >> 2] || 0) | (0x80 << (24 - (len % 4) * 8));
  const totalWords = (((len + 8) >> 6) + 1) * 16;
  const padded = new Array(totalWords).fill(0);
  for (let i = 0; i < words.length; i++) padded[i] = words[i];
  const bitLen = len * 8;
  padded[totalWords - 2] = Math.floor(bitLen / 0x100000000);
  padded[totalWords - 1] = bitLen >>> 0;

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const w = new Array(80);
  const rotl = (n, s) => (n << s) | (n >>> (32 - s));

  for (let i = 0; i < padded.length; i += 16) {
    for (let j = 0; j < 16; j++) w[j] = padded[i + j] | 0;
    for (let j = 16; j < 80; j++) w[j] = rotl(w[j - 3] ^ w[j - 8] ^ w[j - 14] ^ w[j - 16], 1);

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let j = 0; j < 80; j++) {
      let f, k;
      if (j < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (j < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (j < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (rotl(a, 5) + f + e + k + w[j]) | 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = temp;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
  }

  return [h0, h1, h2, h3, h4]
    .map((v) => (v >>> 0).toString(16).padStart(8, "0"))
    .join("");
}

function deterministicDeckId(deckName) {
  const clean = String(deckName || "").trim();
  if (!clean || clean.toLowerCase() === "default") return 1;
  // Safe 44-bit positive integer <= Number.MAX_SAFE_INTEGER
  const hex = sha1Hex(clean).slice(0, 11);
  return parseInt(hex, 16) + 1000000000000;
}

function stripHtmlForSfld(text) {
  const noTags = String(text || "").replace(/<[^>]+>/g, "");
  if (typeof document !== "undefined") {
    const ta = document.createElement("textarea");
    ta.innerHTML = noTags;
    return ta.value.trim();
  }
  return noTags
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function formatAnkiHtml(text) {
  if (!text) return "";
  return String(text).replace(/\r\n/g, "\n").replace(/\n/g, "<br>");
}

export function extractClozeOrdinals(text) {
  const nums = new Set();
  const re = /\{\{c(\d+)::/g;
  let m;
  while ((m = re.exec(text || "")) !== null) {
    const n = parseInt(m[1], 10);
    if (n > 0) nums.add(n);
  }
  if (!nums.size) return [0];
  return Array.from(nums)
    .sort((a, b) => a - b)
    .map((n) => n - 1);
}

function buildModels(nowSec) {
  return {
    [String(MODEL_BASIC_ID)]: {
      id: MODEL_BASIC_ID,
      name: "StudyStudio Basic",
      type: 0,
      mod: nowSec,
      usn: -1,
      sortf: 0,
      did: 1,
      tmpls: [
        {
          name: "Card 1",
          ord: 0,
          qfmt: "{{Front}}",
          afmt: '{{FrontSide}}<hr id=answer>{{Back}}{{#Extra}}<div class="extra">{{Extra}}</div>{{/Extra}}',
          bqfmt: "",
          bafmt: "",
          did: null,
          bfont: "",
          bsize: 0,
        },
      ],
      flds: [
        { name: "Front", ord: 0, sticky: false, rtl: false, font: "Arial", size: 20, media: [] },
        { name: "Back", ord: 1, sticky: false, rtl: false, font: "Arial", size: 20, media: [] },
        { name: "Extra", ord: 2, sticky: false, rtl: false, font: "Arial", size: 16, media: [] },
      ],
      css: CARD_CSS,
      latexPre: LATEX_PRE,
      latexPost: LATEX_POST,
      latexsvg: false,
      req: [[0, "all", [0]]],
      tags: [],
      vers: [],
    },
    [String(MODEL_CLOZE_ID)]: {
      id: MODEL_CLOZE_ID,
      name: "StudyStudio Cloze",
      type: 1,
      mod: nowSec,
      usn: -1,
      sortf: 0,
      did: 1,
      tmpls: [
        {
          name: "Cloze",
          ord: 0,
          qfmt: "{{cloze:Text}}",
          afmt: '{{cloze:Text}}<br>{{#Back Extra}}<div class="extra">{{Back Extra}}</div>{{/Back Extra}}',
          bqfmt: "",
          bafmt: "",
          did: null,
          bfont: "",
          bsize: 0,
        },
      ],
      flds: [
        { name: "Text", ord: 0, sticky: false, rtl: false, font: "Arial", size: 20, media: [] },
        { name: "Back Extra", ord: 1, sticky: false, rtl: false, font: "Arial", size: 16, media: [] },
      ],
      css: CARD_CSS,
      latexPre: LATEX_PRE,
      latexPost: LATEX_POST,
      latexsvg: false,
      req: [[0, "any", [0]]],
      tags: [],
      vers: [],
    },
  };
}

function deckEntry(id, name, nowSec) {
  return {
    id,
    name,
    mod: nowSec,
    usn: -1,
    lrnToday: [0, 0],
    revToday: [0, 0],
    newToday: [0, 0],
    timeToday: [0, 0],
    collapsed: false,
    browserCollapsed: false,
    desc: "",
    dyn: 0,
    conf: 1,
    extendNew: 10,
    extendRev: 50,
  };
}

export async function exportCardsToApkgBytes(cards, defaultDeck = "Master") {
  if (!cards || !cards.length) {
    throw new Error("Keine Karten zum Exportieren ausgewählt.");
  }

  const SQL = await getSqlInstance();
  const JSZip = getJSZip();

  const nowSec = Math.floor(Date.now() / 1000);
  const nowMs = Date.now();

  const decksDict = { "1": deckEntry(1, "Default", nowSec) };
  const deckNameToId = { Default: 1 };

  for (const card of cards) {
    const dname = String(card.deck_name || defaultDeck || "Master").trim() || "Master";
    if (!(dname in deckNameToId)) {
      const did = deterministicDeckId(dname);
      deckNameToId[dname] = did;
      decksDict[String(did)] = deckEntry(did, dname, nowSec);
    }
  }

  const firstDeck = String(cards[0].deck_name || defaultDeck || "Master").trim() || "Master";
  const curDeckId = deckNameToId[firstDeck] || 1;
  const allDeckIds = Object.values(deckNameToId);

  const db = new SQL.Database();
  try {
    db.run(`
      CREATE TABLE col (
        id integer PRIMARY KEY,
        crt integer NOT NULL,
        mod integer NOT NULL,
        scm integer NOT NULL,
        ver integer NOT NULL,
        dty integer NOT NULL,
        usn integer NOT NULL,
        ls integer NOT NULL,
        conf text NOT NULL,
        models text NOT NULL,
        decks text NOT NULL,
        dconf text NOT NULL,
        tags text NOT NULL
      );
      CREATE TABLE notes (
        id integer PRIMARY KEY,
        guid text NOT NULL,
        mid integer NOT NULL,
        mod integer NOT NULL,
        usn integer NOT NULL,
        tags text NOT NULL,
        flds text NOT NULL,
        sfld text NOT NULL,
        csum integer NOT NULL,
        flags integer NOT NULL,
        data text NOT NULL
      );
      CREATE TABLE cards (
        id integer PRIMARY KEY,
        nid integer NOT NULL,
        did integer NOT NULL,
        ord integer NOT NULL,
        mod integer NOT NULL,
        usn integer NOT NULL,
        type integer NOT NULL,
        queue integer NOT NULL,
        due integer NOT NULL,
        ivl integer NOT NULL,
        factor integer NOT NULL,
        reps integer NOT NULL,
        lapses integer NOT NULL,
        left integer NOT NULL,
        odue integer NOT NULL,
        odid integer NOT NULL,
        flags integer NOT NULL,
        data text NOT NULL
      );
      CREATE TABLE revlog (
        id integer PRIMARY KEY,
        cid integer NOT NULL,
        usn integer NOT NULL,
        ease integer NOT NULL,
        ivl integer NOT NULL,
        lastIvl integer NOT NULL,
        factor integer NOT NULL,
        time integer NOT NULL,
        type integer NOT NULL
      );
      CREATE TABLE graves (
        usn integer NOT NULL,
        oid integer NOT NULL,
        type integer NOT NULL
      );
      CREATE INDEX ix_notes_usn ON notes (usn);
      CREATE INDEX ix_cards_usn ON cards (usn);
      CREATE INDEX ix_revlog_usn ON revlog (usn);
      CREATE INDEX ix_cards_nid ON cards (nid);
      CREATE INDEX ix_cards_sched ON cards (did, queue, due);
      CREATE INDEX ix_revlog_cid ON revlog (cid);
      CREATE INDEX ix_notes_csum ON notes (csum);
    `);

    const conf = {
      nextPos: 1,
      estTimes: true,
      activeDecks: allDeckIds,
      sortType: "noteFld",
      timeLim: 0,
      sortBackwards: false,
      addToCur: true,
      curDeck: curDeckId,
      newBury: true,
      newSpread: 0,
      dueCounts: true,
      curModel: String(MODEL_BASIC_ID),
      collapseTime: 1200,
    };

    const dconf = {
      "1": {
        id: 1,
        name: "Default",
        mod: nowSec,
        usn: 0,
        maxTaken: 60,
        autoplay: true,
        timer: 0,
        replayq: true,
        new: { bury: false, delays: [1, 10], initialFactor: 2500, ints: [1, 4, 7], order: 1, perDay: 20, separate: true },
        rev: { bury: false, ease4: 1.3, fuzz: 0.05, ivlFct: 1, maxIvl: 36500, minSpace: 1, perDay: 200 },
        lapse: { delays: [10], leechAction: 0, leechFails: 8, minInt: 1, mult: 0 },
      },
    };

    db.run(
      "INSERT INTO col (id, crt, mod, scm, ver, dty, usn, ls, conf, models, decks, dconf, tags) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [
        1,
        nowSec,
        nowMs,
        nowMs,
        11,
        0,
        0,
        0,
        JSON.stringify(conf),
        JSON.stringify(buildModels(nowSec)),
        JSON.stringify(decksDict),
        JSON.stringify(dconf),
        JSON.stringify({}),
      ]
    );

    const insertNote = db.prepare(
      "INSERT INTO notes (id, guid, mid, mod, usn, tags, flds, sfld, csum, flags, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    );
    const insertCard = db.prepare(
      "INSERT INTO cards (id, nid, did, ord, mod, usn, type, queue, due, ivl, factor, reps, lapses, left, odue, odid, flags, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    );

    let nextNid = nowMs;
    let nextCid = nowMs + 1;
    let dueCounter = 1;

    try {
      for (const card of cards) {
        const isCloze = String(card.note_type || "Basic").toLowerCase() === "cloze";
        const guid = String(card.anki_guid || "").trim() || generateAnkiGuid();
        const tagsList = normalizeTags(card.tags || []);
        const tagsStr = tagsList.length ? ` ${tagsList.join(" ")} ` : "";

        const front = formatAnkiHtml(card.front || "");
        const back = formatAnkiHtml(card.back || "");
        const extra = formatAnkiHtml(card.extra || "");

        const mid = isCloze ? MODEL_CLOZE_ID : MODEL_BASIC_ID;
        const flds = isCloze ? `${front}\x1f${back}` : `${front}\x1f${back}\x1f${extra}`;
        const ordinals = isCloze ? extractClozeOrdinals(front) : [0];

        const sfld = stripHtmlForSfld(front);
        const csum = parseInt(sha1Hex(sfld).slice(0, 8), 16);

        const nid = nextNid++;
        insertNote.run([nid, guid, mid, nowSec, -1, tagsStr, flds, sfld, csum, 0, ""]);

        const dname = String(card.deck_name || defaultDeck || "Master").trim() || "Master";
        const did = deckNameToId[dname] || 1;

        for (const ordIdx of ordinals) {
          const cid = nextCid++;
          insertCard.run([cid, nid, did, ordIdx, nowSec, -1, 0, 0, dueCounter++, 0, 0, 0, 0, 0, 0, 0, 0, ""]);
        }
      }
    } finally {
      insertNote.free();
      insertCard.free();
    }

    const sqliteBytes = db.export();
    const zip = new JSZip();
    zip.file("collection.anki2", sqliteBytes);
    zip.file("media", "{}");
    return await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  } finally {
    db.close();
  }
}

export async function exportCardsToApkgBlob(cards, defaultDeck = "Master") {
  const bytes = await exportCardsToApkgBytes(cards, defaultDeck);
  return new Blob([bytes], { type: "application/octet-stream" });
}

export async function parseApkgArrayBuffer(arrayBuffer) {
  const SQL = await getSqlInstance();
  const JSZip = getJSZip();

  let zip;
  try {
    zip = await JSZip.loadAsync(arrayBuffer);
  } catch {
    throw new Error("Die hochgeladene Datei ist kein gültiges .apkg-ZIP-Archiv.");
  }

  let dbMember = null;
  if (zip.file("collection.anki21")) dbMember = zip.file("collection.anki21");
  else if (zip.file("collection.anki2")) dbMember = zip.file("collection.anki2");
  else if (zip.file("collection.anki21b")) {
    throw new Error(
      "Diese .apkg-Datei nutzt das komprimierte Anki-2.1b-Format. Bitte exportiere in Anki erneut mit 'Unterstützung für ältere Anki-Versionen' oder als Textdatei (.txt)."
    );
  } else {
    throw new Error("Keine Anki-Datenbank (collection.anki2 / anki21) in der .apkg-Datei gefunden.");
  }

  const dbBytes = await dbMember.async("uint8array");
  const db = new SQL.Database(dbBytes);
  try {
    const colRes = db.exec("SELECT models, decks FROM col LIMIT 1");
    if (!colRes.length || !colRes[0].values.length) {
      throw new Error("Die Anki-Sammlung enthält keine col-Metadaten.");
    }

    const models = JSON.parse(colRes[0].values[0][0] || "{}");
    const decks = JSON.parse(colRes[0].values[0][1] || "{}");

    const deckNameById = {};
    for (const [did, info] of Object.entries(decks)) {
      deckNameById[String(did)] = info.name || "Default";
    }

    const noteDeckByNid = {};
    const cardsRes = db.exec("SELECT nid, did FROM cards ORDER BY ord ASC");
    if (cardsRes.length) {
      for (const [nid, did] of cardsRes[0].values) {
        if (!(nid in noteDeckByNid)) {
          noteDeckByNid[nid] = deckNameById[String(did)] || "Default";
        }
      }
    }

    const notesRes = db.exec("SELECT id, mid, tags, flds FROM notes ORDER BY id ASC");
    const cards = [];
    if (notesRes.length) {
      for (const [nid, mid, rawTags, rawFlds] of notesRes[0].values) {
        const minfo = models[String(mid)] || {};
        const isCloze = Number(minfo.type || 0) === 1 || String(minfo.name || "").toLowerCase().includes("cloze");
        const flds = String(rawFlds || "").split("\x1f");
        const front = (flds[0] || "").trim();
        const back = (flds[1] || "").trim();
        const extra = !isCloze && flds.length >= 3 ? (flds[2] || "").trim() : "";
        if (!front) continue;

        const tags = normalizeTags(String(rawTags || "").trim().split(/\s+/));
        const noteType = isCloze || /\{\{c\d+::/.test(front) ? "Cloze" : "Basic";
        const deckName = noteDeckByNid[nid] || "Default";
        const mSlide = `${front} ${back} ${extra}`.match(/(?:Slide|Folie|S\.)\s*(\d+)/i);
        const isKlausur = /\b(?:KLAUSURRELEVANT|HIGH\s+YIELD|Klausurrelevant|Klausur)\b/i.test(
          `${front} ${back} ${extra} ${tags.join(" ")}`
        );

        cards.push({
          note_type: noteType,
          front,
          back,
          extra,
          tags,
          deck_name: deckName,
          source_page: mSlide ? parseInt(mSlide[1], 10) : null,
          klausurrelevant: isKlausur,
        });
      }
    }

    const uniqueDecks = Array.from(new Set(cards.map((c) => c.deck_name).filter(Boolean))).sort();
    return { cards, decks: uniqueDecks, total: cards.length };
  } finally {
    db.close();
  }
}
