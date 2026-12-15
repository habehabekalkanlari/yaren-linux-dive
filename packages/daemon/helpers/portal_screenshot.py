#!/usr/bin/env python3
"""xdg-desktop-portal Screenshot yardımcısı (Wayland).

Çıktı (stdout, tek satır JSON):
  {"ok": true, "uri": "file:///..."}  veya  {"ok": false, "error": "..."}

Sadece oturum D-Bus'ı kullanır; ağ erişimi yok. Sistemdeki python-gobject ile çalışır.
"""
import json
import os
import random
import sys

try:
    import gi

    gi.require_version("Gio", "2.0")
    from gi.repository import Gio, GLib
except Exception as exc:  # python-gobject yok
    print(json.dumps({"ok": False, "error": f"python-gobject yok: {exc}"}))
    sys.exit(0)

TIMEOUT_MS = int(os.environ.get("YAREN_PORTAL_TIMEOUT_MS", "6000"))


def main() -> None:
    try:
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": f"D-Bus yok: {exc}"}))
        return

    token = f"yaren{random.randint(100000, 999999)}"
    sender = bus.get_unique_name().lstrip(":").replace(".", "_")
    request_path = f"/org/freedesktop/portal/desktop/request/{sender}/{token}"
    loop = GLib.MainLoop()
    result = {"ok": False, "error": "portal zaman aşımı"}

    def on_response(_conn, _sender, _path, _iface, _signal, params):
        code, results = params.unpack()
        if code == 0 and results.get("uri"):
            result.clear()
            result.update({"ok": True, "uri": results["uri"]})
        else:
            result["error"] = f"portal reddetti (kod {code})"
        loop.quit()

    bus.signal_subscribe(
        "org.freedesktop.portal.Desktop",
        "org.freedesktop.portal.Request",
        "Response",
        request_path,
        None,
        Gio.DBusSignalFlags.NONE,
        on_response,
    )
    try:
        bus.call_sync(
            "org.freedesktop.portal.Desktop",
            "/org/freedesktop/portal/desktop",
            "org.freedesktop.portal.Screenshot",
            "Screenshot",
            GLib.Variant(
                "(sa{sv})",
                ("", {"handle_token": GLib.Variant("s", token),
                      "interactive": GLib.Variant("b", False),
                      "modal": GLib.Variant("b", False)}),
            ),
            GLib.VariantType("(o)"),
            Gio.DBusCallFlags.NONE,
            3000,
            None,
        )
    except Exception as exc:
        print(json.dumps({"ok": False, "error": f"portal çağrısı başarısız: {exc}"}))
        return

    GLib.timeout_add(TIMEOUT_MS, loop.quit)
    loop.run()
    print(json.dumps(result))


if __name__ == "__main__":
    main()
