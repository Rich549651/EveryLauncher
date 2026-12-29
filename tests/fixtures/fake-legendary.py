#!/usr/bin/env python3
"""Stands in for legendary, copying the behaviour the app depends on (including exit code 0 on failed sign-in)."""
import calendar, json, os, shutil, subprocess, sys, time
config = os.environ['LEGENDARY_CONFIG_PATH']
user = os.path.join(config, 'user.json')
args = [a for a in sys.argv[1:] if a != '-y']
flag = lambda name: os.path.exists(os.path.join(config, name))
opt = lambda name: args[args.index(name) + 1]
installed_file = os.path.join(config, 'installed.json')
installed = json.load(open(installed_file)) if os.path.exists(installed_file) else {}
latest = open(os.path.join(config, 'latest')).read() if flag('latest') else '1'
# Only some tests have add-ons. The files of one are its own, inside the folder of its game.
EXTRAS = {'extra1': 'Apple Extra Levels', 'extra2': 'Apple Soundtrack'} if flag('add-ons') else {}
extra_files = lambda id: [f'DLC/{id}/data.pak', f'DLC/{id}/readme.txt']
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
    print(json.dumps([{'app_name': 'Zed1', 'app_title': 'Zebra Test ', 'metadata': {}}, {'app_name': 'abc', 'app_title': 'Apple Test', 'asset_infos': {'Windows': {'build_version': latest}},
                       'dlcs': [{'app_name': i, 'app_title': t, 'asset_infos': {'Windows': {'build_version': latest}}, 'metadata': {}} for i, t in EXTRAS.items()] + [{'app_name': 'marker', 'app_title': 'Not a download', 'asset_infos': {}}],
                       'metadata': {'customAttributes': {'CloudSaveFolder': {'type': 'STRING', 'value': '{AppData}/../locallow/Apple/{EpicID}/'}, 'CloudExcludeList': {'value': 'Logs/, *.tmp'}}, 'keyImages': [
                          {'type': t, 'url': os.environ.get('EVERYLAUNCHER_TEST_LOGIN', 'https://cdn1.epicgames.com') + '/' + t + '.png'} for t in ('DieselGameBoxTall', 'DieselGameBox')]}},
                      {'app_name': '--bad', 'app_title': 'Unsafe id'}]))
elif args[0] == 'info':
    print(json.dumps({'manifest': {'disk_size': 3 * 1024 ** 2, 'download_size': 1024 ** 2}}))
elif args[0] in ('install', 'update', 'repair'):
    if flag('full'):
        print(' ! Failure: Not enough available disk space! 1 GiB < 2 GiB')
        sys.exit(1)
    extra = args[1] in EXTRAS
    if extra and 'abc' not in installed: sys.exit(1)
    path = installed['abc' if extra else args[1]]['install_path'] if extra or args[0] != 'install' else os.path.join(opt('--base-path'), opt('--game-folder'))
    open(os.path.join(config, 'commands'), 'a').write(args[0] + (' ' + args[1] if extra else '') + '\n')
    if extra:
        os.makedirs(os.path.join(path, 'DLC', args[1]), exist_ok=True)
        open(os.path.join(path, extra_files(args[1])[0]), 'w').write(latest)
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
    if args[1] in EXTRAS:
        if '--keep-files' not in args: shutil.rmtree(os.path.join(path, 'DLC', args[1]))
    else:
        for id in EXTRAS: installed.pop(id, None)
        if '--keep-files' not in args: shutil.rmtree(path)
    save()
elif args[0] == 'list-files':
    if flag('offline'): sys.exit(1)
    print(json.dumps([{'filename': f, 'file_size': 1} for f in (extra_files(args[1]) if args[1] in EXTRAS else ['bin/game.exe'])]))
elif args[0] == 'launch':
    if flag('offline') and '--offline' not in args: sys.exit(1)
    path = installed[args[1]]['install_path']
    print(json.dumps({'game_directory': path, 'game_executable': 'bin/game.exe', 'working_directory': path, 'game_parameters': ['-one'],
                      'user_parameters': [], 'egl_parameters': ['-AUTH_PASSWORD=' + ('' if '--offline' in args else 'hunter2')],
                      'environment': {'FROM_STORE': '1'}, 'launch_command': []}))
elif args[0] == 'list-saves':
    if flag('offline'): sys.exit(1)
    print('Save games:')
    cloud = os.path.join(config, 'cloud', args[1])
    if os.path.isdir(cloud):
        print(f'- x ("{args[1]}")')
        for name in sorted(os.listdir(cloud)): print(' + ' + name + '.manifest')
elif args[0] == 'sync-saves':
    if flag('offline') or args[1] not in installed: sys.exit(1)
    if '--save-path' in args:
        installed[args[1]]['save_path'] = opt('--save-path')
        save()
    path = installed[args[1]]['save_path']
    cloud = os.path.join(config, 'cloud', args[1])
    if '--force-upload' in args:
        newest = max(os.stat(os.path.join(d, f)).st_mtime for d, _, fs in os.walk(path) for f in fs)
        name = time.strftime('%Y.%m.%d-%H.%M.%S', time.gmtime(newest))
        shutil.copytree(path, os.path.join(cloud, name), dirs_exist_ok=True)
        if flag('lossy'): open(os.path.join(cloud, name, 'slot1.sav'), 'w').close()  # errors are not reported
        log('[Core] INFO: Finished uploading savegame.')
    else:
        name = max(os.listdir(cloud))
        if flag('bad-download'):
            log('[Core] ERROR: Download failed, status code: 500')
        else:
            shutil.copytree(os.path.join(cloud, name), path, dirs_exist_ok=True)
            made = calendar.timegm(time.strptime(name, '%Y.%m.%d-%H.%M.%S'))
            for d, _, fs in os.walk(path):
                for f in fs: os.utime(os.path.join(d, f), (made, made))
        log('[Core] INFO: Successfully completed savegame download.')
else:
    sys.exit(2)
