# Yukis Gewittersimulator

Gewitter-, Regen-, Wind- und Tropfengeräusche zum Einschlafen – **Hybrid-Audio-Engine im Browser** (prozedurale AudioWorklet-Synthese kombiniert mit kompakten Public-Domain-Naturaufnahmen, vollständig offline-fähig).

- 4 Klangebenen: Donner, Regen, Wind, Tropfen – jeweils an/aus, **Intensität** und **Lautstärke** getrennt
- Tropfen-Oberfläche wählbar: Fenster, Blechdach, Pfütze & Regenrinne, Zeltplane
- Gesamtlautstärke und Stimmungs-Presets
- Sleep-Timer (Schnellwahl oder 5–180 min) mit sanftem Ausblenden in der letzten Minute
- Einstellungen werden lokal gespeichert
- Installierbar als App (PWA), funktioniert offline

## Starten

Keine Abhängigkeiten, kein Build. Es reicht ein beliebiger statischer Webserver:

```bash
python3 -m http.server 8080
# → http://localhost:8080
```

## Als App installieren

- **Android / Chrome:** Menü → „App installieren“ / „Zum Startbildschirm hinzufügen“
- **iPhone / Safari:** Teilen → „Zum Home-Bildschirm“

> Hinweis iOS: Damit der Ton bei gesperrtem Bildschirm weiterläuft, nutzt die App `navigator.audioSession` und eine Media Session. Das klappt auf aktuellen iOS-Versionen meist, ist aber von Apple nicht garantiert.

## Tests & Hörproben

```bash
npm test          # Unit-Tests (Timer, State, DSP-Pegel)
npm run previews  # rendert WAV-Hörproben aller Ebenen nach previews/
```

## Wie die Klänge entstehen

| Ebene | Modell |
|---|---|
| Regen | 4-Schichten-Hybrid (100 % prozedural): physikalische Nahtropfen (Impact + verzögerter Splash + größen-gekoppelte Minnaert-Blase), O(1) Filtered-Velvet-Noise-Prasseln im Mittelbereich, ko-modulierte Stereo-Regenwand („Boiling“-Modulation, kohärenter Tiefton-Körper) sowie ziehende Regenbänder, warmer Außenhall und Luftabsorption |
| Tropfen | **Hybrid:** Pfütze & Regenrinne nutzt echte Public-Domain-Aufnahmen mit nahtlosem Dual-Player-Crossfade, zufälligen Offsets, Pitch- & Tiefpass-Steuerung über den Intensitätsregler; Fenster, Blechdach und Zeltplane laufen prozedural im AudioWorklet (Modal-Resonatoren) |
| Donner | **Hybrid:** 5 echte Public-Domain-Donneraufnahmen (Nah-Einschläge bis fernes Grollen), pro Einschlag prozedural variiert über Abspielgeschwindigkeit, distanzabhängige Luftabsorptions-Tiefpassfilterung, Sub-Bass-Wärme, Stereo-Panning und optionale Fernechos; automatischer Fallback auf prozedurale Web-Worker-Synthese (`js/dsp/thunder.js`) |
| Wind | Resonante Rauschbänder mit Zufallsböen (100 % prozedural) |

> **Audio-Lizenzen:** Die kompakten MP3-Aufnahmen in `assets/audio/` stammen aus gemeinfreien (Public Domain) Aufnahmen von `pdsounds.org` über Wikimedia Commons.

## Aufbau

```
index.html            Markup
css/index.css         Design-System
assets/audio/*.mp3    Public-Domain-Aufnahmen für Donner & Pfütze (~890 KB gesamt)
js/app.js             UI ↔ Zustand ↔ Audio
js/state.js           Defaults, Presets, Speicherung
js/timer.js           Sleep-Timer-Logik (DOM-frei, getestet)
js/audio/engine.js    AudioContext, Master-Kette, Fades
js/audio/worklet/     AudioWorklet-Prozessor (Regen, Wind, Tropfen)
js/audio/thunder-worker.js  Fallback-Renderer für Donner im Hintergrund
js/audio/layers/*.js  Ebenen-Steuerung (Hybrid-Donner, Hybrid-Tropfen, Worklet)
js/dsp/*.js           reine DSP (läuft im Browser und in Node)
scripts/              Hörproben-Renderer
sw.js                 Offline-Cache
```

Bei Änderungen an Dateien die Cache-Version in `sw.js` (`CACHE`) erhöhen.
