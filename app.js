/*
 * Pico Thermal Control — frontend only.
 *
 * This file never reads sensors or touches GPIO. Every value shown comes from
 * the Pico's HTTP or BLE API, and every fan/heater command is sent to that API.
 * Nothing is simulated: if the Pico does not answer, the UI says so.
 */
(() => {
  'use strict';

  // ------------------------------------------------------------------
  // Config
  // ------------------------------------------------------------------
  const STORAGE_CONFIG = 'picoDashboard.config.v1';
  const STORAGE_LOGS = 'picoDashboard.logs.v1';
  const MAX_LOGS = 400;
  const MAX_HISTORY = 120;

  const DEFAULT_CONFIG = Object.freeze({
    transport: 'ble',
    bleId: '',
    host: '',              // intentionally empty: never assume an IP
    port: '',
    pollInterval: 3,       // seconds
    timeout: 4,            // seconds
    autoConnect: false,
    statusPath: '/api/status',
    infoPath: '/api/info',
    fanPath: '/api/fan',
    heaterPath: '/api/heater',
    tempKey: 'temperature',
    fanKey: 'fan',
    heaterKey: 'heater',
    stateKey: 'state',
    nameKey: 'name',
    fwKey: 'firmware',
    simpleCors: false,
  });

  function safeStorageGet(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  }
  function safeStorageSet(key, value) {
    try { localStorage.setItem(key, value); return true; } catch { return false; }
  }

  function loadConfig() {
    const raw = safeStorageGet(STORAGE_CONFIG);
    if (!raw) return { ...DEFAULT_CONFIG };
    try { return { ...DEFAULT_CONFIG, ...JSON.parse(raw) }; }
    catch { return { ...DEFAULT_CONFIG }; }
  }

  let config = loadConfig();

  // ------------------------------------------------------------------
  // Runtime state
  // ------------------------------------------------------------------
  const state = {
    conn: 'idle',          // idle | connecting | online | offline
    wantConnected: false,  // user pressed Connect and not Disconnect
    pollTimer: null,
    pollInFlight: null,    // generation id of the poll currently running
    gen: 0,                // bumped on every connect/disconnect
    failures: 0,
    temperature: null,
    fan: null,             // true | false | null (unknown)
    heater: null,
    deviceFlag: undefined, // value of "connected" reported by the firmware, if any
    lastUpdate: null,
    latency: null,
    lastError: '',
    history: [],
    pending: { fan: false, heater: false },
    info: null,
  };

  // ------------------------------------------------------------------
  // DOM helpers
  // ------------------------------------------------------------------
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const el = {
    sidebar: $('#sidebar'), scrim: $('#scrim'), menuBtn: $('#menuBtn'),
    pageTitle: $('#pageTitle'),
    sidebarStatus: $('#sidebarStatus'), sidebarTarget: $('#sidebarTarget'),
    topbarStatus: $('#topbarStatus'),
    offlineBanner: $('#offlineBanner'), offlineReason: $('#offlineReason'),
    setupBanner: $('#setupBanner'),
    tempValue: $('#tempValue'), tempChip: $('#tempChip'),
    sparkline: $('#sparkline'), sparkRange: $('#sparkRange'), sparkCount: $('#sparkCount'),
    fanCard: $('#fanCard'), fanState: $('#fanState'),
    heaterCard: $('#heaterCard'), heaterState: $('#heaterState'),
    connStatusBig: $('#connStatusBig'), connStatusSettings: $('#connStatusSettings'),
    dashTarget: $('#dashTarget'), lastUpdate: $('#lastUpdate'), latency: $('#latency'), pollInfo: $('#pollInfo'),
    form: $('#settingsForm'), hostError: $('#hostError'), settingsMsg: $('#settingsMsg'),
    connectBtn: $('#connectBtn'), disconnectBtn: $('#disconnectBtn'), testBtn: $('#testBtn'),
    setBaseUrl: $('#setBaseUrl'), lastTest: $('#lastTest'),
    infoName: $('#infoName'), infoFw: $('#infoFw'), infoRaw: $('#infoRaw'), infoRawWrap: $('#infoRawWrap'),
    refreshInfoBtn: $('#refreshInfoBtn'),
    logList: $('#logList'), logEmpty: $('#logEmpty'), logPolls: $('#logPolls'),
    logErrorBadge: $('#logErrorBadge'),
  };

  const fields = {
    transport: $('#cfgTransport'), host: $('#cfgHost'), port: $('#cfgPort'),
    pollInterval: $('#cfgInterval'), timeout: $('#cfgTimeout'),
    autoConnect: $('#cfgAutoConnect'),
    statusPath: $('#cfgStatusPath'), infoPath: $('#cfgInfoPath'),
    fanPath: $('#cfgFanPath'), heaterPath: $('#cfgHeaterPath'),
    tempKey: $('#cfgTempKey'), fanKey: $('#cfgFanKey'), heaterKey: $('#cfgHeaterKey'),
    stateKey: $('#cfgStateKey'), nameKey: $('#cfgNameKey'), fwKey: $('#cfgFwKey'),
    simpleCors: $('#cfgSimpleCors'),
  };

  // ------------------------------------------------------------------
  // Logging
  // ------------------------------------------------------------------
  let logs = [];
  let logFilter = 'all';
  let unseenErrors = 0;
  try { logs = JSON.parse(safeStorageGet(STORAGE_LOGS) || '[]'); if (!Array.isArray(logs)) logs = []; }
  catch { logs = []; }

  let logSaveTimer = null;
  function persistLogs() {
    clearTimeout(logSaveTimer);
    logSaveTimer = setTimeout(() => safeStorageSet(STORAGE_LOGS, JSON.stringify(logs.slice(-MAX_LOGS))), 400);
  }

  function log(level, msg, detail) {
    const entry = { ts: Date.now(), level, msg, detail: detail ? String(detail) : '' };
    logs.push(entry);
    if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
    persistLogs();
    if (level === 'error' && currentRoute() !== 'logs') {
      unseenErrors++;
      updateErrorBadge();
    }
    if (currentRoute() === 'logs') renderLogs();
  }

  function updateErrorBadge() {
    el.logErrorBadge.hidden = unseenErrors === 0;
    el.logErrorBadge.textContent = unseenErrors > 99 ? '99+' : String(unseenErrors);
  }

  function fmtTime(ts, withDate = false) {
    const d = new Date(ts);
    const t = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    return withDate ? `${d.toLocaleDateString()} ${t}` : t;
  }

  function renderLogs() {
    const list = logs.filter(l => logFilter === 'all' || l.level === logFilter).slice().reverse();
    el.logEmpty.hidden = list.length > 0;
    const frag = document.createDocumentFragment();
    for (const l of list) {
      const li = document.createElement('li');
      li.className = `log-${l.level}`;
      const time = document.createElement('span'); time.className = 'log-time'; time.textContent = fmtTime(l.ts);
      time.title = new Date(l.ts).toString();
      const lvl = document.createElement('span'); lvl.className = 'log-level'; lvl.textContent = l.level;
      const msg = document.createElement('span'); msg.className = 'log-msg'; msg.textContent = l.msg;
      if (l.detail) {
        const d = document.createElement('span'); d.className = 'log-detail'; d.textContent = l.detail;
        msg.appendChild(d);
      }
      li.append(time, lvl, msg);
      frag.appendChild(li);
    }
    el.logList.replaceChildren(frag);
  }

  // ------------------------------------------------------------------
  // URL + validation
  // ------------------------------------------------------------------
  function normaliseHost(input) {
    let h = String(input || '').trim();
    h = h.replace(/^[a-z]+:\/\//i, '');   // drop scheme if pasted
    h = h.replace(/\/.*$/, '');           // drop any path
    return h;
  }

  function splitHostPort(h) {
    // allow "192.168.1.100:8080" typed in the host field
    const m = h.match(/^([^:]+):(\d{1,5})$/);
    return m ? { host: m[1], port: m[2] } : { host: h, port: '' };
  }

  function validateHost(h) {
    if (!h) return 'Enter the IP address or hostname of your Pico.';
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
    const m = h.match(ipv4);
    if (m) {
      if (m.slice(1).some(o => Number(o) > 255)) return 'Each part of an IPv4 address must be between 0 and 255.';
      return '';
    }
    if (/^\d+(\.\d+)*$/.test(h)) return 'That does not look like a valid IPv4 address (expected four numbers, e.g. 192.168.1.100).';
    if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(h)) {
      return 'Use an IPv4 address (192.168.1.100) or a hostname (pico.local).';
    }
    return '';
  }

  function validatePort(p) {
    if (p === '' || p == null) return '';
    const n = Number(p);
    if (!Number.isInteger(n) || n < 1 || n > 65535) return 'Port must be a whole number between 1 and 65535.';
    return '';
  }

  function normalisePath(p, fallback) {
    let s = String(p ?? '').trim();
    if (!s) return fallback;
    if (!s.startsWith('/')) s = '/' + s;
    return s;
  }

  function baseUrl(cfg = config) {
    if (cfg.transport === 'ble') return 'Bluetooth: ' + (bleDevice?.name || 'PICO_2W');
    if (!cfg.host) return '';
    const port = cfg.port && String(cfg.port) !== '80' ? `:${cfg.port}` : '';
    return `http://${cfg.host}${port}`;
  }

  // ------------------------------------------------------------------
  // HTTP
  // ------------------------------------------------------------------
  class ApiError extends Error {
    constructor(message, kind, status) { super(message); this.kind = kind; this.status = status; }
  }

  const BLE = Object.freeze({
    service: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
    command: '6e400002-b5a3-f393-e0a9-e50e24dcca9e',
    status: '6e400003-b5a3-f393-e0a9-e50e24dcca9e',
    info: '6e400004-b5a3-f393-e0a9-e50e24dcca9e',
  });
  let bleDevice = null, bleChars = null, bleQueue = Promise.resolve();
  let bleBusy = false;
  const decoder = new TextDecoder(), encoder = new TextEncoder();

  function onBleDisconnected(event) {
    if (event.target !== bleDevice) return;
    bleChars = null;
    if (config.transport === 'ble' && state.wantConnected) {
      setConn('offline', 'Bluetooth disconnected. Retrying the selected Pico…');
      schedulePoll();
    }
  }
  function releaseBle() {
    if (bleDevice) {
      bleDevice.removeEventListener('gattserverdisconnected', onBleDisconnected);
      if (bleDevice.gatt.connected) bleDevice.gatt.disconnect();
    }
    bleDevice = null; bleChars = null;
  }
  function adoptBle(device) {
    releaseBle();
    bleDevice = device;
    device.addEventListener('gattserverdisconnected', onBleDisconnected);
  }
  async function ensureBle(gen) {
    const device = bleDevice;
    if (!device) throw new ApiError('Press Scan & Connect and choose your Pico first.', 'ble');
    if (gen !== state.gen) throw new ApiError('Connection changed', 'ble');
    if (device.gatt.connected && bleChars) return bleChars;
    try {
      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(BLE.service);
      const status = await service.getCharacteristic(BLE.status);
      const command = await service.getCharacteristic(BLE.command);
      let info = null;
      try { info = await service.getCharacteristic(BLE.info); } catch { /* optional */ }
      if (gen !== state.gen || device !== bleDevice) throw new Error('Connection changed');
      bleChars = { status, command, info };
      return bleChars;
    } catch (err) {
      if (device === bleDevice) bleChars = null;
      if (device.gatt.connected && (device !== bleDevice || gen === state.gen)) device.gatt.disconnect();
      throw new ApiError('BLE connection/service unavailable. Check Pico firmware and range. ' + err.message, 'ble');
    }
  }
  async function readBleJSON(characteristic) {
    const value = await characteristic.readValue();
    const text = decoder.decode(value);
    try { return { json: JSON.parse(text), text }; }
    catch { throw new ApiError('Pico returned invalid BLE JSON.', 'parse'); }
  }
  function bleRequest(cfg, method, path, body) {
    const gen = state.gen;
    const device = bleDevice;
    const run = async () => {
      if (gen !== state.gen || device !== bleDevice) throw new ApiError('Connection changed', 'ble');
      const t0 = performance.now();
      const chars = await ensureBle(gen);
      let result;
      if (method === 'GET' && path === cfg.statusPath) result = await readBleJSON(chars.status);
      else if (method === 'GET' && path === cfg.infoPath) {
        if (!chars.info) throw new ApiError('No BLE info characteristic', 'http', 404);
        result = await readBleJSON(chars.info);
      } else if (method === 'POST' && (path === cfg.fanPath || path === cfg.heaterPath)) {
        const key = path === cfg.fanPath ? cfg.fanKey : cfg.heaterKey;
        const target = path === cfg.fanPath ? 'FAN' : 'HEATER';
        const on = body[cfg.stateKey];
        if (gen !== state.gen || device !== bleDevice) throw new ApiError('Connection changed', 'ble');
        const bytes = encoder.encode(target + (on ? '_ON' : '_OFF'));
        if (chars.command.writeValueWithResponse) await chars.command.writeValueWithResponse(bytes);
        else await chars.command.writeValue(bytes);
        // The GATT write acknowledgement is not proof that the hardware changed.
        for (let i = 0; i < 4; i++) {
          if (gen !== state.gen || device !== bleDevice) throw new ApiError('Connection changed', 'ble');
          await new Promise(resolve => setTimeout(resolve, 150));
          result = await readBleJSON(chars.status);
          if (toBool(getPath(result.json, key)) === on && result.json.connected !== false) break;
        }
        if (toBool(getPath(result.json, key)) !== on || result.json.connected === false)
          throw new ApiError('Pico did not confirm the requested output state.', 'ble');
      } else throw new ApiError('Unsupported BLE operation', 'ble');
      if (gen !== state.gen || device !== bleDevice) throw new ApiError('Connection changed', 'ble');
      return { ...result, latency: Math.round(performance.now() - t0), status: 200 };
    };
    const work = bleQueue.then(run);
    bleQueue = work.catch(() => {});
    return work;
  }

  async function scanBluetooth() {
    if (bleBusy) return;
    if (!window.isSecureContext || !navigator.bluetooth) {
      showMsg('err', 'Web Bluetooth needs Chrome or Edge on HTTPS or localhost and a supported Bluetooth adapter.'); return;
    }
    const cfg = readForm();
    if (!cfg) return;
    bleBusy = true; setBusy(el.connectBtn, true);
    try {
      // requestDevice must be called directly from a user gesture.
      const device = await navigator.bluetooth.requestDevice({
        filters: [{ namePrefix: 'PICO' }, { services: [BLE.service] }],
        optionalServices: [BLE.service],
      });
      await startBle(device, cfg);
    } catch (err) {
      showMsg(err.name === 'NotFoundError' ? 'info' : 'err', err.name === 'NotFoundError' ? 'No device selected. Power the Pico and try scanning again.' : err.message);
    } finally { bleBusy = false; setBusy(el.connectBtn, false); render(); }
  }
  async function startBle(device, cfg) {
    stopPolling(); state.gen++; state.wantConnected = true; state.failures = 0;
    state.history = []; resetReadings(); setInfo(null);
    adoptBle(device);
    config = { ...cfg, transport: 'ble', bleId: device.id };
    saveConfig(false); setConn('connecting');
    const gen = state.gen;
    await poll();
    if (gen !== state.gen) return;
    if (state.conn === 'online') { showMsg('ok', 'Bluetooth connected to ' + (device.name || 'Pico')); loadInfo(); }
    else showMsg('err', state.lastError);
  }

  async function request(cfg, method, path, body) {
    if (cfg.transport === 'ble') return bleRequest(cfg, method, path, body);
    const url = baseUrl(cfg) + path;
    const ctrl = new AbortController();
    const timeoutMs = Math.max(1, Number(cfg.timeout) || DEFAULT_CONFIG.timeout) * 1000;
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const opts = { method, signal: ctrl.signal, cache: 'no-store', mode: 'cors' };
    if (body !== undefined) {
      opts.body = JSON.stringify(body);
      opts.headers = { 'Content-Type': cfg.simpleCors ? 'text/plain' : 'application/json' };
    }
    const t0 = performance.now();
    let res;
    try {
      res = await fetch(url, opts);
    } catch (err) {
      clearTimeout(timer);
      if (err.name === 'AbortError') {
        throw new ApiError(`No response from ${url} within ${timeoutMs / 1000}s`, 'timeout');
      }
      let hint = 'The Pico is unreachable, or the browser blocked the request.';
      if (location.protocol === 'https:') {
        hint = 'This page is served over HTTPS, so the browser blocks plain-HTTP requests to the Pico. Open the dashboard over http:// instead.';
      }
      throw new ApiError(`${method} ${url} failed. ${hint} Check the IP, that the Pico is on the same Wi-Fi network, and that the firmware sends CORS headers.`, 'network');
    }
    clearTimeout(timer);
    const latency = Math.round(performance.now() - t0);
    const text = await res.text().catch(() => '');
    let json = null;
    if (text) { try { json = JSON.parse(text); } catch { /* non-JSON */ } }
    if (!res.ok) {
      throw new ApiError(`${method} ${path} returned HTTP ${res.status}${res.statusText ? ' ' + res.statusText : ''}`, 'http', res.status);
    }
    return { json, text, latency, status: res.status };
  }

  // ------------------------------------------------------------------
  // Parsing helpers (accept common firmware formats, never invent values)
  // ------------------------------------------------------------------
  function getPath(obj, path) {
    if (obj == null || !path) return undefined;
    return String(path).split('.').reduce((o, k) => (o != null && typeof o === 'object' ? o[k] : undefined), obj);
  }

  function toBool(v) {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v === 1 ? true : v === 0 ? false : null;
    if (typeof v === 'string') {
      const s = v.trim().toLowerCase();
      if (['true', 'on', '1', 'yes', 'enabled'].includes(s)) return true;
      if (['false', 'off', '0', 'no', 'disabled'].includes(s)) return false;
    }
    return null;
  }

  function toNumber(v) {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
    return null;
  }

  function parseStatus(json, cfg = config) {
    if (!json || typeof json !== 'object') {
      throw new ApiError('Status endpoint did not return a JSON object', 'parse');
    }
    return {
      temperature: toNumber(getPath(json, cfg.tempKey)),
      fan: toBool(getPath(json, cfg.fanKey)),
      heater: toBool(getPath(json, cfg.heaterKey)),
      deviceFlag: json.connected === undefined ? undefined : toBool(json.connected),
      missing: [
        ['temperature', cfg.tempKey], ['fan', cfg.fanKey], ['heater', cfg.heaterKey],
      ].filter(([, k]) => getPath(json, k) === undefined).map(([, k]) => k),
    };
  }

  // ------------------------------------------------------------------
  // Connection lifecycle
  // ------------------------------------------------------------------
  function setConn(next, reason = '') {
    const prev = state.conn;
    state.conn = next;
    if (reason) state.lastError = reason;
    if (prev !== next) {
      if (next === 'online') log('success', `Connected to Pico at ${baseUrl()}`);
      if (next === 'offline') log('error', 'Device offline', reason);
      if (next === 'idle' && prev !== 'idle') log('info', 'Disconnected from Pico');
    }
    render();
  }

  function schedulePoll() {
    clearTimeout(state.pollTimer);
    if (!state.wantConnected || document.hidden) return;
    const secs = Math.max(1, Number(config.pollInterval) || DEFAULT_CONFIG.pollInterval);
    // back off gently while offline (max 30 s)
    const delay = state.conn === 'offline' ? Math.min(30, secs * Math.min(5, 1 + state.failures)) : secs;
    state.pollTimer = setTimeout(poll, delay * 1000);
  }

  async function poll() {
    const gen = state.gen;
    if (!state.wantConnected || state.pollInFlight === gen) return;
    state.pollInFlight = gen;
    const cfg = config;
    try {
      const res = await request(cfg, 'GET', cfg.statusPath);
      if (gen !== state.gen) return; // connect/disconnect happened mid-flight
      const s = parseStatus(res.json, cfg);
      applyStatus(s, res.latency);
      if (state.conn !== 'online') {
        if (s.missing.length) log('warn', `Status response is missing key(s): ${s.missing.join(', ')}`, 'Adjust the field mapping in Raspberry Pi Settings if your firmware uses different names.');
        setConn('online');
      }
      if (el.logPolls.checked) {
        log('info', `Status: ${fmtTemp(s.temperature)} °C, fan ${fmtBool(s.fan)}, heater ${fmtBool(s.heater)}`, `${res.latency} ms`);
      }
      state.failures = 0;
    } catch (err) {
      if (gen !== state.gen) return;
      state.failures++;
      setConn('offline', err.message);
      render();
    } finally {
      if (state.pollInFlight === gen) state.pollInFlight = null;
      if (gen === state.gen) schedulePoll();
    }
  }

  function applyStatus(s, latency) {
    state.temperature = s.temperature;
    state.fan = s.fan;
    state.heater = s.heater;
    if (s.deviceFlag !== state.deviceFlag && s.deviceFlag === false) {
      log('warn', 'Firmware reports "connected": false');
    }
    state.deviceFlag = s.deviceFlag;
    state.lastUpdate = Date.now();
    state.latency = latency;
    if (s.temperature != null) {
      state.history.push({ t: state.lastUpdate, v: s.temperature });
      if (state.history.length > MAX_HISTORY) state.history.shift();
    }
    render();
  }

  async function connect() {
    if (fields.transport.value === 'ble') return scanBluetooth();
    const cfg = readForm();
    if (!cfg) return;
    releaseBle();
    config = cfg;
    saveConfig(false);
    stopPolling();
    state.gen++;
    state.wantConnected = true;
    state.failures = 0;
    state.history = [];
    resetReadings();
    log('info', `Connecting to ${baseUrl()} …`);
    setConn('connecting');
    setBusy(el.connectBtn, true);
    await poll();
    setBusy(el.connectBtn, false);
    if (state.conn === 'online') {
      showMsg('ok', `Connected to ${baseUrl()}.`);
      loadInfo();
    } else {
      showMsg('err', `Could not reach the Pico. ${state.lastError} The dashboard will keep retrying until you press Disconnect.`);
    }
  }

  function stopPolling() {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }

  function disconnect() {
    const was = state.wantConnected;
    state.wantConnected = false;
    state.gen++;
    stopPolling();
    releaseBle();
    resetReadings();
    state.history = [];
    if (was) setConn('idle'); else render();
    showMsg('info', 'Disconnected. No requests are being sent to the Pico.');
  }

  function resetReadings() {
    state.temperature = null; state.fan = null; state.heater = null;
    state.deviceFlag = undefined; state.lastUpdate = null; state.latency = null;
    state.pending = { fan: false, heater: false };
  }

  async function testConnection() {
    const cfg = readForm();
    if (!cfg) return;
    if (cfg.transport === 'ble' && (!bleDevice || config.transport !== 'ble')) { showMsg('info', 'Scan & Connect first.'); return; }
    setBusy(el.testBtn, true);
    log('info', `Testing connection to ${baseUrl(cfg)}${cfg.statusPath}`);
    try {
      const res = await request(cfg, 'GET', cfg.statusPath);
      const s = parseStatus(res.json, cfg);
      const parts = [`${cfg.transport === 'ble' ? 'BLE' : `HTTP ${res.status}`} in ${res.latency} ms`];
      parts.push(`temperature ${fmtTemp(s.temperature)} °C`, `fan ${fmtBool(s.fan)}`, `heater ${fmtBool(s.heater)}`);
      let msg = `Pico responded: ${parts.join(' · ')}.`;
      if (s.missing.length) msg += ` Missing key(s): ${s.missing.join(', ')} — check the field mapping.`;
      showMsg(s.missing.length ? 'info' : 'ok', msg);
      el.lastTest.textContent = `OK · ${res.latency} ms · ${fmtTime(Date.now())}`;
      log('success', 'Connection test passed', parts.join(' · '));
    } catch (err) {
      showMsg('err', `Test failed: ${err.message}`);
      el.lastTest.textContent = `Failed · ${fmtTime(Date.now())}`;
      log('error', 'Connection test failed', err.message);
    } finally {
      setBusy(el.testBtn, false);
    }
  }

  async function loadInfo() {
    const cfg = config;
    const gen = state.gen;
    if (cfg.transport === 'ble' ? !bleDevice : !cfg.host) return;
    if (!cfg.infoPath) {
      setInfo(null, 'No info endpoint configured');
      return;
    }
    el.refreshInfoBtn.classList.add('spinning');
    try {
      const res = await request(cfg, 'GET', cfg.infoPath);
      if (gen !== state.gen) return;
      state.info = res.json;
      setInfo(res.json);
      log('info', 'Device information received', res.text.slice(0, 200));
    } catch (err) {
      if (gen !== state.gen) return;
      state.info = null;
      const reason = err.kind === 'http' && err.status === 404
        ? 'Not available (firmware has no info endpoint)'
        : 'Not available';
      setInfo(null, reason);
      log('warn', `Device info unavailable from ${cfg.infoPath}`, err.message);
    } finally {
      el.refreshInfoBtn.classList.remove('spinning');
    }
  }

  function setInfo(json, reason = 'Not available') {
    const name = json ? getPath(json, config.nameKey) : undefined;
    const fw = json ? getPath(json, config.fwKey) : undefined;
    el.infoName.textContent = name != null && name !== '' ? String(name) : reason;
    el.infoFw.textContent = fw != null && fw !== '' ? String(fw) : reason;
    if (json) {
      el.infoRaw.textContent = JSON.stringify(json, null, 2);
      el.infoRawWrap.hidden = false;
    } else {
      el.infoRawWrap.hidden = true;
    }
  }

  // ------------------------------------------------------------------
  // Commands
  // ------------------------------------------------------------------
  async function sendCommand(device, on) {
    if (state.conn !== 'online' || state.pending[device]) return;
    const cfg = config;
    const gen = state.gen;
    if (cfg.transport === 'ble' && (state.deviceFlag === false || state[device] === null)) return;
    const path = device === 'fan' ? cfg.fanPath : cfg.heaterPath;
    const key = device === 'fan' ? cfg.fanKey : cfg.heaterKey;
    const body = { [cfg.stateKey]: on };
    state.pending[device] = true;
    render();
    log('info', `Sending ${device} ${on ? 'ON' : 'OFF'}`, `${cfg.transport === 'ble' ? 'BLE' : 'POST'} ${path} ${JSON.stringify(body)}`);
    try {
      const res = await request(cfg, 'POST', path, body);
      if (gen !== state.gen) return;
      // If the firmware echoes the new state, use it immediately.
      const echoed = res.json ? toBool(getPath(res.json, key) ?? getPath(res.json, cfg.stateKey)) : null;
      if (echoed !== null) state[device] = echoed;
      log('success', `Pico accepted ${device} ${on ? 'ON' : 'OFF'}`, `${cfg.transport === 'ble' ? 'BLE confirmed' : `HTTP ${res.status}`} · ${res.latency} ms`);
    } catch (err) {
      if (gen !== state.gen) return;
      log('error', `${device[0].toUpperCase() + device.slice(1)} command failed`, err.message);
      flashCard(device);
    } finally {
      if (gen !== state.gen) return;
      state.pending[device] = false;
      render();
      // Always confirm the real hardware state from the Pico.
      if (state.wantConnected) {
        stopPolling();
        poll();
      }
    }
  }

  function flashCard(device) {
    const card = device === 'fan' ? el.fanCard : el.heaterCard;
    card.animate(
      [{ borderColor: 'rgba(248,113,113,.9)' }, { borderColor: 'rgba(110,160,255,.14)' }],
      { duration: 1200, easing: 'ease-out' }
    );
  }

  // ------------------------------------------------------------------
  // Settings form
  // ------------------------------------------------------------------
  function fillForm() {
    for (const [k, input] of Object.entries(fields)) {
      if (input.type === 'checkbox') input.checked = !!config[k];
      else input.value = config[k] ?? '';
    }
    renderTransport();
  }

  function renderTransport() {
    const isBle = fields.transport.value === 'ble';
    $('#bleSettings').hidden = !isBle;
    $('#httpSettings').hidden = isBle;
    $('#httpCors').hidden = isBle;
    if (isBle) el.hostError.hidden = true;
    $('#bleDevice').textContent = bleDevice ? (bleDevice.name || 'Pico') : 'No device selected';
    if (!el.connectBtn.classList.contains('loading')) el.connectBtn.textContent = isBle ? 'Scan & Connect' : (state.wantConnected ? 'Reconnect' : 'Connect to Raspberry Pi');
  }

  function readForm() {
    const rawHost = normaliseHost(fields.host.value);
    const split = splitHostPort(rawHost);
    let port = String(fields.port.value || '').trim();
    if (split.port && !port) port = split.port;
    const host = split.host;
    const isBle = fields.transport.value === 'ble';
    const hostErr = isBle ? '' : (validateHost(host) || validatePort(port));
    fields.host.classList.toggle('invalid', !isBle && !!validateHost(host));
    fields.port.classList.toggle('invalid', !isBle && !!validatePort(port));
    el.hostError.hidden = !hostErr;
    el.hostError.textContent = hostErr;
    if (hostErr) { fields.host.focus(); return null; }

    fields.host.value = host;
    fields.port.value = port;

    const num = (input, def, min, max) => {
      const n = Number(input.value);
      return Number.isFinite(n) && n >= min && n <= max ? n : def;
    };
    const str = (input, def) => (input.value.trim() || def);

    return {
      transport: fields.transport.value, bleId: config.bleId, host, port,
      pollInterval: num(fields.pollInterval, DEFAULT_CONFIG.pollInterval, 1, 3600),
      timeout: num(fields.timeout, DEFAULT_CONFIG.timeout, 1, 60),
      autoConnect: fields.autoConnect.checked,
      statusPath: normalisePath(fields.statusPath.value, DEFAULT_CONFIG.statusPath),
      infoPath: fields.infoPath.value.trim() ? normalisePath(fields.infoPath.value, '') : '',
      fanPath: normalisePath(fields.fanPath.value, DEFAULT_CONFIG.fanPath),
      heaterPath: normalisePath(fields.heaterPath.value, DEFAULT_CONFIG.heaterPath),
      tempKey: str(fields.tempKey, DEFAULT_CONFIG.tempKey),
      fanKey: str(fields.fanKey, DEFAULT_CONFIG.fanKey),
      heaterKey: str(fields.heaterKey, DEFAULT_CONFIG.heaterKey),
      stateKey: str(fields.stateKey, DEFAULT_CONFIG.stateKey),
      nameKey: str(fields.nameKey, DEFAULT_CONFIG.nameKey),
      fwKey: str(fields.fwKey, DEFAULT_CONFIG.fwKey),
      simpleCors: fields.simpleCors.checked,
    };
  }

  function saveConfig(announce = true) {
    const ok = safeStorageSet(STORAGE_CONFIG, JSON.stringify(config));
    fillForm();
    render();
    if (announce) {
      if (ok) {
        showMsg('ok', 'Settings saved in this browser.');
        log('info', 'Connection settings saved', baseUrl());
      } else {
        showMsg('err', 'Settings applied for this session, but this browser blocked saving them.');
      }
    }
  }

  let msgTimer = null;
  function showMsg(kind, text) {
    clearTimeout(msgTimer);
    el.settingsMsg.className = `toast-inline ${kind}`;
    el.settingsMsg.textContent = text;
    el.settingsMsg.hidden = false;
    msgTimer = setTimeout(() => { el.settingsMsg.hidden = true; }, kind === 'err' ? 15000 : 7000);
  }

  function setBusy(btn, busy) {
    btn.disabled = busy;
    btn.classList.toggle('loading', busy);
  }

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------
  const fmtTemp = v => (v == null ? '--' : v.toFixed(1));
  const fmtBool = v => (v === true ? 'ON' : v === false ? 'OFF' : 'unknown');

  const CONN_LABEL = {
    idle: 'Not connected',
    connecting: 'Connecting…',
    online: 'Connected',
    offline: 'Device Offline',
  };

  function setConnBadge(node) {
    node.dataset.conn = state.conn;
    const label = node.querySelector('.label, .mini-status-text');
    if (label) label.textContent = CONN_LABEL[state.conn];
  }

  function renderDevice(device, card, pill) {
    const online = state.conn === 'online';
    const v = online ? state[device] : null;
    const s = v === true ? 'on' : v === false ? 'off' : 'unknown';
    card.dataset.state = s;
    pill.textContent = state.pending[device] ? 'SENDING…' : s.toUpperCase();
    for (const btn of $$(`button[data-device="${device}"]`, card)) {
      const isOn = btn.dataset.state === 'true';
      btn.disabled = !online || state.pending[device] || (config.transport === 'ble' && (state.deviceFlag === false || v === null));
      btn.classList.toggle('active', online && v === isOn);
      btn.title = online ? '' : 'Connect to the Pico to control this device';
    }
  }

  function renderSparkline() {
    const svg = el.sparkline;
    const pts = state.history;
    const ns = 'http://www.w3.org/2000/svg';
    svg.replaceChildren();
    if (pts.length < 2) {
      el.sparkRange.textContent = pts.length ? '1 reading this session' : 'No readings yet';
      el.sparkCount.textContent = '';
      return;
    }
    const vals = pts.map(p => p.v);
    let min = Math.min(...vals), max = Math.max(...vals);
    if (max - min < 0.5) { const mid = (max + min) / 2; min = mid - 0.25; max = mid + 0.25; }
    const W = 300, H = 70, pad = 6;
    const x = i => (i / (pts.length - 1)) * W;
    const y = v => pad + (1 - (v - min) / (max - min)) * (H - pad * 2);
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');

    const defs = document.createElementNS(ns, 'defs');
    defs.innerHTML = '<linearGradient id="sparkFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#22d3ee" stop-opacity=".35"/><stop offset="1" stop-color="#22d3ee" stop-opacity="0"/></linearGradient>';
    const area = document.createElementNS(ns, 'path');
    area.setAttribute('class', 'area');
    area.setAttribute('d', `${d} L${W},${H} L0,${H} Z`);
    const line = document.createElementNS(ns, 'path');
    line.setAttribute('class', 'line');
    line.setAttribute('d', d);
    svg.append(defs, area, line);

    el.sparkRange.textContent = `Min ${Math.min(...vals).toFixed(1)} °C · Max ${Math.max(...vals).toFixed(1)} °C`;
    el.sparkCount.textContent = `${pts.length} readings since ${fmtTime(pts[0].t)}`;
  }

  function relTime(ts) {
    if (!ts) return 'Never';
    const s = Math.round((Date.now() - ts) / 1000);
    const rel = s < 2 ? 'just now' : s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ago`;
    return `${fmtTime(ts)} (${rel})`;
  }

  function render() {
    const online = state.conn === 'online';
    const configured = config.transport === 'ble' ? !!bleDevice : !!config.host;

    for (const n of [el.sidebarStatus, el.topbarStatus, el.connStatusBig, el.connStatusSettings]) setConnBadge(n);
    el.sidebarTarget.textContent = configured ? baseUrl() : 'No device configured';
    el.dashTarget.textContent = configured ? baseUrl() : 'Not configured';
    el.setBaseUrl.textContent = configured ? baseUrl() : '—';

    // banners
    el.offlineBanner.hidden = state.conn !== 'offline';
    el.offlineReason.textContent = state.lastError || 'The Pico is not responding.';
    el.setupBanner.hidden = state.conn !== 'idle';

    // temperature: show last known value greyed out when offline, never a made-up one
    const tempBox = el.tempValue.parentElement;
    if (online && state.temperature != null) {
      el.tempValue.textContent = fmtTemp(state.temperature);
      tempBox.classList.remove('stale');
      el.tempChip.textContent = state.deviceFlag === false ? 'Firmware: not ready' : 'Live';
    } else if (state.conn === 'offline' && state.temperature != null) {
      el.tempValue.textContent = fmtTemp(state.temperature);
      tempBox.classList.add('stale');
      el.tempChip.textContent = 'Last known';
    } else {
      el.tempValue.textContent = '--.-';
      tempBox.classList.add('stale');
      el.tempChip.textContent = online ? 'No reading' : '—';
    }
    renderSparkline();

    renderDevice('fan', el.fanCard, el.fanState);
    renderDevice('heater', el.heaterCard, el.heaterState);

    el.lastUpdate.textContent = relTime(state.lastUpdate);
    el.latency.textContent = state.latency != null ? `${state.latency} ms` : '—';
    el.pollInfo.textContent = !state.wantConnected
      ? 'Stopped'
      : state.conn === 'offline'
        ? `Retrying (attempt ${state.failures})`
        : `Every ${config.pollInterval}s`;

    el.disconnectBtn.disabled = !state.wantConnected;
    renderTransport();
  }

  // keep the relative "last update" text fresh
  setInterval(() => { el.lastUpdate.textContent = relTime(state.lastUpdate); }, 1000);

  // ------------------------------------------------------------------
  // Routing + nav
  // ------------------------------------------------------------------
  const ROUTES = { dashboard: 'Dashboard', 'pi-settings': 'Raspberry Pi Settings', logs: 'System Logs' };
  function currentRoute() {
    const r = location.hash.replace('#', '');
    return ROUTES[r] ? r : 'dashboard';
  }
  function route() {
    const r = currentRoute();
    for (const p of $$('.page')) p.hidden = p.dataset.page !== r;
    for (const a of $$('.nav-link')) a.classList.toggle('active', a.dataset.route === r);
    el.pageTitle.textContent = ROUTES[r];
    document.title = `${ROUTES[r]} · Pico Thermal Control`;
    if (r === 'logs') { unseenErrors = 0; updateErrorBadge(); renderLogs(); }
    closeSidebar();
    window.scrollTo({ top: 0 });
  }
  function openSidebar() { el.sidebar.classList.add('open'); el.scrim.classList.add('show'); }
  function closeSidebar() { el.sidebar.classList.remove('open'); el.scrim.classList.remove('show'); }

  // ------------------------------------------------------------------
  // Events
  // ------------------------------------------------------------------
  window.addEventListener('hashchange', route);
  el.menuBtn.addEventListener('click', openSidebar);
  el.scrim.addEventListener('click', closeSidebar);

  for (const btn of $$('button[data-device]')) {
    btn.addEventListener('click', () => sendCommand(btn.dataset.device, btn.dataset.state === 'true'));
  }

  el.connectBtn.addEventListener('click', connect);
  el.disconnectBtn.addEventListener('click', disconnect);
  el.testBtn.addEventListener('click', testConnection);
  el.refreshInfoBtn.addEventListener('click', () => {
    if (config.transport === 'ble' ? !bleDevice : !config.host) { setInfo(null, 'Connect to a device first'); return; }
    loadInfo();
  });
  el.form.addEventListener('submit', e => {
    e.preventDefault();
    const cfg = readForm();
    if (!cfg) return;
    const targetChanged = cfg.transport !== config.transport || baseUrl(cfg) !== baseUrl(config);
    if (targetChanged && state.wantConnected) disconnect();
    config = cfg;
    saveConfig(true);
    if (targetChanged) showMsg('info', 'Settings saved. Press Connect to use the selected transport.');
  });
  fields.transport.addEventListener('change', renderTransport);
  fields.host.addEventListener('input', () => { fields.host.classList.remove('invalid'); el.hostError.hidden = true; });
  fields.port.addEventListener('input', () => { fields.port.classList.remove('invalid'); el.hostError.hidden = true; });

  for (const b of $$('.seg-btn')) {
    b.addEventListener('click', () => {
      logFilter = b.dataset.filter;
      $$('.seg-btn').forEach(x => x.classList.toggle('active', x === b));
      renderLogs();
    });
  }
  el.logPolls.addEventListener('change', () => safeStorageSet('picoDashboard.logPolls', el.logPolls.checked ? '1' : '0'));
  el.logPolls.checked = safeStorageGet('picoDashboard.logPolls') === '1';

  $('#clearLogs').addEventListener('click', () => {
    logs = [];
    persistLogs();
    renderLogs();
  });
  $('#exportLogs').addEventListener('click', () => {
    const lines = logs.map(l => `${new Date(l.ts).toISOString()}\t${l.level.toUpperCase()}\t${l.msg}${l.detail ? '\t' + l.detail : ''}`);
    const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `pico-logs-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  // Pause polling while the tab is hidden; resume immediately when visible.
  document.addEventListener('visibilitychange', () => {
    if (!state.wantConnected) return;
    if (document.hidden) stopPolling();
    else { stopPolling(); poll(); }
  });

  // ------------------------------------------------------------------
  // Boot
  // ------------------------------------------------------------------
  fillForm();
  route();
  render();
  log('info', 'Dashboard started', config.host ? `Saved device: ${baseUrl()}` : 'No device configured yet');
  if (location.protocol === 'https:' && config.transport === 'http') {
    log('warn', 'Page is served over HTTPS', 'Browsers block requests from HTTPS pages to http:// devices. Serve this dashboard over http:// on your local network.');
  }
  if (config.autoConnect && config.transport === 'http' && config.host) connect();
  if (config.autoConnect && config.transport === 'ble' && config.bleId && navigator.bluetooth?.getDevices) {
    const bootGen = state.gen;
    navigator.bluetooth.getDevices().then(devices => {
      if (state.gen !== bootGen || bleBusy || fields.transport.value !== 'ble') return;
      const device = devices.find(d => d.id === config.bleId);
      if (device) startBle(device, config);
    }).catch(() => {});
  }
})();
