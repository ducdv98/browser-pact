"""A keyboard plugged into mutter: taps Shift for each line on stdin, until stdin closes.

Mutter lets an app move the focus only after real input. Input sent through the Chrome DevTools
Protocol never reaches the compositor, so without this a focus request is refused. The keyboard
stays connected because Chrome forgets the input when it goes away.
"""
import sys

from gi.repository import Gio, GLib

NAME = 'org.gnome.Mutter.RemoteDesktop'
SESSION = NAME + '.Session'
LEFT_SHIFT = 42

bus = Gio.bus_get_sync(Gio.BusType.SESSION)


def call(path, interface, method, arguments=None):
    return bus.call_sync(NAME, path, interface, method, arguments, None, Gio.DBusCallFlags.NONE, 5000, None)


session = call('/org/gnome/Mutter/RemoteDesktop', NAME, 'CreateSession').unpack()[0]
call(session, SESSION, 'Start')
for _ in sys.stdin:
    for pressed in (True, False):
        call(session, SESSION, 'NotifyKeyboardKeycode', GLib.Variant('(ub)', (LEFT_SHIFT, pressed)))
    print('tapped', flush=True)
