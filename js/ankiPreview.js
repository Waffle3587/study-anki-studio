import { escapeHtml } from "./utils.js";

const ALLOWED_TAGS = new Set([
  "B", "I", "U", "STRONG", "EM", "BR", "SUB", "SUP", "UL", "OL", "LI",
  "CODE", "PRE", "DIV", "SPAN", "P", "HR", "TABLE", "THEAD", "TBODY",
  "TR", "TD", "TH", "SMALL", "MARK",
]);

function sanitizeNode(node) {
  if (node.nodeType === Node.TEXT_NODE) {
    return document.createTextNode(node.textContent || "");
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return document.createTextNode("");
  }
  const tag = node.tagName.toUpperCase();
  if (!ALLOWED_TAGS.has(tag)) {
    const frag = document.createDocumentFragment();
    for (const child of node.childNodes) frag.appendChild(sanitizeNode(child));
    return frag;
  }
  const clean = document.createElement(tag.toLowerCase());
  const cls = node.getAttribute("class");
  if (cls) {
    const safeCls = cls
      .split(/\s+/)
      .filter((c) => ["anki-cloze-blank", "anki-cloze-revealed", "extra", "anki-extra-box"].includes(c))
      .join(" ");
    if (safeCls) clean.setAttribute("class", safeCls);
  }
  for (const child of node.childNodes) clean.appendChild(sanitizeNode(child));
  return clean;
}

export function sanitizeAnkiHtml(raw) {
  const normalized = String(raw || "").replace(/\r\n/g, "\n").replace(/\n/g, "<br>");
  const doc = new DOMParser().parseFromString(`<div>${normalized}</div>`, "text/html");
  const container = document.createElement("div");
  const root = doc.body.firstElementChild;
  if (root) {
    for (const child of root.childNodes) container.appendChild(sanitizeNode(child));
  }
  return container.innerHTML;
}

export function extractClozeNumbers(text) {
  const nums = new Set();
  const re = /\{\{c(\d+)::/g;
  let m;
  while ((m = re.exec(text || "")) !== null) {
    const n = parseInt(m[1], 10);
    if (n > 0) nums.add(n);
  }
  if (nums.size === 0) return [1];
  return Array.from(nums).sort((a, b) => a - b);
}

function renderClozeMarkup(rawText, activeClozeNum, revealed) {
  const re = /\{\{c(\d+)::([\s\S]*?)\}\}/g;
  const transformed = String(rawText || "").replace(re, (_, numStr, inner) => {
    const num = parseInt(numStr, 10);
    const sepIdx = inner.indexOf("::");
    const answer = sepIdx >= 0 ? inner.slice(0, sepIdx) : inner;
    const hint = sepIdx >= 0 ? inner.slice(sepIdx + 2) : "";

    if (num === activeClozeNum) {
      if (!revealed) {
        const label = hint ? `[${escapeHtml(hint)}]` : "[…]";
        return `<span class="anki-cloze-blank">${label}</span>`;
      }
      return `<span class="anki-cloze-revealed">${answer}</span>`;
    }
    return answer;
  });
  return sanitizeAnkiHtml(transformed);
}

function renderLatexInElement(el) {
  if (!window.katex || !el) return;
  const html = el.innerHTML;
  if (!html.includes("\\(") && !html.includes("\\[") && !html.includes("$$")) return;
  let out = html.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr) => {
    try {
      return window.katex.renderToString(expr.trim(), { displayMode: true, throwOnError: false });
    } catch {
      return `$$${expr}$$`;
    }
  });
  out = out.replace(/\\\[([\s\S]+?)\\\]/g, (_, expr) => {
    try {
      return window.katex.renderToString(expr.trim(), { displayMode: true, throwOnError: false });
    } catch {
      return `\\[${expr}\\]`;
    }
  });
  out = out.replace(/\\\(([\s\S]+?)\\\)/g, (_, expr) => {
    try {
      return window.katex.renderToString(expr.trim(), { displayMode: false, throwOnError: false });
    } catch {
      return `\\(${expr}\\)`;
    }
  });
  el.innerHTML = out;
}

export function mountAnkiPreview(container, initialCard = {}, options = {}) {
  const state = {
    card: { ...initialCard },
    revealed: Boolean(options.defaultRevealed),
    activeCloze: 1,
    nightMode: false,
    mobileMode: false,
  };

  function render() {
    const card = state.card || {};
    const isCloze = String(card.note_type || "Basic").toLowerCase() === "cloze";
    const clozeNums = isCloze ? extractClozeNumbers(card.front || "") : [];
    if (isCloze && !clozeNums.includes(state.activeCloze)) {
      state.activeCloze = clozeNums[0] || 1;
    }

    const deckLabel = escapeHtml(card.deck_name || "Master");
    const tags = Array.isArray(card.tags) ? card.tags : [];
    const sourcePage = card.source_page ? parseInt(card.source_page, 10) : null;

    let bodyHtml = "";
    if (isCloze) {
      const renderedFront = renderClozeMarkup(card.front || "", state.activeCloze, state.revealed);
      bodyHtml = `<div class="anki-face">${renderedFront || '<span class="subtle">Cloze-Text eingeben…</span>'}</div>`;
      if (state.revealed && (card.back || "").trim()) {
        bodyHtml += `<div class="anki-extra-box">${sanitizeAnkiHtml(card.back)}</div>`;
      }
    } else {
      const renderedFront = sanitizeAnkiHtml(card.front || "");
      bodyHtml = `<div class="anki-face">${renderedFront || '<span class="subtle">Vorderseite eingeben…</span>'}</div>`;
      if (state.revealed) {
        const renderedBack = sanitizeAnkiHtml(card.back || "");
        bodyHtml += `<hr class="anki-answer-hr" />`;
        bodyHtml += `<div class="anki-face">${renderedBack || '<span class="subtle">Rückseite fehlt</span>'}</div>`;
        if ((card.extra || "").trim()) {
          bodyHtml += `<div class="anki-extra-box">${sanitizeAnkiHtml(card.extra)}</div>`;
        }
      }
    }

    const clozeTabsHtml =
      isCloze && clozeNums.length > 1
        ? `<div class="segmented" style="max-width:680px;flex-wrap:wrap;">${clozeNums
            .map(
              (n) =>
                `<button type="button" class="seg-item ${n === state.activeCloze ? "active" : ""}" data-cloze-num="${n}">Karte ${n} (c${n})</button>`
            )
            .join("")}</div>`
        : "";

    const slideHtml =
      sourcePage && options.onJumpToSlide
        ? `<button type="button" class="btn-link" data-action="jump-slide">Folie ${sourcePage} öffnen</button>`
        : sourcePage
          ? `<span class="text-sm subtle tabular">Folie ${sourcePage}</span>`
          : "";

    const tagsText = tags.length
      ? tags.map((t) => escapeHtml(t)).join(" · ")
      : `<span class="status-danger">Noch kein Tag</span>`;

    container.innerHTML = `
      <div class="anki-stage">
        <div class="anki-stage-bar">
          <div class="text-sm">
            <strong>Anki-Vorschau</strong>
            <span class="muted"> · ${isCloze ? "Cloze" : "Basic"}${card.klausurrelevant ? " · " : ""}</span>
            ${card.klausurrelevant ? '<strong class="status-danger">Klausurrelevant</strong>' : ""}
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            ${
              options.compact
                ? ""
                : `<div class="segmented">
                    <button type="button" class="seg-item ${!state.mobileMode ? "active" : ""}" data-vp="desktop">Desktop</button>
                    <button type="button" class="seg-item ${state.mobileMode ? "active" : ""}" data-vp="mobile">Handy</button>
                  </div>`
            }
            <div class="segmented">
              <button type="button" class="seg-item ${!state.nightMode ? "active" : ""}" data-theme="light">Hell</button>
              <button type="button" class="seg-item ${state.nightMode ? "active" : ""}" data-theme="dark">Nachtmodus</button>
            </div>
            <button type="button" class="btn btn-primary btn-sm" data-action="toggle-reveal">${state.revealed ? "Vorderseite" : "Antwort anzeigen"}</button>
          </div>
        </div>
        <div class="anki-viewport">
          ${clozeTabsHtml}
          <div class="anki-card ${state.nightMode ? "night-mode" : ""} ${state.mobileMode ? "mobile-mode" : ""}">
            <div class="anki-deck-crumb">
              <span>${deckLabel}</span>
              <span>${state.revealed ? "Rückseite" : "Vorderseite"}</span>
            </div>
            <div class="anki-card-content">${bodyHtml}</div>
          </div>
          <div class="anki-card-footer text-sm">
            <span class="muted">Tags: ${tagsText}</span>
            <div>${slideHtml}</div>
          </div>
        </div>
      </div>
    `;

    renderLatexInElement(container.querySelector(".anki-card-content"));

    container.querySelector("[data-action='toggle-reveal']")?.addEventListener("click", () => {
      state.revealed = !state.revealed;
      render();
    });
    container.querySelectorAll("[data-theme]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.nightMode = btn.dataset.theme === "dark";
        render();
      });
    });
    container.querySelectorAll("[data-vp]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.mobileMode = btn.dataset.vp === "mobile";
        render();
      });
    });
    container.querySelector("[data-action='jump-slide']")?.addEventListener("click", () => {
      if (options.onJumpToSlide && sourcePage) options.onJumpToSlide(sourcePage);
    });
    container.querySelectorAll("[data-cloze-num]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeCloze = parseInt(btn.dataset.clozeNum, 10) || 1;
        render();
      });
    });
  }

  render();

  return {
    update(newCard, resetReveal = false) {
      state.card = { ...newCard };
      if (resetReveal) state.revealed = Boolean(options.defaultRevealed);
      render();
    },
    toggleReveal() {
      state.revealed = !state.revealed;
      render();
    },
    setRevealed(val) {
      state.revealed = Boolean(val);
      render();
    },
  };
}
