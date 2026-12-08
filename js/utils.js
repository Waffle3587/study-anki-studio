export const DOC_STATUS_LABELS = {
  offen: "Offen",
  in_arbeit: "In Arbeit",
  karten_erstellt: "Karten erstellt",
  exportiert: "Exportiert",
  gelernt: "Gelernt",
};

export const CARD_STATUS_LABELS = {
  draft: "Entwurf",
  approved: "Freigegeben",
  exported: "Exportiert",
  rejected: "Verworfen",
};

export const CARD_STATUS_BADGE = {
  draft: "badge-draft",
  approved: "badge-approved",
  exported: "badge-exported",
  rejected: "badge-danger",
};

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function normalizeTag(raw) {
  return String(raw || "")
    .trim()
    .replace(/\s+/g, "_")
    .replace(/:{3,}/g, "::")
    .replace(/^:+|:+$/g, "");
}

export function normalizeTags(tags) {
  let items = [];
  if (tags == null) return [];
  if (Array.isArray(tags)) {
    items = tags.map((x) => String(x));
  } else if (typeof tags === "string") {
    try {
      const parsed = JSON.parse(tags);
      items = Array.isArray(parsed) ? parsed.map(String) : tags.split(/[\s,]+/);
    } catch {
      items = tags.split(/[\s,]+/);
    }
  } else {
    items = [String(tags)];
  }
  const seen = new Set();
  const res = [];
  for (const it of items) {
    const clean = normalizeTag(it);
    if (clean && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      res.push(clean);
    }
  }
  return res;
}

const BASE91_TABLE =
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!#$%&()*+,-./:;<=>?@[]^_`{|}~";

export function generateAnkiGuid() {
  let out = "";
  const arr = new Uint8Array(10);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < 10; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  for (let i = 0; i < 10; i++) {
    out += BASE91_TABLE[arr[i] % BASE91_TABLE.length];
  }
  return out;
}

export function formatDateDe(iso) {
  if (!iso) return "Offen";
  const parts = String(iso).slice(0, 10).split("-");
  if (parts.length !== 3) return iso;
  return `${parts[2]}.${parts[1]}.${parts[0]}`;
}

export function driveViewUrl(fileId) {
  return `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`;
}

export function drivePreviewUrl(fileId) {
  return `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/preview`;
}

export function isLocalDocumentId(fileId) {
  return String(fileId || "").startsWith("local_");
}

export function extractDriveFileId(input) {
  const raw = String(input || "").trim();
  if (!raw) return "";
  const pathMatch = raw.match(/\/(?:file|document|presentation|spreadsheets)\/d\/([a-zA-Z0-9_-]{15,})/);
  if (pathMatch) return pathMatch[1];
  const queryMatch = raw.match(/[?&]id=([a-zA-Z0-9_-]{15,})/);
  if (queryMatch) return queryMatch[1];
  if (/^[a-zA-Z0-9_-]{18,}$/.test(raw)) return raw;
  return "";
}

export function showToast(message, type = "info") {
  const stack = document.getElementById("toast-stack");
  if (!stack) return;
  const el = document.createElement("div");
  el.className = `toast ${type === "success" ? "toast-success" : type === "error" ? "toast-error" : ""}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

export function triggerDownload(filename, content, mime = "application/octet-stream") {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

// ---- Drive Folder & File Classification (mirrors backend/drive_service.py) ----

const KNOWN_MODULE_PROFILES = [
  [
    "technologie and innovation management",
    { short_name: "TIM", tag_prefix: "tim", deck_name: "Master::01 TIM", color: "#2563EB", ects: 6.0 },
  ],
  [
    "projektmanagement",
    { short_name: "PM", tag_prefix: "pm", deck_name: "Master::02 Projektmanagement", color: "#0D9488", ects: 6.0 },
  ],
  [
    "venture valuation",
    { short_name: "VV", tag_prefix: "vv", deck_name: "Master::03 Venture Valuation", color: "#D97706", ects: 6.0 },
  ],
  [
    "fundamentals of finance",
    { short_name: "FoF", tag_prefix: "fof", deck_name: "Master::04 Fundamentals of Finance", color: "#059669", ects: 6.0 },
  ],
  [
    "software and digital business",
    { short_name: "SDB", tag_prefix: "sdb", deck_name: "Master::05 Software & Digital Business", color: "#4F46E5", ects: 6.0 },
  ],
  [
    "nachhaltige unternehmensführung",
    { short_name: "NUF", tag_prefix: "nuf", deck_name: "Master::06 Nachhaltige Unternehmensführung", color: "#65A30D", ects: 6.0 },
  ],
];

const FALLBACK_COLORS = ["#2563EB", "#0D9488", "#D97706", "#059669", "#4F46E5", "#65A30D", "#DC2626"];

export function inferModuleProfile(folderName, index = 0) {
  const lowered = String(folderName || "").toLowerCase();
  for (const [needle, profile] of KNOWN_MODULE_PROFILES) {
    if (lowered.includes(needle)) return { ...profile };
  }
  const cleaned = String(folderName || "").replace(/^\d+\s*/, "").trim();
  const words = cleaned.split(/[^A-Za-z0-9ÄÖÜäöüß]+/).filter(Boolean);
  let short = `M${index + 1}`;
  if (words.length >= 2) short = words.slice(0, 4).map((w) => w[0].toUpperCase()).join("");
  else if (words.length === 1) short = words[0].slice(0, 4).toUpperCase();
  const tag_prefix = short.toLowerCase().replace(/[^a-z0-9]/g, "") || `mod${index + 1}`;
  return {
    short_name: short,
    tag_prefix,
    deck_name: `Master::${folderName}`,
    color: FALLBACK_COLORS[index % FALLBACK_COLORS.length],
    ects: 6.0,
  };
}

function slugify(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function classifyDocument(name, subfolder = "") {
  const subL = String(subfolder || "").toLowerCase();
  const nameL = String(name || "").toLowerCase();
  if (subL.includes("lesen") || subL.includes("reading") || nameL.includes("case")) return "Lesen";
  if (subL.includes("exercise") || subL.includes("übung") || subL.includes("uebung") || nameL.includes("exercise")) return "Übung";
  if (subL.includes("gastvortrag") || nameL.includes("gastvortrag")) return "Gastvortrag";
  if (["scribbled", "unbenannt", "untitled", "notiz"].some((k) => nameL.includes(k))) return "Notizen";
  return "Vorlesung";
}

export function suggestDocumentTag(tagPrefix, docName, category) {
  const stem = String(docName || "").replace(/\.[A-Za-z0-9]+$/, "").trim();
  let m = stem.match(/^TIM_(\d+)_(.+)$/i);
  if (m) {
    const ch = String(parseInt(m[1], 10)).padStart(2, "0");
    const rest = slugify(m[2]).slice(0, 28);
    return rest ? `${tagPrefix}::ch${ch}_${rest}` : `${tagPrefix}::ch${ch}`;
  }
  m = stem.match(/^PM(\d+)_(\d+)_(.+)$/i);
  if (m) {
    const ch = String(parseInt(m[2], 10)).padStart(2, "0");
    const rest = slugify(m[3]).slice(0, 20);
    return rest ? `${tagPrefix}::pm${m[1]}_ch${ch}_${rest}` : `${tagPrefix}::pm${m[1]}_ch${ch}`;
  }
  m = stem.match(/^(\d{1,2})_(.+)$/);
  if (m) {
    const ch = String(parseInt(m[1], 10)).padStart(2, "0");
    const rest = slugify(m[2]).slice(0, 24);
    return rest ? `${tagPrefix}::ch${ch}_${rest}` : `${tagPrefix}::ch${ch}`;
  }
  m = stem.match(/^CoFi_([IVX]+)_(\d+)$/i);
  if (m) return `${tagPrefix}::cofi_${String(parseInt(m[2], 10)).padStart(2, "0")}`;
  m = stem.match(/^HhF_(\d+)$/i);
  if (m) return `${tagPrefix}::hhf_${String(parseInt(m[1], 10)).padStart(2, "0")}`;
  m = stem.match(/^SIE_Kapitel_(\d+)$/i);
  if (m) return `${tagPrefix}::sie_ch${String(parseInt(m[1], 10)).padStart(2, "0")}`;
  m = stem.match(/^Digital Business_([0-9._-]+)(.*)$/i);
  if (m) return `${tagPrefix}::db_${slugify(m[1])}`;

  const slug = slugify(stem).slice(0, 28) || "dokument";
  if (category === "Lesen") return `${tagPrefix}::lesen::${slug}`;
  if (category === "Übung") return `${tagPrefix}::uebung::${slug}`;
  if (category === "Gastvortrag") return `${tagPrefix}::gastvortrag::${slug}`;
  return `${tagPrefix}::${slug}`;
}
