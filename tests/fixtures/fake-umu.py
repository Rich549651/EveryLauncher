#!/usr/bin/env python3
"""Stands in for umu-run: records how it was started, then "plays" until stopped or a file named quit appears."""
import json, os, shutil, signal, sys, time
if sys.argv[1:] == ['createprefix']:
    os.makedirs(os.environ['WINEPREFIX'] + '/drive_c/users/steamuser/AppData/LocalLow', exist_ok=True)
    open(os.environ['WINEPREFIX'] + '/user.reg', 'w').close()
    sys.exit(0)
if sys.argv[1].endswith('scriptinterpreter.exe'):  # GOG's setup tool
    option = dict(a[1:].split('=', 1) for a in sys.argv[2:] if '=' in a)
    local = lambda name: option[name].removeprefix('Z:').replace('\\', '/')
    if os.path.exists('broken'): sys.exit(1)
    shutil.copytree(f"{local('supportDir')}/{option['ProductId']}/app", local('DIR'), dirs_exist_ok=True)
    sys.exit(0)
if sys.argv[1].endswith('vc.exe'):  # a component that a game installs
    json.dump({'args': sys.argv[1:]}, open('launched.json', 'w'))
    sys.exit(5)
def stop(*_):
    open('stopped', 'w').close()
    sys.exit(130)
signal.signal(signal.SIGINT, stop)
keys = ['GAMEID', 'STORE', 'WINEPREFIX', 'PROTONPATH', 'STEAM_COMPAT_INSTALL_PATH', 'FROM_STORE', 'LD_PRELOAD'] + [k for k in os.environ if k.startswith(('AMAZON_', 'FUEL_'))]
json.dump({'args': sys.argv[1:], 'env': {k: os.environ.get(k) for k in keys}}, open('launched.tmp', 'w'))
os.rename('launched.tmp', 'launched.json')
print('Proton: ' + ' '.join(sys.argv[1:]), file=sys.stderr, flush=True)
if os.path.exists('broken'): sys.exit(1)
while not os.path.exists('quit'): time.sleep(0.02)
