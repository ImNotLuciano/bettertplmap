// BetterTPLmap realtime proxy — Cloudflare Worker.
//
// Why: the official GTT GTFS-Realtime feeds send no CORS headers, so a
// published copy of the site (e.g. GitHub Pages) cannot fetch them from the
// browser. Deploy this Worker, then set API_BASE in js/config.js to its URL.
//
// It only proxies the three official feeds, caches each for 10 seconds at
// the edge, and adds CORS. Nothing else is proxied.
const FEEDS = {
  vehicle_position: "https://percorsieorari.gtt.to.it/das_gtfsrt/vehicle_position.aspx",
  trip_update: "https://percorsieorari.gtt.to.it/das_gtfsrt/trip_update.aspx",
  alerts: "https://percorsieorari.gtt.to.it/das_gtfsrt/alerts.aspx",
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const name = url.pathname.replace(/^\/api\/rt\//, "");
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    if (!FEEDS[name]) {
      return new Response("BetterTPLmap feed proxy. Use /api/rt/vehicle_position, /api/rt/trip_update or /api/rt/alerts.", {
        status: url.pathname === "/" ? 200 : 404,
        headers: { ...cors, "Content-Type": "text/plain" },
      });
    }
    const cache = caches.default;
    const cacheKey = new Request(url.origin + "/api/rt/" + name);
    let response = await cache.match(cacheKey);
    if (!response) {
      const upstream = await fetch(FEEDS[name], {
        headers: { "User-Agent": "BetterTPLmap (non-commercial, data: GTT S.p.A.)" },
      });
      if (!upstream.ok) {
        return new Response("upstream feed error", { status: 502, headers: cors });
      }
      response = new Response(await upstream.arrayBuffer(), {
        headers: {
          "Content-Type": "application/octet-stream",
          "Cache-Control": "public, max-age=10",
        },
      });
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
    }
    const out = new Response(response.body, response);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    return out;
  },
};
