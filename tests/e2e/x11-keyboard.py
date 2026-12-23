"""A keyboard for an X11 display: presses the keys on each stdin line together, until stdin closes.

The X server sends them to the window with the focus, as it does with real keys.
"""
import ctypes
import sys

x11 = ctypes.CDLL('libX11.so.6')
xtst = ctypes.CDLL('libXtst.so.6')
x11.XOpenDisplay.restype = ctypes.c_void_p
display = ctypes.c_void_p(x11.XOpenDisplay(None))
if not display:
    sys.exit('There is no X11 display')
for line in sys.stdin:
    # X11 counts the key codes of the kernel from 8.
    keys = [int(code) + 8 for code in line.split()]
    for pressed, codes in ((1, keys), (0, reversed(keys))):
        for code in codes:
            xtst.XTestFakeKeyEvent(display, code, pressed, 0)
    x11.XSync(display, 0)
    print('pressed', flush=True)
