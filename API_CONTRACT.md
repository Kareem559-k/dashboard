# Pico Firmware ⇄ Dashboard API Contract

This document describes the HTTP API that the **Pico 2 W firmware must provide**
for the dashboard to work. The dashboard does not ship any firmware and does not
assume these routes exist. If your firmware uses different routes or JSON keys,
change them in **Raspberry Pi Settings → API endpoints & field mapping**; no
source edits are needed.

All values in the dashboard come from these responses. The dashboard never
invents, caches as "live", or simulates readings.

---

## Transport

| Item | Requirement |
|---|---|
| Protocol | Plain HTTP/1.0 or 1.1 (`http://`) |
| Address | `http://<pico-ip>[:<port>]` entered by the user |
| Encoding | UTF-8 JSON (`Content-Type: application/json` on responses) |
| Timeout | Must answer within the dashboard's timeout (default 4 s) |
| Concurrency | The dashboard sends at most one status poll at a time, plus occasional commands |

### CORS (required)

The dashboard runs in a browser, served from a different origin than the Pico
(for example `http://192.168.1.20:8000` vs `http://192.168.1.100`). Browsers
will block the responses unless the firmware adds these headers to **every**
response, including error responses:

```
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: GET, POST, OPTIONS
Access-Control-Allow-Headers: Content-Type
```

It must also answer the pre-flight request that browsers send before a JSON
`POST`:

```
OPTIONS /api/fan       →  204 No Content  (with the three headers above)
OPTIONS /api/heater    →  204 No Content  (with the three headers above)
```

> If your firmware cannot handle `OPTIONS`, enable **"Send commands as
> text/plain"** in the dashboard settings. Browsers then skip the pre-flight.
> The body is still JSON text, so the firmware should parse the body as
> JSON regardless of the `Content-Type` header. `Access-Control-Allow-Origin`
> is still required.

### HTTPS pages

Browsers block requests from an `https://` page to an `http://` device ("mixed
content"). Serve the dashboard over `http://` on your LAN (see README).

---

## 1. `GET /api/status` (required)

Returns the current measured temperature and the **actual** output states as
known by the firmware (read back from the pins, not just the last command).

**Response `200 OK`**

```json
{
  "temperature": 28.5,
  "fan": false,
  "heater": true,
  "connected": true
}
```

| Field | Type | Required | Meaning |
|---|---|---|---|
| `temperature` | number (°C) | yes | Latest sensor reading. Use `null` if the sensor failed; the dashboard then shows "No reading". |
| `fan` | boolean | yes | Real fan output state. |
| `heater` | boolean | yes | Real heater output state. |
| `connected` | boolean | no | Firmware readiness flag. If `false`, the dashboard shows "Firmware: not ready" and logs a warning. |

Extra fields are ignored. Values are also accepted as `"on"/"off"`,
`"true"/"false"`, `1/0` for booleans and numeric strings for temperature.
Nested keys work via dot notation in the field mapping (e.g. `sensors.t1`).

The dashboard polls this endpoint every *N* seconds (default 3, configurable).
A network error, timeout, non-2xx status or non-JSON body is shown as
**Device Offline**.

---

## 2. `POST /api/fan` (required)

**Request body**

```json
{ "state": true }
```

`true` = turn the fan on, `false` = turn it off.

**Response**: `200 OK`. The body is optional. Recommended:

```json
{ "fan": true }
```

If the body includes the device key (`fan`) or `state`, the dashboard shows
that value right away. Either way it **immediately re-reads `GET /api/status`**
and displays whatever the firmware reports there, so status is always the
source of truth.

**Errors**: return a non-2xx status (e.g. `400` for a malformed body, `409` if
the firmware refuses the change because of a safety interlock). The dashboard
logs the error and keeps showing the real state from `/api/status`.

---

## 3. `POST /api/heater` (required)

Identical to `/api/fan`:

```json
{ "state": false }
```

Recommended response: `{ "heater": false }`.

---

## 4. `GET /api/info` (optional)

Used on the Raspberry Pi Settings page to show device details. If the route
is missing (404) the dashboard shows "Not available". Leave the path empty in
settings to skip it entirely.

**Response `200 OK`**

```json
{
  "name": "Pico-Thermal-01",
  "firmware": "1.0.3",
  "board": "Raspberry Pi Pico 2 W",
  "micropython": "1.24.0",
  "uptime_s": 8231,
  "ip": "192.168.1.100",
  "rssi": -58
}
```

Only `name` and `firmware` are displayed as named fields (keys configurable).
Everything else is shown in the raw-response viewer.

---

## Summary checklist for the firmware

- [ ] HTTP server listening on the configured port (usually 80)
- [ ] `GET /api/status` → JSON with `temperature`, `fan`, `heater`
- [ ] `POST /api/fan` and `POST /api/heater` accept `{"state": bool}`
- [ ] Status reflects real pin states after a command
- [ ] `Access-Control-Allow-Origin: *` on all responses
- [ ] `OPTIONS` pre-flight answered with 204 (or use the text/plain option)
- [ ] Optional: `GET /api/info` with `name` and `firmware`

## Example exchange (curl)

```bash
curl http://192.168.1.100/api/status
```

```bash
curl -X POST -H "Content-Type: application/json" -d '{"state": true}' http://192.168.1.100/api/fan
```

```bash
curl -i -X OPTIONS http://192.168.1.100/api/fan
```

---

## Bluetooth LE alternative (no HTTP or Wi-Fi required)

Use Chrome/Edge on an HTTPS origin or localhost. Scan & Connect opens the
browser's device chooser; a user must select the device at least once.
The Pico advertises the name `PICO_2W` and the service below. All UUIDs use
base `6e40000X-b5a3-f393-e0a9-e50e24dcca9e`:

| X | Purpose | GATT properties | Value |
|---|---|---|---|
| 1 | Primary service | — | — |
| 2 | Command | Write with response | ASCII `FAN_ON`, `FAN_OFF`, `HEATER_ON`, `HEATER_OFF` |
| 3 | Status | Read | UTF-8 JSON, same fields as HTTP status |
| 4 | Info (optional) | Read | UTF-8 JSON, same fields as HTTP info |

Allocate adequate attribute buffers (e.g. 256 bytes for JSON), update status
with real sensor readings and output states. The browser reads status every
configured poll interval and verifies output state after a command. A GATT
write acknowledgment is not proof of a physical output change. If the firmware
reports `connected: false` or an output is unknown, that output is disabled
in the BLE UI. HTTP path settings are internal routing labels in BLE mode;
keep them distinct. BLE is not authenticated by this example. Before using
real hardware, implement local authorization, thermal cutoff, watchdog,
sensor validation, safe boot/disconnect behavior, and an independent physical
safety cutoff. Do not rely on browser availability for safety.

`pico_ble_test.py` exposes the required service for a real connection test.
It deliberately reports null sensor/output values and readiness false; it
lights the onboard LED when connected and never drives the heater or fan.
