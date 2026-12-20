#!/usr/bin/env python3
"""
Yaren Guide — AT-SPI erişilebilirlik ağacını SADECE OKUR.

- pyatspi bu makinede yok; org.a11y.Bus + org.a11y.atspi üzerinden Gio D-Bus (gdbus'un
  kullandığı aynı D-Bus API) ile taranır.
- Şifre alanlarına (password/password text) rol aşamasında dokunulur ve Name/Description
  dahil hiçbir özelliği okunmadan atlanır.
- Tıklama / tuş / fare kodu yoktur; yalnızca öğe adı, rolü ve ekran dikdörtgeni döner.
"""
import json
import sys
import time

PASSWORD_ROLE_HINTS = ("password", "passwd", "parola", "şifre", "sifre")
MAX_NODES = 1200
MAX_DEPTH = 25
CALL_TIMEOUT_MS = 500
DEADLINE_SECONDS = 5.0


def norm_tr(s: str) -> str:
    s = (s or "").lower().replace("ı", "i").replace("ş", "s").replace("ğ", "g")
    s = s.replace("ü", "u").replace("ö", "o").replace("ç", "c").replace("â", "a")
    return s


def is_password_role(role: str) -> bool:
    r = norm_tr(role)
    return any(h in r for h in PASSWORD_ROLE_HINTS)


def main() -> int:
    query = sys.argv[1] if len(sys.argv) > 1 else ""
    try:
        import gi
        gi.require_version("Gio", "2.0")
        from gi.repository import Gio, GLib
    except Exception as e:
        print(json.dumps({"ok": False, "error": f"python3-gi/Gio yok ({e})"}, ensure_ascii=False))
        return 0

    deadline = time.monotonic() + DEADLINE_SECONDS
    try:
        session = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        addr_r = session.call_sync(
            "org.a11y.Bus",
            "/org/a11y/bus",
            "org.a11y.Bus",
            "GetAddress",
            None,
            GLib.VariantType.new("(s)"),
            Gio.DBusCallFlags.NONE,
            1000,
            None,
        )
        address = addr_r.unpack()[0]
        conn = Gio.DBusConnection.new_for_address_sync(
            address,
            Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
            None,
            None,
        )
    except Exception as e:
        print(json.dumps({"ok": False, "error": f"AT-SPI servisine bağlanılamadı: {e}"}, ensure_ascii=False))
        return 0

    def call(dest, path, iface, method, params=None, ret_type=None):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return None
        try:
            return conn.call_sync(
                dest,
                path,
                iface,
                method,
                params,
                GLib.VariantType.new(ret_type) if ret_type else None,
                Gio.DBusCallFlags.NONE,
                min(CALL_TIMEOUT_MS, int(max(1, remaining * 1000))),
                None,
            ).unpack()
        except Exception:
            return None

    def get_prop(dest, path, prop):
        r = call(
            dest,
            path,
            "org.freedesktop.DBus.Properties",
            "Get",
            GLib.Variant("(ss)", ("org.a11y.atspi.Accessible", prop)),
            "(v)",
        )
        if not r:
            return ""
        v = r[0]
        return v if isinstance(v, str) else ""

    roots = call(
        "org.a11y.atspi.Registry",
        "/org/a11y/atspi/accessible/root",
        "org.a11y.atspi.Accessible",
        "GetChildren",
        None,
        "(a(so))",
    )
    if not roots:
        print(json.dumps({"ok": False, "error": "AT-SPI kayıt defteri cevap vermedi"}, ensure_ascii=False))
        return 0

    nodes = []
    visited = set()
    count = 0

    def state_visible(state):
        # AT-SPI states: showing=24, visible=29
        if not state:
            return True
        ints = state if isinstance(state, (list, tuple)) else []
        if not ints:
            return True
        words = [int(x) for x in ints]
        def has(bit):
            idx = bit // 32
            return idx < len(words) and bool(words[idx] & (1 << (bit % 32)))
        return has(24) or has(29)

    pos_cache = {}

    def get_pos(dest, path, coord):
        key = (dest, path, "pos", coord)
        if key in pos_cache:
            return pos_cache[key]
        p = call(dest, path, "org.a11y.atspi.Component", "GetPosition", GLib.Variant("(u)", (coord,)), "(ii)")
        res = (int(p[0]), int(p[1])) if p and len(p) == 2 else None
        pos_cache[key] = res
        return res

    def get_extents_coord(dest, path, coord):
        # Bazı uygulamalar (ör. Ghostty) GetExtents'ı ((iiii)) sarmalıyla döndürür.
        for ret in ("((iiii))", "(iiii)"):
            ext = call(dest, path, "org.a11y.atspi.Component", "GetExtents", GLib.Variant("(u)", (coord,)), ret)
            if ext:
                rect = ext[0] if (ret.startswith("((") and len(ext) == 1) else ext
                if isinstance(rect, (list, tuple)) and len(rect) == 4:
                    return int(rect[0]), int(rect[1]), int(rect[2]), int(rect[3])
        return None

    def get_size(dest, path):
        size = call(dest, path, "org.a11y.atspi.Component", "GetSize", None, "(ii)")
        if size and len(size) == 2 and int(size[0]) > 0 and int(size[1]) > 0:
            return int(size[0]), int(size[1])
        ext = get_extents_coord(dest, path, 0)
        if ext and ext[2] > 0 and ext[3] > 0:
            return ext[2], ext[3]
        return None

    ROOT_ROLES = ("window", "frame", "dialog", "desktop frame", "application")

    def window_origin(ancestors):
        # Metin/öğe pencere-göreli koordinat veriyorsa en yakın pencere/frame kökünün ekran konumu.
        for anc in reversed(ancestors):
            if anc["role"] in ROOT_ROLES:
                p0 = get_pos(anc["dest"], anc["path"], 0)
                if p0 and p0 != (0, 0):
                    return p0
                return (0, 0)
        return (0, 0)

    def parent_chain_xy(rel, ancestors):
        # rel: öğenin ebeveyne göre (PARENT=2) koordinatı; ebeveyn zinciri boyunca topla.
        total_x, total_y = rel
        for anc in reversed(ancestors):
            if anc["role"] in ROOT_ROLES:
                org = get_pos(anc["dest"], anc["path"], 0)
                if not org:
                    e0 = get_extents_coord(anc["dest"], anc["path"], 0)
                    org = (e0[0], e0[1]) if e0 else (0, 0)
                return total_x + org[0], total_y + org[1]
            ap = get_pos(anc["dest"], anc["path"], 2)
            if ap:
                total_x += ap[0]
                total_y += ap[1]
        w_org = window_origin(ancestors)
        return total_x + w_org[0], total_y + w_org[1]

    def resolve_xy(dest, path, role, ancestors):
        if role in ROOT_ROLES:
            # Kök pencereler gerçekten 0,0'da olabilir.
            p0 = get_pos(dest, path, 0)
            if p0:
                return p0
            e0 = get_extents_coord(dest, path, 0)
            if e0:
                return (e0[0], e0[1])
            return (0, 0)
        # 1) SCREEN (0) koordinatı
        p0 = get_pos(dest, path, 0)
        if p0 and p0 != (0, 0):
            return p0
        # 2) GetExtents SCREEN (0)
        e0 = get_extents_coord(dest, path, 0)
        if e0 and (e0[0], e0[1]) != (0, 0):
            return (e0[0], e0[1])
        # 3) WINDOW (1): pencere-göreli + pencere kökünün ekran konumu
        w_org = window_origin(ancestors)
        p1 = get_pos(dest, path, 1)
        if p1 and p1 != (0, 0):
            return (w_org[0] + p1[0], w_org[1] + p1[1])
        e1 = get_extents_coord(dest, path, 1)
        if e1 and (e1[0], e1[1]) != (0, 0):
            return (w_org[0] + e1[0], w_org[1] + e1[1])
        # 4) PARENT (2): ebeveyn zincirinin ekran konumunu topla
        p2 = get_pos(dest, path, 2)
        if p2 and p2 != (0, 0):
            return parent_chain_xy(p2, ancestors)
        e2 = get_extents_coord(dest, path, 2)
        if e2 and (e2[0], e2[1]) != (0, 0):
            return parent_chain_xy((e2[0], e2[1]), ancestors)
        # Koordinat alınamadı: (0,0) dön; TypeScript noCoords işaretler, overlay çizilmez.
        return (0, 0)

    def extents(dest, path, role, ancestors):
        size = get_size(dest, path)
        if not size:
            return None
        x, y = resolve_xy(dest, path, role, ancestors)
        return x, y, size[0], size[1]

    def walk(dest, path, depth, ancestors=()):
        nonlocal count
        if depth > MAX_DEPTH or count >= MAX_NODES or time.monotonic() > deadline:
            return
        key = (dest, path)
        if key in visited or not dest or not path:
            return
        visited.add(key)
        count += 1

        role_r = call(dest, path, "org.a11y.atspi.Accessible", "GetRoleName", None, "(s)")
        role = role_r[0] if role_r else ""
        # Şifre alanını isim/açıklama okumadan tamamen atla.
        if is_password_role(role):
            return

        name = get_prop(dest, path, "Name")
        desc = get_prop(dest, path, "Description")
        children_ancestors = ancestors + ({"dest": dest, "path": path, "role": role},)
        if name or desc:
            state = call(dest, path, "org.a11y.atspi.Accessible", "GetState", None, "(au)")
            state = state[0] if state else None
            if state_visible(state):
                rect = extents(dest, path, role, ancestors)
                if rect:
                    x, y, w, h = rect
                    if w > 0 and h > 0:
                        item = {
                            "name": name or "",
                            "description": desc or "",
                            "role": role or "",
                            "x": x,
                            "y": y,
                            "width": w,
                            "height": h,
                        }
                        nodes.append(item)

        kids = call(dest, path, "org.a11y.atspi.Accessible", "GetChildren", None, "(a(so))")
        if kids:
            for d, p in kids[0]:
                if d and p and p != "/org/a11y/atspi/null":
                    walk(d, p, depth + 1, children_ancestors)

    root_list = list(roots[0])
    # Yaren (Electron) pencereleri önce taranır: ağacın sonunda kalıp süre dolmasın.
    root_list.sort(key=lambda rp: 0 if (rp[0] and rp[1] and get_prop(rp[0], rp[1], "Name") == "electron") else 1)
    for dest, path in root_list:
        if dest and path:
            walk(dest, path, 0, ())

    print(json.dumps({"ok": True, "query": query, "nodes": nodes}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}, ensure_ascii=False))
        sys.exit(0)
