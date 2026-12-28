// Minimal Protocol Buffers wire-format decoder + GTFS-Realtime mapping.
//
// Written for BetterTPLmap from the public GTFS-Realtime specification
// (field numbers below are the standard ones). No third-party code: the
// feeds we consume only need varint, length-delimited and 32-bit fields.
(function () {
  "use strict";

  function readVarint(buf, pos) {
    let result = 0n, shift = 0n;
    for (;;) {
      const byte = buf[pos++];
      result |= BigInt(byte & 0x7f) << shift;
      if (!(byte & 0x80)) break;
      shift += 7n;
    }
    return [result, pos];
  }

  // Parse a message into { fieldNumber: [values...] } where a value is
  // { varint: BigInt } | { bytes: Uint8Array } | { float: number }.
  function parseMessage(buf) {
    const out = {};
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let pos = 0;
    while (pos < buf.length) {
      let tag;
      [tag, pos] = readVarint(buf, pos);
      const field = Number(tag >> 3n), wire = Number(tag & 7n);
      let value;
      if (wire === 0) {
        let v;
        [v, pos] = readVarint(buf, pos);
        value = { varint: v };
      } else if (wire === 2) {
        let len;
        [len, pos] = readVarint(buf, pos);
        value = { bytes: buf.subarray(pos, pos + Number(len)) };
        pos += Number(len);
      } else if (wire === 5) {
        value = { float: view.getFloat32(pos, true) };
        pos += 4;
      } else if (wire === 1) {
        value = { float: view.getFloat64(pos, true) };
        pos += 8;
      } else {
        throw new Error("unsupported protobuf wire type " + wire);
      }
      (out[field] = out[field] || []).push(value);
    }
    return out;
  }

  const decoder = new TextDecoder();
  const first = (msg, field) => (msg && msg[field] ? msg[field][0] : undefined);
  const all = (msg, field) => (msg && msg[field] ? msg[field] : []);
  const asInt = (v) => (v === undefined ? undefined : Number(v.varint));
  // GTFS-RT delays are signed int32: a negative delay arrives as a 10-byte
  // varint (two's complement), so it must be sign-extended back, otherwise
  // "-60 seconds" reads as ~1.8e19.
  const asSignedInt = (v) =>
    (v === undefined ? undefined : Number(BigInt.asIntN(32, v.varint)));
  const asFloat = (v) => (v === undefined ? undefined : v.float);
  const asText = (v) => (v === undefined ? undefined : decoder.decode(v.bytes));
  const asMsg = (v) => (v === undefined ? undefined : parseMessage(v.bytes));

  function tripDescriptor(v) {
    const m = asMsg(v);
    if (!m) return {};
    return {
      tripId: asText(first(m, 1)),
      startTime: asText(first(m, 2)),
      startDate: asText(first(m, 3)),
      scheduleRelationship: asInt(first(m, 4)),
      routeId: asText(first(m, 5)),
      directionId: asInt(first(m, 6)),
    };
  }

  function vehicleDescriptor(v) {
    const m = asMsg(v);
    if (!m) return {};
    // Field 3 is the licence plate: present in the feed, never displayed.
    return { id: asText(first(m, 1)), label: asText(first(m, 2)) };
  }

  function translated(v) {
    const m = asMsg(v);
    if (!m) return "";
    const options = all(m, 1).map((t) => {
      const tm = asMsg(t);
      return { text: asText(first(tm, 1)) || "", lang: asText(first(tm, 2)) || "" };
    });
    return (options.find((o) => o.lang.startsWith("it")) || options[0] || {}).text || "";
  }

  function decodeVehiclePositions(buf) {
    const feed = parseMessage(buf);
    const header = asMsg(first(feed, 1)) || {};
    const vehicles = all(feed, 2).map((entityValue) => {
      const entity = asMsg(entityValue);
      const vp = asMsg(first(entity, 4));
      if (!vp) return null;
      const position = asMsg(first(vp, 2)) || {};
      const trip = tripDescriptor(first(vp, 1));
      const vehicle = vehicleDescriptor(first(vp, 8));
      return {
        entityId: asText(first(entity, 1)),
        routeId: trip.routeId,
        tripId: trip.tripId,
        directionId: trip.directionId,
        lat: asFloat(first(position, 1)),
        lon: asFloat(first(position, 2)),
        bearing: asFloat(first(position, 3)),
        speed: asFloat(first(position, 5)),
        currentStopSequence: asInt(first(vp, 3)),
        currentStatus: asInt(first(vp, 4)),
        timestamp: asInt(first(vp, 5)),
        stopId: asText(first(vp, 7)),
        vehicleId: vehicle.id,
        label: vehicle.label || vehicle.id,
      };
    }).filter((v) => v && Number.isFinite(v.lat) && Number.isFinite(v.lon));
    return { timestamp: asInt(first(header, 3)), vehicles };
  }

  function stopTimeEvent(v) {
    const m = asMsg(v);
    if (!m) return {};
    return { delay: asSignedInt(first(m, 1)), time: asInt(first(m, 2)) };
  }

  function decodeTripUpdates(buf) {
    const feed = parseMessage(buf);
    const header = asMsg(first(feed, 1)) || {};
    const updates = all(feed, 2).map((entityValue) => {
      const entity = asMsg(entityValue);
      const tu = asMsg(first(entity, 3));
      if (!tu) return null;
      const trip = tripDescriptor(first(tu, 1));
      const vehicle = vehicleDescriptor(first(tu, 3));
      return {
        tripId: trip.tripId,
        routeId: trip.routeId,
        startDate: trip.startDate,
        directionId: trip.directionId,
        vehicleId: vehicle.id,
        label: vehicle.label || vehicle.id,
        timestamp: asInt(first(tu, 4)),
        delay: asSignedInt(first(tu, 5)),
        stops: all(tu, 2).map((stuValue) => {
          const stu = asMsg(stuValue);
          return {
            sequence: asInt(first(stu, 1)),
            arrival: stopTimeEvent(first(stu, 2)),
            departure: stopTimeEvent(first(stu, 3)),
            stopId: asText(first(stu, 4)),
            scheduleRelationship: asInt(first(stu, 5)),
          };
        }),
      };
    }).filter(Boolean);
    return { timestamp: asInt(first(header, 3)), updates };
  }

  function decodeAlerts(buf) {
    const feed = parseMessage(buf);
    const header = asMsg(first(feed, 1)) || {};
    const alerts = all(feed, 2).map((entityValue) => {
      const entity = asMsg(entityValue);
      const alert = asMsg(first(entity, 5));
      if (!alert) return null;
      const periods = all(alert, 1).map((p) => {
        const pm = asMsg(p);
        return { start: asInt(first(pm, 1)), end: asInt(first(pm, 2)) };
      });
      const informed = all(alert, 5).map((ie) => {
        const m = asMsg(ie);
        return {
          agencyId: asText(first(m, 1)),
          routeId: asText(first(m, 2)),
          routeType: asInt(first(m, 3)),
          stopId: asText(first(m, 5)),
        };
      });
      return {
        id: asText(first(entity, 1)),
        periods,
        routeIds: [...new Set(informed.map((i) => i.routeId).filter(Boolean))],
        stopIds: [...new Set(informed.map((i) => i.stopId).filter(Boolean))],
        cause: asInt(first(alert, 6)),
        effect: asInt(first(alert, 7)),
        header: translated(first(alert, 10)),
        description: translated(first(alert, 11)),
        severity: asInt(first(alert, 14)),
      };
    }).filter(Boolean);
    return { timestamp: asInt(first(header, 3)), alerts };
  }

  window.GtfsRt = { decodeVehiclePositions, decodeTripUpdates, decodeAlerts };
})();
