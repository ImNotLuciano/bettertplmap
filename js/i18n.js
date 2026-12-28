// IT/EN translations. Italian is the source/default language.
// Data (stop names, headsigns, GTT alert texts, fleet names) is never translated.
(function () {
  "use strict";
  const DICT = {
    it: {
      metaDescription: "Mappa in tempo reale di bus, tram e metro a Torino. Progetto indipendente, dati aperti GTT.",
      mapAria: "Mappa di Torino con i mezzi in tempo reale",
      brandSub: "Turin edition · mezzi in tempo reale",
      liveBoxTitle: "Mezzi con posizione aggiornata dal feed ufficiale GTT",
      connecting: "connessione…",
      panelAria: "Pannello di ricerca",
      panelHandleAria: "Espandi o riduci il pannello",
      tabLines: "Linee", tabStops: "Fermate", tabVehicles: "Vetture",
      tabTrip: "Percorso", tabAlerts: "Avvisi",
      lineSearchPh: "Cerca linea o destinazione…",
      clearLinesTitle: "Mostra di nuovo tutti i mezzi",
      filterAll: "Tutte", filterTram: "Tram", filterBus: "Bus",
      filterMetro: "Metro", filterExtra: "Extraurbane",
      linesHint: "Tocca una o più linee per seguirle sulla mappa. Senza selezione vedi tutti i mezzi.",
      linesHintSelected: "Stai seguendo le linee selezionate. Tocca ✕ per tornare a tutti i mezzi.",
      stopSearchPh: "Numero palina o nome fermata…",
      nearbyStopsTitle: "Fermate vicino al centro della mappa",
      stopsHint: "Previsioni in tempo reale quando il feed le fornisce, altrimenti orari programmati di oggi.",
      vehicleSearchPh: "Matricola o intervallo, es. 8001 oppure 5000-5053",
      vehiclesHint: "Solo vetture con posizione nel feed in questo momento.",
      tripFrom: "Partenza", tripTo: "Arrivo",
      tripFromPh: "Fermata di partenza…", tripToPh: "Fermata di arrivo…",
      swapTrip: "⇅ Inverti", swapTripTitle: "Inverti partenza e arrivo",
      findTrip: "Cerca collegamenti diretti",
      tripHint: "Prima versione: solo linee dirette senza cambi, con le prossime partenze di oggi.",
      alertSearchPh: "Cerca negli avvisi GTT…",
      alertsHintDefault: "Avvisi dal feed ufficiale GTT.",
      toolsToggleAria: "Apri il menu strumenti",
      basemapLabel: "Sfondo",
      basemapOsm: "Stradale", basemapLight: "Chiaro",
      basemapDark: "Scuro", basemapSatellite: "Satellite",
      railToggle: "Binari", railToggleTitle: "Mostra i binari (OpenRailwayMap)",
      stopsToggle: "Fermate", stopsToggleTitle: "Mostra tutte le fermate",
      locateBtn: "◎ Posizione", locateBtnTitle: "Vai alla mia posizione",
      aboutBtn: "Info", aboutBtnTitle: "Informazioni, fonti e licenze",
      langBtnTitle: "Cambia lingua / Change language",
      closeAria: "Chiudi",
      aboutIntro: "Progetto indipendente e non ufficiale, nato con l'idea di migliorare il servizio di trasporto locale a Torino: seguire bus, tram e metro in tempo reale in modo più chiaro, veloce e divertente. Non è affiliato a GTT.",
      aboutSources: "Fonti dati",
      aboutGtt: "GTFS statico e feed GTFS-Realtime ufficiali (posizioni, previsioni, avvisi). Uso non commerciale, come richiesto dalla licenza GTT.",
      aboutMato: "posizioni in tempo reale via MQTT, unite al feed GTT (vince la posizione più recente). Disattivabile in",
      aboutPhotosLabel: "Foto dei veicoli",
      aboutPhotos: "foto rappresentative della serie da",
      aboutPhotos2: "caricate dal loro sito e accreditate in ogni scheda vettura.",
      aboutMap: "sfondi OpenStreetMap ed Esri; binari © OpenRailwayMap.",
      aboutLeaflet: "Libreria cartografica Leaflet (licenza BSD, inclusa nel pacchetto).",
      aboutAccuracyTitle: "Precisione",
      aboutAccuracy: "Le posizioni arrivano dal feed ufficiale e possono essere in ritardo, imprecise o mancare per alcuni mezzi. Per viaggiare fai sempre riferimento ai canali ufficiali GTT.",
      // dynamic
      typeTram: "Tram", typeMetro: "Metro", typeFunicular: "Funicolare",
      typeExtra: "Extraurbano", typeBus: "Bus", typeTourist: "turistico",
      vehiclesNow: "mezzi ora",
      noVehicleInFeed: "nessun mezzo<br>nel feed",
      noLineFound: "Nessuna linea trovata.",
      removeLineAria: "Togli linea {line}",
      dataMeta: "Dati statici: feed GTT {version} · servizio del {date} · generati il {built}.",
      networkNotFound: "data/network.json non trovato: esegui tools/build_data.py",
      bannerMatoOnly: "Feed GTT non raggiungibile: mostro solo le posizioni MaTO. Previsioni e avvisi possono mancare.",
      bannerFeedDown: "Feed in tempo reale non raggiungibile. Se stai aprendo il sito come file, avvialo con server.py (o imposta il Worker in js/config.js). Mappa e orari programmati restano disponibili.",
      waitingFeed: "in attesa del feed…",
      vehicle: "Vettura {label}",
      vehicleLower: "vettura {label}",
      photoAlt: "Foto della vettura {label}",
      photoSeries: "Foto della serie (vettura {label} non fotografata)",
      photoCredit: "foto",
      outOfService: "fuori servizio",
      lineNotInFeed: "Linea non indicata nel feed",
      lineNotIndicated: "linea non indicata",
      oosNote: "⚠ Nessuna corsa attiva nel feed: probabilmente fuori servizio, in deposito o tra un turno e l'altro.",
      capacity: "capienza {n}",
      airConditioning: "aria condizionata",
      positionAge: "Posizione di {age} s fa",
      positionTimeUnknown: "Orario posizione non indicato",
      staleData: "dato vecchio",
      source: "fonte {source}",
      searchingDestination: "Cerco destinazione e prossima fermata…",
      followVehicle: "Segui questa vettura",
      stopFollowing: "Smetti di seguire",
      follow3d: "🎥 Segui in 3D",
      destination: "Destinazione:",
      nextStop: "Prossima fermata:",
      atTime: "alle {time}",
      onTime: "In orario",
      delayMin: "{n} min di ritardo",
      earlyMin: "{n} min in anticipo",
      feedEstimate: "(stima dal feed)",
      nextShort: "prossima: {stop} {time}",
      stopNotFound: "Fermata non trovata.",
      now: "ora",
      scheduled: "orario programmato",
      noDepartures3h: "Nessuna partenza nelle prossime 3 ore.",
      accessible: "accessibile ♿",
      stale: "vecchio",
      secondsAgo: "{age} s fa",
      noVehicleSearch: "Nessuna vettura nel feed con questa ricerca.",
      noStopFound: "Nessuna fermata trovata.",
      followLineTitle: "Segui la linea",
      loadingDepartures: "Carico le prossime partenze…",
      realtime: "tempo reale",
      rtOnTime: "in orario",
      rtDelay: "ritardo di {n} min",
      rtEarly: "in anticipo di {n} min",
      noDeparturesToday: "Nessuna partenza nelle prossime 3 ore secondo gli orari di oggi.",
      tripChooseStops: "Scegli partenza e arrivo dall'elenco delle fermate (numero palina — nome).",
      tripSameStop: "Partenza e arrivo sono la stessa fermata.",
      tripSearching: "Cerco linee dirette…",
      stopsCount: "{n} fermate",
      aboutMinutes: "circa {n} min",
      nextDepartures: "Prossime partenze:",
      noDirectLine: "Nessuna linea diretta tra queste due fermate. I collegamenti con cambio arrivano in una prossima versione.",
      alertsActive: "{n} avvisi attivi dal feed ufficiale GTT",
      alertsYoursFirst: "prima quelli delle tue linee",
      alertsNone: "Nessun avviso attivo nel feed in questo momento.",
      alertFallback: "Avviso GTT",
      noAlertFound: "Nessun avviso trovato.",
      locationUnavailable: "Posizione non disponibile: controlla i permessi del browser.",
      // follow 3D
      camChase: "Dietro", camSide: "Di lato", camTop: "Dall'alto",
      f3dHint: "Trascina per girare intorno · rotella/pizzico per zoom",
      f3dLoading: "Carico il modello 3D…",
      f3dModelError: "Modello 3D non caricato: {msg}",
      modelNotFound: "modello non trovato",
      loadingDeparturesShort: "Carico le partenze…",
      departuresUnavailable: "Partenze non disponibili.",
      speedAbout: "{n} km/h circa",
      vehicleGone: "Vettura non più nel feed",
    },
    en: {
      metaDescription: "Real-time map of buses, trams and metro in Turin. Independent project, GTT open data.",
      mapAria: "Map of Turin with vehicles in real time",
      brandSub: "Turin edition · live vehicles",
      liveBoxTitle: "Vehicles with an updated position from the official GTT feed",
      connecting: "connecting…",
      panelAria: "Search panel",
      panelHandleAria: "Expand or collapse the panel",
      tabLines: "Lines", tabStops: "Stops", tabVehicles: "Vehicles",
      tabTrip: "Trip", tabAlerts: "Alerts",
      lineSearchPh: "Search line or destination…",
      clearLinesTitle: "Show all vehicles again",
      filterAll: "All", filterTram: "Tram", filterBus: "Bus",
      filterMetro: "Metro", filterExtra: "Suburban",
      linesHint: "Tap one or more lines to follow them on the map. With no selection you see every vehicle.",
      linesHintSelected: "You're following the selected lines. Tap ✕ to go back to all vehicles.",
      stopSearchPh: "Stop number or stop name…",
      nearbyStopsTitle: "Stops near the centre of the map",
      stopsHint: "Real-time predictions when the feed provides them, otherwise today's scheduled times.",
      vehicleSearchPh: "Fleet number or range, e.g. 8001 or 5000-5053",
      vehiclesHint: "Only vehicles with a position in the feed right now.",
      tripFrom: "From", tripTo: "To",
      tripFromPh: "Departure stop…", tripToPh: "Arrival stop…",
      swapTrip: "⇅ Swap", swapTripTitle: "Swap departure and arrival",
      findTrip: "Find direct connections",
      tripHint: "First version: direct lines only, no changes, with today's next departures.",
      alertSearchPh: "Search GTT alerts…",
      alertsHintDefault: "Alerts from the official GTT feed.",
      toolsToggleAria: "Open the tools menu",
      basemapLabel: "Basemap",
      basemapOsm: "Roads", basemapLight: "Light",
      basemapDark: "Dark", basemapSatellite: "Satellite",
      railToggle: "Rails", railToggleTitle: "Show rail tracks (OpenRailwayMap)",
      stopsToggle: "Stops", stopsToggleTitle: "Show all stops",
      locateBtn: "◎ Location", locateBtnTitle: "Go to my location",
      aboutBtn: "Info", aboutBtnTitle: "Information, sources and licences",
      langBtnTitle: "Change language / Cambia lingua",
      closeAria: "Close",
      aboutIntro: "An independent, unofficial project born from the idea of improving local transport in Turin: follow buses, trams and metro in real time in a clearer, faster and more fun way. It is not affiliated with GTT.",
      aboutSources: "Data sources",
      aboutGtt: "official static GTFS and GTFS-Realtime feeds (positions, predictions, alerts). Non-commercial use, as required by the GTT licence.",
      aboutMato: "real-time positions via MQTT, merged with the GTT feed (the freshest position wins). Can be disabled in",
      aboutPhotosLabel: "Vehicle photos",
      aboutPhotos: "representative series photos from",
      aboutPhotos2: "loaded from their site and credited on every vehicle card.",
      aboutMap: "basemaps OpenStreetMap and Esri; rail tracks © OpenRailwayMap.",
      aboutLeaflet: "Leaflet mapping library (BSD licence, included in the package).",
      aboutAccuracyTitle: "Accuracy",
      aboutAccuracy: "Positions come from the official feed and may be delayed, imprecise or missing for some vehicles. For travelling, always rely on official GTT channels.",
      typeTram: "Tram", typeMetro: "Metro", typeFunicular: "Funicular",
      typeExtra: "Suburban", typeBus: "Bus", typeTourist: "tourist",
      vehiclesNow: "vehicles now",
      noVehicleInFeed: "no vehicles<br>in the feed",
      noLineFound: "No lines found.",
      removeLineAria: "Remove line {line}",
      dataMeta: "Static data: GTT feed {version} · service of {date} · generated on {built}.",
      networkNotFound: "data/network.json not found: run tools/build_data.py",
      bannerMatoOnly: "GTT feed unreachable: showing MaTO positions only. Predictions and alerts may be missing.",
      bannerFeedDown: "Real-time feed unreachable. If you're opening the site as a file, start it with server.py (or set the Worker in js/config.js). The map and scheduled times remain available.",
      waitingFeed: "waiting for the feed…",
      vehicle: "Vehicle {label}",
      vehicleLower: "vehicle {label}",
      photoAlt: "Photo of vehicle {label}",
      photoSeries: "Series photo (vehicle {label} not photographed)",
      photoCredit: "photo",
      outOfService: "out of service",
      lineNotInFeed: "Line not shown in the feed",
      lineNotIndicated: "line not shown",
      oosNote: "⚠ No active trip in the feed: probably out of service, in the depot or between shifts.",
      capacity: "capacity {n}",
      airConditioning: "air conditioning",
      positionAge: "Position from {age} s ago",
      positionTimeUnknown: "Position time not shown",
      staleData: "stale data",
      source: "source {source}",
      searchingDestination: "Looking up destination and next stop…",
      followVehicle: "Follow this vehicle",
      stopFollowing: "Stop following",
      follow3d: "🎥 Follow in 3D",
      destination: "Destination:",
      nextStop: "Next stop:",
      atTime: "at {time}",
      onTime: "On time",
      delayMin: "{n} min late",
      earlyMin: "{n} min early",
      feedEstimate: "(feed estimate)",
      nextShort: "next: {stop} {time}",
      stopNotFound: "Stop not found.",
      now: "now",
      scheduled: "scheduled",
      noDepartures3h: "No departures in the next 3 hours.",
      accessible: "accessible ♿",
      stale: "stale",
      secondsAgo: "{age} s ago",
      noVehicleSearch: "No vehicles in the feed match this search.",
      noStopFound: "No stops found.",
      followLineTitle: "Follow the line",
      loadingDepartures: "Loading next departures…",
      realtime: "real time",
      rtOnTime: "on time",
      rtDelay: "{n} min late",
      rtEarly: "{n} min early",
      noDeparturesToday: "No departures in the next 3 hours according to today's timetable.",
      tripChooseStops: "Choose departure and arrival from the stop list (stop number — name).",
      tripSameStop: "Departure and arrival are the same stop.",
      tripSearching: "Looking for direct lines…",
      stopsCount: "{n} stops",
      aboutMinutes: "about {n} min",
      nextDepartures: "Next departures:",
      noDirectLine: "No direct line between these two stops. Connections with a change are coming in a future version.",
      alertsActive: "{n} active alerts from the official GTT feed",
      alertsYoursFirst: "your lines first",
      alertsNone: "No active alerts in the feed right now.",
      alertFallback: "GTT alert",
      noAlertFound: "No alerts found.",
      locationUnavailable: "Location unavailable: check your browser permissions.",
      camChase: "Behind", camSide: "Side", camTop: "Top",
      f3dHint: "Drag to orbit · wheel/pinch to zoom",
      f3dLoading: "Loading the 3D model…",
      f3dModelError: "3D model not loaded: {msg}",
      modelNotFound: "model not found",
      loadingDeparturesShort: "Loading departures…",
      departuresUnavailable: "Departures unavailable.",
      speedAbout: "about {n} km/h",
      vehicleGone: "Vehicle no longer in the feed",
    },
  };

  let lang = "it";
  try {
    const saved = localStorage.getItem("btpl-lang");
    if (saved === "en" || saved === "it") lang = saved;
  } catch (e) { /* storage unavailable */ }

  function t(key, vars) {
    let s = (DICT[lang] && DICT[lang][key]) || DICT.it[key] || key;
    if (vars) for (const [k, v] of Object.entries(vars)) s = s.split("{" + k + "}").join(v);
    return s;
  }

  function applyStatic() {
    document.documentElement.lang = lang;
    const meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute("content", t("metaDescription"));
    document.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t(el.dataset.i18n); });
    document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
      el.setAttribute("placeholder", t(el.dataset.i18nPlaceholder));
    });
    document.querySelectorAll("[data-i18n-title]").forEach((el) => {
      el.setAttribute("title", t(el.dataset.i18nTitle));
    });
    document.querySelectorAll("[data-i18n-aria]").forEach((el) => {
      el.setAttribute("aria-label", t(el.dataset.i18nAria));
    });
    const btn = document.querySelector("#langBtn");
    if (btn) {
      btn.innerHTML = lang === "it"
        ? '<strong>IT</strong> | EN' : 'IT | <strong>EN</strong>';
      btn.setAttribute("title", t("langBtnTitle"));
      btn.setAttribute("aria-label", t("langBtnTitle"));
    }
  }

  function setLang(l) {
    if (l !== "it" && l !== "en") return;
    lang = l;
    try { localStorage.setItem("btpl-lang", lang); } catch (e) { /* ignore */ }
    applyStatic();
    document.dispatchEvent(new CustomEvent("btpl-lang", { detail: lang }));
  }

  window.I18N = {
    get lang() { return lang; },
    t, setLang, applyStatic,
  };

  document.addEventListener("DOMContentLoaded", () => {
    applyStatic();
    const btn = document.querySelector("#langBtn");
    if (btn) btn.addEventListener("click", () => setLang(lang === "it" ? "en" : "it"));
  });
})();
