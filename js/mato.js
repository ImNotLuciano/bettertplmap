// MaTO (Muoversi a Torino / 5T) live vehicle positions.
//
// Hand-written minimal MQTT 3.1.1 client over WebSocket — no library.
// The broker publishes one topic per vehicle, "/<line>/<vehicle number>",
// with a JSON array payload: [lat, lon, heading, ?, tripId, direction, ?].
// (Field meanings verified against the live feed, 2026-12-28.)
//
// Note: unlike the GTT GTFS feeds, this broker is not a documented open
// API — it is the feed behind the Muoversi a Torino map. It needs no key
// and accepts any client, but if 5T ever objects, set MATO_ENABLED=false
// in js/config.js and the site falls back to official GTT data only.
(function () {
  "use strict";

  function encodeLength(n) {
    const bytes = [];
    do {
      let digit = n % 128;
      n = Math.floor(n / 128);
      if (n > 0) digit |= 0x80;
      bytes.push(digit);
    } while (n > 0);
    return bytes;
  }
  function encodeString(s) {
    const body = new TextEncoder().encode(s);
    return [body.length >> 8, body.length & 0xff, ...body];
  }
  function packet(type, body) {
    return new Uint8Array([type, ...encodeLength(body.length), ...body]);
  }

  // onVehicle({line, label, lat, lon, bearing, tripId, directionId, receivedAt})
  // onStatus("connecting" | "live" | "down")
  function connect(url, onVehicle, onStatus) {
    let ws = null;
    let buffer = new Uint8Array(0);
    let pingTimer = null;
    let reconnectTimer = null;
    let backoff = 2000;
    let closed = false;

    function send(bytes) {
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(bytes);
    }
    function handlePacket(type, body) {
      if (type === 2) { // CONNACK
        if (body[1] !== 0) { onStatus("down"); ws.close(); return; }
        backoff = 2000;
        send(packet(0x82, [0, 1, ...encodeString("#"), 0])); // SUBSCRIBE #
        onStatus("live");
      } else if (type === 3) { // PUBLISH
        const topicLength = (body[0] << 8) | body[1];
        const topic = new TextDecoder().decode(body.subarray(2, 2 + topicLength));
        const payload = new TextDecoder().decode(body.subarray(2 + topicLength));
        const parts = topic.split("/"); // ["", line, label]
        if (parts.length < 3) return;
        let data;
        try { data = JSON.parse(payload); } catch { return; }
        if (!Array.isArray(data) || data.length < 3) return;
        onVehicle({
          line: parts[1],
          label: parts[2],
          lat: data[0],
          lon: data[1],
          bearing: data[2],
          tripId: data[4] ? String(data[4]) : undefined,
          directionId: data[5],
          receivedAt: Date.now() / 1000,
        });
      }
      // SUBACK (9) and PINGRESP (13) need no action.
    }
    function drain() {
      for (;;) {
        if (buffer.length < 2) return;
        let multiplier = 1, length = 0, pos = 1;
        for (;;) {
          if (pos >= buffer.length) return;
          const digit = buffer[pos++];
          length += (digit & 0x7f) * multiplier;
          if (!(digit & 0x80)) break;
          multiplier *= 128;
        }
        if (buffer.length < pos + length) return;
        const type = buffer[0] >> 4;
        const body = buffer.subarray(pos, pos + length);
        buffer = buffer.subarray(pos + length);
        handlePacket(type, body);
      }
    }
    function open() {
      if (closed) return;
      onStatus("connecting");
      ws = new WebSocket(url, ["mqtt"]);
      ws.binaryType = "arraybuffer";
      ws.onopen = () => {
        const variableHeader = [...encodeString("MQTT"), 4, 0x02, 0, 60];
        const clientId = "bettertplmap-" + Math.random().toString(16).slice(2, 10);
        send(packet(0x10, [...variableHeader, ...encodeString(clientId)]));
        clearInterval(pingTimer);
        pingTimer = setInterval(() => send(packet(0xc0, [])), 30000);
      };
      ws.onmessage = (event) => {
        const chunk = new Uint8Array(event.data);
        const merged = new Uint8Array(buffer.length + chunk.length);
        merged.set(buffer);
        merged.set(chunk, buffer.length);
        buffer = merged;
        drain();
      };
      ws.onclose = () => {
        clearInterval(pingTimer);
        if (closed) return;
        onStatus("down");
        reconnectTimer = setTimeout(open, backoff);
        backoff = Math.min(backoff * 2, 60000);
      };
      ws.onerror = () => { try { ws.close(); } catch { /* already closed */ } };
    }
    open();
    return {
      close() {
        closed = true;
        clearTimeout(reconnectTimer);
        clearInterval(pingTimer);
        if (ws) ws.close();
      },
    };
  }

  window.MaTO = { connect };
})();
