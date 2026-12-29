// BetterTPLmap — Turin edition
// Original frontend. Static data: official GTT GTFS (see tools/build_data.py).
// Realtime: official GTT GTFS-Realtime feeds via server.py / the Worker.
(function () {
  "use strict";
  const CFG = window.BETTERTPL_CONFIG || {};
  const API = (CFG.API_BASE || "").replace(/\/$/, "");
  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const t = (key, vars) => window.I18N.t(key, vars);
  const lazyScripts = new Map();
  function loadScriptOnce(src) {
    if (!lazyScripts.has(src)) lazyScripts.set(src, new Promise((resolve, reject) => {
      const el = document.createElement("script");
      el.src = src; el.onload = resolve; el.onerror = reject;
      document.head.appendChild(el);
    }));
    return lazyScripts.get(src);
  }
  const idle = (fn) => ("requestIdleCallback" in window)
    ? requestIdleCallback(fn, { timeout: 3000 }) : setTimeout(fn, 1200);

  const state = {
    network: null,
    routesById: new Map(),
    stopsById: new Map(),
    stopsByCode: new Map(),
    vehicles: new Map(),          // label -> merged vehicle position
    gtfsVehicles: new Map(),      // label -> GTT GTFS-Realtime position
    matoVehicles: new Map(),      // label -> MaTO (5T) position
    matoStatus: "off",            // off | connecting | live | down
    routeByMatoLine: new Map(),   // MaTO line name -> routeId
    updatesByTrip: new Map(),     // tripId -> trip update
    updatesByLabel: new Map(),    // vehicle label -> trip update
    alerts: [],
    selectedRoutes: new Set(),
    showAllVehicles: false,
    routeData: new Map(),         // routeId -> Promise<route file>
    markers: new Map(),           // label -> Leaflet marker
    followLabel: null,
    feedTimestamp: null,
    lineFilter: "all",
    currentStopId: null,
    metroTrips: null,            // METROU trips for simulated M1 trains
    metroPaths: {},              // direction -> densified station spline
    showAllStops: false,
    lastRouteBounds: null,
  };

  // ---------- map ----------
  const map = L.map("map", { zoomControl: false }).setView([45.0703, 7.6869], 13);
  L.control.zoom({ position: "bottomright" }).addTo(map);
  const basemaps = {
    osm: L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }),
    // CARTO basemaps now demand an API key, so light/dark are OSM tiles
    // recolored with a CSS filter instead.
    light: L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19, className: "tiles-light",
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }),
    dark: L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19, className: "tiles-dark",
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }),
    satellite: L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: 19, attribution: "Tiles &copy; Esri — Source: Esri, Maxar, Earthstar Geographics",
    }),
  };
  let currentBasemap = basemaps[localStorage.getItem("btpl-basemap")] || basemaps.osm;
  currentBasemap.addTo(map);
  $("#basemap").value = Object.keys(basemaps).find((k) => basemaps[k] === currentBasemap) || "osm";
  const railLayer = L.tileLayer("https://{s}.tiles.openrailwaymap.org/standard/{z}/{x}/{y}.png", {
    maxZoom: 19, opacity: 0.85,
    attribution: '&copy; <a href="https://www.openrailwaymap.org">OpenRailwayMap</a>',
  });
  const routeLayer = L.layerGroup().addTo(map);
  const routeStopLayer = L.layerGroup().addTo(map);
  const allStopsLayer = L.layerGroup();
  const vehicleLayer = L.layerGroup().addTo(map);
  map.attributionControl.addAttribution(
    'Data source: <a href="https://www.gtt.to.it">GTT S.p.A. – Gruppo Torinese Trasporti</a> · MaTO/5T');

  // ---------- helpers ----------
  const routeOf = (id) => state.routesById.get(id);
  function typeLabel(route) {
    if (!route) return "";
    if (route.type === 0) return t("typeTram");
    if (route.type === 1) return t("typeMetro");
    if (route.type === 7) return t("typeFunicular");
    return route.agency === "E" ? t("typeExtra") : t("typeBus");
  }
  function badge(route, extra = "") {
    if (!route) return `<span class="route-badge" ${extra}>?</span>`;
    return `<span class="route-badge" ${extra} style="background:#${esc(route.color)};color:#${esc(route.text)}">${esc(route.short)}</span>`;
  }
  const fmtClock = (epochS) => new Date(epochS * 1000).toLocaleTimeString("it-IT",
    { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome" });
  function romeMidnightEpoch(serviceDate, dayOffset) {
    // Epoch seconds of 00:00 Europe/Rome on serviceDate (YYYYMMDD) + offset days.
    const y = +serviceDate.slice(0, 4), m = +serviceDate.slice(4, 6), d = +serviceDate.slice(6, 8);
    let guess = Date.UTC(y, m - 1, d + dayOffset) / 1000;
    for (let i = 0; i < 2; i++) {
      const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/Rome", hour12: false,
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit",
      }).formatToParts(new Date(guess * 1000));
      const p = Object.fromEntries(parts.map((x) => [x.type, +x.value]));
      const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) / 1000;
      guess += Date.UTC(y, m - 1, d + dayOffset) / 1000 - asUtc;
    }
    return guess;
  }
  function banner(message) {
    const el = $("#banner");
    if (!message) { el.hidden = true; return; }
    el.textContent = message;
    el.hidden = false;
  }
  function loadRouteData(routeId) {
    if (!state.routeData.has(routeId)) {
      const day = (state.network && state.network.meta && state.network.meta.service_date) || "";
      const url = `data/routes/${encodeURIComponent(routeId)}.json${day ? `?d=${day}` : ""}`;
      const promise = fetch(url)
        .then((r) => { if (!r.ok) throw new Error(`route ${routeId}: HTTP ${r.status}`); return r.json(); })
        .then((data) => {
          if (!data || !data.trips || !Object.keys(data.trips).length) throw new Error(`route ${routeId}: empty`);
          return data;
        })
        .catch(() => fetch(`${url}${day ? "&" : "?"}t=${Date.now()}`, { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : { trips: {} }))
          .catch(() => ({ trips: {} })))
        .then((data) => {
          // Never pin a failed/empty load for the whole session: a route
          // file fetched during the daily rebuild must heal on next tap.
          if (!data.trips || !Object.keys(data.trips).length) state.routeData.delete(routeId);
          return data;
        });
      state.routeData.set(routeId, promise);
    }
    return state.routeData.get(routeId);
  }

  // ---------- network ----------
  function romeToday() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" })
      .format(new Date()).replace(/-/g, "");
  }
  async function loadNetwork() {
    // Daily cache-bust: never serve yesterday's timetable from browser/CDN cache.
    let res = await fetch("data/network.json");
    if (!res.ok) throw new Error(t("networkNotFound"));
    state.network = await res.json();
    if ((state.network.meta || {}).service_date !== romeToday()) {
      // Maybe just a stale cache copy: one no-store retry before declaring stale.
      try {
        const retry = await fetch(`data/network.json?d=${romeToday()}&t=${Date.now()}`, { cache: "no-store" });
        if (retry.ok) {
          const fresh = await retry.json();
          if ((fresh.meta || {}).service_date === romeToday()) state.network = fresh;
        }
      } catch (e) { /* keep first copy */ }
    }
    state.dataStale = (state.network.meta || {}).service_date !== romeToday();
    if (state.dataStale) {
      banner(t("bannerStaleData"));
      // Self-heal: when the automatic rebuild lands, reload into fresh data.
      const recheck = setInterval(async () => {
        try {
          const r = await fetch(`data/network.json?d=${romeToday()}&t=${Date.now()}`, { cache: "no-store" });
          if (r.ok && ((await r.json()).meta || {}).service_date === romeToday()) {
            clearInterval(recheck); location.reload();
          }
        } catch (e) { /* try again next tick */ }
      }, 5 * 60 * 1000);
    }
    for (const route of state.network.routes) state.routesById.set(route.id, route);
    // MaTO names lines slightly differently ("59B" = GTFS "59/", "16CD" = "16 CD").
    for (const route of state.network.routes) {
      const alias = route.short.replace(/\s+/g, "").replace("/", "B");
      if (!state.routeByMatoLine.has(alias)) state.routeByMatoLine.set(alias, route.id);
    }
    for (const stop of state.network.stops) {
      state.stopsById.set(stop.id, stop);
      if (stop.code) state.stopsByCode.set(stop.code, stop);
    }
    const meta = state.network.meta || {};
    $("#dataMeta").textContent = t("dataMeta", {
      version: meta.feed_version || "?", date: meta.service_date || "?", built: meta.built || "?",
    });
    // 7k datalist options are built on first trip-tab use, not at boot.
    renderLines();
    renderVehicles();
  }

  // ---------- lines ----------
  function liveCountByRoute() {
    const counts = new Map();
    for (const v of state.vehicles.values()) {
      if (v.routeId) counts.set(v.routeId, (counts.get(v.routeId) || 0) + 1);
    }
    return counts;
  }
  function lineMatches(route, query) {
    const f = state.lineFilter;
    if (f === "tram" && route.type !== 0) return false;
    if (f === "metro" && route.type !== 1) return false;
    if (f === "bus" && !(route.type === 3 && route.agency !== "E")) return false;
    if (f === "extra" && route.agency !== "E") return false;
    if (!query) return true;
    return norm(route.short).startsWith(query) ||
      norm(route.long).includes(query) || norm(route.short) === query;
  }
  function renderLines() {
    if (!state.network) return;
    const query = norm($("#lineSearch").value.trim());
    const counts = liveCountByRoute();
    const routes = state.network.routes.filter((r) => lineMatches(r, query));
    // Exact line number first, then feed order.
    routes.sort((a, b) =>
      (norm(b.short) === query) - (norm(a.short) === query) || a.sort - b.sort);
    $("#lineList").innerHTML = routes.slice(0, 160).map((route) => {
      const live = counts.get(route.id) || 0;
      const selected = state.selectedRoutes.has(route.id);
      return `<li class="${selected ? "is-selected" : ""}">
        <button class="row" data-route="${esc(route.id)}" aria-pressed="${selected}">
          ${badge(route)}
          <span class="row-main"><strong>${esc(route.long || route.short)}</strong>
          <small>${esc(typeLabel(route))}${route.agency === "T" ? " · " + t("typeTourist") : ""}</small></span>
          <span class="row-side">${live
            ? route.id === METRO_ROUTE
              ? `<strong class="live-pill">${live} · ${t("metroPill")}</strong><small>${t("vehiclesScheduledNow")}</small>`
              : `<strong class="live-pill">${live} live</strong><small>${t("vehiclesNow")}</small>`
            : `<small>${t("noVehicleInFeed")}</small>`}</span>
        </button></li>`;
    }).join("") || `<li><p class="hint">${t("noLineFound")}</p></li>`;
    $("#selectedLines").innerHTML = [...state.selectedRoutes].map((id) => {
      const route = routeOf(id);
      return `<span class="sel-chip">${esc(route ? route.short : id)}
        <button data-unselect="${esc(id)}" aria-label="${esc(t("removeLineAria", { line: route ? route.short : id }))}">✕</button></span>`;
    }).join("");
    $("#linesHint").textContent = state.selectedRoutes.size
      ? t("linesHintSelected") : t("linesHint");
    // Legend: one colour per direction, with its terminus.
    $("#dirLegend").innerHTML = [...state.selectedRoutes].map((id) => {
      const route = routeOf(id);
      const dirs = ["0", "1"].map((d) => {
        const seq = (state.network.sequences || {})[`${id}|${d}`];
        if (!seq) return "";
        return `<span class="legend-item"><i style="background:${dirColor(route, d)}"></i>→ ${esc(seq.headsign)}</span>`;
      }).join("");
      return dirs ? `<div class="legend-row"><strong>${esc(route ? route.short : id)}</strong>${dirs}</div>` : "";
    }).join("");
  }

  async function toggleRoute(routeId, { fit = true } = {}) {
    if (state.selectedRoutes.has(routeId)) state.selectedRoutes.delete(routeId);
    else state.selectedRoutes.add(routeId);
    await drawSelectedRoutes(fit);
    renderLines();
    renderVehicleMarkers();
    syncUrl();
  }

  // One colour per direction: route colour one way, hue-rotated the other.
  function dirColor(route, direction) {
    const hex = (route && route.color) || "2563eb";
    if (String(direction) === "0") return `#${hex}`;
    const n = parseInt(hex, 16);
    let r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
    let h = 0, sat = 0;
    if (max !== min) {
      const d = max - min;
      sat = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h *= 60;
    }
    h = (h + 150) % 360;
    sat = Math.max(sat, 0.65);
    const c = (1 - Math.abs(2 * l - 1)) * sat, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
    const rgb = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x]
      : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return `rgb(${rgb.map((v) => Math.round((v + m) * 255)).join(",")})`;
  }
  async function drawSelectedRoutes(fit) {
    routeLayer.clearLayers();
    routeStopLayer.clearLayers();
    const bounds = [];
    for (const routeId of state.selectedRoutes) {
      const route = routeOf(routeId);
      const shapes = state.network.shapes[routeId] || {};
      for (const [direction, points] of Object.entries(shapes)) {
        L.polyline(points, {
          color: dirColor(route, direction),
          weight: 5,
          opacity: 0.95,
        }).addTo(routeLayer);
        bounds.push(...points);
      }
      const seen = new Set();
      const termini = new Map(); // stopId -> {direction, headsign}
      for (const [key, seq] of Object.entries(state.network.sequences)) {
        if (!key.startsWith(routeId + "|")) continue;
        const direction = key.split("|")[1];
        const lastId = seq.stops[seq.stops.length - 1];
        if (lastId) termini.set(lastId, { direction, headsign: seq.headsign });
      }
      for (const [key, seq] of Object.entries(state.network.sequences)) {
        if (!key.startsWith(routeId + "|")) continue;
        for (const stopId of seq.stops) {
          if (seen.has(stopId)) continue;
          seen.add(stopId);
          const stop = state.stopsById.get(stopId);
          if (!stop) continue;
          const term = termini.get(stopId);
          const icon = term
            ? L.divIcon({ className: "", iconSize: [0, 0],
                html: `<div class="terminus-sign">📍</div>` })
            : L.divIcon({ className: "", html: '<div class="stop-marker"></div>', iconSize: [0, 0] });
          L.marker([stop.lat, stop.lon], { icon, keyboard: false, zIndexOffset: term ? 500 : 0 })
            .on("click", () => showStop(stop.id, { pan: false })).addTo(routeStopLayer);
        }
      }
    }
    state.lastRouteBounds = bounds;
    if (fit && bounds.length) {
      map.fitBounds(bounds, { padding: [40, 40] });
      if (window.Map3D && Map3D.isActive()) Map3D.fitBounds(bounds);
    }
    if (window.Map3D) Map3D.syncRoutes();
  }


  // ---------- simulated M1 metro (ONLY route METROU) ----------
  // The M1 has no GPS in the feed, so its trains are simulated from the
  // official timetable: position interpolated along the station spline
  // between scheduled stops, ~20 s dwell, smoothstep ease in/out.
  // No other line gets simulated positions (M1 sostitutivo included).
  const METRO_ROUTE = "METROU";
  const METRO_DWELL_S = 20;
  function buildMetroPath(direction) {
    const seq = (state.network.sequences || {})[`${METRO_ROUTE}|${direction}`];
    if (!seq) return null;
    const pts = seq.stops.map((id) => state.stopsById.get(id)).filter(Boolean)
      .map((st) => ({ id: st.id, name: st.name, lat: st.lat, lon: st.lon }));
    if (pts.length < 2) return null;
    // Catmull-Rom through station coords, densified to ~12 m steps.
    const dense = [];
    const P = (i) => pts[Math.max(0, Math.min(pts.length - 1, i))];
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
      const segLen = Math.hypot((p2.lat - p1.lat) * 111320,
        (p2.lon - p1.lon) * 111320 * Math.cos(p1.lat * Math.PI / 180));
      const steps = Math.max(2, Math.round(segLen / 12));
      for (let j = 0; j < steps; j++) {
        const u = j / steps, u2 = u * u, u3 = u2 * u;
        const cr = (a, b, c, d) => 0.5 * ((2 * b) + (-a + c) * u +
          (2 * a - 5 * b + 4 * c - d) * u2 + (-a + 3 * b - 3 * c + d) * u3);
        dense.push([cr(p0.lat, p1.lat, p2.lat, p3.lat), cr(p0.lon, p1.lon, p2.lon, p3.lon)]);
      }
    }
    dense.push([pts[pts.length - 1].lat, pts[pts.length - 1].lon]);
    const cum = [0];
    for (let i = 1; i < dense.length; i++) {
      cum.push(cum[i - 1] + Math.hypot((dense[i][0] - dense[i - 1][0]) * 111320,
        (dense[i][1] - dense[i - 1][1]) * 111320 * Math.cos(dense[i][0] * Math.PI / 180)));
    }
    // Arc-length of each station on the spline (nearest dense point).
    const stationS = pts.map((st) => {
      let best = 0, bd = Infinity;
      dense.forEach(([lat, lon], i) => {
        const d = (lat - st.lat) ** 2 + (lon - st.lon) ** 2;
        if (d < bd) { bd = d; best = i; }
      });
      return cum[best];
    });
    return { pts, dense, cum, stationS, total: cum[cum.length - 1] };
  }
  function metroPointAt(path, s) {
    s = Math.max(0, Math.min(path.total, s));
    let lo = 0, hi = path.cum.length - 1;
    while (lo < hi - 1) { const mid = (lo + hi) >> 1; if (path.cum[mid] <= s) lo = mid; else hi = mid; }
    const seg = path.cum[hi] - path.cum[lo] || 1;
    const u = (s - path.cum[lo]) / seg;
    const [lat1, lon1] = path.dense[lo], [lat2, lon2] = path.dense[hi];
    const lat = lat1 + (lat2 - lat1) * u, lon = lon1 + (lon2 - lon1) * u;
    const bearing = (Math.atan2((lon2 - lon1) * Math.cos(lat * Math.PI / 180), lat2 - lat1)
      * 180 / Math.PI + 360) % 360;
    return { lat, lon, bearing };
  }
  async function initMetro() {
    if (!state.network || state.metroTrips) return;
    const data = await loadRouteData(METRO_ROUTE);
    state.metroTrips = data.trips || {};
    state.metroPaths = { 0: buildMetroPath(0), 1: buildMetroPath(1) };
    mergeVehicles();
    renderVehicleMarkers();
    renderLines();
    renderVehicles();
  }
  function metroTrainAt(tripId, trip, now) {
    const path = state.metroPaths[trip.d];
    if (!path || !trip.stops.length) return null;
    const base = romeMidnightEpoch((state.network.meta || {}).service_date, trip.day || 0);
    const stops = trip.stops;
    const firstDep = base + stops[0][3];
    const lastArr = base + stops[stops.length - 1][2];
    if (now < firstDep || now > lastArr) return null;
    // Station index in path order: trip stops follow the sequence order.
    let s = null, nextIdx = null, atStation = false;
    for (let i = 0; i < stops.length; i++) {
      const arr = base + stops[i][2];
      const dep = i === stops.length - 1 ? arr : Math.max(base + stops[i][3], arr + (i === 0 ? 0 : METRO_DWELL_S));
      if (now <= dep) {
        if (now >= arr || i === 0) { s = path.stationS[i]; atStation = true; nextIdx = Math.min(i + 1, stops.length - 1); }
        break;
      }
      if (i < stops.length - 1) {
        const nextArr = base + stops[i + 1][2];
        if (now < nextArr) {
          const u = (now - dep) / Math.max(1, nextArr - dep);
          const ease = u * u * (3 - 2 * u); // smoothstep
          s = path.stationS[i] + (path.stationS[i + 1] - path.stationS[i]) * ease;
          nextIdx = i + 1;
          break;
        }
      }
    }
    if (s === null) { s = path.total; atStation = true; nextIdx = stops.length - 1; }
    const pos = metroPointAt(path, s);
    const nextStop = state.stopsById.get(stops[nextIdx][1]);
    return {
      label: `M1-${tripId}`,
      routeId: METRO_ROUTE,
      lineName: "M1",
      lat: pos.lat, lon: pos.lon, bearing: pos.bearing,
      directionId: trip.d,
      tripId,
      timestamp: now,
      source: "scheduled",
      simulated: true,
      headsign: trip.h,
      nextStopName: nextStop ? nextStop.name : "",
      nextStopId: stops[nextIdx][1],
      nextArrival: base + stops[nextIdx][2],
      atStation,
    };
  }
  function metroVehicles(now) {
    if (!state.metroTrips) return [];
    const out = [];
    for (const [tripId, trip] of Object.entries(state.metroTrips)) {
      const v = metroTrainAt(tripId, trip, now);
      if (v) out.push(v);
    }
    return out;
  }

  // ---------- realtime ----------
  // Two live sources, merged by vehicle number; the fresher position wins
  // and each vehicle keeps its source label for the popup.
  // Vehicles without a GPS fix report lat/lon 0,0 (Gulf of Guinea).
  // Only positions plausibly in the Turin service area count.
  const validPos = (v) => v.lat > 44.4 && v.lat < 45.9 && v.lon > 6.4 && v.lon < 8.8;
  function mergeVehicles() {
    const now = Date.now() / 1000;
    for (const [label, v] of state.matoVehicles) {
      if (now - v.timestamp > 120) state.matoVehicles.delete(label);
    }
    const merged = new Map();
    for (const v of state.gtfsVehicles.values()) if (validPos(v)) merged.set(v.label, v);
    for (const v of state.matoVehicles.values()) {
      if (!validPos(v)) continue;
      const other = merged.get(v.label);
      if (!other || (v.timestamp || 0) >= (other.timestamp || 0)) merged.set(v.label, v);
    }
    // Out of service: in the position feed but with no active trip in the
    // trip-update feed and no MaTO trip (depot / between duties / GPS on
    // but not running). Only judged once trip updates have loaded.
    const haveUpdates = state.updatesByLabel && state.updatesByLabel.size > 50;
    for (const v of merged.values()) {
      v.outOfService = haveUpdates && !v.tripId && !state.updatesByLabel.has(v.label);
    }
    for (const v of metroVehicles(now)) merged.set(v.label, v);
    state.vehicles = merged;
  }
  let renderTimer = null, listTimer = null;
  function scheduleVehicleRender() {
    if (!renderTimer) {
      renderTimer = setTimeout(() => {
        renderTimer = null;
        mergeVehicles();
        renderVehicleMarkers();
        updateLiveBox();
        if (state.followLabel && !(window.Map3D && Map3D.isActive())) {
          const v = state.vehicles.get(state.followLabel);
          if (v) map.panTo([v.lat, v.lon], { animate: true });
        }
      }, 400);
    }
    if (!listTimer) {
      listTimer = setTimeout(() => {
        listTimer = null;
        renderLines();
        renderVehicles();
      }, 3000);
    }
  }
  function startMaTO() {
    if (!CFG.MATO_ENABLED || !window.MaTO) return;
    window.MaTO.connect(CFG.MATO_URL || "wss://mapi.5t.torino.it/scre:443",
      (msg) => {
        const routeId = state.routeByMatoLine.get(msg.line) ||
          (state.routesById.has(msg.line + "U") ? msg.line + "U" : undefined);
        state.matoVehicles.set(msg.label, {
          label: msg.label,
          routeId,
          lineName: msg.line,
          lat: msg.lat,
          lon: msg.lon,
          bearing: msg.bearing,
          directionId: msg.directionId,
          tripId: msg.tripId ? msg.tripId + "U" : undefined,
          timestamp: msg.receivedAt,
          source: "MaTO",
        });
        scheduleVehicleRender();
      },
      (status) => {
        state.matoStatus = status;
        updateLiveBox();
      });
  }
  async function fetchFeed(name) {
    try {
      const res = await fetch(`${API}/api/rt/${name}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`feed ${name}: HTTP ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    } catch (e) {
      if (!API) throw e;
      // Local fallback: server.py proxies the same paths on this origin.
      const res = await fetch(`/api/rt/${name}`, { cache: "no-store" });
      if (!res.ok) throw e;
      return new Uint8Array(await res.arrayBuffer());
    }
  }
  async function refreshRealtime() {
    const dot = $("#liveDot");
    try {
      const [posBuf, updBuf] = await Promise.all([
        fetchFeed("vehicle_position"), fetchFeed("trip_update"),
      ]);
      const positions = window.GtfsRt.decodeVehiclePositions(posBuf);
      const updates = window.GtfsRt.decodeTripUpdates(updBuf);
      const previous = state.gtfsVehicles;
      state.gtfsVehicles = new Map();
      for (const v of positions.vehicles) {
        const old = previous.get(v.label);
        if ((!v.bearing || v.bearing === 0) && old && (old.lat !== v.lat || old.lon !== v.lon)) {
          const dy = v.lat - old.lat, dx = (v.lon - old.lon) * Math.cos(v.lat * Math.PI / 180);
          v.bearing = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
        } else if (old && old.bearing) {
          v.bearing = v.bearing || old.bearing;
        }
        v.source = "GTT";
        state.gtfsVehicles.set(v.label, v);
      }
      mergeVehicles();
      state.updatesByTrip = new Map(updates.updates.filter((u) => u.tripId).map((u) => [u.tripId, u]));
      state.updatesByLabel = new Map(updates.updates.filter((u) => u.label).map((u) => [u.label, u]));
      state.feedTimestamp = positions.timestamp;
      dot.className = "live-dot";
      banner(state.dataStale ? t("bannerStaleData") : "");
    } catch (err) {
      if (state.matoStatus === "live") {
        dot.className = "live-dot is-waiting";
        banner(t("bannerMatoOnly"));
      } else {
        dot.className = "live-dot is-down";
        banner(t("bannerFeedDown"));
      }
      console.warn(err);
    }
    updateLiveBox();
    renderVehicleMarkers();
    renderLines();
    renderVehicles();
    if (state.followLabel && !(window.Map3D && Map3D.isActive())) {
      const v = state.vehicles.get(state.followLabel);
      if (v) map.panTo([v.lat, v.lon], { animate: true });
    }
    if (state.currentStopId) renderDepartures(state.currentStopId);
  }
  function updateLiveBox() {
    const now = Date.now() / 1000;
    const fresh = [...state.vehicles.values()]
      .filter((v) => !v.simulated && (!v.timestamp || now - v.timestamp <= (CFG.STALE_AFTER_S || 120))).length;
    $("#liveCount").textContent = state.vehicles.size ? String(fresh) : "—";
    $("#liveUpdated").textContent = state.feedTimestamp
      ? fmtClock(state.feedTimestamp)
      : state.matoStatus === "live" ? fmtClock(Date.now() / 1000)
      : t("waitingFeed");
  }
  async function refreshAlerts() {
    try {
      const buf = await fetchFeed("alerts");
      const { alerts } = window.GtfsRt.decodeAlerts(buf);
      const now = Date.now() / 1000;
      state.alerts = alerts.filter((a) =>
        !a.periods.length || a.periods.some((p) =>
          (!p.start || p.start <= now) && (!p.end || p.end >= now)));
    } catch (err) {
      console.warn("alerts", err);
    }
    renderAlerts();
  }

  function vehiclePhoto(v) {
    if (!window.VehiclePhotos || v.simulated) return null;
    const route = routeOf(v.routeId);
    const fleet = state.network && state.network.fleet[v.label];
    // Subcontractor fleets (Giachino, Bus Company, ...) and test rigs are
    // not in tplitalia's GTT galleries: no photo rather than a wrong one.
    if (fleet && (/^(benese|bus company|cavourese|giachino|miccolis)\b/i.test(fleet.name) ||
        /banco prova/i.test(fleet.name))) return null;
    const len = fleet ? parseFloat(fleet.length) : NaN;
    let kind = "bus";
    if (fleet && /tram|t\.p\./i.test(fleet.name)) kind = "tram";
    else if (len >= 17 && len <= 19) kind = "articulated";
    else if (!fleet && route && route.type === 0) kind = "tram";
    else if (route && route.agency === "E") kind = "interurban";
    // Small electrics are series ..E on tplitalia but plain numbers in the feed.
    let label = v.label;
    if (/^\d+$/.test(label) && fleet && /elettrico|bluebus|byd|indcar/i.test(fleet.name) &&
        parseInt(label, 10) <= 99) label += "E";
    return window.VehiclePhotos.photoFor(label, kind);
  }

  // ---------- vehicle markers ----------
  function vehicleIcon(v) {
    const route = routeOf(v.routeId);
    const stale = v.timestamp && Date.now() / 1000 - v.timestamp > (CFG.STALE_AFTER_S || 120);
    const color = route ? `#${route.color}` : "#0b1220";
    const text = route ? `#${route.text}` : "#fff";
    const bearing = Number.isFinite(v.bearing) ? Math.round(v.bearing) : null;
    // Circle bubble with an arrowhead on its rim pointing where the
    // vehicle is heading (bearing: 0 = north, clockwise).
    const arrow = (r) => bearing === null ? "" :
      `<g transform="rotate(${bearing} 20 20)"><path d="M20 ${20 - r - 8} L${20 + 6} ${20 - r + 3} L${20 - 6} ${20 - r + 3} Z" fill="${color}" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></g>`;
    if (map.getZoom() < 14 && !state.selectedRoutes.size) {
      return L.divIcon({
        className: "vehicle-marker",
        html: `<svg class="vehicle-bubble is-dot ${v.outOfService ? "is-oos" : stale ? "is-stale" : ""}" width="26" height="26" viewBox="0 0 40 40">${arrow(8)}<circle cx="20" cy="20" r="8" fill="${color}" stroke="#fff" stroke-width="3"/></svg>`,
        iconSize: [0, 0],
      });
    }
    const label = route ? route.short : "?";
    const fontSize = label.length <= 2 ? 13 : label.length === 3 ? 11 : 9;
    return L.divIcon({
      className: "vehicle-marker",
      html: `<svg class="vehicle-bubble ${v.outOfService ? "is-oos" : stale ? "is-stale" : ""}" width="42" height="42" viewBox="0 0 40 40">${arrow(13)}<circle cx="20" cy="20" r="13" fill="${color}" stroke="#fff" stroke-width="2.5"/><text x="20" y="20" text-anchor="middle" dominant-baseline="central" font-family="Inter, system-ui, sans-serif" font-weight="800" font-size="${fontSize}" fill="${text}">${esc(label)}</text></svg>`,
      iconSize: [0, 0],
    });
  }
  function visibleVehicles() {
    // All vehicles only when the toggle is ON; selected lines always show.
    return [...state.vehicles.values()].filter((v) =>
      state.showAllVehicles || state.selectedRoutes.has(v.routeId) ||
      v.label === state.followLabel);
  }
  function renderVehicleMarkers() {
    const visible = new Set();
    for (const v of visibleVehicles()) {
      visible.add(v.label);
      let marker = state.markers.get(v.label);
      if (!marker) {
        marker = L.marker([v.lat, v.lon], { icon: vehicleIcon(v) })
          .on("click", () => openVehiclePopup(v.label));
        marker.addTo(vehicleLayer);
        state.markers.set(v.label, marker);
      } else {
        marker.setLatLng([v.lat, v.lon]);
        const iconKey = `${v.routeId}|${Math.round((v.bearing || 0) / 15)}|${v.outOfService ? 1 : 0}|${map.getZoom() < 14 && !state.selectedRoutes.size ? 0 : 1}`;
        if (marker._iconKey !== iconKey) { marker._iconKey = iconKey; marker.setIcon(vehicleIcon(v)); }
      }
      marker._vehicle = v;
    }
    for (const [label, marker] of state.markers) {
      if (!visible.has(label)) {
        vehicleLayer.removeLayer(marker);
        state.markers.delete(label);
      }
    }
    if (window.Map3D) Map3D.syncVehicles();
  }
  map.on("zoomend", renderVehicleMarkers);

  async function vehicleDetails(v) {
    const update = state.updatesByLabel.get(v.label) ||
      (v.tripId ? state.updatesByTrip.get(v.tripId) : undefined);
    const tripId = (update && update.tripId) || v.tripId;
    let trip = null, nextStop = null, delayMin = null;
    if (tripId && v.routeId) {
      const data = await loadRouteData(v.routeId);
      trip = data.trips[tripId] ||
        data.trips[tripId.replace(/U$/, "E")] ||
        data.trips[tripId + "U"] || null;
      if (trip && update) {
        const now = Date.now() / 1000;
        const bySeq = new Map(trip.stops.map((s) => [s[0], s]));
        for (const stu of update.stops) {
          const sched = bySeq.get(stu.sequence);
          const serviceDate = update.startDate || (state.network.meta || {}).service_date;
          const schedEpoch = sched
            ? romeMidnightEpoch(serviceDate, trip.day || 0) + sched[2] : null;
          let t = (stu.arrival && stu.arrival.time) || (stu.departure && stu.departure.time);
          if (!t && schedEpoch) {
            const delay = (stu.arrival && stu.arrival.delay) ??
              (stu.departure && stu.departure.delay);
            if (delay !== undefined && delay !== null && Math.abs(delay) <= 3 * 3600) {
              t = schedEpoch + delay;
            }
          }
          if (t && t >= now - 30 && t <= now + 6 * 3600) {
            const stopId = stu.stopId || (sched && sched[1]);
            nextStop = { stop: state.stopsById.get(stopId), time: t };
            if (schedEpoch) delayMin = Math.round((t - schedEpoch) / 60);
            break;
          }
        }
      }
    }
    return { update, trip, nextStop, delayMin };
  }
  function showVehiclePopup(html, v, marker) {
    if (window.Map3D && Map3D.isActive()) Map3D.openPopup(html, [v.lon, v.lat]);
    else if (marker) marker.bindPopup(html, { autoPan: false }).openPopup();
  }
  async function openVehiclePopup(label) {
    const v = state.vehicles.get(label);
    if (!v) return;
    const route = routeOf(v.routeId);
    const fleet = state.network && state.network.fleet[label];
    const age = v.timestamp ? Math.max(0, Math.round(Date.now() / 1000 - v.timestamp)) : null;
    const marker = state.markers.get(label);
    const photo = vehiclePhoto(v);
    if (v.simulated) {
      const dest = (v.headsign || "").replace(/^Metro\s+/i, "");
      const base = `<div class="popup">
        <h3>${badge(route)} ${esc(t("metroTrain", { dest }))} <span class="oos-tag">${t("metroPill")}</span></h3>
        <p class="muted">${t("metroSimulatedNote")}</p>
        <p>${v.atStation ? t("metroAtStation") : t("metroNextStation")} <strong>${esc(v.nextStopName)}</strong>
        · ${esc(t("metroScheduledArrival", { time: fmtClock(v.nextArrival) }))}</p>
        <p class="muted">${t("metroSimulated")}</p>
        <div class="popup-actions">
          <button data-follow="${esc(label)}">${state.followLabel === label ? t("stopFollowing") : t("followVehicle")}</button>
          <button class="f3d-open" data-follow3d="${esc(label)}">${t("follow3d")}</button>
        </div>
      </div>`;
      showVehiclePopup(base, v, marker);
      return;
    }
    const base = `<div class="popup">
      ${photo ? `<figure class="vehicle-photo"><img src="${photo.exactLarge}" alt="${esc(t("photoAlt", { label }))}" loading="lazy" data-step="0" onerror="const s=+this.dataset.step;this.dataset.step=s+1;if(s===0){this.src='${photo.large}';this.closest('figure').querySelector('figcaption').innerHTML='${esc(t("photoSeries", { label }))} · <a href=&quot;${photo.page}&quot; target=&quot;_blank&quot; rel=&quot;noopener&quot;>tplitalia.it</a>'}else if(s===1)this.src='${photo.thumb}';else this.closest('figure').remove()"><figcaption>${esc(t("vehicle", { label }))} · ${t("photoCredit")} <a href="${photo.page}" target="_blank" rel="noopener">tplitalia.it</a></figcaption></figure>` : ""}
      <h3>${badge(route)} ${esc(t("vehicle", { label }))}${v.outOfService ? ` <span class="oos-tag">${t("outOfService")}</span>` : ""}</h3>
      <p>${esc(route ? route.long : t("lineNotInFeed"))}</p>
      ${v.outOfService ? `<p class="muted">${t("oosNote")}</p>` : ""}
      ${fleet ? `<p class="muted">${esc(fleet.name)}${fleet.length ? ` · ${esc(fleet.length)} m` : ""}${fleet.capacity ? ` · ${esc(t("capacity", { n: fleet.capacity }))}` : ""}${fleet.ac ? " · " + t("airConditioning") : ""}</p>` : ""}
      <p class="muted">${age !== null ? t("positionAge", { age }) : t("positionTimeUnknown")}${age !== null && age > (CFG.STALE_AFTER_S || 120) ? ` · <strong>${t("staleData")}</strong>` : ""} · ${esc(t("source", { source: v.source || "GTT" }))}</p>
      <div class="popup-extra"><p class="muted">${t("searchingDestination")}</p></div>
      <div class="popup-actions">
        <button data-follow="${esc(label)}">${state.followLabel === label ? t("stopFollowing") : t("followVehicle")}</button>
        <button class="f3d-open" data-follow3d="${esc(label)}">${t("follow3d")}</button>
      </div>
    </div>`;
    showVehiclePopup(base, v, marker); // free roam: no magnet
    const { trip, nextStop, delayMin } = await vehicleDetails(v);
    const extra = document.querySelector(".maplibregl-popup .popup-extra, .leaflet-popup .popup-extra");
    if (!extra) return;
    extra.innerHTML = `
      ${trip ? `<p>${t("destination")} <strong>${esc(trip.h)}</strong></p>` : ""}
      ${nextStop && nextStop.stop ? `<p>${t("nextStop")} <strong>${esc(nextStop.stop.code)} — ${esc(nextStop.stop.name)}</strong> ${t("atTime", { time: fmtClock(nextStop.time) })}</p>` : ""}
      ${delayMin !== null ? `<p class="${delayMin >= 3 ? "delay-late" : delayMin <= -2 ? "delay-early" : "delay-ok"}">${delayMin === 0 ? t("onTime") : delayMin > 0 ? t("delayMin", { n: delayMin }) : t("earlyMin", { n: -delayMin })} <span class="muted">${t("feedEstimate")}</span></p>` : ""}`;
  }
  document.addEventListener("click", (event) => {
    const follow3d = event.target.closest("[data-follow3d]");
    if (follow3d) {
      if (!window.Follow3D) {
        loadScriptOnce("js/follow3d.js?v=20261229-1745")
          .then(() => follow3d.click()).catch(() => {});
        return;
      }
      const label = follow3d.dataset.follow3d;
      const v = state.vehicles.get(label);
      if (!v) return;
      const route = routeOf(v.routeId);
      const fleet = state.network && state.network.fleet[label];
      const shapes = (state.network.shapes || {})[v.routeId] || {};
      const metroPath = v.simulated ? state.metroPaths[v.directionId] : null;
      const shape = metroPath ? metroPath.dense
        : shapes[String(v.directionId ?? 0)] || shapes["0"] || shapes["1"] || null;
      const stops = [];
      const seenStops = new Set();
      for (const [key, seq] of Object.entries(state.network.sequences || {})) {
        if (!key.startsWith(v.routeId + "|")) continue;
        for (const stopId of seq.stops) {
          if (seenStops.has(stopId)) continue;
          seenStops.add(stopId);
          const stop = state.stopsById.get(stopId);
          if (stop) stops.push({ id: stop.id, lat: stop.lat, lon: stop.lon });
        }
      }
      let info = { title: t("vehicle", { label }), sub: route ? route.long : "", stale: false };
      const refreshInfo = async () => {
        const cur = v.simulated
          ? metroTrainAt(v.tripId, state.metroTrips[v.tripId], Date.now() / 1000)
          : state.vehicles.get(label);
        if (v.simulated) {
          info = {
            title: `M1 · ${t("metroTrain", { dest: (v.headsign || "").replace(/^Metro\s+/i, "") })}`,
            sub: cur ? `${t("metroNextStation")} ${cur.nextStopName} · ${fmtClock(cur.nextArrival)} · ${t("metroSimulated")}` : "",
            stale: false,
          };
          return;
        }
        const { trip, nextStop } = cur ? await vehicleDetails(cur) : {};
        info = {
          title: `${route ? route.short + " · " : ""}${t("vehicle", { label })}${fleet ? " · " + fleet.name : ""}`,
          sub: [
            trip ? `→ ${trip.h}` : "",
            nextStop && nextStop.stop ? t("nextShort", { stop: nextStop.stop.name, time: fmtClock(nextStop.time) }) : "",
          ].filter(Boolean).join(" · "),
          stale: !!(cur && cur.timestamp && Date.now() / 1000 - cur.timestamp > (CFG.STALE_AFTER_S || 120)),
        };
      };
      refreshInfo();
      const infoTimer = setInterval(refreshInfo, 15000);
      const stopTimer = setInterval(() => {
        if (!document.querySelector(".follow3d")) { clearInterval(infoTimer); clearInterval(stopTimer); }
      }, 2000);
      window.Follow3D.open({
        label,
        vehicle: v,
        fleetName: v.simulated ? "Metro VAL 208" : fleet ? fleet.name : "",
        lengthM: v.simulated ? 52 : fleet ? parseFloat(fleet.length) : NaN,
        routeType: route ? route.type : null,
        color: route ? parseInt(route.color, 16) : 0xffd400,
        shape,
        stops: v.simulated && metroPath
          ? metroPath.pts.map((p) => ({ id: p.id, name: p.name, lat: p.lat, lon: p.lon }))
          : stops,
        metroTunnel: !!v.simulated,
        directionId: v.directionId,
        getVehicle: () => v.simulated
          ? metroTrainAt(v.tripId, state.metroTrips[v.tripId], Date.now() / 1000)
          : state.vehicles.get(label) || null,
        getOthers: () => [...state.vehicles.values()]
          .filter((o) => !v.simulated || o.simulated)
          .map((o) => {
          const r = routeOf(o.routeId);
          const f = state.network && state.network.fleet[o.label];
          return {
            label: o.label, lat: o.lat, lon: o.lon, bearing: o.bearing,
            color: r ? parseInt(r.color, 16) : 0x8899aa,
            fleetName: f ? f.name : "",
            lengthM: f ? parseFloat(f.length) : NaN,
            routeType: r ? r.type : null,
            directionId: o.directionId,
            simulated: !!o.simulated,
          };
          }),
        getStopHtml: async (stopId) => {
          const stop = state.stopsById.get(stopId);
          if (!stop) return `<p>${t("stopNotFound")}</p>`;
          const departures = await collectDepartures(stop, { limit: 12 });
          const now = Date.now() / 1000;
          const rows = departures.length ? departures.map((d) => {
            const mins = Math.max(0, Math.round((d.when - now) / 60));
            const delay = d.predicted ? Math.round((d.predicted - d.scheduled) / 60) : null;
            return `<div class="departure">${badge(routeOf(d.routeId))}
              <span><strong>${esc(d.headsign)}</strong>${d.vehicleLabel ? `<small>${esc(t("vehicleLower", { label: d.vehicleLabel }))}</small>` : ""}</span>
              <span class="when"><strong class="${d.predicted ? "rt-live" : ""}">${mins === 0 ? t("now") : mins + " min"}</strong>
              <small>${fmtClock(d.when)} · ${d.predicted ? liveLabel(delay) : t("scheduled")}</small></span></div>`;
          }).join("") : `<p>${t("noDepartures3h")}</p>`;
          return `<h3>${esc(stop.code)} — ${esc(stop.name)}</h3>
            <div class="sub">${esc(stop.desc || "")}${stop.wheelchair ? " · " + t("accessible") : ""}</div>
            <div class="stop-routes">${stop.routes.map((id) => badge(routeOf(id))).join("")}</div>
            ${rows}`;
        },
        getInfo: () => info,
      });
      return;
    }
    const follow = event.target.closest("[data-follow]");
    if (follow) {
      const label = follow.dataset.follow;
      state.followLabel = state.followLabel === label ? null : label;
      follow.textContent = state.followLabel ? t("stopFollowing") : t("followVehicle");
      const v = state.vehicles.get(label);
      if (window.Map3D && Map3D.isActive()) Map3D.setCamFollow(!!state.followLabel);
      else if (v && state.followLabel) map.panTo([v.lat, v.lon]);
    }
  });

  // ---------- vehicles tab ----------
  function parseVehicleQuery(q) {
    q = q.trim();
    const range = q.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) return (label) => +label >= +range[1] && +label <= +range[2];
    if (!q) return () => true;
    return (label) => label.startsWith(q);
  }
  function renderVehicles() {
    const match = parseVehicleQuery($("#vehicleSearch").value);
    const list = [...state.vehicles.values()]
      .filter((v) => match(String(v.label)) || (v.simulated && "m1".startsWith($("#vehicleSearch").value.trim().toLowerCase()) && $("#vehicleSearch").value.trim()))
      .sort((a, b) => String(a.label).localeCompare(String(b.label), undefined, { numeric: true }));
    $("#vehicleList").innerHTML = list.slice(0, 200).map((v) => {
      const route = routeOf(v.routeId);
      const age = v.timestamp ? Math.round(Date.now() / 1000 - v.timestamp) : null;
      const stale = age !== null && age > (CFG.STALE_AFTER_S || 120);
      const photo = vehiclePhoto(v);
      return `<li><button class="row" data-vehicle="${esc(v.label)}">
        ${photo ? `<img class="vehicle-thumb" src="${photo.exactThumb}" alt="" loading="lazy" onerror="if(this.src!=='${photo.thumb}')this.src='${photo.thumb}';else this.remove()">` : badge(route)}
        <span class="row-main"><strong>${v.simulated ? esc(t("metroTrain", { dest: (v.headsign || "").replace(/^Metro\s+/i, "") })) : esc(t("vehicle", { label: v.label }))}</strong>
        <small>${esc(route ? route.long : t("lineNotIndicated"))}</small></span>
        <span class="row-side"><strong class="${v.outOfService ? "oos-pill" : stale ? "stale-pill" : "live-pill"}">${v.simulated ? t("metroPill") : v.outOfService ? t("outOfService") : stale ? t("stale") : "live"}</strong>
        <small>${v.simulated ? esc(v.nextStopName || "") : age !== null ? t("secondsAgo", { age }) : ""}</small></span>
      </button></li>`;
    }).join("") || `<li><p class="hint">${t("noVehicleSearch")}</p></li>`;
  }
  function focusVehicle(label) {
    const v = state.vehicles.get(label);
    if (!v) return;
    if (state.selectedRoutes.size && !state.selectedRoutes.has(v.routeId)) {
      state.selectedRoutes.clear();
      drawSelectedRoutes(false);
      renderLines();
      renderVehicleMarkers();
    }
    if (window.Map3D && Map3D.isActive()) Map3D.flyToVehicle(v);
    else map.setView([v.lat, v.lon], Math.max(map.getZoom(), 15));
    openVehiclePopup(label);
  }

  // ---------- stops ----------
  function renderStopResults(stops) {
    $("#stopList").innerHTML = stops.slice(0, 60).map((stop) => `<li>
      <button class="row" data-stop="${esc(stop.id)}">
        <span class="route-badge" style="background:#0b1220">${esc(stop.code)}</span>
        <span class="row-main"><strong>${esc(stop.name)}</strong>
        <small>${esc(stop.desc || "")}</small></span>
        <span class="row-side"><small>${stop.routes.map((id) => esc((routeOf(id) || {}).short || id)).join(" · ")}</small></span>
      </button></li>`).join("") ||
      `<li><p class="hint">${t("noStopFound")}</p></li>`;
  }
  function searchStops() {
    if (!state.network) return;
    const q = norm($("#stopSearch").value.trim());
    if (!q) { $("#stopList").innerHTML = ""; return; }
    const results = state.network.stops.filter((s) =>
      s.code === q || s.code.startsWith(q) || norm(s.name).includes(q) || norm(s.desc).includes(q));
    results.sort((a, b) => (b.code === q) - (a.code === q) || a.code.length - b.code.length);
    renderStopResults(results);
  }
  async function showStop(stopId, { pan = true } = {}) {
    const stop = state.stopsById.get(stopId);
    if (!stop) return;
    state.currentStopId = stopId;
    switchTab("stops");
    if (pan && window.Map3D && Map3D.isActive()) Map3D.flyToStop(stop);
    else if (pan) map.setView([stop.lat, stop.lon], Math.max(map.getZoom(), 16));
    L.circleMarker([stop.lat, stop.lon], { radius: 14, color: "#0891b2", weight: 3, fillOpacity: 0.15 })
      .addTo(map).bringToFront();
    $("#stopDetail").innerHTML = `<div class="stop-detail">
      <h3>${esc(stop.code)} — ${esc(stop.name)}</h3>
      <div class="sub">${esc(stop.desc || "")}${stop.wheelchair ? " · " + t("accessible") : ""}</div>
      <div class="stop-routes">${stop.routes.map((id) =>
        `<button data-route-chip="${esc(id)}" title="${esc(t("followLineTitle"))}">${badge(routeOf(id))}</button>`).join("")}</div>
      <div id="departures"><p class="hint">${t("loadingDepartures")}</p></div>
    </div>`;
    syncUrl();
    if (window.Map3D) Map3D.syncStops();
    await renderDepartures(stopId);
  }
  async function collectDepartures(stop, { routeId = null, direction = null, limit = 14 } = {}) {
    const serviceDate = (state.network.meta || {}).service_date;
    const now = Date.now() / 1000;
    // Surface stop next to an M1 station (e.g. 27 XVIII Dicembre) also
    // shows simulated M1 departures from the metro station stop nearby.
    const targets = [{ stop, routeIds: routeId ? [routeId] : stop.routes }];
    if (!routeId && state.network && !stop.routes.includes(METRO_ROUTE)) {
      const metroStop = state.network.stops.find((s) =>
        s.routes.includes(METRO_ROUTE) &&
        Math.abs(s.lat - stop.lat) < 0.0025 && Math.abs(s.lon - stop.lon) < 0.0035);
      if (metroStop) targets.push({ stop: metroStop, routeIds: [METRO_ROUTE] });
    }
    const jobs = [];
    for (const target of targets)
      for (const rid of target.routeIds)
        jobs.push(loadRouteData(rid).then((data) => ({ rid, data, stopId: target.stop.id })));
    const loaded = await Promise.all(jobs);
    const collect = (windowS) => {
      const departures = [];
      for (const { rid, data, stopId } of loaded) {
        for (const [tripId, trip] of Object.entries(data.trips || {})) {
          if (direction !== null && trip.d !== direction) continue;
          const entry = trip.stops.find((x) => x[1] === stopId);
          if (!entry) continue;
          const scheduled = romeMidnightEpoch(serviceDate, trip.day || 0) + entry[3];
          if (scheduled < now - 3600 || scheduled > now + windowS) continue;
          let predicted = null;
          const update = state.updatesByTrip.get(tripId);
          if (update) {
            const stu = update.stops.find((x) => x.sequence === entry[0] || x.stopId === stopId);
            if (stu) {
              predicted = (stu.departure && stu.departure.time) ||
                (stu.arrival && stu.arrival.time) || null;
              if (!predicted) {
                const delay = (stu.departure && stu.departure.delay) ??
                  (stu.arrival && stu.arrival.delay);
                if (delay !== undefined && delay !== null && Math.abs(delay) <= 3 * 3600)
                  predicted = scheduled + delay;
              }
              if (predicted && Math.abs(predicted - scheduled) > 3 * 3600) predicted = null;
            }
          }
          const when = predicted || scheduled;
          if (when < now - 60) continue;
          departures.push({
            routeId: rid, tripId, headsign: trip.h, direction: trip.d,
            scheduled, predicted, when,
            vehicleLabel: update ? update.label : null,
            simulated: rid === METRO_ROUTE,
          });
        }
      }
      departures.sort((a, b) => a.when - b.when);
      return departures.slice(0, limit);
    };
    const soon = collect(3 * 3600);
    // Service gap / late evening: show the next departures anyway instead
    // of a dead-end "none in 3 hours" when the timetable has more today.
    return soon.length ? soon : collect(18 * 3600);
  }
  function liveLabel(delay) {
    const what = delay === null || delay === 0 ? t("rtOnTime")
      : delay > 0 ? t("rtDelay", { n: delay })
      : t("rtEarly", { n: -delay });
    return `<span class="rt-live">● ${t("realtime")} · ${what}</span>`;
  }
  async function renderDepartures(stopId) {
    const stop = state.stopsById.get(stopId);
    const box = $("#departures");
    if (!stop || !box) return;
    const departures = await collectDepartures(stop);
    if (state.currentStopId !== stopId || !document.body.contains(box)) return;
    const now = Date.now() / 1000;
    box.innerHTML = departures.length ? departures.map((d) => {
      const mins = Math.max(0, Math.round((d.when - now) / 60));
      const delay = d.predicted ? Math.round((d.predicted - d.scheduled) / 60) : null;
      return `<div class="departure">
        ${badge(routeOf(d.routeId))}
        <span><strong>${esc(d.headsign)}</strong>
        ${d.vehicleLabel ? `<small class="muted"> · ${esc(t("vehicleLower", { label: d.vehicleLabel }))}</small>` : ""}</span>
        <span class="when"><strong class="${d.predicted ? "rt-live" : ""}">${mins === 0 ? t("now") : `${mins} min`}</strong>
        <small>${fmtClock(d.when)} · ${d.predicted ? liveLabel(delay) : t("scheduled")}</small></span>
      </div>`;
    }).join("") : `<p class="hint">${t("noDeparturesToday")}</p>`;
  }

  // ---------- direct trip finder ----------
  let stopOptionsBuilt = false;
  function buildStopOptions() {
    if (stopOptionsBuilt || !state.network) return;
    stopOptionsBuilt = true;
    $("#stopOptions").innerHTML = state.network.stops
      .map((s) => `<option value="${esc(s.code)} — ${esc(s.name)}"></option>`).join("");
  }
  ["#tripFrom", "#tripTo"].forEach((sel) =>
    $(sel).addEventListener("focus", buildStopOptions, { once: true }));
  function parseStopInput(value) {
    const code = String(value || "").split("—")[0].trim();
    return state.stopsByCode.get(code) ||
      state.network.stops.find((s) => norm(s.name) === norm(value.trim())) || null;
  }
  async function findDirectTrips() {
    const from = parseStopInput($("#tripFrom").value);
    const to = parseStopInput($("#tripTo").value);
    const box = $("#tripResults");
    if (!from || !to) {
      box.innerHTML = `<p class="hint">${t("tripChooseStops")}</p>`;
      return;
    }
    if (from.id === to.id) {
      box.innerHTML = `<p class="hint">${t("tripSameStop")}</p>`;
      return;
    }
    box.innerHTML = `<p class="hint">${t("tripSearching")}</p>`;
    const options = [];
    for (const [key, seq] of Object.entries(state.network.sequences)) {
      const [routeId, direction] = key.split("|");
      const i = seq.stops.indexOf(from.id), j = seq.stops.indexOf(to.id);
      if (i === -1 || j === -1 || j <= i) continue;
      const departures = await collectDepartures(from, { routeId, direction: +direction, limit: 3 });
      // Typical scheduled ride time from today's trips on this route/direction.
      const data = await loadRouteData(routeId);
      const durations = [];
      for (const trip of Object.values(data.trips)) {
        if (trip.d !== +direction || trip.day !== 0) continue;
        const a = trip.stops.find((s) => s[1] === from.id);
        const b = trip.stops.find((s) => s[1] === to.id);
        if (a && b && b[0] > a[0]) durations.push(b[2] - a[3]);
      }
      durations.sort((x, y) => x - y);
      options.push({
        routeId, direction: +direction, headsign: seq.headsign,
        stopsCount: j - i, departures,
        minutes: durations.length ? Math.round(durations[Math.floor(durations.length / 2)] / 60) : null,
      });
    }
    options.sort((a, b) =>
      ((a.departures[0] || {}).when || Infinity) - ((b.departures[0] || {}).when || Infinity));
    box.innerHTML = options.length ? options.map((o) => {
      const route = routeOf(o.routeId);
      const next = o.departures.map((d) => fmtClock(d.when) + (d.predicted ? " ●" : "")).join(" · ");
      return `<button class="trip-result" data-trip-route="${esc(o.routeId)}">
        <span style="display:flex;gap:10px;align-items:center">${badge(route)}
        <strong>${esc(o.headsign)}</strong></span>
        <span class="hint" style="display:block;margin:7px 0 0">
          ${t("stopsCount", { n: o.stopsCount })}${o.minutes ? ` · ${t("aboutMinutes", { n: o.minutes })}` : ""}
          ${next ? `<br>${t("nextDepartures")} ${esc(next)} <span class="rt-live">● ${t("realtime")}</span>` : `<br>${t("noDepartures3h")}`}
        </span></button>`;
    }).join("") : `<p class="hint">${t("noDirectLine")}</p>`;
  }

  // ---------- alerts ----------
  function renderAlerts() {
    const q = norm($("#alertSearch").value.trim());
    const now = Date.now() / 1000;
    let alerts = state.alerts.filter((a) =>
      !q || norm(a.header).includes(q) || norm(a.description).includes(q) ||
      a.routeIds.some((id) => norm((routeOf(id) || {}).short || id).includes(q)));
    if (state.selectedRoutes.size) {
      alerts = [...alerts].sort((a, b) =>
        b.routeIds.some((id) => state.selectedRoutes.has(id)) -
        a.routeIds.some((id) => state.selectedRoutes.has(id)));
    }
    const badgeEl = $("#alertsBadge");
    badgeEl.hidden = !state.alerts.length;
    badgeEl.textContent = state.alerts.length;
    $("#alertsHint").textContent = state.alerts.length
      ? t("alertsActive", { n: state.alerts.length }) +
        (state.selectedRoutes.size ? " · " + t("alertsYoursFirst") : "") + "."
      : t("alertsNone");
    $("#alertList").innerHTML = alerts.slice(0, 80).map((a) => `<li>
      <h4>${esc(a.header || t("alertFallback"))}</h4>
      <p>${esc(a.description || "")}</p>
      ${a.routeIds.length ? `<div class="alert-routes">${a.routeIds.slice(0, 14).map((id) => badge(routeOf(id))).join("")}</div>` : ""}
    </li>`).join("") || `<li><p class="hint">${t("noAlertFound")}</p></li>`;
    void now;
  }

  // ---------- UI wiring ----------
  function switchTab(name) {
    document.querySelectorAll(".tabs button").forEach((b) =>
      b.classList.toggle("is-active", b.dataset.tab === name));
    document.querySelectorAll(".tab-page").forEach((p) =>
      p.classList.toggle("is-active", p.dataset.page === name));
  }
  function syncUrl() {
    const params = new URLSearchParams();
    if (state.selectedRoutes.size) {
      params.set("line", [...state.selectedRoutes].map((id) => (routeOf(id) || {}).short || id).join(","));
    }
    if (window.Map3D && Map3D.isActive()) params.set("view", "3d");
    // The selected stop is deliberately not kept in the URL: a refresh
    // starts clean instead of reopening the previous stop.
    history.replaceState(null, "", params.toString() ? `?${params}` : location.pathname);
  }
  document.querySelector(".tabs").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-tab]");
    if (btn) switchTab(btn.dataset.tab);
  });
  $("#lineSearch").addEventListener("input", renderLines);
  $("#lineFilters").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-filter]");
    if (!btn) return;
    state.lineFilter = btn.dataset.filter;
    document.querySelectorAll("#lineFilters button").forEach((b) =>
      b.classList.toggle("is-active", b === btn));
    renderLines();
  });
  $("#clearLines").addEventListener("click", async () => {
    state.selectedRoutes.clear();
    await drawSelectedRoutes(false);
    renderLines();
    renderVehicleMarkers();
    syncUrl();
  });
  $("#stopSearch").addEventListener("input", searchStops);
  $("#vehicleSearch").addEventListener("input", renderVehicles);
  $("#alertSearch").addEventListener("input", renderAlerts);
  $("#nearbyStops").addEventListener("click", () => {
    if (!state.network) return;
    const center = (window.Map3D && Map3D.isActive() && Map3D.center()) ||
      (() => { const c = map.getCenter(); return { lat: c.lat, lon: c.lng }; })();
    const near = [...state.network.stops]
      .map((s) => ({ s, d: Math.hypot((s.lat - center.lat) * 111320,
        (s.lon - center.lon) * 111320 * Math.cos(center.lat * Math.PI / 180)) }))
      .sort((a, b) => a.d - b.d).slice(0, 25).map((x) => x.s);
    renderStopResults(near);
  });
  $("#swapTrip").addEventListener("click", () => {
    const a = $("#tripFrom").value;
    $("#tripFrom").value = $("#tripTo").value;
    $("#tripTo").value = a;
  });
  $("#findTrip").addEventListener("click", findDirectTrips);
  document.addEventListener("click", async (event) => {
    const routeBtn = event.target.closest("[data-route]");
    if (routeBtn) return toggleRoute(routeBtn.dataset.route);
    const unselect = event.target.closest("[data-unselect]");
    if (unselect) return toggleRoute(unselect.dataset.unselect, { fit: false });
    const chip = event.target.closest("[data-route-chip]");
    if (chip) {
      if (!state.selectedRoutes.has(chip.dataset.routeChip)) await toggleRoute(chip.dataset.routeChip);
      switchTab("lines");
      return;
    }
    const stopBtn = event.target.closest("[data-stop]");
    if (stopBtn) return showStop(stopBtn.dataset.stop);
    const vehicleBtn = event.target.closest("[data-vehicle]");
    if (vehicleBtn) return focusVehicle(vehicleBtn.dataset.vehicle);
    const tripBtn = event.target.closest("[data-trip-route]");
    if (tripBtn) {
      state.selectedRoutes = new Set([tripBtn.dataset.tripRoute]);
      await drawSelectedRoutes(true);
      renderLines();
      renderVehicleMarkers();
      syncUrl();
    }
  });
  $("#basemap").addEventListener("change", (e) => {
    map.removeLayer(currentBasemap);
    currentBasemap = basemaps[e.target.value] || basemaps.osm;
    currentBasemap.addTo(map);
    railLayer.bringToFront();
    localStorage.setItem("btpl-basemap", e.target.value);
  });
  $("#railToggle").addEventListener("click", (e) => {
    const on = e.currentTarget.getAttribute("aria-pressed") !== "true";
    e.currentTarget.setAttribute("aria-pressed", String(on));
    if (on) railLayer.addTo(map); else map.removeLayer(railLayer);
  });
  $("#vehiclesToggle").addEventListener("click", (e) => {
    state.showAllVehicles = !state.showAllVehicles;
    e.currentTarget.setAttribute("aria-pressed", String(state.showAllVehicles));
    $("#vehiclesToggleState").textContent = state.showAllVehicles ? "On" : "Off";
    renderVehicleMarkers();
  });
  $("#stopsToggle").addEventListener("click", (e) => {
    const on = e.currentTarget.getAttribute("aria-pressed") !== "true";
    e.currentTarget.setAttribute("aria-pressed", String(on));
    state.showAllStops = on;
    if (window.Map3D) Map3D.syncStops();
    if (on) {
      if (!allStopsLayer.getLayers().length && state.network) {
        for (const stop of state.network.stops) {
          L.circleMarker([stop.lat, stop.lon], {
            radius: 3.5, color: "#0b1220", weight: 1, fillColor: "#fff", fillOpacity: 0.9,
          }).on("click", () => showStop(stop.id, { pan: false })).addTo(allStopsLayer);
        }
      }
      allStopsLayer.addTo(map);
    } else {
      map.removeLayer(allStopsLayer);
    }
  });
  // "Sono alla fermata": GPS watch, nearest stop within 80 m opens its
  // timetable automatically; keeps following if you walk to another stop.
  let atStopWatch = null, atStopId = null;
  $("#atStopBtn").addEventListener("click", (e) => {
    const btn = e.currentTarget;
    if (atStopWatch !== null) {
      navigator.geolocation.clearWatch(atStopWatch);
      atStopWatch = null; atStopId = null;
      btn.setAttribute("aria-pressed", "false");
      btn.textContent = t("atStopBtn");
      banner("");
      return;
    }
    if (!navigator.geolocation) { banner(t("atStopDenied")); return; }
    btn.setAttribute("aria-pressed", "true");
    btn.textContent = t("atStopOn");
    banner(t("atStopSearching"));
    const onPos = (pos) => {
      const { latitude: lat, longitude: lon } = pos.coords;
      let best = null;
      for (const stop of state.network.stops) {
        const d = Math.hypot((stop.lat - lat) * 111320,
          (stop.lon - lon) * 111320 * Math.cos(lat * Math.PI / 180));
        if (!best || d < best.d) best = { stop, d };
      }
      if (best && best.d <= 80) {
        if (best.stop.id !== atStopId) {
          atStopId = best.stop.id;
          showStop(best.stop.id, { pan: true });
          banner(t("atStopFound", { name: `${best.stop.code} ${best.stop.name}`, dist: Math.round(best.d) }));
        }
      } else {
        atStopId = null;
        banner(t("atStopNone"));
      }
    };
    const onErr = () => {
      banner(t("atStopDenied"));
      if (atStopWatch !== null) navigator.geolocation.clearWatch(atStopWatch);
      atStopWatch = null;
      btn.setAttribute("aria-pressed", "false");
      btn.textContent = t("atStopBtn");
    };
    const opts = { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 };
    // Ask for location permission right away, then keep watching.
    navigator.geolocation.getCurrentPosition((pos) => {
      onPos(pos);
      atStopWatch = navigator.geolocation.watchPosition(onPos, onErr, opts);
    }, onErr, opts);
  });
  $("#locateBtn").addEventListener("click", () => {
    if (window.Map3D && Map3D.isActive() && navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => Map3D.flyToVehicle({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
        () => banner(t("locationUnavailable")));
      return;
    }
    map.locate({ setView: true, maxZoom: 16 });
  });
  map.on("locationerror", () => banner(t("locationUnavailable")));
  const about = $("#aboutDialog");
  $("#aboutBtn").addEventListener("click", () => about.showModal());
  // Mobile side dropdown for the map tools.
  const toolsToggle = $("#toolsToggle");
  const mapTools = $("#mapTools");
  if (toolsToggle && mapTools) {
    toolsToggle.addEventListener("click", () => {
      const open = mapTools.classList.toggle("is-open");
      toolsToggle.setAttribute("aria-expanded", String(open));
      toolsToggle.textContent = open ? "✕" : "☰";
    });
    mapTools.addEventListener("click", (e) => {
      if (e.target.closest("button")) {
        mapTools.classList.remove("is-open");
        toolsToggle.textContent = "☰";
        toolsToggle.setAttribute("aria-expanded", "false");
      }
    });
  }
  about.addEventListener("click", (e) => {
    if (e.target.closest("[data-close]") || e.target === about) about.close();
  });
  // Bottom sheet: drag the handle to resize, tap to cycle sizes.
  (() => {
    const panel = $("#panel");
    const handle = $("#panelHandle");
    let drag = null;
    handle.addEventListener("pointerdown", (e) => {
      drag = { y: e.clientY, h: panel.getBoundingClientRect().height, moved: false };
      handle.setPointerCapture(e.pointerId);
      panel.style.transition = "none";
    });
    handle.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const dy = drag.y - e.clientY;
      if (Math.abs(dy) > 4) drag.moved = true;
      const h = Math.min(innerHeight * 0.85, Math.max(46, drag.h + dy));
      panel.style.height = h + "px";
    });
    const endDrag = () => {
      if (!drag) return;
      const wasDrag = drag.moved;
      const h = panel.getBoundingClientRect().height;
      drag = null;
      panel.style.transition = "";
      panel.style.height = "";
      panel.classList.remove("is-collapsed", "is-expanded");
      if (!wasDrag) {
        // tap: cycle collapsed -> normal -> expanded -> collapsed
        if (h < innerHeight * 0.25) { /* to normal */ }
        else if (h < innerHeight * 0.6) panel.classList.add("is-expanded");
        else panel.classList.add("is-collapsed");
      } else if (h < innerHeight * 0.26) {
        panel.classList.add("is-collapsed");
      } else if (h > innerHeight * 0.58) {
        panel.classList.add("is-expanded");
      }
      setTimeout(() => map.invalidateSize(), 280);
    };
    handle.addEventListener("pointerup", endDrag);
    handle.addEventListener("pointercancel", endDrag);
  })();

  document.addEventListener("btpl-lang", () => {
    if (window.Map3D) Map3D.refreshLabels();
    if (!state.network) return;
    renderLines();
    renderVehicles();
    renderAlerts();
    updateLiveBox();
    if (state.currentStopId) showStop(state.currentStopId, { pan: false });
    const meta = state.network.meta || {};
    $("#dataMeta").textContent = t("dataMeta", {
      version: meta.feed_version || "?", date: meta.service_date || "?", built: meta.built || "?",
    });
  });


  // ---------- 3D map mode (MapLibre, lazy-loaded) ----------
  // Same data and selection as the 2D Leaflet map; app.js feeds map3d.js
  // through these callbacks and both views keep centre/zoom/selection.
  let map3dInited = false;
  function initMap3D() {
    if (map3dInited || !window.Map3D) return;
    map3dInited = true;
    Map3D.init({
      t,
      getVehicles: () => visibleVehicles().map((v) => {
        const route = routeOf(v.routeId);
        const fleet = state.network && state.network.fleet[v.label];
        return {
          label: v.label, lat: v.lat, lon: v.lon, bearing: v.bearing,
          short: route ? route.short : "?",
          color: route ? `#${route.color}` : "#0b1220",
          text: route ? `#${route.text}` : "#ffffff",
          stale: !!(v.timestamp && Date.now() / 1000 - v.timestamp > (CFG.STALE_AFTER_S || 120)),
          oos: !!v.outOfService,
        };
      }),
      getRoutes: () => {
        const out = [];
        if (!state.network) return out;
        for (const routeId of state.selectedRoutes) {
          const route = routeOf(routeId);
          const shapes = state.network.shapes[routeId] || {};
          for (const [direction, points] of Object.entries(shapes)) {
            out.push({
              coords: points,
              color: dirColor(route, direction),
              metro: !!(route && route.type === 1),
            });
          }
        }
        return out;
      },
      getStops: () => {
        const selected = [];
        if (state.network) {
          const seen = new Set();
          const termini = new Set();
          for (const [key, seq] of Object.entries(state.network.sequences)) {
            if (!state.selectedRoutes.has(key.split("|")[0])) continue;
            if (seq.stops.length) termini.add(seq.stops[seq.stops.length - 1]);
          }
          for (const [key, seq] of Object.entries(state.network.sequences)) {
            if (!state.selectedRoutes.has(key.split("|")[0])) continue;
            for (const stopId of seq.stops) {
              if (seen.has(stopId)) continue;
              seen.add(stopId);
              const stop = state.stopsById.get(stopId);
              if (stop) selected.push({ id: stop.id, lat: stop.lat, lon: stop.lon, terminus: termini.has(stopId) });
            }
          }
        }
        const current = state.currentStopId ? state.stopsById.get(state.currentStopId) : null;
        return {
          selected,
          all: state.showAllStops && state.network
            ? state.network.stops.map((st) => ({ id: st.id, lat: st.lat, lon: st.lon }))
            : null,
          current: current ? { id: current.id, lat: current.lat, lon: current.lon } : null,
        };
      },
      hasSelectedRoutes: () => state.selectedRoutes.size > 0,
      getFollowLabel: () => state.followLabel,
      onVehicle: (label) => openVehiclePopup(label),
      onStop: (stopId) => showStop(stopId, { pan: false }),
      onFollowCamNeedsVehicle: () => {
        banner(t("map3dPickVehicle"));
        setTimeout(() => banner(""), 3500);
      },
    });
  }
  async function setViewMode(mode) {
    const buttons = document.querySelectorAll("#viewToggle button");
    const paint = (activeMode) => buttons.forEach((b) => {
      b.classList.toggle("is-active", b.dataset.view === activeMode);
      b.setAttribute("aria-pressed", String(b.dataset.view === activeMode));
    });
    if (mode === "3d" && !window.Map3D) {
      const btn0 = document.querySelector('#viewToggle [data-view="3d"]');
      btn0.classList.add("is-loading"); btn0.textContent = "3D…";
      try { await loadScriptOnce("js/map3d.js?v=20261229-1745"); }
      catch (e) { btn0.classList.remove("is-loading"); btn0.textContent = "3D"; return; }
      btn0.classList.remove("is-loading"); btn0.textContent = "3D";
    }
    if (!window.Map3D) return;
    initMap3D();
    if (mode === "3d" && !Map3D.isActive()) {
      const btn = document.querySelector('#viewToggle [data-view="3d"]');
      btn.classList.add("is-loading");
      btn.textContent = "3D…";
      try {
        const c = map.getCenter();
        const followV = state.followLabel ? state.vehicles.get(state.followLabel) : null;
        // MapLibre zoom = Leaflet zoom - 1 at the same scale (512px tiles);
        // from a wide 2D view, dive to street level so buildings show.
        const zoom = followV ? 16.1 : map.getZoom() >= 15 ? map.getZoom() - 1.6 : 15.5;
        await Map3D.setActive(true, {
          lat: followV ? followV.lat : c.lat,
          lon: followV ? followV.lon : c.lng,
          zoom,
        });
        paint("3d");
        if (followV) Map3D.setCamFollow(true);
      } catch (err) {
        console.warn(err);
        await Map3D.setActive(false);
        banner(t("map3dLoading"));
        setTimeout(() => banner(""), 3500);
        paint("2d");
      } finally {
        btn.classList.remove("is-loading");
        btn.textContent = "3D";
      }
    } else if (mode === "2d" && Map3D.isActive()) {
      const view = await Map3D.setActive(false);
      paint("2d");
      if (view) {
        map.setView([view.lat, view.lon],
          Math.max(3, Math.min(19, Math.round(view.zoom + 1))), { animate: false });
      }
      map.invalidateSize();
      renderVehicleMarkers();
    }
    syncUrl();
  }
  document.querySelectorAll("#viewToggle button").forEach((b) =>
    b.addEventListener("click", () => setViewMode(b.dataset.view)));

  // ---------- boot ----------
  (async function boot() {
    // Everything in parallel: map/UI paint first, network + live feeds +
    // MaTO stream in together instead of queueing behind the timetable.
    const networkReady = loadNetwork().catch((err) => {
      banner(String(err.message || err));
      console.error(err);
    });
    startMaTO();
    const realtimeReady = refreshRealtime();
    setInterval(refreshRealtime, CFG.REFRESH_MS || 15000);
    setInterval(updateLiveBox, 1000);
    setInterval(renderLines, 30000);
    setInterval(() => {
      if (!state.metroTrips) return;
      mergeVehicles();
      renderVehicleMarkers();
      if (state.followLabel && state.followLabel.startsWith("M1-") &&
          !(window.Map3D && Map3D.isActive())) {
        const mv = state.vehicles.get(state.followLabel);
        if (mv) map.panTo([mv.lat, mv.lon], { animate: true });
      }
    }, 2000);
    await networkReady;
    const params = new URLSearchParams(location.search);
    const lineParam = params.get("line");
    if (lineParam && state.network) {
      for (const name of lineParam.split(",")) {
        const route = state.network.routes.find((r) => norm(r.short) === norm(name.trim()));
        if (route) state.selectedRoutes.add(route.id);
      }
      await drawSelectedRoutes(true);
      renderLines();
    }
    // M1 simulation + alerts + photos after first paint, still automatic.
    idle(() => { initMetro(); refreshAlerts(); });
    setInterval(refreshAlerts, CFG.ALERTS_REFRESH_MS || 300000);
    idle(() => loadScriptOnce("js/photos.js?v=20261229-1745")
      .then(() => { renderVehicles(); }).catch(() => {}));
    await realtimeReady;
    syncUrl(); // drop any stale ?stop= from older links
    const vehicleParam = params.get("vehicle");
    if (vehicleParam) focusVehicle(vehicleParam);
    if (params.get("view") === "3d") await setViewMode("3d");
    if ("serviceWorker" in navigator)
      idle(() => navigator.serviceWorker.register("sw.js").catch(() => {}));
  })();
})();
