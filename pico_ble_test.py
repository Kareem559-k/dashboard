# MicroPython / Raspberry Pi Pico 2 W. Connection test only.
# No physical fan, heater or temperature sensor is accessed.
import bluetooth
import time
import json
from machine import Pin

NAME = b'PICO_2W'
SERVICE = bluetooth.UUID('6E400001-B5A3-F393-E0A9-E50E24DCCA9E')
COMMAND = bluetooth.UUID('6E400002-B5A3-F393-E0A9-E50E24DCCA9E')
STATUS = bluetooth.UUID('6E400003-B5A3-F393-E0A9-E50E24DCCA9E')
INFO = bluetooth.UUID('6E400004-B5A3-F393-E0A9-E50E24DCCA9E')
led = Pin('LED', Pin.OUT)
led.off()
ble = bluetooth.BLE()
ble.active(True)
((cmd, status, info),) = ble.gatts_register_services(((SERVICE, (
    (COMMAND, bluetooth.FLAG_WRITE),
    (STATUS, bluetooth.FLAG_READ),
    (INFO, bluetooth.FLAG_READ),
)),))
ble.gatts_set_buffer(cmd, 20)
ble.gatts_set_buffer(status, 256)
ble.gatts_set_buffer(info, 256)
ble.gatts_write(status, json.dumps({'temperature': None, 'fan': None,
                                   'heater': None, 'connected': False}).encode())
ble.gatts_write(info, json.dumps({'name': 'PICO_2W', 'firmware': 'BLE test 1.0'}).encode())
# Name and service UUID together fit in a legacy advertising packet.
adv = b'\x02\x01\x06' + bytes((len(NAME)+1, 0x09)) + NAME
adv += b'\x11\x07' + bytes(SERVICE)

def advertise():
    ble.gap_advertise(100000, adv_data=adv)
    print('Scan for PICO_2W in the dashboard')

def irq(event, data):
    if event == 1:
        led.on()
        print('Bluetooth connected')
    elif event == 2:
        led.off()
        print('Bluetooth disconnected')
        advertise()
    elif event == 3:
        # Test firmware deliberately refuses actuator commands.
        print('Output control not enabled in test firmware')

ble.irq(irq)
advertise()
while True:
    time.sleep_ms(250)
