const SCOPES = [
  "https://www.googleapis.com/auth/drive.appdata",
  "https://www.googleapis.com/auth/drive.readonly",
  "openid",
  "email",
  "profile",
].join(" ");

const TOKEN_STORAGE_KEY = "study_anki_gtoken_v1";
const GIS_URL = "https://accounts.google.com/gsi/client";

let gisScriptPromise = null;
const authListeners = new Set();

function loadStoredToken() {
  try {
    const raw = window.sessionStorage.getItem(TOKEN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.accessToken) return null;
    return parsed;
  } catch {
    return null;
  }
}

let session = loadStoredToken() || {
  accessToken: null,
  expiresAt: 0,
  user: null,
};

function persistSession() {
  try {
    if (session.accessToken) {
      window.sessionStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify(session));
    } else {
      window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

function notifyAuthChange() {
  const snapshot = getAuthState();
  authListeners.forEach((fn) => {
    try {
      fn(snapshot);
    } catch {
      // ignore listener error
    }
  });
}

export function onAuthChange(fn) {
  authListeners.add(fn);
  return () => authListeners.delete(fn);
}

export function getAuthState() {
  const now = Date.now();
  const valid = Boolean(session.accessToken && session.expiresAt > now + 30_000);
  return {
    isSignedIn: valid,
    accessToken: valid ? session.accessToken : null,
    expiresAt: session.expiresAt,
    user: session.user,
  };
}

export function loadGisScript() {
  if (globalThis.google?.accounts?.oauth2) {
    return Promise.resolve();
  }
  if (gisScriptPromise) return gisScriptPromise;

  gisScriptPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${GIS_URL}"]`);
    if (existing) {
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", () => reject(new Error("Google Identity Script konnte nicht geladen werden.")));
      return;
    }
    const script = document.createElement("script");
    script.src = GIS_URL;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gisScriptPromise = null;
      reject(new Error("Google Identity Script (accounts.google.com) ist offline oder wurde blockiert."));
    };
    document.head.appendChild(script);
  });
  return gisScriptPromise;
}

async function fetchUserProfile(accessToken) {
  try {
    const res = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return {
      name: data.name || data.email || "Google-Konto",
      email: data.email || "",
      picture: data.picture || "",
    };
  } catch {
    return null;
  }
}

export async function signInWithGoogle(clientId, { prompt = "consent" } = {}) {
  const cid = String(clientId || "").trim();
  if (!cid) {
    throw new Error(
      "Keine Google OAuth-Client-ID hinterlegt. Bitte trage sie zuerst unter „Einstellungen & Skill“ ein."
    );
  }
  await loadGisScript();
  if (!globalThis.google?.accounts?.oauth2) {
    throw new Error("Google OAuth Client nicht verfügbar.");
  }

  return new Promise((resolve, reject) => {
    const tokenClient = globalThis.google.accounts.oauth2.initTokenClient({
      client_id: cid,
      scope: SCOPES,
      callback: async (resp) => {
        if (resp.error) {
          const msg =
            resp.error === "popup_closed_by_user"
              ? "Anmeldung abgebrochen."
              : resp.error === "access_denied"
                ? "Zugriff auf Google Drive wurde nicht erlaubt."
                : `Google-Anmeldung fehlgeschlagen: ${resp.error_description || resp.error}`;
          reject(new Error(msg));
          return;
        }
        const expiresInSec = Number(resp.expires_in || 3500);
        session.accessToken = resp.access_token;
        session.expiresAt = Date.now() + expiresInSec * 1000;
        session.user = await fetchUserProfile(resp.access_token);
        persistSession();
        notifyAuthChange();
        resolve(getAuthState());
      },
      error_callback: (err) => {
        const type = err?.type || "unknown";
        if (type === "popup_failed_to_open") {
          reject(new Error("Anmelde-Popup wurde vom Browser blockiert. Bitte Popups für diese Seite erlauben."));
        } else if (type === "popup_closed") {
          reject(new Error("Anmeldefenster geschlossen."));
        } else {
          reject(new Error(`Google OAuth Fehler (${type}). Prüfe, ob ${window.location.origin} als JavaScript-Origin eingetragen ist.`));
        }
      },
    });
    tokenClient.requestAccessToken({ prompt });
  });
}

export async function ensureValidToken(clientId) {
  const current = getAuthState();
  if (current.isSignedIn) return current.accessToken;
  if (session.accessToken && clientId) {
    // Token expired during session: attempt silent refresh
    const refreshed = await signInWithGoogle(clientId, { prompt: "" });
    return refreshed.accessToken;
  }
  throw new Error("Bitte zuerst mit Google anmelden.");
}

export function signOutGoogle() {
  const token = session.accessToken;
  session = { accessToken: null, expiresAt: 0, user: null };
  persistSession();
  notifyAuthChange();
  if (token && globalThis.google?.accounts?.oauth2?.revoke) {
    try {
      globalThis.google.accounts.oauth2.revoke(token, () => {});
    } catch {
      // ignore
    }
  }
}
