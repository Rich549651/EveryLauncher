#!/usr/bin/env python3
"""Stands in for legendary, copying the behaviour the app depends on (including exit code 0 on failed sign-in)."""
import json, os, shutil, subprocess, sys, time
config = os.environ['LEGENDARY_CONFIG_PATH']
user = os.path.join(config, 'user.json')
args = [a for a in sys.argv[1:] if a != '-y']
flag = lambda name: os.path.exists(os.path.join(config, name))
opt = lambda name: args[args.index(name) + 1]
installed_file = os.path.join(config, 'installed.json')
installed = json.load(open(installed_file)) if os.path.exists(installed_file) else {}
latest = open(os.path.join(config, 'latest')).read() if flag('latest') else '1'
def save(): json.dump(installed, open(installed_file, 'w'))
def log(line): print(line, file=sys.stderr, flush=True)
if args[:2] == ['auth', '--code']:
    if args[2] == 'a' * 32:
        json.dump({'account_id': 'test', 'access_token': 'secret'}, open(user, 'w'))
    else:
        print('[cli] ERROR: Login attempt failed', file=sys.stderr)
elif args == ['auth', '--delete']:
    if os.path.exists(user): os.remove(user)
elif args[0] == 'list':
    if not os.path.exists(user) or os.path.exists(os.path.join(config, 'offline')): sys.exit(1)
    print(json.dumps([{'app_name': 'Zed1', 'app_title': 'Zebra Test ', 'metadata': {}}, {'app_name': 'abc', 'app_title': 'Apple Test', 'asset_infos': {'Windows': {'build_version': latest}}, 'metadata': {'keyImages': [
                          {'type': t, 'url': os.environ.get('EVERYLAUNCHER_TEST_LOGIN', 'https://cdn1.epicgames.com') + '/' + t + '.png'} for t in ('DieselGameBoxTall', 'DieselGameBox')]}},
                      {'app_name': '--bad', 'app_title': 'Unsafe id'}]))
elif args[0] == 'info':
    print(json.dumps({'manifest': {'disk_size': 3 * 1024 ** 2, 'download_size': 1024 ** 2}}))
elif args[0] in ('install', 'update', 'repair'):
    if flag('full'):
        print(' ! Failure: Not enough available disk space! 1 GiB < 2 GiB')
        sys.exit(1)
    path = installed[args[1]]['install_path'] if args[0] != 'install' else os.path.join(opt('--base-path'), opt('--game-folder'))
    open(os.path.join(config, 'commands'), 'a').write(args[0] + '\n')
    os.makedirs(path, exist_ok=True)
    os.makedirs(os.path.join(config, 'tmp'), exist_ok=True)
    resume = os.path.join(config, 'tmp', args[1] + '.resume')
    if os.path.exists(resume): log('[DLManager] INFO: Found previously interrupted download.')
    open(resume, 'w').close()
    worker = subprocess.Popen(['sleep', '60'])  # must be stopped along with us
    open(os.path.join(path, 'worker.pid'), 'w').write(str(worker.pid))
    try:
        for step in range(0, 101, 10):
            log(f'[DLManager] INFO: = Progress: {step:.02f}% ({step}/100), Running for 00:00:00, ETA: 00:00:00')
            time.sleep(float(os.environ.get('FAKE_STEP', '0.15')))
    except KeyboardInterrupt:
        worker.wait()
        sys.exit(0)
    worker.kill()
    if not flag('crash'):
        log('[DLManager] INFO: All done! Download manager quitting...')
        os.remove(resume)
    installed[args[1]] = {'install_path': path, 'install_size': 3 * 1024 ** 2, 'version': latest, 'title': 'x', 'can_run_offline': not flag('online-only')}
    save()
elif args[0] == 'uninstall':
    path = installed.pop(args[1])['install_path']
    if '--keep-files' not in args: shutil.rmtree(path)
    save()
elif args[0] == 'launch':
    if flag('offline') and '--offline' not in args: sys.exit(1)
    path = installed[args[1]]['install_path']
    print(json.dumps({'game_directory': path, 'game_executable': 'bin/game.exe', 'working_directory': path, 'game_parameters': ['-one'],
                      'user_parameters': [], 'egl_parameters': ['-AUTH_PASSWORD=' + ('' if '--offline' in args else 'hunter2')],
                      'environment': {'FROM_STORE': '1'}, 'launch_command': []}))
else:
    sys.exit(2)
