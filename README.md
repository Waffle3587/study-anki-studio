# StudyAnki Studio (Serverlose PWA)

**StudyAnki Studio** läuft zu **100 % im Browser** (ohne eigenen Server und ohne Build-Schritt), lässt sich als **App (PWA)** auf Mac, Windows, iPad oder Smartphone installieren und speichert deine Karten, Klausurtermine und Lernstände automatisch im **versteckten App-Ordner (`appDataFolder`) deines eigenen Google Drive**.

## Features

- **Google Drive Integration (direkt im Browser):**
  - Liest deine Vorlesungs-PDFs und Studienordnungen (`drive.readonly`) direkt im Karten-Studio und cached gelesene PDFs offline per IndexedDB.
  - Speichert deine Lernkarten, Tags, Klausurtermine und den Fortschritt automatisch im privaten App-Ordner deines Google Drive (`drive.appdata`), sodass alles auf jedem Gerät synchron bleibt.
- **100 % Browser-nativer `.apkg`-Export & Import:**
  - Erstellt fertige `.apkg`-Pakete (`collection.anki2` + `media`) per `sql.js` (WebAssembly) und `JSZip` direkt im Browser — inklusive Basic, Multi-Cloze (`c1`, `c2`, `c3`), stabiler GUIDs, hierarchischer Subdecks und Tags.
  - Liest bestehende `.apkg`-Decks direkt im Browser als **Duplikat-Referenz** oder als bearbeitbare Entwürfe ein.
- **Realistische Anki-Vorschau, Skill-Linter & Duplikat-Check:**
  - Live-Vorschau mit Hell-/Nachtmodus, Handy-/Desktop-Breite, Multi-Cloze-Tabs und KaTeX.
  - Qualitätsprüfung nach `anki-flashcard-creator/SKILL.md` und Pflicht-Tagging.
- **Klausur- & Lernplaner:** Automatischer Wochen- & Tagesplan auf Basis deiner Prüfungstermine, ECTS und Lernkapazität.

## Kostenlos hosten (in ca. 2 Minuten)

### Option A: Netlify Drop (schnellste Methode, ohne Git)
1. Entpacke `study-anki-pwa.zip`.
2. Öffne [app.netlify.com/drop](https://app.netlify.com/drop) im Browser.
3. Ziehe den entpackten Ordner `study-anki-pwa` per Drag & Drop auf die Seite.
4. Du erhältst sofort eine feste HTTPS-URL (z. B. `https://dein-name.netlify.app`).

### Option B: GitHub Pages
1. Erstelle ein neues (auch privates oder öffentliches) GitHub-Repository und lade den Inhalt von `study-anki-pwa/` auf den Branch `main` hoch (inklusive `.github/workflows/deploy-pages.yml`).
2. Aktiviere im Repository unter **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. Nach ca. 30 Sekunden ist die App unter `https://<dein-name>.github.io/<repo-name>/` erreichbar.

## Danach: Google OAuth-Client-ID einmalig anlegen

Siehe [GOOGLE_OAUTH_ANLEITUNG.md](./GOOGLE_OAUTH_ANLEITUNG.md) (dauert einmalig ca. 2 Minuten; danach klickst du in der App nur noch auf **Mit Google anmelden**).
