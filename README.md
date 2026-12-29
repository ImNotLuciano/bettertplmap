# BetterTPLmap — Turin edition

A live map of buses, trams and metro in Turin, born from a simple idea:
make local public transport easier and nicer to use. Search lines, stops
and vehicle numbers, watch vehicles move in real time, check departures
and GTT alerts, find direct trips between two stops, and even follow a
vehicle in 3D with its real series model, or switch the whole map to a
F4map-style 3D city view (2D/3D toggle): OpenStreetMap buildings extruded
to their real height, trees/green, day/night, live vehicles, selected
lines and stops, and a chase camera that renders the followed vehicle
as the same real 3D series model used by Segui in 3D (bubble fallback
if a model fails to load) — built on MapLibre GL + free
OpenFreeMap vector tiles, since F4map is a proprietary service with no
public/free API or embed licence.

**Data source: GTT S.p.A. – Gruppo Torinese Trasporti**
([gtt.to.it](https://www.gtt.to.it)) — official GTFS static feed and
GTFS-Realtime feeds (vehicle positions, trip updates, alerts), used
non-commercially with attribution as their licence requires. Live
positions are merged with the **MaTO (Muoversi a Torino / 5T)** MQTT feed
(freshest position wins, source shown per vehicle; disable with
`MATO_ENABLED: false` in `js/config.js`). Map data
© OpenStreetMap contributors; basemaps OpenStreetMap / Esri; rail overlay
© OpenRailwayMap; mapping library Leaflet (BSD, included).

This is an independent, unofficial project, not affiliated with GTT.
It exists to give Turin commuters a clearer, faster and more fun way to
follow their bus or tram.

## Run it locally

Needs Python 3, no packages to install.

- Windows: double-click `AVVIA.bat`
- macOS/Linux: `./start.sh`
- Manual: `python3 server.py --open`

Then open <http://localhost:8080/>. On startup the server rebuilds the
static data if it is not from today (it downloads the official GTT GTFS
feed, ~24 MB, and processes it in ~15 s). The realtime feeds are proxied
under `/api/rt/...` because they send no CORS headers.

## Publish it

1. Put this folder on GitHub Pages (or any static host).
2. Deploy `cloudflare-worker.js` as a Cloudflare Worker — it proxies the
   three official realtime feeds with CORS and a 10 s edge cache.
3. Set `API_BASE` in `js/config.js` to the Worker URL.
4. Keep the static data fresh: `.github/workflows/build-data.yml`
   rebuilds `data/` every morning from the official GTFS feed and commits
   it if it changed. (Or run `python3 tools/build_data.py` yourself.)

Keep it non-commercial and keep the GTT attribution — that is the data
licence, not a suggestion.

## How it works

| Part | Where |
|---|---|
| Page, layout, panels | `index.html`, `css/app.css` |
| App logic (map, search, departures, trip finder) | `js/app.js` |
| 3D map mode (MapLibre, lazy-loaded) | `js/map3d.js`, `vendor/maplibre/` |
| GTFS-Realtime protobuf decoder (hand-written) | `js/protobuf.js` |
| MaTO MQTT client (hand-written, minimal MQTT 3.1.1) | `js/mato.js` |
| Static data builder (official GTFS → compact JSON) | `tools/build_data.py` |
| Generated data | `data/network.json`, `data/routes/<route>.json` (today's trips, loaded on demand) |
| Local server + feed proxy | `server.py` |
| Published feed proxy | `cloudflare-worker.js` |

Features in this first version: all live vehicles on the map (dots when
zoomed out, line pills when zoomed in), multi-line selection with route
shapes and stops, stop search with real-time/scheduled departures,
vehicle search by number or range with follow mode, vehicle popups with
destination, next stop, delay estimate and fleet category, direct-trip
finder, GTT alerts, four basemaps plus a rail overlay, mobile bottom
sheet, shareable URLs (`?line=4,18&stop=3360&vehicle=8001`).

Known limits: no trips with changes yet, no vehicle history (that needs
a database collecting positions over time), extra-urban lines are
included but the focus is the city network.
