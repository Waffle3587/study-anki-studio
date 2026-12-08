import { scanAllDuplicates } from "./duplicateChecker.js";
import { getAuthState, onAuthChange, signInWithGoogle, signOutGoogle } from "./googleAuth.js";
import {
  fetchDrivePdfBlobCached,
  getCachedPdfRecord,
  getLocalConfig,
  getState,
  hydrateFromDriveOnLogin,
  onSyncStatusChange,
  pushStateToDriveNow,
  syncDriveFolderTree,
} from "./storage.js";
import { drivePreviewUrl, driveViewUrl, escapeHtml, isLocalDocumentId, showToast } from "./utils.js";
import { renderDashboard } from "./components/dashboard.js";
import { openAddDocumentModal } from "./components/docUploadModal.js";
import { renderStudio } from "./components/studio.js";
import { renderReview } from "./components/review.js";
import { renderPlanner } from "./components/planner.js";
import { renderImporter } from "./components/importer.js";
import { renderSettings } from "./components/settings.js";

const VIEW_RENDERERS = {
  dashboard: renderDashboard,
  studio: renderStudio,
  review: renderReview,
  planner: renderPlanner,
  importer: renderImporter,
  settings: renderSettings,
};

let activeView = "dashboard";
let viewCleanup = null;
let deferredInstallPrompt = null;
let modalBlobUrl = null;

function refreshShellBadges() {
  const s = getState();
  const active = s.cards.filter((c) => c.status !== "rejected");
  const drafts = active.filter((c) => c.status === "draft").length;
  const revBadge = document.getElementById("badge-review");
  if (drafts > 0) {
    revBadge.hidden = false;
    revBadge.textContent = `(${drafts})`;
  } else {
    revBadge.hidden = true;
  }
}

function updateAuthUI(auth) {
  const btnSignIn = document.getElementById("btn-google-auth");
  const chip = document.getElementById("auth-user-chip");
  const nameEl = document.getElementById("auth-user-name");
  if (auth.isSignedIn) {
    btnSignIn.hidden = true;
    chip.hidden = false;
    nameEl.textContent = auth.user?.name || auth.user?.email || "Konto";
  } else {
    btnSignIn.hidden = !Boolean(getLocalConfig().googleClientId);
    chip.hidden = true;
  }
}

async function triggerGoogleSignIn() {
  const cfg = getLocalConfig();
  if (!cfg.googleClientId) {
    showToast("Bitte trage zuerst deine Google OAuth-Client-ID unter Einstellungen ein.", "info");
    await navigate("settings");
    return;
  }
  try {
    await signInWithGoogle(cfg.googleClientId, { prompt: "consent" });
    showToast("Mit Google angemeldet. Synchronisiere Drive…", "success");
    await hydrateFromDriveOnLogin();
    refreshShellBadges();
    await navigate(activeView);
  } catch (err) {
    showToast(err.message, "error");
  }
}

function triggerGoogleSignOut() {
  signOutGoogle();
  showToast("Von Google abgemeldet. Lokaler Stand bleibt erhalten.", "info");
  navigate(activeView);
}

async function triggerFullDriveSync() {
  const btn = document.getElementById("btn-sync-drive");
  if (btn) btn.disabled = true;
  try {
    const res = await syncDriveFolderTree();
    await pushStateToDriveNow();
    showToast(
      `Google Drive synchronisiert: ${res.totalFolders} Ordner, ${res.addedDocs} neue Dateien.`,
      "success"
    );
    refreshShellBadges();
    await navigate(activeView);
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function openDriveFileModal(title, driveFileId, page = 1) {
  const backdrop = document.getElementById("modal-backdrop");
  document.getElementById("modal-title").textContent = title || "Dokument";
  const body = document.getElementById("modal-body");
  body.innerHTML = `<div class="loading-box">Lade Datei…</div>`;
  backdrop.hidden = false;

  if (modalBlobUrl) {
    URL.revokeObjectURL(modalBlobUrl);
    modalBlobUrl = null;
  }

  try {
    const cached = await getCachedPdfRecord(driveFileId);
    if (cached && cached.blob) {
      modalBlobUrl = URL.createObjectURL(cached.blob);
      const isImage = /\.(png|jpg|jpeg)$/i.test(title || "") || cached.blob.type.startsWith("image/");
      if (isImage) {
        body.innerHTML = `<img src="${modalBlobUrl}" alt="${escapeHtml(title)}" style="max-width:100%;border-radius:8px;" />`;
      } else {
        body.innerHTML = `<iframe src="${modalBlobUrl}#page=${page}" style="width:100%;height:74vh;border:none;border-radius:8px;"></iframe>`;
      }
      return;
    }

    if (getAuthState().isSignedIn) {
      try {
        const { blob } = await fetchDrivePdfBlobCached(driveFileId);
        modalBlobUrl = URL.createObjectURL(blob);
        const isImage = /\.(png|jpg|jpeg)$/i.test(title || "") || blob.type.startsWith("image/");
        if (isImage) {
          body.innerHTML = `<img src="${modalBlobUrl}" alt="${escapeHtml(title)}" style="max-width:100%;border-radius:8px;" />`;
        } else {
          body.innerHTML = `<iframe src="${modalBlobUrl}#page=${page}" style="width:100%;height:74vh;border:none;border-radius:8px;"></iframe>`;
        }
        return;
      } catch {
        // Fallback to direct Drive /preview embed below
      }
    }

    if (!isLocalDocumentId(driveFileId)) {
      body.innerHTML = `
        <iframe src="${drivePreviewUrl(driveFileId)}" style="width:100%;height:72vh;border:none;border-radius:8px;" allow="autoplay"></iframe>
        <div style="display:flex;justify-content:flex-end;margin-top:10px;">
          <a class="btn-link" href="${driveViewUrl(driveFileId)}" target="_blank" rel="noopener noreferrer">In Google Drive öffnen</a>
        </div>
      `;
      return;
    }

    body.innerHTML = `<p class="muted">Lokale Datei ist in diesem Browser nicht zwischengespeichert.</p>`;
  } catch (err) {
    body.innerHTML = `<p class="status-danger">${escapeHtml(err.message)}</p>`;
  }
}

function closeModal() {
  const backdrop = document.getElementById("modal-backdrop");
  backdrop.hidden = true;
  document.getElementById("modal-body").innerHTML = "";
  if (modalBlobUrl) {
    URL.revokeObjectURL(modalBlobUrl);
    modalBlobUrl = null;
  }
}

const ctx = {
  navigate,
  refreshShellBadges,
  refreshAuthUI: () => updateAuthUI(getAuthState()),
  openDriveFileModal,
  openAddDocumentModal: (opts) => openAddDocumentModal({ ...opts, onClose: closeModal }),
  triggerGoogleSignIn,
  triggerGoogleSignOut,
  triggerFullDriveSync,
  setViewCleanup(fn) {
    viewCleanup = typeof fn === "function" ? fn : null;
  },
};

async function navigate(viewName, params = {}) {
  const renderer = VIEW_RENDERERS[viewName] || VIEW_RENDERERS.dashboard;
  activeView = VIEW_RENDERERS[viewName] ? viewName : "dashboard";

  if (viewCleanup) {
    try {
      viewCleanup();
    } catch {
      // ignore
    }
    viewCleanup = null;
  }

  document.querySelectorAll(".nav-link").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === activeView);
  });

  const root = document.getElementById("view-root");
  try {
    await renderer(root, ctx, params);
    window.scrollTo({ top: 0, behavior: "auto" });
  } catch (err) {
    root.innerHTML = `<div class="surface-panel"><h2 class="status-danger">Fehler beim Laden</h2><p class="muted" style="margin-top:6px;">${escapeHtml(err.message)}</p></div>`;
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  const header = document.getElementById("site-header");
  window.addEventListener(
    "scroll",
    () => {
      header?.classList.toggle("is-scrolled", window.scrollY > 8);
    },
    { passive: true }
  );

  document.getElementById("brand-home")?.addEventListener("click", (e) => {
    e.preventDefault();
    navigate("dashboard");
  });

  document.querySelectorAll(".nav-link").forEach((btn) => {
    btn.addEventListener("click", () => navigate(btn.dataset.view));
  });

  document.getElementById("modal-close").addEventListener("click", closeModal);
  document.getElementById("modal-backdrop").addEventListener("click", (e) => {
    if (e.target.id === "modal-backdrop") closeModal();
  });

  document.getElementById("btn-google-auth").addEventListener("click", triggerGoogleSignIn);
  document.getElementById("btn-google-logout").addEventListener("click", triggerGoogleSignOut);
  document.getElementById("btn-sync-drive").addEventListener("click", triggerFullDriveSync);

  const btnInstall = document.getElementById("btn-install-pwa");
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    btnInstall.hidden = false;
  });
  btnInstall.addEventListener("click", async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    btnInstall.hidden = true;
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  onSyncStatusChange((sync) => {
    const pill = document.getElementById("sync-status-pill");
    if (pill) {
      pill.textContent = sync.message;
      pill.className = `sync-status-text ${
        sync.status === "synced"
          ? "synced"
          : sync.status === "syncing"
            ? "syncing"
            : sync.status === "error"
              ? "error"
              : ""
      }`;
    }
  });

  onAuthChange(updateAuthUI);
  updateAuthUI(getAuthState());
  refreshShellBadges();
  await navigate("dashboard");
});
