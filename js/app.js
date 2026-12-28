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
    routeData: new Map(),         // routeId -> Promise<route file>
    markers: new Map(),           // label -> Leaflet marker
    followLabel: null,
    feedTimestamp: null,
    lineFilter: "all",
    currentStopId: null,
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
      state.routeData.set(routeId,
        fetch(`data/routes/${encodeURIComponent(routeId)}.json`)
          .then((r) => (r.ok ? r.json() : { trips: {} }))
          .catch(() => ({ trips: {} })));
    }
    return state.routeData.get(routeId);
  }

  // ---------- network ----------
  async function loadNetwork() {
    const res = await fetch("data/network.json");
    if (!res.ok) throw new Error(t("networkNotFound"));
    state.network = await res.json();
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
    $("#stopOptions").innerHTML = state.network.stops
      .map((s) => `<option value="${esc(s.code)} — ${esc(s.name)}"></option>`).join("");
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
            ? `<strong class="live-pill">${live} live</strong><small>${t("vehiclesNow")}</small>`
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
  }

  async function toggleRoute(routeId, { fit = true } = {}) {
    if (state.selectedRoutes.has(routeId)) state.selectedRoutes.delete(routeId);
    else state.selectedRoutes.add(routeId);
    await drawSelectedRoutes(fit);
    renderLines();
    renderVehicleMarkers();
    syncUrl();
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
          color: `#${route ? route.color : "2563eb"}`,
          weight: direction === "0" ? 5 : 4,
          opacity: direction === "0" ? 0.95 : 0.65,
          dashArray: direction === "0" ? null : "7 7",
        }).addTo(routeLayer);
        bounds.push(...points);
      }
      const seen = new Set();
      for (const seq of Object.values(state.network.sequences)
        .filter((_, i) => Object.keys(state.network.sequences)[i].startsWith(routeId + "|"))) {
        for (const stopId of seq.stops) {
          if (seen.has(stopId)) continue;
          seen.add(stopId);
          const stop = state.stopsById.get(stopId);
          if (!stop) continue;
          L.marker([stop.lat, stop.lon], {
            icon: L.divIcon({ className: "", html: '<div class="stop-marker"></div>', iconSize: [0, 0] }),
            keyboard: false,
          }).on("click", () => showStop(stop.id, { pan: false })).addTo(routeStopLayer);
        }
      }
    }
    if (fit && bounds.length) map.fitBounds(bounds, { padding: [40, 40] });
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
        if (state.followLabel) {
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
      banner("");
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
    if (state.followLabel) {
      const v = state.vehicles.get(state.followLabel);
      if (v) map.panTo([v.lat, v.lon], { animate: true });
    }
    if (state.currentStopId) renderDepartures(state.currentStopId);
  }
  function updateLiveBox() {
    const now = Date.now() / 1000;
    const fresh = [...state.vehicles.values()]
      .filter((v) => !v.timestamp || now - v.timestamp <= (CFG.STALE_AFTER_S || 120)).length;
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
    if (!window.VehiclePhotos) return null;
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
    return [...state.vehicles.values()].filter((v) =>
      !state.selectedRoutes.size || state.selectedRoutes.has(v.routeId));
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
  async function openVehiclePopup(label) {
    const v = state.vehicles.get(label);
    if (!v) return;
    const route = routeOf(v.routeId);
    const fleet = state.network && state.network.fleet[label];
    const age = v.timestamp ? Math.max(0, Math.round(Date.now() / 1000 - v.timestamp)) : null;
    const marker = state.markers.get(label);
    const photo = vehiclePhoto(v);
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
    if (marker) marker.bindPopup(base, { autoPan: false }).openPopup(); // free roam: no magnet
    const { trip, nextStop, delayMin } = await vehicleDetails(v);
    const extra = document.querySelector(".leaflet-popup .popup-extra");
    if (!extra) return;
    extra.innerHTML = `
      ${trip ? `<p>${t("destination")} <strong>${esc(trip.h)}</strong></p>` : ""}
      ${nextStop && nextStop.stop ? `<p>${t("nextStop")} <strong>${esc(nextStop.stop.code)} — ${esc(nextStop.stop.name)}</strong> ${t("atTime", { time: fmtClock(nextStop.time) })}</p>` : ""}
      ${delayMin !== null ? `<p class="${delayMin >= 3 ? "delay-late" : delayMin <= -2 ? "delay-early" : "delay-ok"}">${delayMin === 0 ? t("onTime") : delayMin > 0 ? t("delayMin", { n: delayMin }) : t("earlyMin", { n: -delayMin })} <span class="muted">${t("feedEstimate")}</span></p>` : ""}`;
  }
  document.addEventListener("click", (event) => {
    const follow3d = event.target.closest("[data-follow3d]");
    if (follow3d && window.Follow3D) {
      const label = follow3d.dataset.follow3d;
      const v = state.vehicles.get(label);
      if (!v) return;
      const route = routeOf(v.routeId);
      const fleet = state.network && state.network.fleet[label];
      const shapes = (state.network.shapes || {})[v.routeId] || {};
      const shape = shapes[String(v.directionId ?? 0)] || shapes["0"] || shapes["1"] || null;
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
        const cur = state.vehicles.get(label);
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
        fleetName: fleet ? fleet.name : "",
        lengthM: fleet ? parseFloat(fleet.length) : NaN,
        routeType: route ? route.type : null,
        color: route ? parseInt(route.color, 16) : 0xffd400,
        shape,
        stops,
        getVehicle: () => state.vehicles.get(label) || null,
        getOthers: () => [...state.vehicles.values()].map((o) => {
          const r = routeOf(o.routeId);
          const f = state.network && state.network.fleet[o.label];
          return {
            label: o.label, lat: o.lat, lon: o.lon, bearing: o.bearing,
            color: r ? parseInt(r.color, 16) : 0x8899aa,
            fleetName: f ? f.name : "",
            lengthM: f ? parseFloat(f.length) : NaN,
            routeType: r ? r.type : null,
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
      if (v && state.followLabel) map.panTo([v.lat, v.lon]);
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
      .filter((v) => match(String(v.label)))
      .sort((a, b) => String(a.label).localeCompare(String(b.label), undefined, { numeric: true }));
    $("#vehicleList").innerHTML = list.slice(0, 200).map((v) => {
      const route = routeOf(v.routeId);
      const age = v.timestamp ? Math.round(Date.now() / 1000 - v.timestamp) : null;
      const stale = age !== null && age > (CFG.STALE_AFTER_S || 120);
      const photo = vehiclePhoto(v);
      return `<li><button class="row" data-vehicle="${esc(v.label)}">
        ${photo ? `<img class="vehicle-thumb" src="${photo.exactThumb}" alt="" loading="lazy" onerror="if(this.src!=='${photo.thumb}')this.src='${photo.thumb}';else this.remove()">` : badge(route)}
        <span class="row-main"><strong>${esc(t("vehicle", { label: v.label }))}</strong>
        <small>${esc(route ? route.long : t("lineNotIndicated"))}</small></span>
        <span class="row-side"><strong class="${v.outOfService ? "oos-pill" : stale ? "stale-pill" : "live-pill"}">${v.outOfService ? t("outOfService") : stale ? t("stale") : "live"}</strong>
        <small>${age !== null ? t("secondsAgo", { age }) : ""}</small></span>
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
    map.setView([v.lat, v.lon], Math.max(map.getZoom(), 15));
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
    if (pan) map.setView([stop.lat, stop.lon], Math.max(map.getZoom(), 16));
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
    await renderDepartures(stopId);
  }
  async function collectDepartures(stop, { routeId = null, direction = null, limit = 14 } = {}) {
    const serviceDate = (state.network.meta || {}).service_date;
    const now = Date.now() / 1000;
    const departures = [];
    const routeIds = routeId ? [routeId] : stop.routes;
    for (const rid of routeIds) {
      const data = await loadRouteData(rid);
      for (const [tripId, trip] of Object.entries(data.trips)) {
        if (direction !== null && trip.d !== direction) continue;
        const entry = trip.stops.find((s) => s[1] === stop.id);
        if (!entry) continue;
        const scheduled = romeMidnightEpoch(serviceDate, trip.day || 0) + entry[3];
        if (scheduled < now - 3600 || scheduled > now + 3 * 3600) continue;
        let predicted = null;
        const update = state.updatesByTrip.get(tripId);
        if (update) {
          const stu = update.stops.find((s) => s.sequence === entry[0] || s.stopId === stop.id);
          if (stu) {
            predicted = (stu.departure && stu.departure.time) ||
              (stu.arrival && stu.arrival.time) || null;
            if (!predicted) {
              const delay = (stu.departure && stu.departure.delay) ??
                (stu.arrival && stu.arrival.delay);
              if (delay !== undefined && delay !== null && Math.abs(delay) <= 3 * 3600) {
                predicted = scheduled + delay;
              }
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
        });
      }
    }
    departures.sort((a, b) => a.when - b.when);
    return departures.slice(0, limit);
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
    const center = map.getCenter();
    const near = [...state.network.stops]
      .map((s) => ({ s, d: map.distance(center, [s.lat, s.lon]) }))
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
  $("#stopsToggle").addEventListener("click", (e) => {
    const on = e.currentTarget.getAttribute("aria-pressed") !== "true";
    e.currentTarget.setAttribute("aria-pressed", String(on));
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
  $("#locateBtn").addEventListener("click", () => {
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
      const h = Math.min(innerHeight * 0.85, Math.max(64, drag.h + dy));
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
      } else if (h < innerHeight * 0.22) {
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

  // ---------- boot ----------
  (async function boot() {
    try {
      await loadNetwork();
    } catch (err) {
      banner(String(err.message || err));
      console.error(err);
    }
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
    startMaTO();
    await refreshRealtime();
    refreshAlerts();
    syncUrl(); // drop any stale ?stop= from older links
    const vehicleParam = params.get("vehicle");
    if (vehicleParam) focusVehicle(vehicleParam);
    setInterval(refreshRealtime, CFG.REFRESH_MS || 15000);
    setInterval(refreshAlerts, CFG.ALERTS_REFRESH_MS || 300000);
    setInterval(updateLiveBox, 1000);
  })();
})();
