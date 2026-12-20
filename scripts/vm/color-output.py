"""A solid-color native window used to identify a captured output."""

import sys

import gi

gi.require_version("Gtk", "3.0")
from gi.repository import Gtk

window = Gtk.Window(title=sys.argv[1])
window.set_default_size(640, 400)
red, green, blue = (int(value) / 255 for value in sys.argv[2:5])


def draw(_widget, context):
    context.set_source_rgb(red, green, blue)
    context.paint()


canvas = Gtk.DrawingArea()
canvas.connect("draw", draw)
window.add(canvas)
window.connect("destroy", Gtk.main_quit)
window.show_all()
Gtk.main()
