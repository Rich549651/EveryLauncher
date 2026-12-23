#!/usr/bin/env python3
"""Stands in for legendary, copying the behaviour the app depends on (including exit code 0 on failed sign-in)."""
import json, os, sys
config = os.environ['LEGENDARY_CONFIG_PATH']
user = os.path.join(config, 'user.json')
args = sys.argv[1:]
if args[:2] == ['auth', '--code']:
    if args[2] == 'a' * 32:
        json.dump({'account_id': 'test', 'access_token': 'secret'}, open(user, 'w'))
    else:
        print('[cli] ERROR: Login attempt failed', file=sys.stderr)
elif args == ['auth', '--delete']:
    if os.path.exists(user): os.remove(user)
elif args[0] == 'list':
    if not os.path.exists(user) or os.path.exists(os.path.join(config, 'offline')): sys.exit(1)
    print(json.dumps([{'app_name': 'Zed1', 'app_title': 'Zebra Test ', 'metadata': {}}, {'app_name': 'abc', 'app_title': 'Apple Test'},
                      {'app_name': '--bad', 'app_title': 'Unsafe id'}]))
else:
    sys.exit(2)
