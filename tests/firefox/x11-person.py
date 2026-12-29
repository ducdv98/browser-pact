"""The Person's mouse and keyboard on an X11 display, until stdin closes.

One command on each line: "move X Y", "down BUTTON", "up BUTTON", "keydown NAME", "keyup NAME" (X key names) and
"sync", which answers once the X server has taken everything before it. Buttons 4 and 5 are the wheel.
"find R G B" answers where on the screen that colour is: "found COUNT LEFT TOP
RIGHT BOTTOM", of every second pixel of every second row.
"""
import ctypes
import sys

x11 = ctypes.CDLL('libX11.so.6')
xtst = ctypes.CDLL('libXtst.so.6')
x11.XOpenDisplay.restype = ctypes.c_void_p
x11.XStringToKeysym.restype = ctypes.c_ulong
x11.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
for name, result, arguments in (
        ('XDefaultRootWindow', ctypes.c_ulong, [ctypes.c_void_p]),
        ('XDisplayWidth', ctypes.c_int, [ctypes.c_void_p, ctypes.c_int]),
        ('XDisplayHeight', ctypes.c_int, [ctypes.c_void_p, ctypes.c_int]),
        ('XGetImage', ctypes.c_void_p, [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_int, ctypes.c_uint,
                                        ctypes.c_uint, ctypes.c_ulong, ctypes.c_int]),
        ('XGetPixel', ctypes.c_ulong, [ctypes.c_void_p, ctypes.c_int, ctypes.c_int]),
        ('XDestroyImage', ctypes.c_int, [ctypes.c_void_p])):
    function = getattr(x11, name)
    function.restype, function.argtypes = result, arguments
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
    elif command == 'find':
        wanted = [int(value) for value in args]
        width, height = x11.XDisplayWidth(display, 0), x11.XDisplayHeight(display, 0)
        # AllPlanes, ZPixmap
        image = x11.XGetImage(display, x11.XDefaultRootWindow(display), 0, 0, width, height, ctypes.c_ulong(-1).value, 2)
        points = []
        for y in range(0, height, 2):
            for x in range(0, width, 2):
                pixel = x11.XGetPixel(image, x, y)
                if all(abs((pixel >> shift & 255) - value) <= 12 for shift, value in zip((16, 8, 0), wanted)):
                    points.append((x, y))
        x11.XDestroyImage(image)
        xs, ys = [x for x, _ in points] or [0], [y for _, y in points] or [0]
        print('found', len(points), min(xs), min(ys), max(xs), max(ys), flush=True)
    elif command == 'sync':
        x11.XSync(display, 0)
        print('synced', flush=True)
    x11.XFlush(display)
