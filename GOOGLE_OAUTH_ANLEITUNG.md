# Anleitung: Google OAuth-Client-ID einmalig anlegen (~2 Minuten)

Damit **StudyAnki Studio** direkt aus deinem Browser sicher auf dein Google Drive zugreifen darf (ohne eigenen Server), braucht die App eine kostenlose **OAuth-Client-ID** von Google. Diese ID ist öffentlich und gehört zu deiner persönlichen Google-Cloud-Konfiguration.

> **Wichtig:** Du brauchst dafür **keine Kreditkarte** und es entstehen **keine Kosten**.

---

## Schritt 1: App zuerst online stellen
Lade die App zuerst bei **Netlify Drop** (`https://app.netlify.com/drop`) oder **GitHub Pages** hoch, damit du deine feste HTTPS-Adresse hast (z. B. `https://mein-studium.netlify.app`).

---

## Schritt 2: Projekt in der Google Cloud Console erstellen
1. Öffne [console.cloud.google.com](https://console.cloud.google.com/) und melde dich mit deinem Google-Konto an.
2. Klicke oben links auf die Projektauswahl → **Neues Projekt** → Name z. B. `StudyAnki Studio` → **Erstellen**.
3. Stelle sicher, dass oben das neue Projekt ausgewählt ist.

---

## Schritt 3: Google Drive API aktivieren
1. Öffne im Menü links **APIs & Dienste → Bibliothek** (oder suche oben nach *Google Drive API*).
2. Wähle **Google Drive API** und klicke auf **Aktivieren**.

---

## Schritt 4: OAuth-Zustimmungsbildschirm einrichten (Testmodus für dich)
1. Öffne im Menü **Google Auth Platform** (bzw. **APIs & Dienste → OAuth-Zustimmungsbildschirm**).
2. Falls noch nicht konfiguriert, klicke auf **Erste Schritte**:
   - **App-Name:** `StudyAnki Studio`
   - **Nutzer-Support-E-Mail:** deine Gmail-Adresse
   - **Zielgruppe (Audience):** **Extern** (bei normalen `@gmail.com`-Konten immer „Extern“ wählen)
   - **Kontaktdaten:** deine Gmail-Adresse
3. Gehe links auf **Zielgruppe (Audience)** → **Testnutzer (+ Add users)** und trage **deine eigene Gmail-Adresse** ein (wichtig, solange die App im Status „Test“ bleibt — für dich allein reicht der Testmodus dauerhaft aus!).

---

## Schritt 5: Web-Client-ID erstellen
1. Gehe links auf **Clients** (oder **APIs & Dienste → Anmeldedaten → + Anmeldedaten erstellen → OAuth-Client-ID**).
2. **Anwendungstyp:** `Webanwendung`
3. **Name:** `StudyAnki Web`
4. **Autorisierte JavaScript-Quellen (Authorized JavaScript origins)** → **+ URI hinzufügen**:
   - Trage deine App-URL **ohne** Pfad und **ohne** Schrägstrich am Ende ein:
     - Beispiel Netlify: `https://dein-name.netlify.app`
     - Beispiel GitHub Pages: `https://dein-username.github.io`
   - *(Tipp: In StudyAnki Studio unter **Einstellungen & Skill** kannst du deine exakte URL mit einem Klick über „Origin kopieren“ in die Zwischenablage kopieren.)*
   - *Autorisierte Weiterleitungs-URIs* bleiben **leer** (werden für Google Identity Services im Browser nicht benötigt).
5. Klicke auf **Erstellen**.

---

## Schritt 6: Client-ID in StudyAnki Studio eintragen
1. Kopiere die angezeigte **Client-ID** (endet auf `.apps.googleusercontent.com`).
2. Öffne deine StudyAnki-App → **Einstellungen & Skill** → füge die Client-ID bei **Google OAuth 2.0 Web-Client-ID** ein → **Client-ID speichern**.
3. Klicke auf **Mit Google anmelden**, erlaube die beiden Drive-Berechtigungen (*Drive-Dateien ansehen* + *Eigener App-Konfigurationsordner*) — fertig!

*(Optional: Wenn du die Client-ID fest im Projekt hinterlegen willst, bevor du neu hochlädst, kannst du sie auch direkt in `config.js` bei `googleClientId: "..."` eintragen.)*
