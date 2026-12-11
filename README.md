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
| Tropfen | **Hybrid (One-Shot-Engine):** Alle 4 Oberflächen (Fenster, Blechdach, Zeltplane, Pfütze & Regenrinne) nutzen jeweils 8 isolierte, entrauschte CC0-Einzeltropfen-Aufnahmen (reine digitale Stille zwischen den Tropfen, 0 % Hintergrundrauschen), live per Poisson-Scheduler mit zufälliger Tropfengröße (`playbackRate`), Stereo-Panning und Distanz ausgelöst; Intensität steuert direkt die Tropfenrate; automatischer Fallback auf `js/dsp/drops.js` |
| Donner | **Hybrid:** 5 echte Public-Domain-Donneraufnahmen (7,5–9,5 s mit natürlichem Ausklingen), pro Einschlag prozedural variiert über Abspielgeschwindigkeit, distanzabhängige Luftabsorptions-Tiefpassfilterung, Sub-Bass-Wärme und Stereo-Panning; automatischer Fallback auf prozedurale Web-Worker-Synthese (`js/dsp/thunder.js`) |
| Wind | Resonante Rauschbänder mit Zufallsböen (100 % prozedural) |

> **Audio-Lizenzen:** Alle MP3-Assets in `assets/audio/` (~480 KB gesamt) stammen aus gemeinfreien Aufnahmen (**Public Domain / CC0**): Donner von `pdsounds.org` (Wikimedia Commons), isolierte Einzeltropfen (`drops-glass`, `drops-metal`, `drops-tarp`, `drops-puddle`) von Freesound (CC0).

## Aufbau

```
index.html            Markup
css/index.css         Design-System
assets/audio/*.mp3    Public-Domain/CC0-Assets für Donner & 4 Tropfen-Oberflächen (~480 KB)
js/app.js             UI ↔ Zustand ↔ Audio
js/state.js           Defaults, Presets, Speicherung
js/timer.js           Sleep-Timer-Logik (DOM-frei, getestet)
js/telemetry.js       Anonymer Nutzungs-/Install-Zähler (Client)
js/audio/engine.js    AudioContext, Master-Kette, Fades
js/audio/worklet/     AudioWorklet-Prozessor (Regen, Wind, Tropfen)
js/audio/thunder-worker.js  Fallback-Renderer für Donner im Hintergrund
js/audio/layers/*.js  Ebenen-Steuerung (Hybrid-Donner, Hybrid-Tropfen, Worklet)
js/dsp/*.js           reine DSP (läuft im Browser und in Node)
scripts/              Hörproben-Renderer
telemetry/            Eigener Cloudflare-Worker + D1-Zähler inkl. Dashboard
sw.js                 Offline-Cache
```

Bei Änderungen an Dateien die Cache-Version in `sw.js` (`CACHE`) erhöhen.
