# Eigener Statistik-Zähler (Cloudflare Worker + D1)

Komplett eigener, anonymer Zähler für **Yukis Gewittersimulator** – ohne Drittanbieter, ohne Cookies, ohne IP-Speicherung und dauerhaft im kostenlosen Cloudflare-Tarif (100.000 Requests/Tag, 100.000 D1-Schreibvorgänge/Tag).

## Was wird gezählt?

| Event | Bedeutung |
|---|---|
| `install` | PWA wurde installiert (`appinstalled` auf Android/Desktop, bzw. erster Start vom Home-Screen auf iOS) |
| `pwa_open` | App wurde installiert vom Startbildschirm geöffnet (`standalone`) |
| `visit` | App wurde normal im Browser geöffnet |
| `play` | Wiedergabe wurde in dieser Sitzung gestartet |

Zusätzlich wird nur die grobe Plattform (`ios`, `android`, `desktop`, `other`) pro Tag aggregiert.

## Einmalige Einrichtung (ca. 3 Minuten)

Voraussetzung: ein kostenloser Account auf [cloudflare.com](https://dash.cloudflare.com/sign-up) und Node.js.

```bash
cd telemetry

# 1. Bei Cloudflare anmelden
npx wrangler login

# 2. D1-Datenbank anlegen
npx wrangler d1 create gewitter-stats
```

Aus der Ausgabe die `database_id` kopieren und in `telemetry/wrangler.toml` bei `database_id = "..."` eintragen.

```bash
# 3. Tabelle anlegen
npx wrangler d1 execute gewitter-stats --remote --file=schema.sql

# 4. Geheimes Passwort für dein Statistik-Dashboard setzen
npx wrangler secret put STATS_TOKEN

# 5. Worker deployen
npx wrangler deploy
```

Wrangler zeigt dir danach deine Worker-URL an, z. B.:
`https://gewitter-stats.<dein-name>.workers.dev`

## Mit der App verbinden

1. In `js/telemetry.js` die URL eintragen:
   ```js
   export const TELEMETRY_ENDPOINT = 'https://gewitter-stats.<dein-name>.workers.dev';
   ```
2. Änderungen committen & nach GitHub pushen (GitHub Pages aktualisiert sich automatisch).

## Statistik ansehen

- **Dashboard im Browser:**
  `https://gewitter-stats.<dein-name>.workers.dev/stats?token=<DEIN_STATS_TOKEN>`
- **Als JSON:**
  `https://gewitter-stats.<dein-name>.workers.dev/stats?format=json&token=<DEIN_STATS_TOKEN>`
