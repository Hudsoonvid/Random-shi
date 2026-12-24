#!/usr/bin/env python3
"""mousehop: push the cursor into a screen edge, the Logitech mouse switches to
the other computer and the cursor shows up at the same height over there.

Run it on BOTH computers (macOS or Windows). See README.md.
"""
import argparse
import ctypes
import hashlib
import hmac
import json
import os
import socket
import sys
import threading
import time
import uuid

LOGITECH = 0x046D
PORT = 45654
CHANGE_HOST = 0x1814      # HID++ feature: Easy-Switch
DEVICE_NAME = 0x0005      # HID++ feature: device name and type
POINTERS = {3, 4, 5}      # mouse, trackpad, trackball
SWID = 0x0B               # tags our requests so other software's replies are ignored
INSET = 30                # px from the edge where the cursor lands
DWELL = 0.12              # seconds the cursor must sit on the edge


# ---------------------------------------------------------------- HID++ (mouse)

def load_hid():
    try:
        import hid
    except ImportError:
        sys.exit("missing hidapi, run: pip install hidapi")
    hid.enumerate(LOGITECH, 0)  # initialises the library
    if sys.platform == "darwin":
        # hidapi seizes devices by default on macOS, which would freeze the mouse
        try:
            ctypes.CDLL(hid.__file__).hid_darwin_set_open_exclusive(0)
        except (OSError, AttributeError):
            print("warning: could not turn off exclusive HID access")
    return hid


def request(dev, index, feature, function, *params, timeout=0.2):
    """Send one HID++ long report and return the 16 reply bytes, or None."""
    msg = [0x11, index, feature, (function << 4) | SWID, *params]
    if dev.write(bytes(msg + [0] * (20 - len(msg)))) < 0:
        return None
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        r = dev.read(20, 20)
        if len(r) < 5 or r[1] != index:
            continue
        if r[2] in (0x8F, 0xFF) and r[3] == feature:  # error reply
            return None
        if r[2] == feature and r[3] == msg[3]:
            return list(r[4:]) + [0] * 16
    return None


def feature_index(dev, index, feature_id):
    r = request(dev, index, 0x00, 0, feature_id >> 8, feature_id & 0xFF)
    return r[0] if r and r[0] else None


class Mouse:
    def __init__(self, hid):
        self.hid = hid
        self.cache = None  # (path, device index, ChangeHost feature index)

    def _interfaces(self):
        seen = set()
        for d in self.hid.enumerate(LOGITECH, 0):
            page, usage = d.get("usage_page"), d.get("usage")
            if page not in (0xFF00, 0xFF43) or (page == 0xFF00 and usage == 1):
                continue
            if d["path"] not in seen:
                seen.add(d["path"])
                yield d

    def _open(self, path):
        dev = self.hid.device()
        dev.open_path(path)
        return dev

    def find(self):
        """Return (open device, device index, feature index, info) or None."""
        if self.cache:
            path, index, feat = self.cache
            try:
                dev = self._open(path)
                info = request(dev, index, feat, 0)
                if info:
                    return dev, index, feat, info
                dev.close()
            except OSError:
                pass
            self.cache = None
        for d in self._interfaces():
            try:
                dev = self._open(d["path"])
            except OSError:
                continue
            try:
                # 0xFF = bluetooth/cable, 1-6 = slots on a Bolt/Unifying receiver
                for index in (0xFF, 1, 2, 3, 4, 5, 6):
                    feat = feature_index(dev, index, CHANGE_HOST)
                    if feat is None:
                        continue
                    name = feature_index(dev, index, DEVICE_NAME)
                    kind = request(dev, index, name, 2) if name else None
                    if kind and kind[0] not in POINTERS:
                        continue  # a Logitech keyboard, not the mouse
                    info = request(dev, index, feat, 0)
                    if info:
                        self.cache = (d["path"], index, feat)
                        return dev, index, feat, info
            except OSError:
                pass
            dev.close()
        return None


# ------------------------------------------------------------- cursor / screens

class MacCursor:
    def __init__(self):
        class Point(ctypes.Structure):
            _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]

        class Rect(ctypes.Structure):
            _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double),
                        ("w", ctypes.c_double), ("h", ctypes.c_double)]

        cg = ctypes.CDLL("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices")
        cf = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
        cg.CGEventCreate.restype = ctypes.c_void_p
        cg.CGEventCreate.argtypes = [ctypes.c_void_p]
        cg.CGEventGetLocation.restype = Point
        cg.CGEventGetLocation.argtypes = [ctypes.c_void_p]
        cf.CFRelease.argtypes = [ctypes.c_void_p]
        cg.CGDisplayBounds.restype = Rect
        cg.CGDisplayBounds.argtypes = [ctypes.c_uint32]
        cg.CGWarpMouseCursorPosition.argtypes = [Point]
        cg.CGAssociateMouseAndMouseCursorPosition.argtypes = [ctypes.c_int]
        cg.CGEventSourceButtonState.restype = ctypes.c_bool
        cg.CGEventSourceButtonState.argtypes = [ctypes.c_int32, ctypes.c_uint32]
        self.cg, self.cf, self.Point = cg, cf, Point

    def position(self):
        event = self.cg.CGEventCreate(None)
        p = self.cg.CGEventGetLocation(event)
        self.cf.CFRelease(event)
        return p.x, p.y

    def screens(self):
        ids = (ctypes.c_uint32 * 16)()
        count = ctypes.c_uint32()
        self.cg.CGGetActiveDisplayList(16, ids, ctypes.byref(count))
        rects = (self.cg.CGDisplayBounds(ids[i]) for i in range(count.value))
        return [(r.x, r.y, r.w, r.h) for r in rects]

    def move(self, x, y):
        self.cg.CGWarpMouseCursorPosition(self.Point(x, y))
        self.cg.CGAssociateMouseAndMouseCursorPosition(1)  # skip the post-warp freeze

    def button_down(self):
        return any(self.cg.CGEventSourceButtonState(0, b) for b in (0, 1, 2))


class WindowsCursor:
    def __init__(self):
        from ctypes import wintypes
        self.wt = wintypes
        self.user32 = ctypes.windll.user32
        try:  # real pixels on scaled displays
            ctypes.windll.shcore.SetProcessDpiAwareness(2)
        except (AttributeError, OSError):
            self.user32.SetProcessDPIAware()

    def position(self):
        p = self.wt.POINT()
        self.user32.GetCursorPos(ctypes.byref(p))
        return p.x, p.y

    def screens(self):
        found = []
        proc = ctypes.WINFUNCTYPE(
            ctypes.c_int, self.wt.HMONITOR, self.wt.HDC,
            ctypes.POINTER(self.wt.RECT), self.wt.LPARAM)

        def add(_monitor, _dc, rect, _data):
            r = rect.contents
            found.append((r.left, r.top, r.right - r.left, r.bottom - r.top))
            return 1

        self.user32.EnumDisplayMonitors(None, None, proc(add), 0)
        return found

    def move(self, x, y):
        self.user32.SetCursorPos(int(x), int(y))

    def button_down(self):
        return any(self.user32.GetAsyncKeyState(vk) & 0x8000 for vk in (1, 2, 4))


def get_cursor():
    if sys.platform == "darwin":
        return MacCursor()
    if sys.platform == "win32":
        return WindowsCursor()
    sys.exit("only macOS and Windows are supported")


# ------------------------------------------------------------------- geometry

def outer_screen(screens, edge):
    """The display that sticks out furthest toward `edge`."""
    key = {"left": lambda s: -s[0], "right": lambda s: s[0] + s[2],
           "top": lambda s: -s[1], "bottom": lambda s: s[1] + s[3]}[edge]
    return max(screens, key=key)


def edge_ratio(screens, pos, edge):
    """How far along the edge the cursor is (0..1), or None if not on it."""
    x, y = pos
    sx, sy, sw, sh = outer_screen(screens, edge)
    side = edge in ("left", "right")
    on_edge = {"left": x <= sx + 1, "right": x >= sx + sw - 2,
               "top": y <= sy + 1, "bottom": y >= sy + sh - 2}[edge]
    inside = sy <= y < sy + sh if side else sx <= x < sx + sw
    if not (on_edge and inside):
        return None
    along = (y - sy) / sh if side else (x - sx) / sw
    return min(max(along, 0.0), 1.0)


def landing_point(screens, edge, ratio):
    sx, sy, sw, sh = outer_screen(screens, edge)
    if edge in ("left", "right"):
        x = sx + INSET if edge == "left" else sx + sw - INSET
        return x, sy + ratio * (sh - 1)
    y = sy + INSET if edge == "top" else sy + sh - INSET
    return sx + ratio * (sw - 1), y


# -------------------------------------------------------------------- network

def pack(key, body):
    data = json.dumps(body, sort_keys=True).encode()
    return hmac.new(key, data, hashlib.sha256).digest() + data


def unpack(key, packet):
    mac, data = packet[:32], packet[32:]
    if not hmac.compare_digest(mac, hmac.new(key, data, hashlib.sha256).digest()):
        return None
    return json.loads(data)


def send_position(peer, port, key, ratio):
    """Tell the other computer where to put its cursor. True once it confirms."""
    msg_id = uuid.uuid4().hex
    packet = pack(key, {"type": "move", "id": msg_id, "ratio": ratio})
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.settimeout(0.15)
        for _ in range(3):
            try:
                s.sendto(packet, (peer, port))
                reply = unpack(key, s.recv(1024))
            except OSError:
                continue
            if reply == {"type": "ack", "id": msg_id}:
                return True
    return False


def listen(sock, key, on_move):
    last_id = None
    while True:
        try:
            packet, addr = sock.recvfrom(1024)
            msg = unpack(key, packet)
            if not msg or msg.get("type") != "move":
                continue
            if msg["id"] != last_id:  # retries must not move the cursor twice
                last_id = msg["id"]
                on_move(float(msg["ratio"]))
            sock.sendto(pack(key, {"type": "ack", "id": msg["id"]}), addr)
        except (OSError, ValueError, KeyError) as e:
            print("network error:", e)
            time.sleep(0.2)


# ------------------------------------------------------------------- commands

def cmd_probe(_args):
    found = Mouse(load_hid()).find()
    if not found:
        sys.exit("no Easy-Switch Logitech mouse found on this computer")
    dev, _index, _feat, info = found
    dev.close()
    print(f"mouse found: {info[0]} channels, this computer is channel {info[1] + 1}")


def switch(found, host):
    dev, index, feat, _info = found
    msg = [0x11, index, feat, (1 << 4) | SWID, host - 1]
    dev.write(bytes(msg + [0] * (20 - len(msg))))  # the mouse leaves, no reply
    dev.close()


def cmd_switch(args):
    found = Mouse(load_hid()).find()
    if not found:
        sys.exit("no mouse found")
    switch(found, args.host)


def cmd_run(args):
    key = (args.key or os.environ.get("MOUSEHOP_KEY", "")).encode()
    if not key:
        sys.exit("set a shared password with --key (same on both computers)")
    cursor = get_cursor()
    mouse = Mouse(load_hid())
    armed = threading.Event()  # off until the cursor has left the edge once

    def arrive(ratio):
        armed.clear()
        cursor.move(*landing_point(cursor.screens(), args.edge, ratio))

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.bind(("0.0.0.0", args.port))
    threading.Thread(target=listen, args=(sock, key, arrive), daemon=True).start()
    print(f"mousehop running: {args.edge} edge -> {args.peer} (channel {args.host}). ctrl+c to stop")

    screens, checked, since = cursor.screens(), time.monotonic(), None
    while True:
        time.sleep(0.01)
        now = time.monotonic()
        if now - checked > 3:  # monitors get plugged and unplugged
            screens, checked = cursor.screens(), now
        ratio = edge_ratio(screens, cursor.position(), args.edge)
        if ratio is None:
            armed.set()
            since = None
            continue
        if not armed.is_set() or cursor.button_down():
            since = None
            continue
        since = since or now
        if now - since < DWELL:
            continue
        armed.clear()
        since = None
        found = mouse.find()
        if not found:
            print("mouse is not on this computer, not switching")
        elif send_position(args.peer, args.port, key, ratio):
            switch(found, args.host)
        else:
            # never strand the mouse on a computer that isn't listening
            print(f"{args.peer} did not answer, not switching")
            found[0].close()


def main():
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("probe", help="find the mouse and show its channel").set_defaults(fn=cmd_probe)
    s = sub.add_parser("switch", help="send the mouse to a channel (test)")
    s.add_argument("host", type=int, choices=[1, 2, 3])
    s.set_defaults(fn=cmd_switch)
    r = sub.add_parser("run", help="watch the screen edge")
    r.add_argument("--edge", required=True, choices=["left", "right", "top", "bottom"],
                   help="edge of THIS screen that faces the other computer")
    r.add_argument("--peer", required=True, help="IP or hostname of the other computer")
    r.add_argument("--host", required=True, type=int, choices=[1, 2, 3],
                   help="Easy-Switch channel of the OTHER computer")
    r.add_argument("--key", help="shared password (or MOUSEHOP_KEY env var)")
    r.add_argument("--port", type=int, default=PORT)
    r.set_defaults(fn=cmd_run)
    args = p.parse_args()
    try:
        args.fn(args)
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
