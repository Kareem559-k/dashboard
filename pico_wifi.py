# MicroPython, Raspberry Pi Pico 2 W. Run in Thonny, NOT on Windows.
# First test: leave all sensors and relays disconnected. No outputs are driven.
import network
import socket
import time
import json
from machine import Pin

HARDWARE_ENABLED = False  # True only for DS18B20 + verified low-voltage fan test
# Heater intentionally locked OFF in this commissioning firmware.
SENSOR_GPIO = 15
FAN_GPIO = 13
HEATER_GPIO = 10
LED_GPIO = 14
RELAY_ON = 1              # original active-HIGH assumption; verify first
RELAY_OFF = 0
SSID = 'PICO_CONTROL'
PASSWORD = 'Pico2027Test'  # isolated test AP; change before shared use
LEASE_MS = 10000

sensor = fan = heater = indicator = None
temperature = sample_ms = last_contact = None
ready_at = None
rom = None
next_sample = time.ticks_ms()


def off():
    if fan is not None:
        fan.value(RELAY_OFF)
    if heater is not None:
        heater.value(RELAY_OFF)
    if indicator is not None:
        indicator.value(0)


def sensor_ok():
    return (temperature is not None and sample_ms is not None
            and time.ticks_diff(time.ticks_ms(), sample_ms) < 5000)


def safety():
    if not sensor_ok() or last_contact is None or time.ticks_diff(time.ticks_ms(), last_contact) >= LEASE_MS:
        off()
    if heater is not None:
        heater.value(RELAY_OFF)


def update_sensor():
    global temperature, sample_ms, ready_at, rom, next_sample
    if sensor is None:
        return
    now = time.ticks_ms()
    try:
        if ready_at is not None:
            if time.ticks_diff(now, ready_at) < 0:
                return
            ready_at = None
            value = sensor.read_temp(rom)
            if value is None or not (-55 <= value <= 125):
                raise ValueError('Invalid DS18B20 reading')
            temperature = round(value, 2)
            sample_ms = time.ticks_ms()
            print('Temperature:', temperature, 'C')
        elif time.ticks_diff(now, next_sample) >= 0:
            next_sample = time.ticks_add(now, 2000)
            roms = sensor.scan()
            if not roms:
                raise ValueError('No DS18B20 on GP15')
            rom = roms[0]
            sensor.convert_temp()
            ready_at = time.ticks_add(time.ticks_ms(), 750)
    except Exception as exc:
        temperature = sample_ms = ready_at = None
        off()
        print('Sensor error:', exc)


def status():
    return {'temperature': temperature if sensor_ok() else None,
            'fan': fan.value() == RELAY_ON if fan is not None else None,
            'heater': heater.value() == RELAY_ON if heater is not None else None,
            'connected': sensor_ok(), 'heater_enabled': False}


def respond(client, code, payload):
    body = b'' if payload is None else json.dumps(payload).encode()
    reason = {200:'OK',204:'No Content',400:'Bad Request',404:'Not Found',409:'Conflict',500:'Internal Server Error'}[code]
    header = ('HTTP/1.1 {} {}\r\nContent-Type: application/json\r\n'
              'Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\n'
              'Access-Control-Allow-Headers: Content-Type\r\nConnection: close\r\nContent-Length: {}\r\n\r\n').format(code, reason, len(body)).encode()
    client.write(header + body)


def read_request(client):
    data = b''
    deadline = time.ticks_add(time.ticks_ms(), 900)
    def receive():
        if time.ticks_diff(deadline, time.ticks_ms()) <= 0:
            raise ValueError('Request timeout')
        part = client.recv(512)
        if not part:
            raise ValueError('Incomplete request')
        return part
    while b'\r\n\r\n' not in data:
        data += receive()
        if len(data) > 4096:
            raise ValueError('Headers too large')
    head, body = data.split(b'\r\n\r\n', 1)
    lines = head.decode().split('\r\n')
    method, path, _ = lines[0].split(' ', 2)
    length = 0
    for line in lines[1:]:
        if line.lower().startswith('content-length:'):
            length = int(line.split(':',1)[1].strip())
    if not 0 <= length <= 256:
        raise ValueError('Invalid body size')
    while len(body) < length:
        body += receive()
    return method, path.split('?',1)[0], body[:length]


def handle(client, method, path, body):
    global last_contact
    if method == 'OPTIONS':
        return respond(client, 204, None)
    if method == 'GET' and path == '/api/status':
        safety()
        last_contact = time.ticks_ms()
        return respond(client, 200, status())
    if method == 'GET' and path == '/api/info':
        return respond(client, 200, {'name':'PICO_CONTROL','firmware':'WiFi commissioning 1.0',
                       'board':'Raspberry Pi Pico 2 W','hardware_enabled':HARDWARE_ENABLED,'heater_enabled':False})
    if method == 'POST' and path in ('/api/fan','/api/heater'):
        try:
            on = json.loads(body.decode()).get('state')
            if not isinstance(on, bool):
                raise ValueError('state must be boolean')
        except Exception:
            return respond(client, 400, {'error':'Expected {"state": true or false}'})
        if path == '/api/heater':
            if heater is not None:
                heater.value(RELAY_OFF)
            if on or heater is None:
                return respond(client, 409, {'error':'Heater locked OFF for commissioning'})
            return respond(client, 200, {'heater':False})
        if fan is None or (on and not sensor_ok()):
            return respond(client, 409, {'error':'Fan unavailable: test mode or invalid sensor'})
        last_contact = time.ticks_ms()
        fan.value(RELAY_ON if on else RELAY_OFF)
        return respond(client, 200, {'fan':fan.value() == RELAY_ON})
    return respond(client, 404, {'error':'Not found'})


def main():
    global sensor, fan, heater, indicator
    if HARDWARE_ENABLED:
        import onewire
        import ds18x20
        heater = Pin(HEATER_GPIO, Pin.OUT, value=RELAY_OFF)
        fan = Pin(FAN_GPIO, Pin.OUT, value=RELAY_OFF)
        indicator = Pin(LED_GPIO, Pin.OUT, value=0)
        sensor = ds18x20.DS18X20(onewire.OneWire(Pin(SENSOR_GPIO)))
    ap = network.WLAN(network.AP_IF)
    ap.active(False)
    ap.config(ssid=SSID, password=PASSWORD, security=3)
    ap.active(True)
    server = None
    try:
        deadline = time.ticks_add(time.ticks_ms(), 15000)
        while not ap.active():
            if time.ticks_diff(deadline, time.ticks_ms()) <= 0:
                raise OSError('AP startup timeout')
            time.sleep_ms(100)
        ip = ap.ifconfig()[0]
        server = socket.socket()
        server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        server.bind(('0.0.0.0',80))
        server.listen(2)
        server.settimeout(0.1)
        print('WiFi Network Ready:', SSID)
        print('Pico API: http://{}/api/status'.format(ip))
        print('Hardware enabled:', HARDWARE_ENABLED)
        while True:
            update_sensor()
            safety()
            try:
                client, _ = server.accept()
            except OSError:
                continue
            try:
                client.settimeout(0.2)
                handle(client, *read_request(client))
            except Exception as exc:
                try:
                    respond(client, 400, {'error':str(exc)})
                except Exception:
                    pass
            finally:
                client.close()
                safety()
    finally:
        off()
        if server is not None:
            server.close()
        ap.active(False)

if __name__ == '__main__':
    main()
