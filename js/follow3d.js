// Follow-in-3D: chase camera tied to a live vehicle, free 360 orbit.
// The 3D model is the base model of the vehicle's series (e.g. 9652 -> 9600
// series E-Way 18). Models are lazy-loaded per series from models3d/<series>.js
// (gzip+base64 GLB, decoded in the browser). Three.js is lazy-loaded too, so
// the map itself stays light until someone presses the button.
(function () {
  "use strict";

  // [min, max, suffix, model file key]
  const MODELS = [
    [30, 49, "E", "30E-49E"], [50, 58, "E", "50E-57E"], [59, 59, "E", "30E-49E"],
    [60, 88, "E", "60E-81E"], [110, 115, "", "110-115"],
    [230, 241, "", "230-241"], [320, 365, "", "320-365"], [366, 406, "", "366-406"],
    [500, 502, "", "500-502"], [601, 650, "", "601-650"], [651, 692, "", "651-692"],
    [790, 797, "", "790-797"], [800, 874, "", "800-874"],
    [1150, 1169, "", "1150-1168"], [1310, 1313, "", "1310-1313"],
    [1350, 1396, "", "1350-1396"], [1400, 1404, "", "1400-1404"],
    [2300, 2349, "", "2300-2349"], [2400, 2447, "", "2400-2447"],
    [2800, 2857, "", "2801-2857"], [2858, 2902, "", "2858-2902"],
    [3000, 3099, "", "3000-3099"], [3300, 3399, "", "3300-3380"],
    [3400, 3440, "", "3400-3440"], [4000, 4099, "", "4000-4099"],
    [5000, 5053, "", "5000-5053"], [6000, 6005, "", "6000-6005"],
    [6006, 6056, "", "6006-6054"], [7100, 7167, "", "9200-9261"],
    [8001, 8070, "", "8001-8030"], [9000, 9059, "", "9000-9059"],
    [9060, 9119, "", "9060-9119"], [9120, 9121, "", "9120-9121"],
    [9200, 9261, "", "9200-9261"], [9300, 9356, "", "9300-9356"],
    [9400, 9535, "", "9400-9535"], [9600, 9662, "", "9600-9661"],
    [9699, 9699, "", "9600-9661"], [9700, 9727, "", "9700-9727"],
    [116, 116, "", "116"], [502, 502, "", "502"], [2592, 2592, "", "2592"],
    [2598, 2598, "", "2598"], [2847, 2847, "", "2847"],
  ];
  function modelFor(label, fleetName, lengthM, routeType) {
    let suffix = "";
    let num = parseInt(label, 10);
    const m = String(label).match(/^(\d+)([A-Za-z])$/);
    if (m) { num = parseInt(m[1], 10); suffix = m[2].toUpperCase(); }
    if (!suffix && num <= 99 && fleetName && /elettrico|bluebus|byd|indcar/i.test(fleetName)) suffix = "E";
    let best = null;
    for (const [lo, hi, suf, key] of MODELS) {
      if (num >= lo && num <= hi && suf === suffix) best = key; // last match wins
    }
    if (best) return best;
    // Fallback by kind so every vehicle still gets a sensible model.
    const isTram = (fleetName && /tram|t\.p\./i.test(fleetName)) || routeType === 0;
    if (isTram) return "5000-5053";
    if (lengthM >= 17 && lengthM <= 19) return "9600-9661";
    if (lengthM && lengthM < 8) return "60E-81E";
    return "3300-3380";
  }

  const R = 6378137;
  const toMeters = (lat, lon, ref) => [
    (lon - ref.lon) * Math.PI / 180 * R * Math.cos(ref.lat * Math.PI / 180),
    -(lat - ref.lat) * Math.PI / 180 * R, // z: north is -z
  ];

  let session = null;

  async function loadModelGlb(key) {
    if (!window.__model3d || !window.__model3d[key]) {
      await new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = `models3d/${key}.js`;
        s.onload = resolve; s.onerror = () => reject(new Error("modello non trovato"));
        document.head.appendChild(s);
      });
    }
    const b64 = window.__model3d[key];
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const stream = new Blob([bin]).stream().pipeThrough(new DecompressionStream("gzip"));
    return await new Response(stream).arrayBuffer();
  }

  // Ground: 3x3 CARTO light tiles at z17 stitched into one texture.
  function tileXY(lat, lon, z) {
    const n = 2 ** z;
    const x = Math.floor((lon + 180) / 360 * n);
    const latRad = lat * Math.PI / 180;
    const y = Math.floor((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n);
    return [x, y];
  }
  function tileNW(x, y, z) {
    const n = 2 ** z;
    const lon = x / n * 360 - 180;
    const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI;
    return [lat, lon];
  }

  async function open(ctx) {
    close();
    const overlay = document.createElement("div");
    overlay.className = "follow3d";
    overlay.innerHTML = `
      <canvas></canvas>
      <div class="f3d-hud">
        <div class="f3d-title"></div>
        <div class="f3d-sub"></div>
        <div class="f3d-speed"></div>
      </div>
      <button class="f3d-close" aria-label="Chiudi">✕</button>
      <div class="f3d-bar">
        <button data-cam="chase">Dietro</button>
        <button data-cam="side">Di lato</button>
        <button data-cam="top">Dall'alto</button>
        <span class="f3d-hint">Trascina per girare intorno · rotella/pizzico per zoom</span>
      </div>
      <div class="f3d-stop-popup" hidden></div>
      <div class="f3d-loading">Carico il modello 3D…</div>`;
    document.body.appendChild(overlay);
    const $ = (s) => overlay.querySelector(s);
    $(".f3d-close").addEventListener("click", close);

    const THREE = await import("../vendor/three/three.module.min.js");
    const { GLTFLoader } = await import("../vendor/three/GLTFLoader.js");
    if (!overlay.isConnected) return;

    const canvas = $("canvas");
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    const scene = new THREE.Scene();
    const hour = new Date().getHours();
    const night = hour < 7 || hour >= 19;
    scene.background = new THREE.Color(night ? 0x0d1626 : 0xbfd9ea);
    scene.fog = new THREE.Fog(night ? 0x0d1626 : 0xbfd9ea, 220, 900);
    const camera = new THREE.PerspectiveCamera(55, 1, 0.5, 3000);

    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a97a5, night ? 0.55 : 0.95));
    const sun = new THREE.DirectionalLight(0xffffff, night ? 0.7 : 1.9);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -60; sun.shadow.camera.right = 60;
    sun.shadow.camera.top = 60; sun.shadow.camera.bottom = -60;
    sun.shadow.camera.far = 400;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 1.2;
    scene.add(sun); scene.add(sun.target);

    const world = new THREE.Group(); scene.add(world);
    let ref = { lat: ctx.vehicle.lat, lon: ctx.vehicle.lon };

    // --- ground tiles ---
    const Z = 19;
    let ground = null, groundCenter = null;
    function buildGround() {
      const [cx, cy] = tileXY(ref.lat, ref.lon, Z);
      const [nwLat, nwLon] = tileNW(cx - 4, cy - 4, Z);
      const [seLat, seLon] = tileNW(cx + 5, cy + 5, Z);
      const [x0, z0] = toMeters(nwLat, nwLon, ref);
      const [x1, z1] = toMeters(seLat, seLon, ref);
      const w = x1 - x0, h = z1 - z0;
      const cv = document.createElement("canvas"); cv.width = cv.height = 2304;
      const g = cv.getContext("2d");
      g.fillStyle = night ? "#1a2432" : "#e8e4da"; g.fillRect(0, 0, 2304, 2304);
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
      // Satellite ground (Esri World Imagery), darkened at night.
      if (night) g.filter = "brightness(0.5) saturate(0.8)";
      for (let dy = 0; dy < 9; dy++) for (let dx = 0; dx < 9; dx++) {
        const img = new Image(); img.crossOrigin = "anonymous";
        img.onload = () => { g.drawImage(img, dx * 256, dy * 256); tex.needsUpdate = true; };
        img.src = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${Z}/${cy + dy - 4}/${cx + dx - 4}`;
      }
      if (ground) { world.remove(ground); ground.material.map.dispose(); ground.material.dispose(); ground.geometry.dispose(); }
      ground = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshLambertMaterial({ map: tex }));
      ground.rotation.x = -Math.PI / 2;
      ground.position.set(x0 + w / 2, -0.02, z0 + h / 2);
      ground.receiveShadow = true;
      world.add(ground);
      groundCenter = { ...ref };
    }

    // --- route line + stops ---
    let routeGroup = null;
    function buildRoute() {
      if (routeGroup) { world.remove(routeGroup); routeGroup = null; }
      if (!ctx.shape || !ctx.shape.length) return;
      routeGroup = new THREE.Group();
      const pts = ctx.shape.map(([lat, lon]) => {
        const [x, z] = toMeters(lat, lon, ref);
        return new THREE.Vector3(x, 0.15, z);
      });
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineBasicMaterial({ color: ctx.color || 0xffd400 }));
      routeGroup.add(line);
      const stopGeo = new THREE.CylinderGeometry(1.1, 1.1, 0.3, 16);
      const stopMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
      const ringMat = new THREE.MeshLambertMaterial({ color: ctx.color || 0xffd400 });
      for (const s of ctx.stops || []) {
        const [x, z] = toMeters(s.lat, s.lon, ref);
        if (Math.abs(x) > 600 || Math.abs(z) > 600) continue;
        const disc = new THREE.Mesh(stopGeo, ringMat);
        disc.position.set(x, 0.15, z);
        disc.userData.stop = s;
        const inner = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, 0.34, 16), stopMat);
        inner.position.set(x, 0.17, z);
        inner.userData.stop = s;
        const hit = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.2, 2.5, 10),
          new THREE.MeshBasicMaterial({ visible: false }));
        hit.position.set(x, 1.2, z);
        hit.userData.stop = s;
        routeGroup.add(disc, inner, hit);
      }
      world.add(routeGroup);
    }

    // --- 3D buildings with heights, Google-Maps-3D style ---
    // Footprints + height/levels from OpenStreetMap via Overpass, extruded.
    let buildings = null, buildingsKey = "", buildingsGen = 0;
    const buildingsCache = new Map(); // area grid -> OSM elements
    async function buildBuildings() {
      const gen = ++buildingsGen;
      const refAtStart = { ...ref };
      const areaKey = `${Math.round(ref.lat / 0.004)},${Math.round(ref.lon / 0.006)}`;
      let elements = buildingsCache.get(areaKey);
      if (!elements) {
        const dLat = 0.0032, dLon = 0.0045;
        const bbox = `${ref.lat - dLat},${ref.lon - dLon},${ref.lat + dLat},${ref.lon + dLon}`;
        const query = `[out:json][timeout:20];(way["building"](${bbox});relation["building"](${bbox}););out geom 1000;`;
        let data = null;
        for (const host of ["overpass-api.de", "overpass.private.coffee", "overpass.kumi.systems"]) {
          try {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 9000);
            const res = await fetch(`https://${host}/api/interpreter`, {
              method: "POST",
              headers: { "Content-Type": "application/x-www-form-urlencoded" },
              body: "data=" + encodeURIComponent(query),
              signal: ctrl.signal,
            });
            clearTimeout(timer);
            if (!res.ok) throw new Error("overpass " + res.status);
            data = await res.json();
            break;
          } catch (e) { /* try next mirror */ }
        }
        if (!data) { if (gen === buildingsGen) buildingsKey = ""; return; }
        elements = data.elements || [];
        buildingsCache.set(areaKey, elements);
      }
      // A newer rebase superseded us while fetching: geometry must be built
      // in the CURRENT reference coords, so restart instead of applying stale.
      if (gen !== buildingsGen || ref.lat !== refAtStart.lat || ref.lon !== refAtStart.lon) {
        return buildBuildings();
      }
      if (!overlay.isConnected) return;
      const data = { elements };
      const { mergeGeometries } = await import("../vendor/three/BufferGeometryUtils.js");
      const geos = [];
      const palette = night
        ? [0x2a3648, 0x323f55, 0x27334a, 0x38465e]
        : [0xc8a488, 0xb98d6b, 0xd6bfa4, 0xa87f63, 0xcbb59b, 0xbfae94];
      // Real heights where OSM has them; otherwise estimate from building
      // type + footprint (Turin blocks are mostly 5-6 floors, ~17 m).
      const TYPE_H = { apartments: 17, residential: 15, house: 8, detached: 8,
        church: 22, chapel: 12, castle: 25, university: 18, public: 17,
        office: 18, theatre: 16, retail: 8, commercial: 10, kiosk: 3.5,
        garage: 3, garages: 3, shed: 3, industrial: 9, warehouse: 9,
        school: 14, hospital: 16, hotel: 18, train_station: 14, bridge: 6 };
      function heightFor(el, pts) {
        const tags = el.tags || {};
        let h = parseFloat(tags.height);
        if (!Number.isFinite(h)) {
          const levels = parseFloat(tags["building:levels"]);
          if (Number.isFinite(levels)) {
            h = levels * 3.3 + (parseFloat(tags["roof:levels"]) || 0) * 2;
          }
        }
        if (!Number.isFinite(h)) {
          h = TYPE_H[tags.building];
          if (!h) {
            let area = 0;
            for (let i = 0; i < pts.length - 1; i++) {
              area += pts[i][0] * pts[i + 1][1] - pts[i + 1][0] * pts[i][1];
            }
            area = Math.abs(area) / 2;
            h = area > 900 ? 18 : area > 400 ? 16 : area > 150 ? 13 : area > 60 ? 10 : 7;
          }
          h += ((el.id % 5) - 2) * 0.9; // deterministic variety
        }
        return Math.min(140, Math.max(2.5, h));
      }
      const footprints = [];
      for (const el of data.elements || []) {
        if (el.type === "relation") {
          for (const m of el.members || []) {
            if (m.role === "outer" && m.geometry && m.geometry.length >= 4) {
              footprints.push({ el, geometry: m.geometry });
            }
          }
        } else if (el.geometry && el.geometry.length >= 4) {
          footprints.push({ el, geometry: el.geometry });
        }
      }
      for (const { el, geometry } of footprints) {
        const pts = geometry.map((p) => toMeters(p.lat, p.lon, ref));
        const height = heightFor(el, pts);
        const shape = new THREE.Shape();
        pts.forEach(([x, z], i) => {
          if (i === 0) shape.moveTo(x, -z); else shape.lineTo(x, -z);
        });
        let geo;
        try {
          geo = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false });
        } catch (e) { continue; }
        geo.rotateX(-Math.PI / 2);
        const color = new THREE.Color(palette[el.id % palette.length]);
        const count = geo.attributes.position.count;
        const colors = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
          colors[i * 3] = color.r; colors[i * 3 + 1] = color.g; colors[i * 3 + 2] = color.b;
        }
        geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
        geos.push(geo);
      }
      if (!geos.length) return;
      const merged = mergeGeometries(geos, false);
      geos.forEach((g) => g.dispose());
      if (buildings) {
        world.remove(buildings);
        buildings.geometry.dispose(); buildings.material.dispose();
      }
      const facadeMat = new THREE.MeshLambertMaterial({
        vertexColors: true, emissive: night ? 0x0a0f18 : 0x1a140e,
        side: THREE.DoubleSide, // OSM winding flips after (x,-z): faces point inward
      });
      // Procedural facades: window grid drawn in the shader on vertical
      // faces (real photo facades would need Google 3D Tiles + API key).
      facadeMat.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", "#include <common>\nvarying vec3 vPos; varying vec3 vNorm;")
          .replace("#include <begin_vertex>", "#include <begin_vertex>\nvPos = position; vNorm = normal;");
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", "#include <common>\nvarying vec3 vPos; varying vec3 vNorm;")
          .replace("#include <color_fragment>", `#include <color_fragment>
            if (abs(vNorm.y) < 0.5) {
              float u = abs(vNorm.x) > abs(vNorm.z) ? vPos.z : vPos.x;
              float floorH = 3.1;
              float fy = fract(vPos.y / floorH);
              float fx = fract(u / 2.9);
              float win = step(0.22, fx) * step(fx, 0.78) * step(0.32, fy) * step(fy, 0.86);
              float ground = step(vPos.y, 3.4);
              vec3 winColor = ${night ? "vec3(0.95, 0.75, 0.35)" : "vec3(0.16, 0.22, 0.30)"};
              float lit = step(0.45, fract(sin(dot(floor(vec2(u / 2.9, vPos.y / floorH)), vec2(12.9898, 78.233))) * 43758.5453));
              float fade = smoothstep(300.0, 130.0, length(vViewPosition));
              diffuseColor.rgb = mix(diffuseColor.rgb, winColor, fade * win * mix(1.0, lit, ${night ? "1.0" : "0.0"}) * 0.92);
              diffuseColor.rgb *= 1.0 - ground * 0.18;
            } else {
              diffuseColor.rgb *= 0.8; // roofs a bit darker
            }`);
      };
      buildings = new THREE.Mesh(merged, facadeMat);
      buildings.castShadow = true;
      buildings.receiveShadow = true;
      world.add(buildings);
    }

    // --- other vehicles as simple colored boxes ---
    const others = new Map();
    const boxGeo = new THREE.BoxGeometry(11, 3, 2.5);
    const modelCache = new Map();
    let gltfLoader = null;
    async function loadSeriesModel(key) {
      if (!modelCache.has(key)) {
        modelCache.set(key, (async () => {
          if (!gltfLoader) {
            const { GLTFLoader } = await import("../vendor/three/GLTFLoader.js");
            gltfLoader = new GLTFLoader();
          }
          const glb = await loadModelGlb(key);
          const gltf = await gltfLoader.parseAsync(glb, "");
          const scene = gltf.scene;
          scene.traverse((o) => { if (o.isMesh) o.castShadow = true; });
          scene.rotation.y = Math.PI / 2;
          return scene;
        })().catch(() => null));
      }
      return modelCache.get(key);
    }
    function syncOthers() {
      const list = ctx.getOthers()
        .filter((v) => v.label !== ctx.label)
        .map((v) => ({ v, pos: toMeters(v.lat, v.lon, ref) }))
        .filter(({ pos }) => Math.abs(pos[0]) < 380 && Math.abs(pos[1]) < 380)
        .sort((a, b) => (a.pos[0] ** 2 + a.pos[1] ** 2) - (b.pos[0] ** 2 + b.pos[1] ** 2))
        .slice(0, 24);
      const seen = new Set();
      for (const { v, pos: [x, z] } of list) {
        seen.add(v.label);
        let entry = others.get(v.label);
        if (!entry) {
          const holder = new THREE.Group();
          const placeholder = new THREE.Mesh(boxGeo,
            new THREE.MeshLambertMaterial({ color: v.color || 0x8899aa }));
          placeholder.position.y = 1.5;
          placeholder.castShadow = true;
          holder.add(placeholder);
          entry = { holder, placeholder, modelLoaded: false };
          others.set(v.label, entry);
          world.add(holder);
          const key = modelFor(v.label, v.fleetName, v.lengthM, v.routeType);
          loadSeriesModel(key).then((scene) => {
            if (!scene || !others.has(v.label)) return;
            holder.remove(placeholder);
            holder.add(scene.clone());
            entry.modelLoaded = true;
          });
        }
        entry.holder.position.set(x, 0, z);
        if (Number.isFinite(v.bearing)) entry.holder.rotation.y = -v.bearing * Math.PI / 180;
      }
      for (const [label, entry] of others) {
        if (!seen.has(label)) { world.remove(entry.holder); others.delete(label); }
      }
    }

    // --- the vehicle model ---
    const vehicleGroup = new THREE.Group(); scene.add(vehicleGroup);
    // Sims-style plumbob so you never lose your vehicle.
    const plumbob = new THREE.Mesh(
      new THREE.OctahedronGeometry(1.15),
      new THREE.MeshLambertMaterial({ color: 0x37e05a, emissive: 0x1d9e3d }));
    plumbob.scale.y = 1.7;
    plumbob.position.y = 7.2;
    vehicleGroup.add(plumbob);
    let model = null;
    try {
      const key = modelFor(ctx.label, ctx.fleetName, ctx.lengthM, ctx.routeType);
      const glb = await loadModelGlb(key);
      const gltf = await new GLTFLoader().parseAsync(glb, "");
      model = gltf.scene;
      model.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = false; } });
      // Model length runs along +X (front at +X). Rotate so front faces -Z
      // (north) when group rotation is 0; heading then rotates around Y.
      model.rotation.y = Math.PI / 2;
      vehicleGroup.add(model);
      $(".f3d-loading").remove();
    } catch (err) {
      $(".f3d-loading").textContent = "Modello 3D non caricato: " + err.message;
    }

    // --- camera orbit (360) ---
    const cam = { az: null, pol: 1.08, dist: 42 }; // az set behind vehicle on first frame
    const pointers = new Map();
    let lastPinch = 0;
    canvas.addEventListener("pointerdown", (e) => {
      pointers.set(e.pointerId, [e.clientX, e.clientY]);
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!pointers.has(e.pointerId)) return;
      const [px, py] = pointers.get(e.pointerId);
      pointers.set(e.pointerId, [e.clientX, e.clientY]);
      if (pointers.size === 1) {
        cam.az -= (e.clientX - px) * 0.006;
        cam.pol = Math.min(1.52, Math.max(0.08, cam.pol - (e.clientY - py) * 0.006));
      } else if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (lastPinch) cam.dist = Math.min(220, Math.max(14, cam.dist * lastPinch / d));
        lastPinch = d;
      }
    });
    const endPointer = (e) => { pointers.delete(e.pointerId); lastPinch = 0; };
    let downAt = null;
    canvas.addEventListener("pointerdown", (e) => { downAt = [e.clientX, e.clientY]; });
    canvas.addEventListener("pointerup", async (e) => {
      if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 6) return;
      downAt = null;
      if (!routeGroup || !ctx.getStopHtml) return;
      const rect = canvas.getBoundingClientRect();
      const mouse = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1);
      const ray = new THREE.Raycaster();
      ray.setFromCamera(mouse, camera);
      const hits = ray.intersectObjects(routeGroup.children, false)
        .filter((h) => h.object.userData.stop);
      const popup = $(".f3d-stop-popup");
      if (!hits.length) { popup.hidden = true; return; }
      const stop = hits[0].object.userData.stop;
      popup.hidden = false;
      popup.innerHTML = `<button class="f3d-stop-close">✕</button><p>Carico le partenze…</p>`;
      popup.querySelector(".f3d-stop-close").addEventListener("click", () => { popup.hidden = true; });
      try {
        const html = await ctx.getStopHtml(stop.id);
        if (!popup.hidden) {
          popup.innerHTML = `<button class="f3d-stop-close">✕</button>` + html;
          popup.querySelector(".f3d-stop-close").addEventListener("click", () => { popup.hidden = true; });
        }
      } catch (err) {
        popup.innerHTML = `<button class="f3d-stop-close">✕</button><p>Partenze non disponibili.</p>`;
        popup.querySelector(".f3d-stop-close").addEventListener("click", () => { popup.hidden = true; });
      }
    });
    canvas.addEventListener("pointerup", endPointer);
    canvas.addEventListener("pointercancel", endPointer);
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      cam.dist = Math.min(220, Math.max(14, cam.dist * (e.deltaY > 0 ? 1.12 : 0.89)));
    }, { passive: false });
    overlay.querySelectorAll("[data-cam]").forEach((b) => b.addEventListener("click", () => {
      if (b.dataset.cam === "chase") { cam.az = headingRad; cam.pol = 1.12; cam.dist = 40; }
      if (b.dataset.cam === "side") { cam.az = headingRad + Math.PI / 2; cam.pol = 1.25; cam.dist = 46; }
      if (b.dataset.cam === "top") { cam.pol = 0.12; cam.dist = 90; }
    }));

    // --- live movement with smoothing ---
    let disp = null, headingRad = 0, speedKmh = 0, lastPos = null, lastT = performance.now();
    let hudTimer = 0, othersTimer = 0;
    buildGround(); buildRoute(); buildBuildings();

    function resize() {
      const w = overlay.clientWidth, h = overlay.clientHeight;
      renderer.setSize(w, h, false);
      camera.aspect = w / h; camera.updateProjectionMatrix();
    }
    resize();
    const ro = new ResizeObserver(resize); ro.observe(overlay);

    let raf = 0, alive = true;
    function frame(now) {
      if (!alive) return;
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.1, (now - lastT) / 1000); lastT = now;
      const v = ctx.getVehicle();
      if (v) {
        // Rebase the world when the vehicle travels far from the reference.
        const [rx, rz] = toMeters(v.lat, v.lon, ref);
        if (Math.hypot(rx, rz) > 130) {
          ref = { lat: v.lat, lon: v.lon };
          disp = null;
          buildingsKey = ""; // geometry is in old reference coords: rebuild
          buildGround(); buildRoute(); buildBuildings();
          for (const entry of others.values()) world.remove(entry.holder);
          others.clear();
        }
        const [tx, tz] = toMeters(v.lat, v.lon, ref);
        if (!disp) { disp = { x: tx, z: tz }; lastPos = { x: tx, z: tz }; }
        const k = 1 - Math.exp(-dt * 1.6); // smooth glide between GPS fixes
        disp.x += (tx - disp.x) * k;
        disp.z += (tz - disp.z) * k;
        const dx = disp.x - lastPos.x, dz = disp.z - lastPos.z;
        const moved = Math.hypot(dx, dz);
        if (dt > 0) speedKmh = speedKmh * 0.92 + (moved / dt * 3.6) * 0.08;
        if (moved > 0.02) {
          const targetHeading = Math.atan2(dx, -dz); // 0 = north, clockwise
          let diff = targetHeading - headingRad;
          while (diff > Math.PI) diff -= 2 * Math.PI;
          while (diff < -Math.PI) diff += 2 * Math.PI;
          headingRad += diff * Math.min(1, dt * 2.2);
        } else if (Number.isFinite(v.bearing)) {
          headingRad = v.bearing * Math.PI / 180;
        }
        lastPos = { ...disp };
        if (cam.az === null) cam.az = headingRad - 0.65;
      }
      if (disp) {
        vehicleGroup.position.set(disp.x, 0, disp.z);
        plumbob.rotation.y = now / 450;
        plumbob.position.y = 7.2 + Math.sin(now / 380) * 0.45;
        vehicleGroup.rotation.y = -headingRad;
        sun.position.set(disp.x + 80, 120, disp.z - 60);
        sun.target.position.set(disp.x, 0, disp.z);
        const cx = disp.x + cam.dist * Math.sin(cam.pol) * Math.sin(cam.az);
        const cy = cam.dist * Math.cos(cam.pol) + 2;
        const cz = disp.z + cam.dist * Math.sin(cam.pol) * Math.cos(cam.az);
        camera.position.set(cx, cy, cz);
        camera.lookAt(disp.x, 2, disp.z);
      }
      if (now - othersTimer > 2000) { othersTimer = now; syncOthers(); }
      if (now - hudTimer > 1000) {
        hudTimer = now;
        const info = ctx.getInfo();
        $(".f3d-title").textContent = info.title;
        $(".f3d-sub").textContent = info.sub;
        $(".f3d-speed").textContent = v
          ? `${Math.round(speedKmh)} km/h circa${info.stale ? " · dato vecchio" : ""}`
          : "Vettura non più nel feed";
      }
      renderer.render(scene, camera);
    }
    raf = requestAnimationFrame(frame);

    session = {
      overlay,
      dispose() {
        alive = false;
        cancelAnimationFrame(raf);
        ro.disconnect();
        renderer.dispose();
        overlay.remove();
      },
    };
  }

  function close() {
    if (session) { session.dispose(); session = null; }
  }
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });

  window.Follow3D = { open, close, modelFor };
})();
