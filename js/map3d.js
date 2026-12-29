// BetterTPLmap — F4map-style 3D map mode (original implementation).
//
// F4map itself is a proprietary SaaS with no public/free API or embed
// licence (its demo rejects third-party use with "Unauthorized F4map API
// usage"), so this is the equivalent built on open pieces only:
//   * MapLibre GL JS (BSD-3, vendored in vendor/maplibre/, lazy-loaded
//     only when the user first switches to 3D)
//   * OpenFreeMap "Liberty" vector style/tiles (free, no API key) over
//     OpenStreetMap data: real building footprints extruded by their OSM
//     render_height, parks/woodland, water, roads and labels
//   * our own live vehicles / selected routes / stops drawn on top, fed
//     by app.js through the deps callbacks below (same merged MaTO + GTT
//     feed, same circle+line+arrow bubbles, same inspector popup).
(function () {
  "use strict";
  const STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";
  const PITCH = 68;                 // F4map-like oblique camera
  const FIRST_BEARING = -18;
  let deps = null;
  let map = null;
  let active = false;
  let ready = false;                // style loaded + our layers added
  let loadingPromise = null;
  let night = null;                 // null -> auto by Rome hour on first open
  let camFollow = false;
  let popup = null;
  let lastCamera = null;            // {pitch, bearing} restored on re-entry
  const targets = new Map();        // label -> vehicle (latest feed position)
  const displayed = new Map();      // label -> {lat, lon} smoothed position
  const iconCache = new Set();
  let animTimer = null;
  let lastCamMove = 0;
  let shownCount = 0;
  const SCRIPT_URL = document.currentScript && document.currentScript.src;
  // Followed vehicle rendered as its real 3D series model (same GLB the
  // Segui in 3D overlay uses) via a MapLibre custom layer + three.js,
  // lazy-loaded only when a vehicle is actually followed in 3D.
  const followModel = {
    label: null, key: null, ready: false, loading: false, error: null,
    group: null, plumbob: null, bearing: null, three: null,
    scene: null, camera: null, renderer: null,
  };
  const FOLLOW_ZOOM = 18.7; // street level: the model reads at real scale

  const $ = (s) => document.querySelector(s);
  const cap = () => (innerWidth < 760 ? 300 : 450);

  function loadLibrary() {
    if (window.maplibregl) return Promise.resolve();
    if (loadingPromise) return loadingPromise;
    loadingPromise = new Promise((resolve, reject) => {
      const css = document.createElement("link");
      css.rel = "stylesheet";
      css.href = "vendor/maplibre/maplibre-gl.css";
      document.head.appendChild(css);
      const js = document.createElement("script");
      js.src = "vendor/maplibre/maplibre-gl.js";
      js.onload = () => resolve();
      js.onerror = () => { loadingPromise = null; reject(new Error("MapLibre failed to load")); };
      document.head.appendChild(js);
    });
    return loadingPromise;
  }

  // ---- vehicle bubble icons: same circle + line number + rim arrowhead
  // as the 2D Leaflet markers, drawn on canvas per (line, bearing bucket).
  function bubbleImage(v, dot) {
    const S = 96, c = S / 2, r = dot ? 17 : 27;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = S;
    const x = canvas.getContext("2d");
    if (v.oos || v.stale) x.globalAlpha = v.oos ? 0.62 : 0.72;
    const fill = v.oos ? "#64748b" : v.color;
    if (Number.isFinite(v.bearing)) {
      x.save();
      x.translate(c, c);
      x.rotate((v.bearing * Math.PI) / 180);
      x.beginPath();
      x.moveTo(0, -r - 15);
      x.lineTo(11, -r + 5);
      x.lineTo(-11, -r + 5);
      x.closePath();
      x.fillStyle = fill;
      x.strokeStyle = "#fff";
      x.lineWidth = 4;
      x.lineJoin = "round";
      x.fill();
      x.stroke();
      x.restore();
    }
    x.beginPath();
    x.arc(c, c, r, 0, Math.PI * 2);
    x.fillStyle = fill;
    x.fill();
    x.lineWidth = 5;
    x.strokeStyle = "#fff";
    x.stroke();
    if (!dot) {
      const label = v.short || "?";
      x.fillStyle = v.oos ? "#fff" : v.text;
      x.font = `800 ${label.length <= 2 ? 27 : label.length === 3 ? 23 : 18}px Inter, system-ui, sans-serif`;
      x.textAlign = "center";
      x.textBaseline = "middle";
      x.fillText(label, c, c + 1);
    }
    return x.getImageData(0, 0, S, S);
  }
  function iconId(v, dot) {
    const bucket = Number.isFinite(v.bearing) ? Math.round(v.bearing / 15) * 15 : "x";
    const id = `veh|${dot ? "d" : v.short}|${v.color}|${v.text}|${bucket}|${v.oos ? "o" : v.stale ? "s" : ""}`;
    if (!iconCache.has(id) && map && !map.hasImage(id)) {
      map.addImage(id, bubbleImage(v, dot), { pixelRatio: 2 });
      iconCache.add(id);
    }
    return id;
  }

  // ---- day / night theming over the Liberty style ----------------------
  const originalPaints = new Map(); // layerId|prop -> value before first night
  function paint(id, prop, value) {
    if (!map || !map.getLayer(id)) return;
    const key = id + "|" + prop;
    if (!originalPaints.has(key)) {
      try { originalPaints.set(key, map.getPaintProperty(id, prop)); } catch (e) { /* noop */ }
    }
    try { map.setPaintProperty(id, prop, value); } catch (e) { /* noop */ }
  }
  function restorePaints() {
    for (const [key, value] of originalPaints) {
      const [id, prop] = key.split("|");
      if (map.getLayer(id)) {
        try { map.setPaintProperty(id, prop, value); } catch (e) { /* noop */ }
      }
    }
  }
  const BUILDING_DAY = ["interpolate", ["linear"], ["get", "render_height"],
    0, "#ead9bd", 12, "#e2c9a2", 25, "#d6b285", 50, "#c49a68", 100, "#a97f52"];
  const BUILDING_NIGHT = ["interpolate", ["linear"], ["get", "render_height"],
    0, "#2b3454", 25, "#232c48", 60, "#1b2340", 120, "#141b33"];
  function applyTheme() {
    if (!map || !ready) return;
    if (!night) {
      restorePaints();
      paint("building-3d", "fill-extrusion-color", BUILDING_DAY);
      paint("building-3d", "fill-extrusion-opacity", 0.97);
      paint("building-3d", "fill-extrusion-vertical-gradient", true);
      paint("btpl-building-shadow", "fill-color", "rgba(43,36,24,0.30)");
      paint("btpl-trees", "fill-extrusion-color", "#4d7d38");
      try {
        map.setLight({ anchor: "map", color: "#fff1da", intensity: 0.55, position: [1.15, 210, 35] });
        if (map.setSky) map.setSky({
          "sky-color": "#7fb2e8", "horizon-color": "#dcebf7", "fog-color": "#e8eef2",
          "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.5, "fog-ground-blend": 0.4,
        });
      } catch (e) { /* older GL: sky/light optional */ }
    } else {
      paint("background", "background-color", "#0a0f1e");
      paint("water", "fill-color", "#0d2748");
      paint("park", "fill-color", "#122a1a");
      paint("landcover_wood", "fill-color", "rgba(24,64,38,0.8)");
      paint("landcover_grass", "fill-color", "rgba(20,52,32,0.8)");
      paint("landuse_residential", "fill-color", "#111830");
      paint("building", "fill-color", "#232c48");
      paint("building-3d", "fill-extrusion-color", BUILDING_NIGHT);
      paint("building-3d", "fill-extrusion-opacity", 0.98);
      paint("building-3d", "fill-extrusion-vertical-gradient", true);
      paint("btpl-building-shadow", "fill-color", "rgba(0,0,0,0.45)");
      paint("btpl-trees", "fill-extrusion-color", "#173d22");
      for (const layer of map.getStyle().layers) {
        if (layer.type === "line" && /^(road|bridge|tunnel)_/.test(layer.id) &&
            !/rail/.test(layer.id)) {
          paint(layer.id, "line-color", /casing/.test(layer.id) ? "#141a2e" : "#2e3856");
        }
        if (layer.type === "symbol" && !layer.id.startsWith("btpl-")) {
          paint(layer.id, "text-color", "#dbe5ff");
          paint(layer.id, "text-halo-color", "rgba(6,10,22,0.9)");
        }
      }
      try {
        map.setLight({ anchor: "map", color: "#b9ccff", intensity: 0.3, position: [1.15, 210, 35] });
        if (map.setSky) map.setSky({
          "sky-color": "#060b1c", "horizon-color": "#16233f", "fog-color": "#0d1526",
          "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.5, "fog-ground-blend": 0.4,
        });
      } catch (e) { /* optional */ }
    }
    const btn = $("#map3dDayNight");
    if (btn) {
      btn.textContent = night ? "☀️ " + deps.t("map3dDay") : "🌙 " + deps.t("map3dNight");
      btn.setAttribute("aria-pressed", String(!!night));
    }
  }

  function addOurLayers() {
    const firstSymbol = (map.getStyle().layers.find((l) => l.type === "symbol") || {}).id;
    // Soft offset footprint under the extrusions = cheap sun shadow.
    if (!map.getLayer("btpl-building-shadow")) {
      map.addLayer({
        id: "btpl-building-shadow", type: "fill", source: "openmaptiles",
        "source-layer": "building", minzoom: 14,
        filter: ["!", ["has", "hide_3d"]],
        paint: {
          "fill-color": "rgba(43,36,24,0.30)",
          "fill-translate": [9, 7],
          "fill-translate-anchor": "viewport",
        },
      }, "building-3d");
    }
    // Woodland as low green canopy volumes (the "trees" of the 3D view).
    if (!map.getLayer("btpl-trees")) {
      map.addLayer({
        id: "btpl-trees", type: "fill-extrusion", source: "openmaptiles",
        "source-layer": "landcover", minzoom: 14,
        filter: ["==", ["get", "class"], "wood"],
        paint: {
          "fill-extrusion-color": "#4d7d38",
          "fill-extrusion-height": 8,
          "fill-extrusion-base": 0,
          "fill-extrusion-opacity": 0.82,
          "fill-extrusion-vertical-gradient": true,
        },
      }, "building-3d");
    }
    const empty = { type: "FeatureCollection", features: [] };
    for (const src of ["btpl-routes", "btpl-stops", "btpl-allstops", "btpl-vehicles", "btpl-selstop"]) {
      if (!map.getSource(src)) map.addSource(src, { type: "geojson", data: empty });
    }
    const width = ["interpolate", ["linear"], ["zoom"], 12, 3, 15, 6, 18, 10];
    if (!map.getLayer("btpl-route-casing")) {
      map.addLayer({
        id: "btpl-route-casing", type: "line", source: "btpl-routes",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "rgba(255,255,255,0.92)", "line-width": ["+", width, 3.5] },
      }, firstSymbol);
      map.addLayer({
        id: "btpl-route-line", type: "line", source: "btpl-routes",
        filter: ["!=", ["get", "metro"], 1],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": ["get", "color"], "line-width": width, "line-opacity": 0.96 },
      }, firstSymbol);
      // M1 runs in tunnel: dashed, slightly translucent, never a solid
      // surface line pretending the trains are on the street.
      map.addLayer({
        id: "btpl-route-metro", type: "line", source: "btpl-routes",
        filter: ["==", ["get", "metro"], 1],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": ["get", "color"], "line-width": width,
          "line-opacity": 0.85, "line-dasharray": [1.6, 1.1],
        },
      }, firstSymbol);
      map.addLayer({
        id: "btpl-allstops", type: "circle", source: "btpl-allstops", minzoom: 14,
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 14, 2.5, 17, 5],
          "circle-color": "#ffffff", "circle-stroke-color": "#0b1220",
          "circle-stroke-width": 1.2, "circle-opacity": 0.9,
        },
      }, firstSymbol);
      map.addLayer({
        id: "btpl-stops", type: "circle", source: "btpl-stops",
        paint: {
          "circle-radius": ["case", ["==", ["get", "terminus"], 1],
            ["interpolate", ["linear"], ["zoom"], 12, 6, 17, 11],
            ["interpolate", ["linear"], ["zoom"], 12, 3.5, 17, 6.5]],
          "circle-color": ["case", ["==", ["get", "terminus"], 1], "#ffd400", "#ffffff"],
          "circle-stroke-color": "#0b1220",
          "circle-stroke-width": ["case", ["==", ["get", "terminus"], 1], 2.2, 1.6],
        },
      }, firstSymbol);
      map.addLayer({
        id: "btpl-selstop", type: "circle", source: "btpl-selstop",
        paint: {
          "circle-radius": 16, "circle-color": "rgba(8,145,178,0.15)",
          "circle-stroke-color": "#0891b2", "circle-stroke-width": 3,
        },
      });
      map.addLayer({
        id: "btpl-vehicle-shadow", type: "circle", source: "btpl-vehicles",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 13, 9, 17, 15],
          "circle-color": "rgba(2,8,23,0.35)", "circle-blur": 0.7,
          "circle-translate": [4, 7], "circle-translate-anchor": "viewport",
        },
      });
      map.addLayer({
        id: "btpl-vehicles", type: "symbol", source: "btpl-vehicles",
        layout: {
          "icon-image": ["get", "icon"],
          "icon-size": ["interpolate", ["linear"], ["zoom"], 12, 0.62, 15, 0.9, 18, 1.05],
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          "icon-pitch-alignment": "viewport",
          "icon-rotation-alignment": "viewport",
        },
        // The followed vehicle's bubble fades out once its 3D model is
        // on the map (feature stays, so taps/shadow keep working); if the
        // model fails to load the bubble simply stays visible.
        paint: { "icon-opacity": ["case", ["==", ["get", "hide"], 1], 0, 1] },
      });
      // Real 3D model of the followed vehicle, above the bubbles.
      if (!map.getLayer("btpl-follow-model")) map.addLayer(followModelLayer);
    }
    ready = true;
    applyTheme();
    syncRoutes();
    syncStops();
    syncVehicles(true);
  }

  // ---- followed vehicle as its real 3D model ---------------------------
  function disposeFollowModel() {
    if (followModel.group) {
      followModel.group.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) (Array.isArray(o.material) ? o.material : [o.material])
          .forEach((m) => { if (m.map) m.map.dispose(); m.dispose(); });
      });
    }
    if (followModel.scene && followModel.group) followModel.scene.remove(followModel.group);
    followModel.group = null;
    followModel.plumbob = null;
    followModel.ready = false;
  }

  async function ensureFollowModel(v) {
    if (!v || !window.Follow3D) return;
    const key = window.Follow3D.modelFor(v.label, v.fleetName, v.lengthM, v.routeType);
    if (followModel.label === v.label && followModel.key === key &&
        (followModel.ready || followModel.loading)) return;
    disposeFollowModel();
    followModel.label = v.label;
    followModel.key = key;
    followModel.error = null;
    followModel.loading = true;
    followModel.bearing = Number.isFinite(v.bearing) ? v.bearing : null;
    try {
      if (!followModel.three) {
        const base = SCRIPT_URL || location.href;
        followModel.three = await import(new URL("../vendor/three/three.module.min.js", base).href);
        const { GLTFLoader } = await import(new URL("../vendor/three/GLTFLoader.js", base).href);
        followModel.gltfLoader = new GLTFLoader();
      }
      const THREE = followModel.three;
      const glb = await window.Follow3D.loadModelGlb(key);
      const gltf = await followModel.gltfLoader.parseAsync(glb, "");
      if (followModel.label !== v.label || followModel.key !== key) return; // superseded
      const model = gltf.scene;
      // Always readable in chase view: buildings must not swallow the
      // followed vehicle (its ground shadow still anchors it).
      model.traverse((o) => {
        if (o.isMesh) {
          o.renderOrder = 999;
          (Array.isArray(o.material) ? o.material : [o.material])
            .forEach((m) => { m.depthTest = false; });
        }
      });
      // GLB length runs along +X (front at +X). Same convention as the
      // Segui in 3D overlay: front to -Z (north at bearing 0), group
      // yaws by -bearing (see render transform: three +Z is south).
      model.rotation.y = Math.PI / 2;
      const group = new THREE.Group();
      group.add(model);
      // Same Sims-style plumbob as the Segui in 3D overlay.
      const plumbob = new THREE.Mesh(
        new THREE.OctahedronGeometry(1.15),
        new THREE.MeshLambertMaterial({ color: 0x37e05a, emissive: 0x1d9e3d }));
      plumbob.scale.y = 1.7;
      plumbob.renderOrder = 1000;
      plumbob.material.depthTest = false;
      plumbob.position.y = 7.2;
      group.add(plumbob);
      followModel.group = group;
      followModel.plumbob = plumbob;
      if (followModel.scene) followModel.scene.add(group);
      followModel.ready = true;
      if (active && ready) { pushVehicleSource(); if (map) map.triggerRepaint(); }
    } catch (err) {
      console.warn("map3d follow model", err);
      followModel.error = String(err && err.message || err);
      followModel.ready = false; // bubble fallback stays visible
      if (active && ready) pushVehicleSource();
    } finally {
      if (followModel.label === v.label) followModel.loading = false;
    }
  }

  function syncFollowModel() {
    const label = deps && deps.getFollowLabel();
    const v = label && targets.get(label);
    if (!v) {
      if (followModel.label) {
        disposeFollowModel();
        followModel.label = null;
        followModel.key = null;
        if (active && ready) pushVehicleSource();
      }
      return;
    }
    ensureFollowModel(v);
  }

  const followModelLayer = {
    id: "btpl-follow-model",
    type: "custom",
    renderingMode: "3d",
    onAdd(m, gl) {
      this.map = m;
      const THREE = followModel.three;
      if (!THREE) return; // three.js arrives with the first follow; see render
      this.initThree(gl);
    },
    initThree(gl) {
      const THREE = followModel.three;
      followModel.camera = new THREE.Camera();
      followModel.scene = new THREE.Scene();
      followModel.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a97a5, night ? 1.7 : 1.6));
      const sun = new THREE.DirectionalLight(0xfff1da, night ? 2.2 : 2.6);
      sun.position.set(60, 120, -40);
      followModel.scene.add(sun);
      if (followModel.group) followModel.scene.add(followModel.group);
      followModel.renderer = new THREE.WebGLRenderer({
        canvas: this.map.getCanvas(), context: gl, antialias: true,
      });
      followModel.renderer.autoClear = false;
      followModel.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      followModel.renderer.toneMappingExposure = 1.25;
    },
    render(gl, matrix) {
      const label = deps && deps.getFollowLabel();
      const v = label && targets.get(label);
      if (!v || !followModel.ready || followModel.label !== label) return;
      if (!followModel.renderer) {
        if (!followModel.three) return;
        this.initThree(gl);
      }
      const THREE = followModel.three;
      const p = displayed.get(label) || v;
      if (Number.isFinite(v.bearing)) {
        if (followModel.bearing === null) followModel.bearing = v.bearing;
        let diff = ((v.bearing - followModel.bearing + 540) % 360) - 180;
        followModel.bearing = (followModel.bearing + diff * 0.25 + 360) % 360;
      }
      followModel.group.rotation.y =
        -(followModel.bearing || 0) * Math.PI / 180;
      if (followModel.plumbob) {
        followModel.plumbob.rotation.y = performance.now() / 450;
        followModel.plumbob.position.y = 7.2 + Math.sin(performance.now() / 380) * 0.3;
      }
      const merc = window.maplibregl.MercatorCoordinate.fromLngLat([p.lon, p.lat], 0);
      const scale = merc.meterInMercatorCoordinateUnits();
      const m = new THREE.Matrix4().fromArray(matrix);
      const l = new THREE.Matrix4()
        .makeTranslation(merc.x, merc.y, merc.z)
        .scale(new THREE.Vector3(scale, -scale, scale))
        .multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));
      followModel.camera.projectionMatrix = m.multiply(l);
      followModel.renderer.resetState();
      followModel.renderer.render(followModel.scene, followModel.camera);
      if (active) this.map.triggerRepaint(); // glide + plumbob animation
    },
  };


  function ensureMap(view) {
    if (map) return Promise.resolve();
    return loadLibrary().then(() => new Promise((resolve, reject) => {
      map = new window.maplibregl.Map({
        container: "map3d",
        style: STYLE_URL,
        center: [view.lon, view.lat],
        zoom: view.zoom,
        pitch: PITCH,
        bearing: FIRST_BEARING,
        maxPitch: 75,
        maxZoom: 19,
        attributionControl: { compact: true },
        customAttribution:
          '3D: <a href="https://openfreemap.org">OpenFreeMap</a> · © OpenStreetMap contributors · MapLibre',
      });
      map.addControl(new window.maplibregl.NavigationControl({ visualizePitch: true }), "bottom-right");
      const styleTimer = setTimeout(() => {
        if (!ready) reject(new Error("3D style timed out"));
      }, 30000);
      map.on("load", () => { clearTimeout(styleTimer); addOurLayers(); resolve(); });
      map.on("error", (e) => console.warn("map3d", e && e.error));
      map.on("click", "btpl-vehicles", (e) => {
        const f = e.features && e.features[0];
        if (f) deps.onVehicle(f.properties.label);
      });
      for (const layer of ["btpl-stops", "btpl-allstops"]) {
        map.on("click", layer, (e) => {
          const f = e.features && e.features[0];
          if (f) deps.onStop(f.properties.id);
        });
      }
      map.on("mouseenter", "btpl-vehicles", () => { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", "btpl-vehicles", () => { map.getCanvas().style.cursor = ""; });
      // Grabbing the map takes the camera back from follow mode.
      map.on("dragstart", () => setCamFollow(false));
      map.on("zoomend", () => syncVehicles(true));
    }));
  }

  // ---- data sync from app.js -------------------------------------------
  function syncVehicles(force) {
    if (!deps) return;
    const all = deps.getVehicles();
    let list = all;
    if (map && all.length > cap()) {
      const c = map.getCenter();
      list = [...all].sort((a, b) =>
        ((a.lat - c.lat) ** 2 + (a.lon - c.lng) ** 2) -
        ((b.lat - c.lat) ** 2 + (b.lon - c.lng) ** 2)).slice(0, cap());
      // The followed vehicle is never capped out.
      const follow = deps.getFollowLabel();
      if (follow && !list.some((v) => v.label === follow)) {
        const fv = all.find((v) => v.label === follow);
        if (fv) list.push(fv);
      }
    }
    shownCount = list.length;
    targets.clear();
    for (const v of list) {
      targets.set(v.label, v);
      if (!displayed.has(v.label)) displayed.set(v.label, { lat: v.lat, lon: v.lon });
    }
    for (const label of [...displayed.keys()]) {
      if (!targets.has(label)) displayed.delete(label);
    }
    if (active && ready) pushVehicleSource(force);
    if (active) syncFollowModel();
  }
  function pushVehicleSource() {
    if (!map || !ready) return;
    const dot = map.getZoom() < 13.5 && !deps.hasSelectedRoutes();
    const features = [];
    for (const v of targets.values()) {
      const p = displayed.get(v.label) || v;
      features.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: [p.lon, p.lat] },
        properties: {
          label: v.label, icon: iconId(v, dot),
          hide: followModel.ready && followModel.label === v.label &&
            deps.getFollowLabel() === v.label ? 1 : 0,
        },
      });
    }
    map.getSource("btpl-vehicles").setData({ type: "FeatureCollection", features });
  }
  function syncRoutes() {
    if (!map || !ready || !deps) return;
    const routes = deps.getRoutes();
    map.getSource("btpl-routes").setData({
      type: "FeatureCollection",
      features: routes.map((r) => ({
        type: "Feature",
        geometry: { type: "LineString", coordinates: r.coords.map(([lat, lon]) => [lon, lat]) },
        properties: { color: r.color, metro: r.metro ? 1 : 0 },
      })),
    });
    const note = $("#map3dMetroNote");
    if (note) note.hidden = !routes.some((r) => r.metro);
    syncStops();
  }
  function syncStops() {
    if (!map || !ready || !deps) return;
    const { selected, all, current } = deps.getStops();
    const fc = (list) => ({
      type: "FeatureCollection",
      features: list.map((s) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [s.lon, s.lat] },
        properties: { id: s.id, terminus: s.terminus ? 1 : 0 },
      })),
    });
    map.getSource("btpl-stops").setData(fc(selected));
    map.getSource("btpl-allstops").setData(fc(all || []));
    map.getSource("btpl-selstop").setData(fc(current ? [current] : []));
  }

  // Smooth glide between feed updates + chase camera.
  function tick() {
    if (!active || !ready) return;
    let moved = false;
    for (const [label, v] of targets) {
      const p = displayed.get(label);
      if (!p) continue;
      const dLat = v.lat - p.lat, dLon = v.lon - p.lon;
      if (Math.abs(dLat) > 1e-7 || Math.abs(dLon) > 1e-7) {
        p.lat += dLat * 0.4;
        p.lon += dLon * 0.4;
        moved = true;
      }
    }
    if (moved) pushVehicleSource();
    if (camFollow) {
      const label = deps.getFollowLabel();
      const v = label && targets.get(label);
      const p = label && displayed.get(label);
      const now = Date.now();
      if (v && p && now - lastCamMove > 650) {
        lastCamMove = now;
        map.easeTo({
          center: [p.lon, p.lat],
          bearing: Number.isFinite(v.bearing) ? v.bearing : map.getBearing(),
          pitch: PITCH,
          zoom: Math.max(map.getZoom(), FOLLOW_ZOOM),
          padding: { top: 0, bottom: innerWidth < 760 ? 360 : 0, left: 0, right: 0 },
          duration: 800,
        });
      }
    }
  }

  function setCamFollow(on) {
    camFollow = !!on;
    if (camFollow) syncFollowModel();
    const btn = $("#map3dFollowCam");
    if (btn) btn.setAttribute("aria-pressed", String(camFollow));
    if (camFollow && active && map) {
      const label = deps.getFollowLabel();
      const v = label && targets.get(label);
      if (v) {
        map.easeTo({
          center: [v.lon, v.lat],
          bearing: Number.isFinite(v.bearing) ? v.bearing : map.getBearing(),
          pitch: PITCH, zoom: Math.max(map.getZoom(), FOLLOW_ZOOM),
          padding: { top: 0, bottom: innerWidth < 760 ? 360 : 0, left: 0, right: 0 },
          duration: 900,
        });
      }
    }
  }

  function refreshLabels() {
    if (!deps) return;
    const follow = $("#map3dFollowCam");
    if (follow) follow.textContent = "🎥 " + deps.t("map3dFollowCam");
    const reset = $("#map3dReset");
    if (reset) reset.textContent = "🧭 " + deps.t("map3dReset");
    const hint = $("#map3dHint");
    if (hint) hint.textContent = deps.t("map3dHint");
    const note = $("#map3dMetroNote");
    if (note) note.textContent = deps.t("map3dMetroNote");
    applyTheme();
  }

  async function setActive(on, view) {
    active = on;
    document.body.classList.toggle("map3d-on", on);
    $("#map3d").hidden = !on;
    $("#map3dHud").hidden = !on;
    if (!on) {
      if (map) lastCamera = { pitch: map.getPitch(), bearing: map.getBearing() };
      if (animTimer) { clearInterval(animTimer); animTimer = null; }
      closePopup();
      return map ? { lat: map.getCenter().lat, lon: map.getCenter().lng, zoom: map.getZoom() } : null;
    }
    if (night === null) {
      const hour = +new Intl.DateTimeFormat("en-GB",
        { timeZone: "Europe/Rome", hour: "2-digit", hour12: false }).format(new Date());
      night = hour >= 19 || hour < 7;
    }
    await ensureMap(view);
    map.resize();
    map.jumpTo({
      center: [view.lon, view.lat],
      zoom: view.zoom,
      pitch: lastCamera ? lastCamera.pitch : PITCH,
      bearing: lastCamera ? lastCamera.bearing : FIRST_BEARING,
    });
    // Animate into the oblique camera if we arrived flat-ish.
    if (map.getPitch() < 40) map.easeTo({ pitch: PITCH, duration: 900 });
    refreshLabels();
    syncRoutes();
    syncVehicles(true);
    if (!animTimer) animTimer = setInterval(tick, 90);
    return null;
  }

  function openPopup(html, lngLat) {
    if (!map || !window.maplibregl) return;
    closePopup();
    popup = new window.maplibregl.Popup({ closeButton: true, maxWidth: "340px", offset: 26 })
      .setLngLat(lngLat)
      .setHTML(html)
      .addTo(map);
  }
  function closePopup() {
    if (popup) { popup.remove(); popup = null; }
  }

  window.Map3D = {
    init(d) {
      deps = d;
      $("#map3dFollowCam").addEventListener("click", () => {
        if (!deps.getFollowLabel()) { deps.onFollowCamNeedsVehicle(); return; }
        setCamFollow(!camFollow);
      });
      $("#map3dDayNight").addEventListener("click", () => { night = !night; applyTheme(); });
      $("#map3dReset").addEventListener("click", () => {
        setCamFollow(false);
        if (map) map.easeTo({ pitch: PITCH, bearing: FIRST_BEARING, duration: 800 });
      });
    },
    setActive,
    isActive: () => active,
    isReady: () => ready,
    syncVehicles: () => syncVehicles(false),
    syncRoutes,
    syncStops,
    refreshLabels,
    setCamFollow,
    camFollowOn: () => camFollow,
    openPopup,
    closePopup,
    center: () => (map ? { lat: map.getCenter().lat, lon: map.getCenter().lng } : null),
    flyToVehicle(v) {
      if (!map || !active) return;
      map.flyTo({
        center: [v.lon, v.lat], zoom: Math.max(map.getZoom(), FOLLOW_ZOOM),
        pitch: PITCH, duration: 1100,
      });
    },
    flyToStop(s) {
      if (!map || !active) return;
      map.flyTo({
        center: [s.lon, s.lat], zoom: Math.max(map.getZoom(), 16.5),
        pitch: PITCH, duration: 1100,
      });
    },
    fitBounds(latLngBounds) {
      if (!map || !active || !latLngBounds.length) return;
      const lons = latLngBounds.map((p) => p[1]), lats = latLngBounds.map((p) => p[0]);
      map.fitBounds(
        [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]],
        { padding: { top: 90, bottom: 90, left: 60, right: 60 }, pitch: PITCH, duration: 1000 });
    },
    // Verification / debugging surface (counts, camera, theme).
    stats() {
      let buildings = 0, trees = 0;
      if (map && ready) {
        try { buildings = map.queryRenderedFeatures({ layers: ["building-3d"] }).length; } catch (e) { /* noop */ }
        try { trees = map.queryRenderedFeatures({ layers: ["btpl-trees"] }).length; } catch (e) { /* noop */ }
      }
      return {
        active, ready, night, camFollow,
        vehiclesShown: shownCount,
        followModel: {
          label: followModel.label, key: followModel.key,
          ready: followModel.ready, loading: followModel.loading,
          error: followModel.error, bearing: followModel.bearing,
        },
        vehiclesCap: cap(),
        buildingsRendered: buildings,
        treeVolumesRendered: trees,
        layers: map && map.getStyle() ? map.getStyle().layers.map((l) => l.id) : [],
        center: map ? [map.getCenter().lat, map.getCenter().lng] : null,
        zoom: map ? map.getZoom() : null,
        pitch: map ? map.getPitch() : null,
        bearing: map ? map.getBearing() : null,
      };
    },
    flyTo(opts) { if (map) map.jumpTo(opts); },
    _map: () => map,
    setNight(on) { night = !!on; applyTheme(); },
  };
})();
