"""A keyboard and a mouse for an X11 display, until stdin closes.

A line of key codes presses these keys together. The X server sends them to the window with the focus, as it does with
real keys. A line "mouse X Y" moves the mouse to that place on the screen.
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
    if line.startswith('mouse'):
        x, y = (int(part) for part in line.split()[1:])
        xtst.XTestFakeMotionEvent(display, -1, x, y, 0)
        x11.XSync(display, 0)
        print('moved', flush=True)
        continue
    # X11 counts the key codes of the kernel from 8.
    keys = [int(code) + 8 for code in line.split()]
    for pressed, codes in ((1, keys), (0, reversed(keys))):
        for code in codes:
            xtst.XTestFakeKeyEvent(display, code, pressed, 0)
    x11.XSync(display, 0)
    print('pressed', flush=True)
