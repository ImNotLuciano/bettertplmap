// Vehicle photos by fleet series, from tplitalia.it series pages:
//   Autobus:     https://www.tplitalia.it/GTT/GTT-Autobus.php
//   Autosnodati: https://www.tplitalia.it/GTT/GTT-Autosnodati.php
//   Tram:        https://www.tplitalia.it/GTT/GTT-Tram.php
//   Ex Ca.Nova:  https://www.tplitalia.it/GTT/GTT-AutobusExCanova.php
// Each entry is a representative photo of that series (not necessarily the
// exact vehicle), hotlinked from tplitalia.it with credit in the popup.
// Entry: [minMatricola, maxMatricola, suffix, imagePathWithoutSize]
// imagePathWithoutSize + "-800.jpg" is the large photo, "-120.jpg" the thumb.
(function () {
  "use strict";
  const BASE = "https://www.tplitalia.it/GTT/";
  const U = "AutobusUrbSub/", I = "AutobusInterurb/", A = "AutosnodUrbSub/";

  const BUS = [
    [1, 23, "E", U + "01E-23E/23E-01"], [30, 49, "E", U + "30E-49E/41E-02"],
    [50, 58, "E", U + "50E-57E/50E-01"], [59, 59, "E", U + "30E-49E/41E-02"],
    [60, 88, "E", U + "60E-81E/63E-01"],
    [85, 89, "", U + "85-89/85-01"], [100, 103, "", U + "100-103/100-103"],
    [110, 115, "", U + "110-115/115-01"],
    [1001, 1006, "", U + "1001-1006/1003-02"], [1007, 1008, "", U + "1007-1008/1007-01"],
    [1009, 1010, "", U + "1009-1010/1010-01"], [1011, 1013, "", U + "1011-1013/1011-01"],
    [1014, 1016, "", U + "1014-1016/1014-02"], [1110, 1115, "", U + "1110-1115/1111-01"],
    [1450, 1469, "", U + "1450-1469/1463-01"], [1500, 1599, "", U + "1500-1599/1577-01"],
    [1700, 1756, "", U + "1700-1756/1750-01"], [1757, 1782, "", U + "1757-1782/1777-01"],
    [1783, 1851, "", U + "1783-1851/1815-01"], [1860, 1904, "", U + "1860-1904/1901-01"],
    [2000, 2047, "", U + "2000-2047/2041-01"], [2048, 2067, "", U + "2048-2067/2050-01"],
    [2068, 2117, "", U + "2068-2117/2115-01"], [2150, 2268, "", U + "2150-2268/2171-01"],
    [2300, 2349, "", U + "2300-2349/2312-02"], [2400, 2447, "", U + "2400-2439/2415-01"],
    [2500, 2599, "", U + "2500-2599/2522-01"], [2600, 2699, "", U + "2600-2699/2603-02"],
    [2700, 2787, "", U + "2700-2787/2715-01"], [3000, 3099, "", U + "3000-3099/3054-01"],
    [3300, 3380, "", U + "3300-3380/3300-02"], [3400, 3440, "", U + "3400-3439/3420-01"],
    [9000, 9059, "", U + "9000-9059/9038-01"], [9060, 9119, "", U + "9060-9119/9109-01"],
    [9120, 9121, "", U + "9120-9121/9121-01"], [9200, 9261, "", U + "9200-9261/9206-9210"],
    [9400, 9535, "", U + "9400-9535/9415-02"],
    // New Citymood batch 7100-7167 (same model as 9200-9261; tplitalia
    // gallery not published yet, exact folder guessed for when it appears)
    [7100, 7167, "", U + "9200-9261/9206-9210"],
    // suburban
    [1100, 1114, "", U + "1100-1114/1102-01"], [1115, 1124, "", U + "1115-1124/1123-01"],
    [1150, 1168, "", U + "1150-1168/1152-01"], [1170, 1189, "", U + "1170-1189/1178-03"],
    [1190, 1219, "", U + "1190-1219/1203-01"], [1220, 1279, "", U + "1220-1279/1231-02"],
  ];
  const INTERURBAN = [
    [80, 81, "", I + "80-81/80-01"], [104, 105, "", I + "104-105/105-01"],
    [205, 209, "", I + "205-209/205-01"], [221, 229, "", I + "221-229/225-01"],
    [230, 241, "", I + "230-241/240-02"], [310, 310, "", I + "310/310-01"],
    [312, 312, "", I + "312/312-01"], [320, 365, "", I + "320-365/338-03"],
    [366, 406, "", I + "366-406/395-01"], [451, 457, "", I + "451-457/457-02"],
    [458, 478, "", I + "458-478/461-01"], [479, 482, "", I + "479-482/482-01"],
    [500, 502, "", I + "500-502/501-03"], [567, 587, "", I + "567-587/579-02"],
    [588, 600, "", I + "588-600/600-02"], [601, 650, "", I + "601-650/622-612"],
    [651, 692, "", I + "651-692/680-01"], [710, 740, "", I + "710-740/735-01"],
    [741, 750, "", I + "741-750/748-01"], [751, 782, "", I + "751-782/781-02"],
    [810, 816, "", I + "567-587/579-02"], [821, 822, "", I + "821-822/821-04"],
    [823, 826, "", I + "823-826/824-01"], [960, 976, "", I + "960-976/971-01"],
    [4000, 4099, "", I + "4000-4099/4076-01"],
  ];
  const ARTICULATED = [
    [700, 720, "", A + "700-720/701-01"], [750, 789, "", A + "750-789/758-01"],
    [790, 797, "", A + "790-797/792-01"], [800, 874, "", A + "800-874/801-02"],
    [900, 929, "", A + "900-929/925-01"], [930, 989, "", A + "930-989/967-01"],
    [990, 1014, "", A + "990-1014/1008-01"], [1020, 1089, "", A + "1020-1089/1042-01"],
    [1280, 1306, "", A + "1280-1306/1306-01"], [1310, 1313, "", A + "1310-1313/1312-01"],
    [1350, 1396, "", A + "1350-1383/1364-03"],
    [9300, 9318, "", A + "9300-9318/9304-01"], [9320, 9356, "", A + "9320-9356/9325-01"],
    [9600, 9662, "", A + "9600-9661/9606-01"], [9699, 9699, "", A + "9600-9661/9606-01"],
    [9700, 9727, "", A + "9700-9727/9712-01"],
  ];
  const T = "TramUrbani/", C = "AutobusExCanova/";
  const TRAM = [
    [2800, 2857, "", T + "2801-2857/2801-01"], [2858, 2902, "", T + "2858-2902/2870-01"],
    [5000, 5053, "", T + "5000-5053/5030-02"], [6000, 6005, "", T + "6000-6005/6002-01"],
    [6006, 6056, "", T + "6006-6054/6014-01"], [8001, 8070, "", T + "8000-8030/8001-01"],
  ];
  // Ex Ca.Nova: gallery by single matricola (GTT adds suffix V in the feed).
  // 213, 215, 462 are in the gallery but their files do not resolve; omitted.
  const EXCANOVA = [
    206, 306, 339, 346, 364, 399, 407, 408, 456, 457, 458, 459, 460,
    463, 465, 801, 809, 812, 863, 887, 912, 918, 919, 920, 922, 923, 947,
    949, 951, 952,
  ].map((n) => [n, n, "", C + n + "-01"]);

  function findIn(list, num, suffix) {
    let hit = null;
    for (const [min, max, suf, path] of list) {
      if (num >= min && num <= max && suf === suffix) hit = path;
    }
    return hit;
  }

  // label: matricola as in the feed ("1390", "41E", "123V").
  // kind: "tram" | "articulated" | "interurban" | "bus"
  function photoFor(label, kind) {
    const m = String(label || "").trim().toUpperCase().match(/^(\d+)([A-Z])?$/);
    if (!m) return null;
    const num = parseInt(m[1], 10), suffix = m[2] || "";
    let path = null, page = "GTT-Autobus.php";
    if (suffix === "V") { path = findIn(EXCANOVA, num, ""); page = "GTT-AutobusExCanova.php"; }
    else if (kind === "tram") { path = findIn(TRAM, num, suffix); page = "GTT-Tram.php"; }
    else if (kind === "articulated") { path = findIn(ARTICULATED, num, suffix); page = "GTT-Autosnodati.php"; }
    else if (kind === "interurban") {
      path = findIn(INTERURBAN, num, suffix) || findIn(BUS, num, suffix);
    } else {
      path = findIn(BUS, num, suffix) || findIn(INTERURBAN, num, suffix);
    }
    if (!path) return null;
    // Exact photo of this very vehicle: tplitalia galleries name files
    // <matricola>-01-800.jpg inside the series folder. Not every vehicle
    // has been photographed, so callers fall back to the series photo.
    const dir = path.slice(0, path.lastIndexOf("/") + 1);
    const exactBase = suffix === "V" ? path : dir + num + suffix + "-01";
    return {
      exactLarge: BASE + exactBase + "-800.jpg",
      exactThumb: BASE + exactBase + "-120.jpg",
      large: BASE + path + "-800.jpg",
      thumb: BASE + path + "-120.jpg",
      page: BASE + page,
    };
  }

  window.VehiclePhotos = { photoFor };
})();
