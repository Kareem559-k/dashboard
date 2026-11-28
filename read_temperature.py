# Run on the laptop only. Read real sensor values via the local bridge.
# This is NOT the camera/AI model. No actuator commands are sent.
import json
import time
from urllib.request import urlopen

while True:
    try:
        with urlopen('http://127.0.0.1:8000/api/status', timeout=4) as response:
            status = json.load(response)
        temp = status.get('temperature')
        if status.get('connected') and isinstance(temp, (float, int)):
            print('Temperature:', temp, 'C | Fan:', status.get('fan'), '| Heater:', status.get('heater'))
        else:
            print('No sensor reading; model must not request heating.')
    except Exception as exc:
        print('Connection error:', exc)
    time.sleep(3)
