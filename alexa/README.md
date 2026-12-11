# Yukis Gewittersimulator – Alexa Skill (de-DE)

Privater Alexa Skill für deine eigenen Echo-/Alexa-Geräte auf Basis der **exakt gleichen DSP-Engine** (`js/dsp/*`) wie die Web-App – komplett kostenlos und wartungsfrei als **Alexa-Hosted Skill (Node.js)**.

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

## Einrichtung in 4 Schritten (ca. 10 Minuten, 0 €)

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
3. Im Skill-Dashboard unter **Interfaces** das **Audio Player**-Interface aktivieren und speichern.

### 3. Sprachmodell, Code und Audio hochladen

1. **Sprachmodell (`de-DE`):**
   - Unter **Build → Interaction Model → JSON Editor** den Inhalt von `alexa/skill-package/interactionModels/custom/de-DE.json` einfügen, speichern und **Build Model** klicken.
2. **Lambda-Backend:**
   - Im Reiter **Code** die Dateien aus `alexa/lambda/` (`package.json`, `index.js`, `skill.js`, `catalog.js`, `track-matcher.js`, `playback-planner.js`, `audio-url.js`) in den `lambda/`-Ordner übernehmen und **Deploy** klicken.
3. **Audio-Dateien hochladen (zwei Optionen):**
   - **Option A (Alexa-Hosted S3 – am einfachsten):** Im Reiter **Code** oben auf **S3 Storage** klicken, den Ordner `Media/audio/` öffnen und alle `.mp3`-Dateien aus `alexa/audio/` hochladen. Fertig – `audio-url.js` erkennt den Alexa-Hosted S3-Bucket automatisch!
   - **Option B (Eigener HTTPS-Host / Cloudflare R2 / S3):** Lade `alexa/audio/*.mp3` auf deinen HTTPS-Server hoch und setze im Lambda die Umgebungsvariable `AUDIO_BASE_URL=https://deine-domain.de/audio`.

### 4. Auf deinen eigenen Echo-Geräten aktivieren

1. Wechsle in der Developer Console in den Reiter **Test**.
2. Stelle **Skill testing is enabled in:** auf **Development**.
3. Fertig! Der Skill ist **sofort auf allen deinen eigenen Echo-Geräten** (gleicher Amazon-Account) aktiv – ganz ohne Store-Zertifizierung.

---

## Aufbau von `alexa/`

```
alexa/
├── README.md                                        Diese Anleitung
├── skill-package/
│   ├── skill.json                                   Skill-Manifest (AudioPlayer, de-DE)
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
