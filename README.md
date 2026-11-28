# Pico Thermal Control: Web Dashboard

A browser dashboard for a temperature controller running on a **Raspberry Pi
Pico 2 W**. The Pico's own MicroPython firmware reads the sensors and drives the
fan and heater. This website talks to that firmware over Bluetooth LE or Wi-Fi through its
HTTP API.

- **Dashboard**: live temperature, fan/heater state, connection status, last
  update time, ON/OFF controls, and a chart of the readings received this session.
- **Raspberry Pi Settings**: enter the IP/port, then connect, disconnect, test,
  and save. You can also view the device name and firmware version, and remap the
  API routes and JSON keys.
- **System Logs**: connection events, commands, and errors, with filters and export.

No build step and no dependencies: plain HTML, CSS and JavaScript.

## What the website does **not** do

- No sensor reading, no GPIO, no firmware code.
- No fake or simulated readings. If the Pico doesn't answer, it shows **Device Offline**.
- No default IP address. You enter it yourself.

## Files

| File | Purpose |
|---|---|
| `index.html` | Page structure (three views + sidebar) |
| `styles.css` | Dark navy / blue / cyan theme, responsive layout |
| `app.js` | API client, polling, commands, settings, logs |
| `API_CONTRACT.md` | **The endpoints your firmware must implement** |

## Running it

For Wi-Fi mode, the page must be opened over **`http://`** from a computer or phone on the
same network as the Pico. If it is opened over `https://`, the browser blocks
requests to the Pico. Any static file server works:

```bash
cd pico-dashboard
```

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000` (or `http://<this-computer-ip>:8000` from a phone).

Opening `index.html` directly as a file (`file://`) also works in most browsers,
as long as the firmware sends the CORS headers.

## First connection

1. Go to **Raspberry Pi Settings**.
2. Enter the Pico's IP address (e.g. `192.168.1.100`) and port (blank = 80).
3. Press **Test Connection**. It calls the status endpoint once and shows what came back.
4. Press **Connect to Raspberry Pi**. The dashboard starts polling and saves the settings.
5. Optional: tick *Connect automatically* so it reconnects when the page opens.

If your firmware uses different routes or JSON keys, open
**API endpoints & field mapping** on the same page and adjust them. Settings
are stored in the browser's `localStorage`.

## Firmware requirements

See **[API_CONTRACT.md](API_CONTRACT.md)**. In short, the firmware needs:

- `GET /api/status` → `{"temperature": 28.5, "fan": false, "heater": true}`
- `POST /api/fan` and `POST /api/heater` with body `{"state": true|false}`
- `Access-Control-Allow-Origin: *` on every response, and a `204` reply to `OPTIONS`
- Optional: `GET /api/info` → `{"name": "...", "firmware": "..."}`

## Behaviour details

- **Polling**: every *N* s (default 3). While offline it retries with a growing
  delay, up to 30 s. Polling pauses when the tab is hidden.
- **Commands**: buttons are enabled only while connected. After a command the
  dashboard immediately re-reads status, and the buttons and state pills always
  show what the Pico reports, never just what was clicked.
- **Offline**: the last temperature is shown greyed out as "Last known", and
  fan/heater show UNKNOWN until the Pico answers again.
- **Logs**: the last 400 entries are kept in the browser. Turn on "Show every
  status poll" for verbose output.

## NEW: Bluetooth connection (recommended on GitHub Pages)

1. Install the Pico 2 W MicroPython firmware with Bluetooth support in Thonny.
2. Open `pico_ble_test.py` in Thonny and run it. Save on the Pico as `main.py`
   if desired, backing up any existing firmware first.
3. Open the dashboard in Chrome or Edge via HTTPS (GitHub Pages) or
   `http://localhost:8000` for local testing.
4. Open Raspberry Pi Settings, select Bluetooth (BLE), click **Scan & Connect**,
   select PICO_2W in the browser picker, and click Pair/Connect. No IP or
   router is needed. The Pico's LED should light up and the dashboard should
   report Connected. No readings are fabricated; the test firmware leaves
   temperature and both outputs unknown, and output buttons disabled.
5. Optional: enable automatic connection in settings. Reconnection to the
   selected device is attempted during the session; after reload, automatic
   connection requires browser support for `navigator.bluetooth.getDevices()`
   and existing permission. Otherwise scan again. Browsers do not allow
   silently selecting a new Bluetooth device without user interaction.

Wi-Fi / HTTP remains available in the connection method selector. The original
HTTP instructions above apply only to Wi-Fi. For actual sensor and actuator
integration, use the BLE section in API_CONTRACT.md with your real firmware.

## Live camera preview

The Dashboard page now has a camera card with camera selection and explicit start/stop controls. Use Chrome or Edge on HTTPS or localhost (`http://127.0.0.1:8000`). Camera access requires user permission, does not require a Pico connection, and remains local to the browser. No audio, recording or upload is performed. The Vision Model fields are placeholders; the existing temperature card reports the Pico's sensor, not an inferred gauge reading. Before integrating an OpenCV model, stop the browser camera preview to release the device; the final model should capture once and provide its processed video and readings to the dashboard.
