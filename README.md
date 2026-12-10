# Yukis Gewittersimulator

Gewitter-, Regen-, Wind- und Tropfengeräusche zum Einschlafen – **live im Browser synthetisiert** (Web Audio API, keine Audiodateien).

- 4 Klangebenen: Donner, Regen, Wind, Tropfen auf Dach/Fenster – jeweils an/aus, **Intensität** und **Lautstärke** getrennt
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

## Tests

```bash
npm test
```

## Aufbau

```
index.html            Markup
css/index.css         Design-System
js/app.js             UI ↔ Zustand ↔ Audio
js/state.js           Defaults, Presets, Speicherung
js/timer.js           Sleep-Timer-Logik (DOM-frei, getestet)
js/audio/engine.js    AudioContext, Master-Kette, Fades
js/audio/noise.js     Rausch-Buffer (weiß/rosa/braun)
js/audio/layers/*.js  Donner, Regen, Wind, Tropfen
sw.js                 Offline-Cache
```

Bei Änderungen an Dateien die Cache-Version in `sw.js` (`CACHE`) erhöhen.
