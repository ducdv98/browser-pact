"""A window of another program, from which the Person drags text with a real drag of the desktop.

Arguments: X and Y of the window on the screen. Prints "ready" once it shows, and for each drag "end ACTION", where
ACTION is what the place of the drop answered: "copy", "move", or "none" when nothing took it.
"""
import sys

import gi

gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
from gi.repository import Gdk, GLib, Gtk

window = Gtk.Window()
window.set_decorated(False)
window.set_keep_above(True)
window.set_default_size(120, 60)
source = Gtk.EventBox()
source.add(Gtk.Label(label='Drag me'))
actions = Gdk.DragAction.COPY | Gdk.DragAction.MOVE
source.drag_source_set(Gdk.ModifierType.BUTTON1_MASK, [Gtk.TargetEntry.new('text/plain', 0, 0)], actions)
source.connect('drag-data-get', lambda widget, context, data, info, time: data.set_text('PERSON', -1))


def ended(widget, context):
    action = context.get_selected_action() if context.get_dest_window() else Gdk.DragAction(0)
    took = 'move' if action & Gdk.DragAction.MOVE else 'copy' if action & Gdk.DragAction.COPY else 'none'
    print('end ' + took, flush=True)


source.connect('drag-end', ended)
source.connect('drag-failed', lambda *ignored: False)
window.add(source)
window.move(int(sys.argv[1]), int(sys.argv[2]))
window.show_all()
GLib.timeout_add(300, lambda: print('ready', flush=True))
Gtk.main()
