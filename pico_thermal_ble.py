# Raspberry Pi Pico 2 W | MicroPython | Thermal Dashboard BLE
# Test with heater power disconnected. Active-high relays assumed.
import bluetooth
import time
import json
from machine import Pin
import onewire
import ds18x20

SENSOR_GPIO = 15
HEATER_GPIO = 10
FAN_GPIO = 13
LED_GPIO = 14
RELAY_ON = 1
RELAY_OFF = 0
HEATER_ON_TEMP = 25.0
HEATER_OFF_TEMP = 30.0
SAMPLE_INTERVAL_MS = 2000
# Enable only after verifying relay polarity, safe wiring and independent cutoff.
ENABLE_HEATER = False
# Optional original thermostat behavior, while connected. Off by default.
AUTO_MODE_ON_CONNECT = False
MANUAL_HEATER_LIMIT_MS = 30000

heater = Pin(HEATER_GPIO, Pin.OUT, value=RELAY_OFF)
fan = Pin(FAN_GPIO, Pin.OUT, value=RELAY_OFF)
led = Pin(LED_GPIO, Pin.OUT, value=0)
link_led = Pin('LED', Pin.OUT, value=0)
sensor = ds18x20.DS18X20(onewire.OneWire(Pin(SENSOR_GPIO)))

temperature = None
sample_time = None
connection = None
auto_mode = False
manual_started = None
commands = []

NAME = b'PICO_2W'
SERVICE = bluetooth.UUID('6E400001-B5A3-F393-E0A9-E50E24DCCA9E')
COMMAND = bluetooth.UUID('6E400002-B5A3-F393-E0A9-E50E24DCCA9E')
STATUS = bluetooth.UUID('6E400003-B5A3-F393-E0A9-E50E24DCCA9E')
INFO = bluetooth.UUID('6E400004-B5A3-F393-E0A9-E50E24DCCA9E')
ble = bluetooth.BLE()
ble.active(True)
((cmd_handle, status_handle, info_handle),) = ble.gatts_register_services(((SERVICE, (
    (COMMAND, bluetooth.FLAG_WRITE),
    (STATUS, bluetooth.FLAG_READ),
    (INFO, bluetooth.FLAG_READ),
)),))
for handle, size in ((cmd_handle, 20), (status_handle, 256), (info_handle, 256)):
    ble.gatts_set_buffer(handle, size)


def set_heater(on):
    heater.value(RELAY_ON if on else RELAY_OFF)
    led.value(1 if on else 0)


def set_fan(on):
    fan.value(RELAY_ON if on else RELAY_OFF)


def safe_off():
    global manual_started
    set_heater(False)
    set_fan(False)
    manual_started = None


def sensor_ok():
    return (temperature is not None and sample_time is not None
            and time.ticks_diff(time.ticks_ms(), sample_time) < 5000)


def publish_status():
    data = {'temperature': temperature if sensor_ok() else None,
            'fan': fan.value() == RELAY_ON,
            'heater': heater.value() == RELAY_ON,
            'connected': sensor_ok() and connection is not None}
    ble.gatts_write(status_handle, json.dumps(data).encode())


def advertise():
    adv = b'\x02\x01\x06' + bytes((len(NAME) + 1, 0x09)) + NAME
    adv += b'\x11\x07' + bytes(SERVICE)
    ble.gap_advertise(100000, adv_data=adv)
    print('Scan & Connect: PICO_2W')


def irq(event, data):
    global connection, auto_mode
    if event == 1:  # central connected
        connection = data[0]
        commands[:] = []
        safe_off()
        auto_mode = AUTO_MODE_ON_CONNECT
        link_led.on()
        publish_status()
        print('Bluetooth connected')
    elif event == 2 and data[0] == connection:
        connection = None
        commands[:] = []
        auto_mode = False
        safe_off()
        link_led.off()
        publish_status()
        advertise()
        print('Bluetooth disconnected; outputs off')
    elif event == 3 and data[0] == connection and data[1] == cmd_handle:
        command = ble.gatts_read(cmd_handle)
        if command == b'HEATER_OFF':
            # Stop immediately, even when a temperature conversion is pending.
            commands[:] = []
            auto_mode = False
            set_heater(False)
            publish_status()
        elif len(commands) < 8:
            commands.append((data[0], command))


def control_command(command):
    global auto_mode, manual_started
    if command not in (b'FAN_ON', b'FAN_OFF', b'HEATER_ON', b'HEATER_OFF'):
        return
    auto_mode = False
    if command == b'FAN_OFF':
        set_fan(False)
    elif command == b'FAN_ON' and sensor_ok():
        set_fan(True)
    elif command == b'HEATER_OFF':
        set_heater(False)
        manual_started = None
    elif command == b'HEATER_ON':
        if (ENABLE_HEATER and sensor_ok() and temperature < HEATER_OFF_TEMP):
            if heater.value() != RELAY_ON:
                manual_started = time.ticks_ms()
                set_heater(True)
        else:
            print('Heater blocked: enable flag, sensor or temperature cutoff')
    publish_status()
    print('Command:', command)


def apply_safety():
    global auto_mode, manual_started
    if connection is None or not sensor_ok():
        safe_off()
        return
    if not ENABLE_HEATER or temperature >= HEATER_OFF_TEMP:
        set_heater(False)
        manual_started = None
        if auto_mode:
            set_fan(False)
    if auto_mode and ENABLE_HEATER:
        if temperature <= HEATER_ON_TEMP:
            set_heater(True)
            set_fan(True)
    elif heater.value() == RELAY_ON:
        if manual_started is None:
            manual_started = time.ticks_ms()
        elif time.ticks_diff(time.ticks_ms(), manual_started) >= MANUAL_HEATER_LIMIT_MS:
            set_heater(False)
            manual_started = None
            print('Manual heater time limit reached')


def main():
    global temperature, sample_time, auto_mode
    ble.gatts_write(info_handle, json.dumps({'name': 'PICO_2W', 'firmware': 'Thermal BLE 1.0',
                                             'heater_enabled': ENABLE_HEATER}).encode())
    publish_status()
    ble.irq(irq)
    advertise()
    next_sample = time.ticks_ms()
    ready_at = None
    rom = None
    try:
        while True:
            now = time.ticks_ms()
            if ready_at is None and time.ticks_diff(now, next_sample) >= 0:
                next_sample = time.ticks_add(now, SAMPLE_INTERVAL_MS)
                try:
                    roms = sensor.scan()
                    if not roms:
                        raise ValueError('DS18B20 not found on GP15')
                    rom = roms[0]
                    sensor.convert_temp()
                    ready_at = time.ticks_add(time.ticks_ms(), 750)
                except Exception as exc:
                    temperature = None
                    sample_time = None
                    auto_mode = False
                    safe_off()
                    publish_status()
                    print('Sensor error:', exc)
            elif ready_at is not None and time.ticks_diff(now, ready_at) >= 0:
                ready_at = None
                try:
                    reading = sensor.read_temp(rom)
                    if reading is None or not (-55 <= reading <= 125):
                        raise ValueError('Invalid DS18B20 reading')
                    temperature = round(reading, 2)
                    sample_time = time.ticks_ms()
                    print('Temperature:', temperature, 'C')
                except Exception as exc:
                    temperature = None
                    sample_time = None
                    auto_mode = False
                    safe_off()
                    print('Sensor error:', exc)
                apply_safety()
                publish_status()
            if commands:
                conn, command = commands.pop(0)
                if conn == connection:
                    control_command(command)
            before = (heater.value(), fan.value())
            apply_safety()
            if before != (heater.value(), fan.value()):
                publish_status()
            time.sleep_ms(30)
    finally:
        safe_off()
        link_led.off()
        ble.active(False)


if __name__ == '__main__':
    main()
