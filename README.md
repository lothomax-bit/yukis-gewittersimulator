# Yukis Gewittersimulator

Gewitter-, Regen-, Wind- und Tropfengeräusche zum Einschlafen – **live im Browser synthetisiert** (AudioWorklet + Web Worker, keine Audiodateien).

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
| Regen | 4-Schichten-Hybrid: physikalische Nahtropfen (Impact + verzögerter Splash + größen-gekoppelte Minnaert-Blase), O(1) Filtered-Velvet-Noise-Prasseln im Mittelbereich, ko-modulierte Stereo-Regenwand („Boiling“-Modulation, kohärenter Tiefton-Körper) sowie ziehende Regenbänder, warmer Außenhall und Luftabsorption |
| Tropfen | Einschlag-Klick regt Modal-Resonatoren des Materials an (Glas, Blech, Zeltplane) bzw. Blasen-Resonanz (Pfütze, Regenrinne) |
| Donner | Physikalisch inspiriert: verzweigter Blitzkanal aus Hunderten Segmenten, jedes sendet eine N-Welle; Laufzeit, 1/r-Dämpfung, Luftabsorption und Abstrahlrichtung ergeben Krachen → Knistern → Grollen; dazu Geländeechos, Grollbett und langer Hall |
| Wind | Resonante Rauschbänder mit Zufallsböen |

## Aufbau

```
index.html            Markup
css/index.css         Design-System
js/app.js             UI ↔ Zustand ↔ Audio
js/state.js           Defaults, Presets, Speicherung
js/timer.js           Sleep-Timer-Logik (DOM-frei, getestet)
js/audio/engine.js    AudioContext, Master-Kette, Fades
js/audio/worklet/     AudioWorklet-Prozessor (Regen, Wind, Tropfen)
js/audio/thunder-worker.js  rendert Donner im Hintergrund
js/audio/layers/*.js  Ebenen-Steuerung (Lautstärke, an/aus)
js/dsp/*.js           reine DSP (läuft im Browser und in Node)
scripts/              Hörproben-Renderer
sw.js                 Offline-Cache
```

Bei Änderungen an Dateien die Cache-Version in `sw.js` (`CACHE`) erhöhen.
