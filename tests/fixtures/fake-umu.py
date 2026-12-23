#!/usr/bin/env python3
"""Stands in for umu-run: records how it was started, then "plays" until stopped or a file named quit appears."""
import json, os, signal, sys, time
if sys.argv[1:] == ['createprefix']:
    os.makedirs(os.environ['WINEPREFIX'] + '/drive_c/users/steamuser/AppData/LocalLow', exist_ok=True)
    open(os.environ['WINEPREFIX'] + '/user.reg', 'w').close()
    sys.exit(0)
def stop(*_):
    open('stopped', 'w').close()
    sys.exit(130)
signal.signal(signal.SIGINT, stop)
keys = ['GAMEID', 'STORE', 'WINEPREFIX', 'PROTONPATH', 'STEAM_COMPAT_INSTALL_PATH', 'FROM_STORE', 'LD_PRELOAD']
json.dump({'args': sys.argv[1:], 'env': {k: os.environ.get(k) for k in keys}}, open('launched.tmp', 'w'))
os.rename('launched.tmp', 'launched.json')
print('Proton: ' + ' '.join(sys.argv[1:]), file=sys.stderr, flush=True)
if os.path.exists('broken'): sys.exit(1)
while not os.path.exists('quit'): time.sleep(0.02)
