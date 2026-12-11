# Yukis Gewittersimulator – Alexa Skill (de-DE)

Alexa Skill für **Yukis Gewittersimulator** auf Basis der **exakt gleichen DSP-Engine** (`js/dsp/*`) wie die Web-App – kostenlos und wartungsfrei als **Alexa-Hosted Skill (Node.js)** betreibbar, sowohl privat für eigene Echo-Geräte als auch bereit für die Veröffentlichung im **Alexa Skill Store**.

## Features & Sprachbefehle

- **Starten:**
  - *„Alexa, starte Yukis Gewittersimulator“*
- **Stimmungs-Presets:**
  - *„Alexa, sag Yukis Gewittersimulator, spiel Sommergewitter“*
  - *„… Sanfter Landregen“* / *„… Fernes Grollen“* / *„… Sturmnacht“*
  - *„Alexa, weiter“* / *„Alexa, zurück“* (wechselt durch die Presets)
- **Einzelne Ebenen & Oberflächen:**
  - *„Alexa, sag Yukis Gewittersimulator, ohne Donner“* / *„… mit Donner“*
  - *„… mehr Wind“* / *„… weniger Regen“*
  - *„… Tropfen auf Blechdach“* / *„… auf Zeltplane“* / *„… ans Fenster“* / *„… auf Pfütze“*
- **Sleep-Timer (mit 60-Sekunden-Ausblenden):**
  - *„Alexa, sag Yukis Gewittersimulator, Sturmnacht für dreißig Minuten“*
  - *„… Sleep-Timer auf fünfundvierzig Minuten“*
  - *„… wie lange noch?“*
  - *„… Timer abbrechen“*
- **Standard-Steuerung:**
  - *„Alexa, Pause“*, *„Alexa, weiter“*, *„Alexa, Stopp“*

---

## Teil 1: Privat auf eigenen Echo-Geräten einrichten (~10 Min., 0 €)

### 1. Audio-Tracks aus der DSP-Engine rendern

Voraussetzung: Node.js 18+ und `ffmpeg` (z. B. `brew install ffmpeg` oder `sudo apt-get install ffmpeg`).

```bash
npm run alexa:render
```

Das Skript rendert alle **14 Tracks** als nahtlose 5-Minuten-Loops (`*.mp3`) plus zugehörige 60-Sekunden-Fade-Out-Dateien (`*-fadeout.mp3`) nach `alexa/audio/` (ca. 75 MB gesamt, 128 kbps Stereo 48 kHz).

> Tipp: Für kürzere Renderzeit oder kleinere Dateien kannst du z. B. `node scripts/render-alexa-audio.mjs --duration 180` (3-Minuten-Loops) nutzen und im Lambda die Umgebungsvariable `TRACK_DURATION_SEC=180` setzen.

### 2. Kostenlosen Alexa-Hosted Skill anlegen

1. Öffne die [Alexa Developer Console](https://developer.amazon.com/alexa/console/ask) mit dem Amazon-Account, mit dem deine Echo-Geräte verknüpft sind.
2. Klicke auf **Create Skill**:
   - **Skill name:** `Yukis Gewittersimulator`
   - **Primary locale:** `German (DE)`
   - **Model:** `Custom`
   - **Hosting:** `Alexa-hosted (Node.js)` (Region: `EU (Ireland)`)
   - **Template:** `Start from Scratch`
3. Im Skill-Dashboard unter **Build → Interfaces** das **Audio Player**-Interface aktivieren und speichern.

### 3. Sprachmodell, Code und Audio hochladen

1. **Sprachmodell (`de-DE`):**
   - Unter **Build → Interaction Model → JSON Editor** den Inhalt von `alexa/skill-package/interactionModels/custom/de-DE.json` einfügen, speichern und **Build Model** klicken.
2. **Lambda-Backend:**
   - Im Reiter **Code** die 7 Dateien aus `alexa/lambda/` (`package.json`, `index.js`, `skill.js`, `catalog.js`, `track-matcher.js`, `playback-planner.js`, `audio-url.js`) in den `lambda/`-Ordner übernehmen und **Deploy** klicken.
3. **Audio-Dateien hochladen (zwei Optionen):**
   - **Option A (Alexa-Hosted S3 – am einfachsten für privat & kleine Nutzung):** Im Reiter **Code** oben auf **S3 Storage** klicken, den Ordner `Media/audio/` öffnen und alle `.mp3`-Dateien aus `alexa/audio/` hochladen. `audio-url.js` erkennt den Alexa-Hosted S3-Bucket automatisch.
   - **Option B (Cloudflare R2 / eigener HTTPS-Host – empfohlen für öffentliche Veröffentlichung):** Lade `alexa/audio/*.mp3` in einen öffentlichen Bucket (z. B. Cloudflare R2: 10 GB kostenlos, 0 € Traffic) hoch und setze im Lambda die Umgebungsvariable `AUDIO_BASE_URL=https://deine-domain.de/audio`.

### 4. Auf eigenen Echo-Geräten testen

1. Wechsle in der Developer Console in den Reiter **Test**.
2. Stelle **Skill testing is enabled in:** auf **Development**.
3. Der Skill ist **sofort auf allen deinen eigenen Echo-Geräten** (gleicher Amazon-Account) aktiv – ganz ohne Store-Zertifizierung.

---

## Teil 2: Öffentlich im Alexa Skill Store veröffentlichen

Alle dafür benötigten Assets (Store-Icons, Datenschutzerklärung, `skill.json`-Metadaten) sind bereits im Repository vorbereitet.

### 1. GitHub Pages aktivieren (für Datenschutzerklärung & Icons)

1. Öffne im GitHub-Repository **Settings → Pages**.
2. Setze **Source** auf `Deploy from a branch`, Branch `main`, Ordner `/ (root)` und speichere.
3. Prüfe nach ca. 1–2 Minuten, dass die Datenschutzerklärung erreichbar ist:
   - `https://lothomax-bit.github.io/yukis-gewittersimulator/alexa/privacy.html`

### 2. Distribution-Seite in der Developer Console ausfüllen

Wechsle in den Reiter **Distribution** und übernimm die Werte aus `alexa/skill-package/skill.json`:

- **Public Name:** `Yukis Gewittersimulator`
- **One Sentence Description:** `Entspannende Gewitter-, Regen-, Wind- und Tropfengeräusche zum Einschlafen.`
- **Detailed Description:** `Yukis Gewittersimulator spielt physikalisch synthetisierte Gewitter-, Regen-, Wind- und Tropfenklänge mit Stimmungs-Presets, wählbaren Oberflächen (Fenster, Blechdach, Pfütze, Zeltplane) und Sleep-Timer mit sanftem 60-Sekunden-Ausblenden.`
- **Example Phrases** (müssen exakt zu `de-DE.json` passen):
  1. `Alexa, starte Yukis Gewittersimulator`
  2. `Alexa, sag Yukis Gewittersimulator, Sturmnacht für dreißig Minuten`
  3. `Alexa, sag Yukis Gewittersimulator, ohne Donner`
- **Skill Icons hochladen:**
  - Klein (`108×108 px`): `alexa/skill-package/assets/icons/icon-108.png`
  - Groß (`512×512 px`): `alexa/skill-package/assets/icons/icon-512.png`
- **Category:** `Relaxation & Ambience` (Entspannung & Ambiente)
- **Keywords:** `gewitter, regen, einschlafen, entspannung, sleep timer`
- **Privacy Policy URL & Terms of Use URL:**
  - `https://lothomax-bit.github.io/yukis-gewittersimulator/alexa/privacy.html`
- **Privacy & Compliance:**
  - Purchases / Personal Info / Child-Directed / Ads: jeweils **No**
  - Export Compliance: **Yes**
- **Testing Instructions:**
  - `Starte den Skill mit "Alexa, starte Yukis Gewittersimulator". Teste danach z. B. "Sturmnacht für dreißig Minuten", "ohne Donner", "Tropfen auf Blechdach", "Pause", "weiter" und "Stopp". Kein Account-Linking erforderlich.`
- **Availability:** `Public` → `All countries and regions where Amazon distributes skills` (oder nur DE/AT/CH).

### 3. Audio-Hosting für höhere Nutzerzahlen (optional)

Der kostenlose Alexa-Hosted S3-Bucket umfasst 5 GB Speicher und 15 GB Datentransfer/Monat. Bei vielen täglichen Nutzern empfiehlt sich **Cloudflare R2** (10 GB kostenlos, unbegrenzter kostenloser Egress):
1. R2-Bucket anlegen, Public Access aktivieren und `alexa/audio/*.mp3` hochladen.
2. In der Alexa Developer Console die Umgebungsvariable `AUDIO_BASE_URL` auf die öffentliche Bucket-URL setzen und neu deployen.

### 4. Zertifizierung starten

1. Wechsle in den Reiter **Certification**.
2. Führe **Validation** und **Functional Test** aus (beide müssen grün sein).
3. Klicke auf **Submission → Submit for review**. Die Prüfung durch Amazon dauert in der Regel 1–3 Werktage.

---

## Aufbau von `alexa/`

```
alexa/
├── README.md                                        Diese Anleitung
├── privacy.html                                     Datenschutzerklärung & Nutzungsbedingungen (GitHub Pages)
├── skill-package/
│   ├── skill.json                                   Skill-Manifest (AudioPlayer, de-DE, Privacy & Icons)
│   ├── assets/icons/
│   │   ├── icon-108.png                             Alexa Store Icon (108×108)
│   │   └── icon-512.png                             Alexa Store Icon (512×512)
│   └── interactionModels/custom/de-DE.json          Deutsches Sprachmodell
└── lambda/                                          Self-contained Lambda-Paket
    ├── package.json                                 AWS SDK Dependencies für S3
    ├── index.js                                     AWS Lambda / Alexa-Hosted Entrypoint
    ├── skill.js                                     Intent-Router & AudioPlayer-Handler
    ├── catalog.js                                   14 DSP-Track-Profile (Single Source of Truth)
    ├── track-matcher.js                             State-Updates & Nearest-Match-Resolver
    ├── playback-planner.js                          Looping & 60s-Sleep-Timer-Fade-Out
    └── audio-url.js                                 AUDIO_BASE_URL / S3 Pre-Signed URL
```
