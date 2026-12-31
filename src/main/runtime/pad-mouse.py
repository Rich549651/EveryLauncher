"""Turns Xbox controllers into a mouse, with the same controls as Steam's layout for the Deck.

Steam gives these controllers an empty layout for programs made for a mouse. Prints "X" for each
press of X. Pauses when it reads "-", until "+". Ends when its input closes, so it never outlives the app that started it.
"""
import fcntl, os, select, struct, sys, time

EVENT = struct.Struct('llHHi')
SYN, KEY, REL, ABS = 0, 1, 2, 3
BTN_SOUTH, BTN_X, BTN_LEFT, BTN_RIGHT = 0x130, 0x133, 0x110, 0x111
REL_X, REL_Y, REL_WHEEL = 0, 1, 8
MICROSOFT = '045e'
TICK = 0.008
SPEED = 1300  # pixels a second with the stick all the way over
NOTCHES = 14  # of the wheel, likewise
DEAD = 0.14


def curve(x, y):
    """Direction and strength of a stick, slow near the middle to allow small steps."""
    size = min(1.0, (x * x + y * y) ** 0.5)
    if size <= DEAD: return 0.0, 0.0
    strength = ((size - DEAD) / (1 - DEAD)) ** 2
    return x / size * strength, y / size * strength


class Pad:
    def __init__(self, axes):
        """`axes`: value, minimum and maximum by code. Over Bluetooth the right stick has other codes than by cable."""
        self.limits = {code: (low, high) for code, (_, low, high) in axes.items()}
        self.values = {code: value for code, (value, _, _) in axes.items()}
        bluetooth = 9 in axes
        self.point = (2, 5) if bluetooth else (3, 4)
        self.triggers = {9 if bluetooth else 5: BTN_LEFT, 10 if bluetooth else 2: BTN_RIGHT}
        self.held = set()
        self.rest = [0.0, 0.0, 0.0]

    def part(self, code):
        """0..1"""
        low, high = self.limits.get(code, (0, 0))
        return (self.values[code] - low) / (high - low) if high > low else 0.5

    def stick(self, codes):
        return curve(*(self.part(code) * 2 - 1 for code in codes))

    def handle(self, kind, code, value):
        """Returns mouse buttons that changed, and whether X was pressed."""
        if kind == KEY: return [], code == BTN_X and value == 1
        if kind != ABS or code not in self.values: return [], False
        self.values[code] = value
        button = self.triggers.get(code)
        if button is None: return [], False
        down = self.part(code) > (0.25 if button in self.held else 0.4)
        if down == (button in self.held): return [], False
        (self.held.add if down else self.held.discard)(button)
        return [(KEY, button, int(down))], False

    def moving(self):
        return any(self.stick(self.point)) or self.stick((0, 1))[1] != 0

    def move(self, seconds):
        x, y = self.stick(self.point)
        wheel = -self.stick((0, 1))[1]
        events = []
        for i, (code, amount) in enumerate(((REL_X, x * SPEED), (REL_Y, y * SPEED), (REL_WHEEL, wheel * NOTCHES))):
            if amount == 0:
                self.rest[i] = 0.0
                continue
            self.rest[i] += amount * seconds
            whole = int(self.rest[i])
            self.rest[i] -= whole
            if whole: events.append((REL, code, whole))
        return events


def open_pad(path):
    file = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
    try:
        def bits(kind, size):
            data = bytearray(size)
            fcntl.ioctl(file, 0x80004520 | kind | size << 16, data)
            return lambda bit: bool(data[bit // 8] >> bit % 8 & 1)
        if not bits(KEY, 96)(BTN_SOUTH): raise OSError('not a gamepad')
        has, axes = bits(ABS, 8), {}
        for code in range(0x10):
            if has(code):
                info = bytearray(24)
                fcntl.ioctl(file, 0x80184540 + code, info)
                axes[code] = struct.unpack('6i', info)[:3]
        return file, Pad(axes)
    except OSError:
        os.close(file)
        raise


def create_mouse():
    mouse = os.open('/dev/uinput', os.O_WRONLY | os.O_NONBLOCK)
    for request, values in ((0x40045564, (KEY, REL)), (0x40045565, (BTN_LEFT, BTN_RIGHT)), (0x40045566, (REL_X, REL_Y, REL_WHEEL))):
        for value in values: fcntl.ioctl(mouse, request, value)
    fcntl.ioctl(mouse, 0x405c5503, struct.pack('4H80sI', 6, 1, 1, 1, b'EveryLauncher mouse', 0))
    fcntl.ioctl(mouse, 0x5501)
    return mouse


def controllers():
    for name in os.listdir('/sys/class/input'):
        if not name.startswith('event'): continue
        try:
            with open(f'/sys/class/input/{name}/device/id/vendor') as file:
                if file.read().strip() == MICROSOFT: yield '/dev/input/' + name
        except OSError: pass


def main(moves):
    mouse = create_mouse() if moves else None

    def send(events):
        if mouse is None or not events: return
        os.write(mouse, b''.join(EVENT.pack(0, 0, *event) for event in [*events, (SYN, 0, 0)]))

    pads, scan, last, paused = {}, 0.0, time.monotonic(), False
    while True:
        now = time.monotonic()
        if now >= scan:
            scan = now + 1
            for path in controllers():
                if path in pads: continue
                try: pads[path] = open_pad(path)
                except OSError: pass  # just connected, or not a gamepad
        moving = mouse is not None and not paused and any(pad.moving() for _, pad in pads.values())
        files = {file: path for path, (file, _) in pads.items()}
        ready = select.select([0, *files], [], [], TICK if moving else 1)[0]
        if 0 in ready:
            orders = os.read(0, 64)
            if not orders: return
            paused = orders.endswith(b'-')
            if paused: send([(KEY, button, 0) for _, pad in pads.values() for button in pad.held])
        for file in ready:
            if file == 0: continue
            pad = pads[files[file]][1]
            try:
                data = os.read(file, EVENT.size * 64)
                for _, _, *event in EVENT.iter_unpack(data):
                    changes, pressed = pad.handle(*event)
                    if paused: continue
                    send(changes)
                    if pressed: print('X', flush=True)
            except OSError:  # it was switched off
                send([(KEY, button, 0) for button in pad.held])
                os.close(file)
                del pads[files[file]]
        now = time.monotonic()
        # A stick that was at rest starts from here, not from its last movement.
        elapsed = min(now - last, 0.05) if moving else 0
        last = now
        if elapsed:
            for _, pad in pads.values(): send(pad.move(elapsed))


if __name__ == '__main__':
    main(sys.argv[1:] != ['buttons'])
