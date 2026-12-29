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
    if (routeType === 1 || (fleetName && /metro|val\s?208/i.test(fleetName))) return "VAL208";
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
        s.onload = resolve; s.onerror = () => reject(new Error(window.I18N.t("modelNotFound")));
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
      <button class="f3d-close" aria-label="${window.I18N.t("closeAria")}">✕</button>
      <div class="f3d-bar">
        ${ctx.metroTunnel ? `
        <button data-cam="chase">${window.I18N.t("camChase")}</button>
        <button data-cam="cab">${window.I18N.t("camFirstPerson")}</button>
        <span class="f3d-hint">${window.I18N.t("f3dHintTunnel")}</span>` : `
        <button data-cam="chase">${window.I18N.t("camChase")}</button>
        <button data-cam="side">${window.I18N.t("camSide")}</button>
        <button data-cam="top">${window.I18N.t("camTop")}</button>
        <span class="f3d-hint">${window.I18N.t("f3dHint")}</span>`}
      </div>
      <div class="f3d-stop-popup" hidden></div>
      <div class="f3d-loading">${window.I18N.t("f3dLoading")}</div>`;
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
    const tunnel = !!ctx.metroTunnel; // M1 only: underground, no outside world
    scene.background = new THREE.Color(tunnel ? 0x07090c : night ? 0x0d1626 : 0xbfd9ea);
    scene.fog = new THREE.Fog(tunnel ? 0x07090c : night ? 0x0d1626 : 0xbfd9ea,
      tunnel ? 60 : 220, tunnel ? 300 : 900);
    const camera = new THREE.PerspectiveCamera(55, 1, 0.5, 3000);

    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a97a5, tunnel ? 0.75 : night ? 0.55 : 0.95));
    const sun = new THREE.DirectionalLight(0xffffff, tunnel ? 0.55 : night ? 0.7 : 1.9);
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
    function buildGroundTiles() {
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


    // --- M1 tunnel (only ctx.metroTunnel): concrete tube along the exact
    // route spline, twin VAL guideways, wall lights, stations with
    // platform screen doors. Window +-260 m around the train, rebuilt on
    // rebase. Opposite track is 3.6 m to the left of travel.
    let tunnelGroup = null;
    const TUNNEL_MATS = {};
    function tunnelMats() {
      if (TUNNEL_MATS.wall) return TUNNEL_MATS;
      TUNNEL_MATS.wall = new THREE.MeshLambertMaterial({ vertexColors: true, emissive: 0x3a3f45, side: THREE.DoubleSide });
      TUNNEL_MATS.floor = new THREE.MeshLambertMaterial({ color: 0x3c4046, side: THREE.DoubleSide });
      TUNNEL_MATS.bed = new THREE.MeshLambertMaterial({ color: 0x8b8f94, side: THREE.DoubleSide });
      TUNNEL_MATS.rail = new THREE.MeshLambertMaterial({ color: 0x2b2e33, side: THREE.DoubleSide });
      TUNNEL_MATS.light = new THREE.MeshBasicMaterial({ color: 0xfff3d6 });
      TUNNEL_MATS.glass = new THREE.MeshLambertMaterial({
        color: 0x9fc4d8, transparent: true, opacity: 0.35, side: THREE.DoubleSide });
      TUNNEL_MATS.frame = new THREE.MeshLambertMaterial({ color: 0xd7dade });
      TUNNEL_MATS.yellow = new THREE.MeshBasicMaterial({ color: 0xffd400 });
      TUNNEL_MATS.platform = new THREE.MeshLambertMaterial({ color: 0xb9bcc0 });
      TUNNEL_MATS.sign = new THREE.MeshBasicMaterial({ color: 0xffffff });
      return TUNNEL_MATS;
    }
    // Ribbon strip along shape between s0..s1 at lateral offset, width w, height y.
    function ribbon(s0, s1, offset, w, y, mat, step = 10) {
      const pos = [];
      const samples = [];
      for (let s = s0; s <= s1; s += step) samples.push(s);
      if (samples[samples.length - 1] < s1) samples.push(s1);
      const pts = samples.map((s) => {
        const [x, z] = pointAtS(s);
        const [x2, z2] = pointAtS(Math.min(s + 2, shapeCum[shapeCum.length - 1]));
        let dx = x2 - x, dz = z2 - z;
        const len = Math.hypot(dx, dz) || 1; dx /= len; dz /= len;
        const rx = -dz, rz = dx; // right of travel
        const [ox, oz] = toMeters(ref.lat, ref.lon, shapeRef);
        return { cx: x - ox + rx * offset, cz: z - oz + rz * offset, rx, rz, dx, dz };
      });
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const quad = [
          [a.cx - a.rx * w / 2, y, a.cz - a.rz * w / 2], [a.cx + a.rx * w / 2, y, a.cz + a.rz * w / 2],
          [b.cx + b.rx * w / 2, y, b.cz + b.rz * w / 2], [b.cx - b.rx * w / 2, y, b.cz - b.rz * w / 2]];
        pos.push(...quad[0], ...quad[1], ...quad[2], ...quad[0], ...quad[2], ...quad[3]);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      geo.computeVertexNormals();
      return new THREE.Mesh(geo, mat);
    }
    function orientedBox(s, offset, y, len, h, w, mat) {
      const [x, z] = pointAtS(s);
      const [x2, z2] = pointAtS(Math.min(s + 2, shapeCum[shapeCum.length - 1]));
      let dx = x2 - x, dz = z2 - z;
      const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
      const rx = -dz, rz = dx;
      const [ox, oz] = toMeters(ref.lat, ref.lon, shapeRef);
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, len), mat);
      mesh.position.set(x - ox + rx * offset, y, z - oz + rz * offset);
      mesh.rotation.y = Math.atan2(dx, dz);
      return mesh;
    }
    function buildTunnel() {
      if (!tunnel) { buildGroundTiles(); return; }
      if (tunnelGroup) {
        world.remove(tunnelGroup);
        tunnelGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
      }
      tunnelGroup = new THREE.Group();
      const M = tunnelMats();
      const total = shapeCum[shapeCum.length - 1];
      const _savedSnap = snapIdx; snapIdx = -1;
      const _proj = projectOnShape((ctx.getVehicle && ctx.getVehicle()) || ctx.vehicle);
      snapIdx = _savedSnap;
      const center = dispS !== null ? dispS : (_proj?.s || 0);
      const s0 = Math.max(0, center - 260), s1 = Math.min(total, center + 260);
      // Arched concrete tube: elliptical profile, centre 1.8 m left of the
      // followed track so both guideways fit (followed 0, opposite -3.6).
      const profile = [];
      for (let i = 0; i <= 14; i++) {
        const a = Math.PI - (i / 14) * Math.PI; // left wall -> crown -> right wall
        profile.push([-1.8 + Math.cos(a) * 8.0, Math.max(0, Math.sin(a)) * 7.4]);
      }
      const samples = [];
      for (let s = s0; s <= s1; s += 10) samples.push(s);
      if (samples[samples.length - 1] < s1) samples.push(s1);
      const frames = samples.map((s) => {
        const [x, z] = pointAtS(s);
        const [x2, z2] = pointAtS(Math.min(s + 2, total));
        let dx = x2 - x, dz = z2 - z;
        const len = Math.hypot(dx, dz) || 1; dx /= len; dz /= len;
        const [ox, oz] = toMeters(ref.lat, ref.lon, shapeRef);
        return { x: x - ox, z: z - oz, rx: -dz, rz: dx };
      });
      const pos = [], col = [];
      const cWall = new THREE.Color(0x9aa0a6), cDark = new THREE.Color(0x6d7278);
      for (let i = 0; i < frames.length - 1; i++) {
        for (let j = 0; j < profile.length - 1; j++) {
          const quad = [[i, j], [i, j + 1], [i + 1, j + 1], [i + 1, j]].map(([fi, pj]) => {
            const f = frames[fi], [off, y] = profile[pj];
            return [f.x + f.rx * off, y, f.z + f.rz * off];
          });
          const c = (Math.floor(samples[i] / 10) % 2 === 0) ? cWall : cDark; // segment rings
          for (const v of [quad[0], quad[1], quad[2], quad[0], quad[2], quad[3]]) {
            pos.push(...v); col.push(c.r, c.g, c.b);
          }
        }
      }
      const tubeGeo = new THREE.BufferGeometry();
      tubeGeo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      tubeGeo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
      tubeGeo.computeVertexNormals();
      tunnelGroup.add(new THREE.Mesh(tubeGeo, M.wall));
      // Floor + twin VAL guideways (concrete bed, central rail, side bars).
      tunnelGroup.add(ribbon(s0, s1, -1.8, 16.4, -0.05, M.floor));
      for (const off of [0, -3.6]) {
        tunnelGroup.add(ribbon(s0, s1, off, 2.3, 0.06, M.bed));
        tunnelGroup.add(ribbon(s0, s1, off, 0.5, 0.16, M.rail));
        tunnelGroup.add(ribbon(s0, s1, off - 1.05, 0.18, 0.35, M.rail));
        tunnelGroup.add(ribbon(s0, s1, off + 1.05, 0.18, 0.35, M.rail));
      }
      // Wall lights both sides + cable tray line.
      for (let s = Math.ceil(s0 / 12) * 12; s < s1; s += 12) {
        tunnelGroup.add(orientedBox(s, 5.0, 3.6, 1.6, 0.18, 0.3, M.light));
        tunnelGroup.add(orientedBox(s + 6, -8.6, 3.6, 1.6, 0.18, 0.3, M.light));
      }
      tunnelGroup.add(ribbon(s0, s1, 5.5, 0.35, 2.2, M.rail));
      tunnelGroup.add(ribbon(s0, s1, -9.1, 0.35, 2.2, M.rail));
      // Stations near the window: platform + screen doors + sign, both tracks.
      const savedSnapIdx = snapIdx;
      for (const st of ctx.stops || []) {
        const proj = projectOnShape({ lat: st.lat, lon: st.lon });
        if (!proj || proj.s < s0 + 30 || proj.s > s1 - 30) continue;
        const ss = proj.s;
        for (const side of [1, -1]) {
          const doorOff = side > 0 ? 1.65 : -5.25;   // platform edge line
          const platOff = side > 0 ? 3.6 : -7.15;   // platform slab centre
          for (let ds = -26; ds < 26; ds += 13) {
            tunnelGroup.add(orientedBox(ss + ds + 6.5, platOff, 0.55, 13, 1.1, 3.8, M.platform));
            tunnelGroup.add(orientedBox(ss + ds + 6.5, doorOff, 2.25, 13, 2.3, 0.08, M.glass));
            tunnelGroup.add(orientedBox(ss + ds + 6.5, doorOff, 3.48, 13, 0.16, 0.14, M.frame));
          }
          for (let ds = -26; ds <= 26; ds += 4.33) {
            tunnelGroup.add(orientedBox(ss + ds, doorOff, 2.25, 0.16, 2.3, 0.16, M.frame));
          }
          for (let ds = -19.5; ds <= 19.5; ds += 13) {
            tunnelGroup.add(orientedBox(ss + ds, doorOff, 1.35, 0.5, 0.5, 0.2, M.yellow));
          }
          // brighter station lighting strip
          tunnelGroup.add(orientedBox(ss, platOff, 5.6, 52, 0.15, 0.8, M.light));
          // station name signs facing the track, text fitted to canvas
          const cv = document.createElement("canvas"); cv.width = 2048; cv.height = 160;
          const g = cv.getContext("2d");
          g.fillStyle = "#101418"; g.fillRect(0, 0, 2048, 160);
          g.fillStyle = "#ff0000"; g.fillRect(0, 0, 260, 160);
          g.fillStyle = "#fff"; g.textBaseline = "middle";
          g.font = "800 96px system-ui, sans-serif";
          g.textAlign = "center";
          g.fillText("M1", 130, 84);
          const signName = (st.name || "").replace(/^Metro\s+/i, "");
          let fontPx = 96;
          g.textAlign = "left";
          while (fontPx > 28) {
            g.font = `800 ${fontPx}px system-ui, sans-serif`;
            if (g.measureText(signName).width <= 2048 - 330) break;
            fontPx -= 4;
          }
          g.fillText(signName, 300, 84);
          const tex = new THREE.CanvasTexture(cv);
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
          for (const ds of [-13, 13]) {
            const sign = orientedBox(ss + ds, doorOff + (side > 0 ? 0.35 : -0.35), 4.35, 13, 1.02, 0.1,
              new THREE.MeshBasicMaterial({ map: tex }));
            tunnelGroup.add(sign);
          }
        }
      }
      snapIdx = savedSnapIdx;
      world.add(tunnelGroup);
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
      if (!tunnel) {
        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(pts),
          new THREE.LineBasicMaterial({ color: ctx.color || 0xffd400 }));
        routeGroup.add(line);
      }
      const stopGeo = new THREE.CylinderGeometry(1.1, 1.1, 0.3, 16);
      const stopMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
      const ringMat = new THREE.MeshLambertMaterial({ color: ctx.color || 0xffd400 });
      for (const s of ctx.stops || []) {
        const [x, z] = toMeters(s.lat, s.lon, ref);
        if (Math.abs(x) > 600 || Math.abs(z) > 600) continue;
        const hit = new THREE.Mesh(new THREE.CylinderGeometry(tunnel ? 5 : 3.2, tunnel ? 5 : 3.2, tunnel ? 5 : 2.5, 10),
          new THREE.MeshBasicMaterial({ visible: false }));
        hit.position.set(x, tunnel ? 2.5 : 1.2, z);
        hit.userData.stop = s;
        routeGroup.add(hit);
        if (!tunnel) {
          const disc = new THREE.Mesh(stopGeo, ringMat);
          disc.position.set(x, 0.15, z);
          disc.userData.stop = s;
          const inner = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, 0.34, 16), stopMat);
          inner.position.set(x, 0.17, z);
          inner.userData.stop = s;
          routeGroup.add(disc, inner);
        }
      }
      world.add(routeGroup);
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
        let ox = x, oz = z;
        if (tunnel && v.directionId !== undefined && ctx.directionId !== undefined &&
            v.directionId !== ctx.directionId && Number.isFinite(v.bearing)) {
          // Opposite track: 3.6 m to the left of the followed direction,
          // i.e. to the right of the oncoming train's own heading.
          const br = v.bearing * Math.PI / 180;
          ox += Math.cos(br) * 3.6; oz += Math.sin(br) * 3.6;
        }
        entry.holder.position.set(ox, 0, oz);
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
    if (tunnel) plumbob.scale.multiplyScalar(0.45);
    plumbob.position.y = tunnel ? 4.35 : 7.2;
    if (tunnel) {
      const head = new THREE.SpotLight(0xfff2d8, 260, 90, 0.5, 0.55, 1.6);
      head.position.set(0, 2.6, -8);
      head.target.position.set(0, 0.6, -60);
      vehicleGroup.add(head); vehicleGroup.add(head.target);
      const glow = new THREE.PointLight(0xffe9c4, 60, 42, 1.7);
      glow.position.set(0, 3.4, 0);
      vehicleGroup.add(glow);
    }
    vehicleGroup.add(plumbob);
    let model = null, modelFront = 13; // metres ahead of centre (cab camera)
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
      const bbox = new THREE.Box3().setFromObject(model);
      if (Number.isFinite(bbox.min.z)) modelFront = Math.max(4, -bbox.min.z);
      $(".f3d-loading").remove();
    } catch (err) {
      $(".f3d-loading").textContent = window.I18N.t("f3dModelError", { msg: err.message });
    }

    // --- camera orbit (360) ---
    const cam = { az: null, pol: tunnel ? 1.44 : 1.08, dist: tunnel ? 24 : 42, mode: "chase", azOff: 0, yawOff: 0, pitchOff: 0 }; // az set behind vehicle on first frame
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
        if (tunnel && cam.mode === "cab") {
          // First person: look around from the cab, camera stays put.
          cam.yawOff = Math.max(-0.7, Math.min(0.7, cam.yawOff - (e.clientX - px) * 0.004));
          cam.pitchOff = Math.max(-0.35, Math.min(0.35, cam.pitchOff - (e.clientY - py) * 0.004));
        } else if (tunnel) {
          // Chase only: small look-around allowance behind the train.
          cam.azOff = Math.max(-0.35, Math.min(0.35, cam.azOff - (e.clientX - px) * 0.004));
          cam.pol = Math.min(1.52, Math.max(1.15, cam.pol - (e.clientY - py) * 0.006));
        } else {
          cam.az -= (e.clientX - px) * 0.006;
          cam.pol = Math.min(1.52, Math.max(0.08, cam.pol - (e.clientY - py) * 0.006));
        }
      } else if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (lastPinch && !(tunnel && cam.mode === "cab")) {
          cam.dist = Math.min(tunnel ? 36 : 220, Math.max(tunnel ? 12 : 10, cam.dist * lastPinch / d));
        }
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
      popup.innerHTML = `<button class="f3d-stop-close">✕</button><p>${window.I18N.t("loadingDeparturesShort")}</p>`;
      popup.querySelector(".f3d-stop-close").addEventListener("click", () => { popup.hidden = true; });
      try {
        const html = await ctx.getStopHtml(stop.id);
        if (!popup.hidden) {
          popup.innerHTML = `<button class="f3d-stop-close">✕</button>` + html;
          popup.querySelector(".f3d-stop-close").addEventListener("click", () => { popup.hidden = true; });
        }
      } catch (err) {
        popup.innerHTML = `<button class="f3d-stop-close">✕</button><p>${window.I18N.t("departuresUnavailable")}</p>`;
        popup.querySelector(".f3d-stop-close").addEventListener("click", () => { popup.hidden = true; });
      }
    });
    canvas.addEventListener("pointerup", endPointer);
    canvas.addEventListener("pointercancel", endPointer);
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      if (tunnel && cam.mode === "cab") return; // zoom only in chase
      cam.dist = Math.min(tunnel ? 36 : 220, Math.max(tunnel ? 12 : 10, cam.dist * (e.deltaY > 0 ? 1.12 : 0.89)));
    }, { passive: false });
    overlay.querySelectorAll("[data-cam]").forEach((b) => b.addEventListener("click", () => {
      if (b.dataset.cam === "chase") {
        cam.mode = "chase"; cam.azOff = 0;
        cam.az = tunnel ? -headingRad : headingRad; cam.pol = tunnel ? 1.44 : 1.12; cam.dist = tunnel ? 24 : 40;
      }
      if (b.dataset.cam === "cab") { cam.mode = "cab"; cam.yawOff = 0; cam.pitchOff = 0; }
      if (b.dataset.cam === "side") { cam.az = headingRad + Math.PI / 2; cam.pol = 1.25; cam.dist = 46; }
      if (b.dataset.cam === "top") { cam.pol = 0.12; cam.dist = 90; }
    }));

    // --- live movement with smoothing ---
    let disp = null, headingRad = Number.isFinite(ctx.vehicle.bearing) ? ctx.vehicle.bearing * Math.PI / 180 : 0, headingTarget = null, speedKmh = 0, lastPos = null, lastT = performance.now(), lastFix = null;
    let hudTimer = 0, othersTimer = 0;
    // --- snap to route shape: GPS sources jump around, the road doesn't ---
    const shapeRef = ctx.shape && ctx.shape.length ? { lat: ctx.shape[0][0], lon: ctx.shape[0][1] } : null;
    const shapePts = shapeRef ? ctx.shape.map(([lat, lon]) => toMeters(lat, lon, shapeRef)) : [];
    const shapeCum = [0];
    for (let i = 1; i < shapePts.length; i++) {
      shapeCum.push(shapeCum[i - 1] + Math.hypot(shapePts[i][0] - shapePts[i - 1][0], shapePts[i][1] - shapePts[i - 1][1]));
    }
    let snapIdx = -1, dispS = null;
    function projectOnShape(v) {
      if (shapePts.length < 2) return null;
      const [px, pz] = toMeters(v.lat, v.lon, shapeRef);
      const lo = snapIdx < 0 ? 0 : Math.max(0, snapIdx - 30);
      const hi = snapIdx < 0 ? shapePts.length - 2 : Math.min(shapePts.length - 2, snapIdx + 60);
      let best = null;
      for (let i = lo; i <= hi; i++) {
        const [ax, az] = shapePts[i], [bx, bz] = shapePts[i + 1];
        const abx = bx - ax, abz = bz - az;
        const len2 = abx * abx + abz * abz || 1;
        let t = ((px - ax) * abx + (pz - az) * abz) / len2;
        t = Math.max(0, Math.min(1, t));
        const qx = ax + abx * t, qz = az + abz * t;
        const d = Math.hypot(px - qx, pz - qz);
        if (!best || d < best.d) best = { d, i, s: shapeCum[i] + Math.sqrt(len2) * t, tx: abx, tz: abz };
      }
      if (!best || best.d > 70) return null;
      snapIdx = best.i;
      return best;
    }
    function pointAtS(s) {
      s = Math.max(0, Math.min(shapeCum[shapeCum.length - 1], s));
      let i = snapIdx < 0 ? 0 : snapIdx;
      while (i < shapePts.length - 2 && shapeCum[i + 1] < s) i++;
      while (i > 0 && shapeCum[i] > s) i--;
      const segLen = shapeCum[i + 1] - shapeCum[i] || 1;
      const t = (s - shapeCum[i]) / segLen;
      return [shapePts[i][0] + (shapePts[i + 1][0] - shapePts[i][0]) * t,
              shapePts[i][1] + (shapePts[i + 1][1] - shapePts[i][1]) * t];
    }

    buildTunnel(); buildRoute();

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
          buildTunnel(); buildRoute();
          for (const entry of others.values()) world.remove(entry.holder);
          others.clear();
        }
        let [tx, tz] = toMeters(v.lat, v.lon, ref);
        const fixAge = v.timestamp ? Date.now() / 1000 - v.timestamp : 0;
        const snapped = projectOnShape(v);
        if (snapped) {
          if (dispS === null) dispS = snapped.s;
          let targetS = snapped.s;
          if (fixAge > 2.5 && speedKmh > 4) {
            targetS += Math.min(fixAge - 2.5, 12) * speedKmh / 3.6;
          }
          const ks = 1 - Math.exp(-dt * 1.4);
          dispS += (targetS - dispS) * ks;
          const [sx, sz] = pointAtS(dispS);
          const [ox, oz] = toMeters(ref.lat, ref.lon, shapeRef);
          tx = sx - ox; tz = sz - oz;
          headingTarget = Math.atan2(snapped.tx, -snapped.tz);
        } else if (fixAge > 2.5 && speedKmh > 4) {
          const ahead = Math.min(fixAge - 2.5, 12) * speedKmh / 3.6;
          tx += Math.sin(headingRad) * ahead;
          tz += -Math.cos(headingRad) * ahead;
        }
        if (!disp) { disp = { x: tx, z: tz }; lastPos = { x: tx, z: tz }; }
        const k = 1 - Math.exp(-dt * 1.6); // smooth glide between GPS fixes
        disp.x += (tx - disp.x) * k;
        disp.z += (tz - disp.z) * k;
        const dx = disp.x - lastPos.x, dz = disp.z - lastPos.z;
        const moved = Math.hypot(dx, dz);
        // Speed from real GPS fixes only (display gliding/dead reckoning
        // would otherwise report absurd values), capped to city speeds.
        if (v.timestamp && (!lastFix || v.timestamp > lastFix.t)) {
          if (lastFix && v.timestamp - lastFix.t >= 1) {
            const d = Math.hypot(v.lat - lastFix.lat, v.lon - lastFix.lon) * 111320;
            const kmh = Math.min(90, d / (v.timestamp - lastFix.t) * 3.6);
            speedKmh = speedKmh * 0.5 + kmh * 0.5;
          }
          if (lastFix) {
            const dLat = v.lat - lastFix.lat, dLon = (v.lon - lastFix.lon) * Math.cos(v.lat * Math.PI / 180);
            if (!snapped && Math.hypot(dLat, dLon) * 111320 > 8) {
              headingTarget = Math.atan2(dLon, dLat); // 0 = north, clockwise
            } else if (Number.isFinite(v.bearing) && v.bearing) {
              headingTarget = v.bearing * Math.PI / 180;
            }
          } else if (Number.isFinite(v.bearing) && v.bearing) {
            headingTarget = v.bearing * Math.PI / 180;
            headingRad = headingTarget;
          }
          lastFix = { lat: v.lat, lon: v.lon, t: v.timestamp };
        }
        if (!v.timestamp || Date.now() / 1000 - v.timestamp > 20) speedKmh *= 0.98;
        // Heading only from fix-to-fix travel or the feed bearing, never
        // from display gliding (that made the vehicle circle randomly).
        if (headingTarget !== null) {
          let diff = headingTarget - headingRad;
          while (diff > Math.PI) diff -= 2 * Math.PI;
          while (diff < -Math.PI) diff += 2 * Math.PI;
          headingRad += diff * Math.min(1, dt * 1.8);
        }
        lastPos = { ...disp };
        if (cam.az === null) cam.az = tunnel ? -headingRad : headingRad - 0.65;
      }
      if (disp) {
        vehicleGroup.position.set(disp.x, 0, disp.z);
        plumbob.rotation.y = now / 450;
        plumbob.position.y = (tunnel ? 4.35 : 7.2) + Math.sin(now / 380) * (tunnel ? 0.12 : 0.3);
        vehicleGroup.rotation.y = -headingRad;
        sun.position.set(disp.x + 80, 120, disp.z - 60);
        sun.target.position.set(disp.x, 0, disp.z);
        if (tunnel && cam.mode === "cab") {
          plumbob.visible = false;
          const hx = Math.sin(headingRad), hz = -Math.cos(headingRad);
          const front = Math.max(4, modelFront - 0.6);
          camera.position.set(disp.x + hx * front, 2.6, disp.z + hz * front);
          const look = headingRad + cam.yawOff;
          camera.lookAt(
            camera.position.x + Math.sin(look) * 30,
            2.6 + Math.tan(cam.pitchOff) * 30,
            camera.position.z - Math.cos(look) * 30);
        } else {
          plumbob.visible = true;
          const az = tunnel ? -headingRad + cam.azOff : cam.az;
          const cx = disp.x + cam.dist * Math.sin(cam.pol) * Math.sin(az);
          const cy = tunnel ? Math.min(6.2, cam.dist * Math.cos(cam.pol) + 2)
            : cam.dist * Math.cos(cam.pol) + 2;
          const cz = disp.z + cam.dist * Math.sin(cam.pol) * Math.cos(az);
          camera.position.set(cx, cy, cz);
          camera.lookAt(disp.x, 2, disp.z);
        }
      }
      if (now - othersTimer > (tunnel ? 500 : 2000)) { othersTimer = now; syncOthers(); }
      if (now - hudTimer > 1000) {
        hudTimer = now;
        const info = ctx.getInfo();
        $(".f3d-title").textContent = info.title;
        $(".f3d-sub").textContent = info.sub;
        $(".f3d-speed").textContent = v
          ? window.I18N.t("speedAbout", { n: Math.round(speedKmh) }) +
            (info.stale ? " · " + window.I18N.t("staleData") : "")
          : window.I18N.t("vehicleGone");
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

  // loadModelGlb is shared with the 3D map (map3d.js) so following a
  // vehicle there renders the exact same series model as this overlay.
  window.Follow3D = { open, close, modelFor, loadModelGlb };
})();
