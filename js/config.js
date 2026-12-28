// BetterTPLmap configuration.
//
// Realtime data comes from the official GTT GTFS-Realtime feeds, which do
// not send CORS headers, so the browser cannot call them directly from
// another origin. Two supported setups:
//   1. Local: run server.py — it serves this site and proxies the feeds
//      under /api/rt/... (leave API_BASE empty).
//   2. Published (e.g. GitHub Pages): deploy cloudflare-worker.js and set
//      API_BASE to its URL, e.g. "https://bettertplmap.<you>.workers.dev".
window.BETTERTPL_CONFIG = {
  API_BASE: "https://gloriusrails.vogliosoldi10078.workers.dev",
  REFRESH_MS: 15000,        // vehicle positions + trip updates
  ALERTS_REFRESH_MS: 300000,
  STALE_AFTER_S: 120,       // position older than this is shown as stale
  // Second live source: MaTO (Muoversi a Torino / 5T) MQTT feed, merged
  // with the official GTT GTFS-Realtime feed, freshest position wins.
  // Set to false to run on official GTT data only.
  MATO_ENABLED: true,
  MATO_URL: "wss://mapi.5t.torino.it/scre:443",
};
