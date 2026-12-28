"""The Person's mouse and keyboard on an X11 display, until stdin closes.

One command on each line: "move X Y", "down BUTTON", "up BUTTON", "keydown NAME", "keyup NAME" (X key names) and
"sync", which answers once the X server has taken everything before it. Buttons 4 and 5 are the wheel.
"""
import ctypes
import sys

x11 = ctypes.CDLL('libX11.so.6')
xtst = ctypes.CDLL('libXtst.so.6')
x11.XOpenDisplay.restype = ctypes.c_void_p
x11.XStringToKeysym.restype = ctypes.c_ulong
x11.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
display = ctypes.c_void_p(x11.XOpenDisplay(None))
if not display:
    sys.exit('There is no X11 display')
for line in sys.stdin:
    command, *args = line.split()
    if command == 'move':
        xtst.XTestFakeMotionEvent(display, -1, int(args[0]), int(args[1]), 0)
    elif command in ('down', 'up'):
        xtst.XTestFakeButtonEvent(display, int(args[0]), command == 'down', 0)
    elif command in ('keydown', 'keyup'):
        code = x11.XKeysymToKeycode(display, x11.XStringToKeysym(args[0].encode()))
        xtst.XTestFakeKeyEvent(display, code, command == 'keydown', 0)
    elif command == 'sync':
        x11.XSync(display, 0)
        print('synced', flush=True)
    x11.XFlush(display)
