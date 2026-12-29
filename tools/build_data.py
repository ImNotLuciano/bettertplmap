#!/usr/bin/env python3
"""
Build BetterTPLmap's static data from the official GTT GTFS feed.

Source: https://www.gtt.to.it/open_data/gtt_gtfs.zip
Data source: GTT S.p.A. - Gruppo Torinese Trasporti (https://www.gtt.to.it)
GTT's GTFS licence allows non-commercial use with attribution; the Turin
open-data portal also lists the dataset as CC BY 4.0. This project follows
the stricter reading: non-commercial, attribution everywhere.

Outputs (relative to the site root):
  data/network.json       routes, stops, representative shapes, fleet
  data/routes/<id>.json   today's trips (stop sequences + scheduled times)
                          for one route, loaded on demand by the browser

Run daily (server.py does it automatically when the data is stale):
  python3 tools/build_data.py [--gtfs path-or-url] [--date YYYYMMDD]
"""
import argparse, csv, io, json, math, sys, time, urllib.request, zipfile
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

GTFS_URL = "https://www.gtt.to.it/open_data/gtt_gtfs.zip"
ROOT = Path(__file__).resolve().parent.parent
ROME = ZoneInfo("Europe/Rome")


def rows(z, name):
    return csv.DictReader(io.TextIOWrapper(z.open(name), encoding="utf-8-sig"))


def secs(hms):
    try:
        h, m, s = (int(x) for x in hms.split(":"))
        return h * 3600 + m * 60 + s
    except Exception:
        return None


def simplify(points, tol_m=9.0):
    """Douglas-Peucker in metres (equirectangular approx around Turin)."""
    if len(points) < 3:
        return points
    kx = 111320 * math.cos(math.radians(45.07))
    ky = 110540

    def dist(p, a, b):
        ax, ay, bx, by = a[1] * kx, a[0] * ky, b[1] * kx, b[0] * ky
        px, py = p[1] * kx, p[0] * ky
        dx, dy = bx - ax, by - ay
        if dx == dy == 0:
            return math.hypot(px - ax, py - ay)
        t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
        return math.hypot(px - (ax + t * dx), py - (ay + t * dy))

    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        i, j = stack.pop()
        if j <= i + 1:
            continue
        dmax, kmax = 0.0, -1
        for k in range(i + 1, j):
            d = dist(points[k], points[i], points[j])
            if d > dmax:
                dmax, kmax = d, k
        if dmax > tol_m:
            keep[kmax] = True
            stack += [(i, kmax), (kmax, j)]
    return [p for p, k in zip(points, keep) if k]


def active_services(z, day):
    """service_ids running on a given date, per calendar + calendar_dates."""
    ymd = day.strftime("%Y%m%d")
    dow = day.strftime("%A").lower()
    active = {r["service_id"] for r in rows(z, "calendar.txt")
              if r["start_date"] <= ymd <= r["end_date"] and r[dow] == "1"}
    for r in rows(z, "calendar_dates.txt"):
        if r["date"] == ymd:
            if r["exception_type"] == "1":
                active.add(r["service_id"])
            else:
                active.discard(r["service_id"])
    return active


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--gtfs", default=GTFS_URL, help="GTFS zip path or URL")
    ap.add_argument("--date", help="service date YYYYMMDD (default: today, Europe/Rome)")
    args = ap.parse_args()

    if args.gtfs.startswith("http"):
        cache = ROOT / "tools" / ".cache"
        cache.mkdir(exist_ok=True)
        local = cache / "gtt_gtfs.zip"
        # Retry: a truncated download must never kill the daily rebuild.
        for attempt in range(1, 6):
            try:
                print(f"downloading {args.gtfs} (attempt {attempt}/5) ...", flush=True)
                req = urllib.request.Request(args.gtfs, headers={"User-Agent": "BetterTPLmap data builder (non-commercial)"})
                with urllib.request.urlopen(req, timeout=120) as resp:
                    expected = int(resp.headers.get("Content-Length") or 0)
                    data = resp.read()
                if expected and len(data) != expected:
                    raise IOError(f"truncated download: {len(data)}/{expected} bytes")
                if not zipfile.is_zipfile(io.BytesIO(data)):
                    raise IOError("downloaded file is not a valid zip")
                local.write_bytes(data)
                break
            except Exception as e:
                print(f"download failed: {e}", flush=True)
                if attempt == 5:
                    raise
                time.sleep(10 * attempt)
        gtfs_path = local
    else:
        gtfs_path = Path(args.gtfs)

    today = (datetime.strptime(args.date, "%Y%m%d").date() if args.date
             else datetime.now(ROME).date())
    yesterday = today - timedelta(days=1)
    print(f"building data for {today} (plus after-midnight trips from {yesterday})")

    z = zipfile.ZipFile(gtfs_path)
    feed = next(rows(z, "feed_info.txt"), {})

    routes = {}
    for r in rows(z, "routes.txt"):
        routes[r["route_id"]] = {
            "id": r["route_id"], "short": r["route_short_name"] or r["route_id"],
            "long": r["route_long_name"], "type": int(r["route_type"] or 3),
            "agency": r["agency_id"], "color": (r["route_color"] or "2563eb").lower(),
            "text": (r["route_text_color"] or "ffffff").lower(),
            "sort": int(r["route_sort_order"] or 9999),
        }

    stops = {}
    for r in rows(z, "stops.txt"):
        name = r["stop_name"]
        prefix = f"Fermata {r['stop_code']} - "
        if name.startswith(prefix):
            name = name[len(prefix):]
        stops[r["stop_id"]] = {
            "id": r["stop_id"], "code": r["stop_code"], "name": name.title() if name.isupper() else name,
            "desc": r["stop_desc"], "lat": round(float(r["stop_lat"]), 6),
            "lon": round(float(r["stop_lon"]), 6),
            "wheelchair": r["wheelchair_boarding"] == "1", "routes": [],
        }

    services_today = active_services(z, today)
    services_yday = active_services(z, yesterday)

    trips = {}            # trip_id -> info, only yesterday+today services
    shape_use = Counter()  # (route, direction, shape) among today's trips
    for t in rows(z, "trips.txt"):
        svc = t["service_id"]
        if svc not in services_today and svc not in services_yday:
            continue
        trips[t["trip_id"]] = {
            "route": t["route_id"], "headsign": t["trip_headsign"].title(),
            "dir": int(t["direction_id"] or 0), "shape": t["shape_id"],
            "block": t["block_id"], "wheelchair": t["wheelchair_accessible"] == "1",
            "day": 0 if svc in services_today else -1, "stops": [],
        }
        if svc in services_today:
            shape_use[(t["route_id"], trips[t["trip_id"]]["dir"], t["shape_id"])] += 1

    # One pass over stop_times: fill today's trips, and learn stop->routes
    # from every trip in the feed (not just today's) via a trip->route map.
    all_trip_route = {}
    z2 = zipfile.ZipFile(gtfs_path)
    for t in rows(z2, "trips.txt"):
        all_trip_route[t["trip_id"]] = t["route_id"]
    stop_routes = defaultdict(set)
    for st in rows(z, "stop_times.txt"):
        route = all_trip_route.get(st["trip_id"])
        if route and st["stop_id"] in stops:
            stop_routes[st["stop_id"]].add(route)
        trip = trips.get(st["trip_id"])
        if trip is not None:
            arr, dep = secs(st["arrival_time"]), secs(st["departure_time"])
            if arr is not None:
                trip["stops"].append([int(st["stop_sequence"]), st["stop_id"], arr, dep or arr])

    for stop_id, rset in stop_routes.items():
        stops[stop_id]["routes"] = sorted(rset, key=lambda rid: routes.get(rid, {}).get("sort", 9999))

    # Keep yesterday's trips only if they run past midnight into today.
    trips = {tid: t for tid, t in trips.items()
             if t["stops"] and (t["day"] == 0 or max(s[2] for s in t["stops"]) >= 86400)}
    for t in trips.values():
        t["stops"].sort()

    # Representative shape per route+direction = the most used one today.
    wanted_shapes = {}
    for (route, direction, shape), count in shape_use.items():
        key = (route, direction)
        if key not in wanted_shapes or count > wanted_shapes[key][1]:
            wanted_shapes[key] = (shape, count)
    shape_ids = {shape for shape, _ in wanted_shapes.values()}
    shape_points = defaultdict(list)
    for r in rows(z, "shapes.txt"):
        if r["shape_id"] in shape_ids:
            shape_points[r["shape_id"]].append(
                (int(r["shape_pt_sequence"]), round(float(r["shape_pt_lat"]), 6),
                 round(float(r["shape_pt_lon"]), 6)))
    route_shapes = defaultdict(dict)
    for (route, direction), (shape, _count) in wanted_shapes.items():
        pts = [[lat, lon] for _seq, lat, lon in sorted(shape_points.get(shape, []))]
        if pts:
            route_shapes[route][str(direction)] = simplify(pts)

    # Representative stop sequence per route+direction (longest today trip),
    # used for the direct-trip finder and line stop lists.
    route_sequences = {}
    for t in trips.values():
        if t["day"] != 0:
            continue
        key = (t["route"], t["dir"])
        if key not in route_sequences or len(t["stops"]) > len(route_sequences[key]["stops"]):
            route_sequences[key] = {"headsign": t["headsign"],
                                    "stops": [s[1] for s in t["stops"]]}

    # Fleet: vehicle label -> category name/length/capacity (no plates).
    categories = {}
    try:
        for c in rows(z, "vehicle_categories.txt"):
            categories[c["vehicle_category_id"]] = {
                "name": c["vehicle_category_name"].title(),
                "length": c["vehicle_length"], "capacity": c["max_capacity"],
                "ac": c["ac_availability"] == "1",
            }
    except KeyError:
        pass
    fleet = {}
    try:
        for v in rows(z, "vehicles.txt"):
            cat = categories.get(v["vehicle_category_id"]) or categories.get(v["vehicle_category_id"] + "U")
            if cat:
                fleet[v["label"]] = cat
    except KeyError:
        pass

    meta = {
        "built": datetime.now(ROME).isoformat(timespec="seconds"),
        "service_date": today.strftime("%Y%m%d"),
        "feed_version": feed.get("feed_version", ""),
        "feed_start": feed.get("feed_start_date", ""), "feed_end": feed.get("feed_end_date", ""),
        "source": "Data source: GTT S.p.A. - Gruppo Torinese Trasporti",
        "source_url": "https://www.gtt.to.it",
    }
    network = {
        "meta": meta,
        "routes": sorted(routes.values(), key=lambda r: (r["sort"], r["short"])),
        "stops": sorted(stops.values(), key=lambda s: (len(s["code"]), s["code"])),
        "shapes": dict(route_shapes),
        "sequences": {f"{route}|{d}": v for (route, d), v in route_sequences.items()},
        "fleet": fleet,
    }
    data_dir = ROOT / "data"
    (data_dir / "routes").mkdir(parents=True, exist_ok=True)
    (data_dir / "network.json").write_text(json.dumps(network, ensure_ascii=False, separators=(",", ":")))

    by_route = defaultdict(dict)
    for tid, t in trips.items():
        by_route[t["route"]][tid] = {
            "h": t["headsign"], "d": t["dir"], "day": t["day"], "block": t["block"],
            "w": 1 if t["wheelchair"] else 0, "stops": t["stops"],
        }
    total = 0
    for route_id, route_trips in by_route.items():
        payload = {"meta": meta, "route": route_id, "trips": route_trips}
        path = data_dir / "routes" / f"{route_id}.json"
        path.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")))
        total += path.stat().st_size
    print(f"network.json {(data_dir / 'network.json').stat().st_size / 1e6:.1f} MB, "
          f"{len(by_route)} route files {total / 1e6:.1f} MB total, "
          f"{len(trips)} trips, {len(stops)} stops, feed {meta['feed_version']}")


if __name__ == "__main__":
    sys.exit(main())
