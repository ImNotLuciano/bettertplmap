# Clean-room notes — why this is not a copy of anyone's site

BetterTPLmap was built after studying what a good Turin transit map needs
to do (live vehicles, lines, stops, predictions, alerts — the same jobs
every transit map does). The implementation is original:

## What was NOT used

- No HTML, CSS or JavaScript from InfomezziMap or any other transit site.
  The interface, layout, colours, icons, logo and texts here are new.
- No server, API, session token or API key belonging to another site.
  Nothing in this project talks to marmox.to.it.
- No photos, vehicle-type tables or curated data from another site.
  Fleet categories come from the official GTFS `vehicles.txt` /
  `vehicle_categories.txt` files.
- No database or history from another site. (There is no history feature
  yet — it would have to be collected from scratch.)

## What WAS used, and under what terms

| Source | What for | Terms |
|---|---|---|
| GTT GTFS static feed (`gtt.to.it/open_data/gtt_gtfs.zip`) | routes, stops, shapes, today's trips/times, fleet | GTT GTFS licence: non-commercial use, attribution "Data source: GTT S.p.A. – Gruppo Torinese Trasporti" + link. The Turin open-data portal (aperTO) also lists it as CC BY 4.0; this project follows the stricter terms. |
| GTT GTFS-Realtime feeds (`percorsieorari.gtt.to.it/das_gtfsrt/…`) | vehicle positions, trip updates, alerts | Same official open-data programme; keyless public feeds, proxied with a 10 s cache to avoid hammering them. |
| MaTO MQTT broker (`mapi.5t.torino.it`, Muoversi a Torino / 5T) | live vehicle positions, merged with GTFS-RT | **Grey area, added at the owner's request:** not a documented open API — it is the feed behind the Muoversi a Torino map. No key, no credentials, no bypass: the broker accepts any MQTT client. Credited as MaTO/5T on the map, and removable in one config flag (`MATO_ENABLED`) if 5T objects. The client code is hand-written; no other site's code was used to talk to it. |
| tplitalia.it GTT series pages (Autobus, Autosnodati, Tram, ex Ca.Nova) | one representative photo per fleet series in the vehicle popup/list | Hotlinked from tplitalia.it (not copied into this repo), credited "Foto della serie · tplitalia.it" with a link to the series page, added at the owner's request. Photos remain their photographers'/site's property; remove `js/photos.js` if they object. |
| OpenStreetMap / CARTO / Esri / OpenRailwayMap tiles | basemaps, rail overlay | Their standard tile attributions, shown on the map. |
| Leaflet 1.9.4 | map library | BSD 2-Clause; licence included in `vendor/leaflet/`. |

## The honest caveats

- "Cannot be accused of stealing" is about the work, not a legal force
  field: keep the name, design and code original (they are), keep the
  data attribution, keep it non-commercial unless GTT authorises
  otherwise, and don't present it as official.
- If you later add features that another site pioneered in a distinctive
  way (for example its hand-curated electrical-zone or switch layers),
  source that data yourself (OpenStreetMap, GTT, field knowledge) rather
  than lifting theirs.
