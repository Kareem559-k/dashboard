# Pico Thermal Control: Web Dashboard

A browser dashboard for a temperature controller running on a **Raspberry Pi
Pico 2 W**. The Pico's own MicroPython firmware reads the sensors and drives the
fan and heater. This website only talks to that firmware over Wi-Fi through its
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

The page must be opened over **`http://`** from a computer or phone on the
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
