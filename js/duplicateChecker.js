const STOPWORDS = new Set([
  "der","die","das","ein","eine","einer","eines","einem","einen","und","oder","aber","als","wie","was","wer","wo","wann","warum",
  "welche","welcher","welches","sind","ist","war","werden","wird","hat","haben","von","zu","zum","zur","in","im","an","am","auf",
  "aus","bei","mit","nach","für","über","unter","zwischen","durch","sich","man","es","dem","den","des","nicht","kein","keine",
  "laut","gemäß","nenne","beschreibe","erkläre",
  "the","a","an","and","or","but","as","how","what","who","where","when","why","which","are","is","was","were","be","been","being",
  "has","have","had","of","to","in","on","at","from","by","with","for","about","under","between","through","it","its","this","that",
  "these","those","not","no","does","do","did","according","define","explain","describe","following"
]);

export function canonicalPairKey(keyA, keyB) {
  return keyA <= keyB ? `${keyA}|${keyB}` : `${keyB}|${keyA}`;
}

export function unwrapCloze(text) {
  return String(text || "").replace(/\{\{c\d+::([\s\S]*?)\}\}/g, (_, inner) => {
    const idx = inner.indexOf("::");
    return idx >= 0 ? inner.slice(0, idx) : inner;
  });
}

function extractClozeTargets(text) {
  const out = [];
  const re = /\{\{c\d+::([\s\S]*?)\}\}/g;
  let m;
  while ((m = re.exec(text || "")) !== null) {
    const idx = m[1].indexOf("::");
    const ans = (idx >= 0 ? m[1].slice(0, idx) : m[1]).trim();
    if (ans) out.push(ans);
  }
  return out;
}

function unescapeEntities(s) {
  if (typeof document !== "undefined") {
    const ta = document.createElement("textarea");
    ta.innerHTML = s;
    return ta.value;
  }
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

export function normalizeText(text, stripPrefix = true) {
  if (!text) return "";
  let s = unwrapCloze(text);
  s = s.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " ");
  s = unescapeEntities(s);
  if (stripPrefix) s = s.replace(/^\s*\[[^\]]{2,80}\]\s*/, "");
  return s.toLowerCase().replace(/[^\w\säöüß]/g, " ").replace(/\s+/g, " ").trim();
}

export function tokenize(normText) {
  const tokens = new Set();
  for (const tok of normText.split(" ")) {
    if (tok.length >= 2 && !STOPWORDS.has(tok)) tokens.add(tok);
  }
  return tokens;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter ? inter / (a.size + b.size - inter) : 0;
}

function dice(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return (2 * inter) / (a.size + b.size);
}

function sequenceSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const mapA = new Map();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    mapA.set(bg, (mapA.get(bg) || 0) + 1);
  }
  let inter = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const cnt = mapA.get(bg) || 0;
    if (cnt > 0) {
      inter++;
      mapA.set(bg, cnt - 1);
    }
  }
  return (2 * inter) / (a.length + b.length - 2);
}

export function computeSimilarity(cardA, cardB) {
  const aFrontRaw = cardA.front || "";
  const bFrontRaw = cardB.front || "";
  const aBackRaw = cardA.back || "";
  const bBackRaw = cardB.back || "";

  const aFrontFull = normalizeText(aFrontRaw, false);
  const bFrontFull = normalizeText(bFrontRaw, false);
  const aFront = normalizeText(aFrontRaw, true);
  const bFront = normalizeText(bFrontRaw, true);

  if ((!aFront && !aFrontFull) || (!bFront && !bFrontFull)) return { score: 0, reason: "" };
  if (aFront && bFront && aFront === bFront) return { score: 1.0, reason: "Identischer Kartentext (Vorderseite)" };
  if (aFrontFull && bFrontFull && aFrontFull === bFrontFull) return { score: 1.0, reason: "Identischer Kartentext" };

  const seqFront = Math.max(
    aFront && bFront ? sequenceSimilarity(aFront, bFront) : 0,
    aFrontFull && bFrontFull ? sequenceSimilarity(aFrontFull, bFrontFull) : 0
  );
  const tokFront = jaccard(tokenize(aFront), tokenize(bFront));

  const aAllTok = tokenize(`${aFront} ${normalizeText(aBackRaw, true)}`.trim());
  const bAllTok = tokenize(`${bFront} ${normalizeText(bBackRaw, true)}`.trim());
  const tokFullJ = jaccard(aAllTok, bAllTok);
  const tokFullD = dice(aAllTok, bAllTok);

  const frontScore = 0.52 * seqFront + 0.48 * tokFront;
  const fullScore = 0.65 * tokFullD + 0.35 * tokFullJ;

  let clozeBoost = 0;
  const aTargets = extractClozeTargets(aFrontRaw);
  const bTargets = extractClozeTargets(bFrontRaw);
  if (aTargets.length && !bTargets.length) {
    clozeBoost = dice(tokenize(aTargets.join(" ")), tokenize(normalizeText(bBackRaw, true)));
  } else if (bTargets.length && !aTargets.length) {
    clozeBoost = dice(tokenize(bTargets.join(" ")), tokenize(normalizeText(aBackRaw, true)));
  }

  const combined = Math.max(
    frontScore,
    aAllTok.size >= 4 && bAllTok.size >= 4 ? fullScore : 0,
    clozeBoost > 0.5 ? 0.55 * tokFront + 0.45 * clozeBoost : 0
  );

  const score = Math.min(0.99, Math.round(combined * 1000) / 1000);
  if (score >= 0.96) return { score, reason: "Nahezu identischer Inhalt" };
  if (clozeBoost >= 0.65 && tokFront >= 0.35) return { score, reason: "Stark überlappender Inhalt (Basic ↔ Cloze)" };
  if (fullScore >= 0.7 && frontScore < 0.7) return { score, reason: "Ähnliche Frage & Antwort" };
  if (seqFront >= 0.72) return { score, reason: "Sehr ähnliche Formulierung" };
  if (tokFront >= 0.55) return { score, reason: "Hohe Begriffsüberschneidung" };
  return { score, reason: "Mögliche thematische Überschneidung" };
}

export function classifyLevel(score) {
  if (score >= 0.96) return "exact";
  if (score >= 0.7) return "high";
  if (score >= 0.5) return "possible";
  return null;
}

export function checkCandidate(candidate, existingCards, baselineCards = [], dismissedSet = new Set(), minScore = 0.5, limit = 8) {
  const candId = candidate.id;
  const candKey = candId != null ? `card:${candId}` : null;
  const matches = [];

  for (const other of existingCards) {
    if (other.status === "rejected" || (candId != null && other.id === candId)) continue;
    const otherKey = `card:${other.id}`;
    if (candKey && dismissedSet.has(canonicalPairKey(candKey, otherKey))) continue;
    const { score, reason } = computeSimilarity(candidate, other);
    const level = classifyLevel(score);
    if (level && score >= minScore) {
      matches.push({ target_key: otherKey, source: "library", score, level, reason, card: other });
    }
  }

  for (const base of baselineCards) {
    const baseKey = `baseline:${base.id}`;
    if (candKey && dismissedSet.has(canonicalPairKey(candKey, baseKey))) continue;
    const { score, reason } = computeSimilarity(candidate, base);
    const level = classifyLevel(score);
    if (level && score >= minScore) {
      matches.push({ target_key: baseKey, source: "baseline", score, level, reason, card: base });
    }
  }

  matches.sort((a, b) => b.score - a.score);
  return matches.slice(0, limit);
}

export function scanAllDuplicates(cards, baselineCards = [], dismissedSet = new Set(), minScore = 0.58) {
  const active = cards.filter((c) => c.status !== "rejected");
  const pairs = [];

  for (let i = 0; i < active.length; i++) {
    const ca = active[i];
    const keyA = `card:${ca.id}`;
    for (let j = i + 1; j < active.length; j++) {
      const cb = active[j];
      const keyB = `card:${cb.id}`;
      const pk = canonicalPairKey(keyA, keyB);
      if (dismissedSet.has(pk)) continue;
      const { score, reason } = computeSimilarity(ca, cb);
      const level = classifyLevel(score);
      if (level && score >= minScore) {
        pairs.push({ pair_id: pk, key_a: keyA, key_b: keyB, source: "library", score, level, reason, card_a: ca, card_b: cb });
      }
    }
  }

  for (const ca of active) {
    const keyA = `card:${ca.id}`;
    for (const base of baselineCards) {
      const keyB = `baseline:${base.id}`;
      const pk = canonicalPairKey(keyA, keyB);
      if (dismissedSet.has(pk)) continue;
      const { score, reason } = computeSimilarity(ca, base);
      const level = classifyLevel(score);
      if (level && score >= minScore) {
        pairs.push({ pair_id: pk, key_a: keyA, key_b: keyB, source: "baseline", score, level, reason, card_a: ca, card_b: base });
      }
    }
  }

  pairs.sort((a, b) => b.score - a.score);
  return pairs;
}
