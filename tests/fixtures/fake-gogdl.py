#!/usr/bin/env python3
"""Stands in for gogdl, copying the behaviour the app depends on (including exit code 0 on failed sign-in)."""
import json, os, signal, sys, time
args = sys.argv[1:]
auth, args = args[args.index('--auth-config-path') + 1], args[2:]
config = os.environ['GOGDL_CONFIG_PATH']
flag = lambda name: os.path.exists(os.path.join(config, name))
opt = lambda name: args[args.index(name) + 1]
def log(line): print(line, file=sys.stderr, flush=True)
manifest = lambda: os.path.join(config, 'heroic_gogdl/manifests', args[1])
if args[0] == 'auth':
    if '--code' in args:
        if opt('--code') != 'c' * 40: print(json.dumps({'error': True})); sys.exit(0)
        json.dump({'46899977096215655': {'access_token': 'main', 'refresh_token': 'r', 'user_id': 'user1'}}, open(auth, 'w'))
    if flag('offline'):
        log('[AUTH] ERROR: Failed to refresh credentials')
        print('null')
    elif flag('revoked'): print('null')
    else: print(json.dumps({'access_token': opt('--client-id') if '--client-id' in args else 'main', 'user_id': 'user1'}))
elif args[0] == 'info':
    if flag('offline'): sys.exit(1)
    size = lambda d, i: {'download_size': d * 1024 ** 2, 'disk_size': i * 1024 ** 2}
    print(json.dumps({'size': {'*': size(1, 2), 'en-US': size(1, 1), 'de-DE': size(9, 9)}, 'languages': ['de-DE', 'en-US'], 'dlcs': []}))
elif args[0] == 'redist':
    os.makedirs(opt('--path') + '/__redist/ISI')
    open(opt('--path') + '/__redist/ISI/scriptinterpreter.exe', 'w').close()
elif args[0] in ('update', 'repair'):
    path = opt('--path')
    open(os.path.join(config, 'commands'), 'a').write(f"{args[0]} {opt('--build')} {opt('--lang')}\n")
    if flag('full'): print('Unable to proceed, Not enough disk space'); sys.exit(2)
    if args[0] == 'update' and os.path.exists(manifest()) and open(manifest()).read() == opt('--build'): log('Nothing to do'); sys.exit(0)
    os.makedirs(path, exist_ok=True)
    def stop(*_):
        open(os.path.join(path, '.gogdl-resume'), 'w').close()
        sys.exit(254)
    signal.signal(signal.SIGINT, stop)
    for step in range(0, 101, 10):
        log(f'[PROGRESS] INFO: = Progress: {step:.02f} {step}/100, Running for: 00:00:00, ETA: 00:00:00')
        time.sleep(float(os.environ.get('FAKE_STEP', '0.15')))
    if flag('crash'): sys.exit(1)
    if os.path.exists(os.path.join(path, '.gogdl-resume')): os.remove(os.path.join(path, '.gogdl-resume'))
    os.makedirs(os.path.join(path, 'Bin'), exist_ok=True)
    open(os.path.join(path, 'Bin/Game.exe'), 'w').close()
    os.makedirs(os.path.join(path, 'gog-support', args[1], 'app'), exist_ok=True)
    open(os.path.join(path, 'gog-support', args[1], 'app/my file.conf'), 'w').close()
    json.dump({'gameId': args[1], 'playTasks': [{'type': 'URLTask', 'link': 'x'}, {'type': 'FileTask', 'path': 'setup.exe'},
               {'type': 'FileTask', 'isPrimary': True, 'path': 'bin\\game.exe', 'workingDir': 'BIN', 'arguments': '-conf "..\\my file.conf" -x'}]},
              open(os.path.join(path, f'goggame-{args[1]}.info'), 'w', encoding='utf-8-sig'))
    os.makedirs(os.path.dirname(manifest()), exist_ok=True)
    open(manifest(), 'w').write(opt('--build'))
else:
    sys.exit(2)
