#!/usr/bin/env python3
"""
Yaren Guide — AT-SPI erişilebilirlik ağacını SADECE OKUR; isteğe bağlı yazar.

- pyatspi bu makinede yok; org.a11y.Bus + org.a11y.atspi üzerinden Gio D-Bus (gdbus'un
  kullandığı aynı D-Bus API) ile taranır.
- Şifre alanlarına (password/password text) rol aşamasında dokunulur ve Name/Description
  dahil hiçbir özelliği okunmadan atlanır.
- --press: yalnızca Action.DoAction (press/click/activate) çağırır.
- --type: yalnızca yazılabilir alana (text/entry/text entry/combo box, şifre hariç)
  org.a11y.atspi.EditableText.SetTextContents ile yazar; klavye/fare taklidi yoktur.
  Ardından Text.GetText ile geri okur. --enter verilirse Action "activate/enter" çağırır.
- --read: Guide ile bulunan öğenin metnini org.a11y.atspi.Text.GetText ile okur;
  JSON: found, name, role, text, truncated. Şifre alanları hiç okunmaz.
- --read-window [--title ...]: pencereyi (başlık yoksa aktif/öndeki) tarar; görünür
  label/text/entry/heading/link/button metinlerini sırayla toplar (en fazla 4000
  karakter, tekrar/boş atlanır, şifre alanları atlanır). JSON: aynı alanlar + items.
- --windows: görünür pencerelerin başlıklarını ve aktif pencere başlığını döner.
  JSON: {"ok": true, "windows": [...], "active": "..."}.
- Varsayılan mod yalnızca öğe adı, rolü ve ekran dikdörtgeni döner.
"""
import json
import sys
import time

PASSWORD_ROLE_HINTS = ("password", "passwd", "parola", "şifre", "sifre")
MAX_NODES = 1200
MAX_DEPTH = 25
CALL_TIMEOUT_MS = 500
DEADLINE_SECONDS = 5.0
PRESS_DEADLINE_SECONDS = 8.0
TYPE_DEADLINE_SECONDS = 9.0
READ_DEADLINE_SECONDS = 9.0
WINDOWS_DEADLINE_SECONDS = 2.0
MAX_READ_CHARS = 4000
ACTION_IFACE = "org.a11y.atspi.Action"
EDITABLE_IFACE = "org.a11y.atspi.EditableText"
TEXT_IFACE = "org.a11y.atspi.Text"
# Yalnızca basılabilir roller (şifre alanları hiçbir zaman basılmaz).
PRESSABLE_ROLES = (
    "push button", "button", "toggle button", "menu item", "link",
    "check box", "tab", "page tab", "list item",
)
# Aksiyon adı kontrolü: 'action 0' körlemesine çağrılmaz.
PRESS_ACTION_NAMES = ("press", "click", "activate")
# Yalnızca yazılabilir roller (şifre alanları hiçbir zaman yazılmaz).
WRITABLE_ROLES = ("text", "entry", "text entry", "combo box")
# Enter yalnızca açıkça istendiğinde ve yalnızca bu adlı aksiyonla çağrılır.
ENTER_ACTION_NAMES = ("activate", "enter", "return")
# Pencere okumada sırayla toplanan görünür roller.
WINDOW_COLLECT_ROLES = (
    "label", "static", "text", "entry", "text entry", "heading", "link",
    "push button", "button", "toggle button", "check box", "radio button",
    "menu item", "tab", "page tab", "list item", "combo box", "paragraph",
)
# Metin içeriği Text.GetText ile okunacak roller (isim ayrıca eklenir).
WINDOW_CONTENT_ROLES = ("text", "entry", "text entry", "combo box")


def norm_tr(s: str) -> str:
    s = (s or "").lower().replace("ı", "i").replace("ş", "s").replace("ğ", "g")
    s = s.replace("ü", "u").replace("ö", "o").replace("ç", "c").replace("â", "a")
    s = s.replace("î", "i").replace("û", "u")
    return " ".join(s.split()).strip()


def is_password_role(role: str) -> bool:
    r = norm_tr(role)
    return any(h in r for h in PASSWORD_ROLE_HINTS)


def parse_cli(argv):
    mode = "scan"
    query = ""
    want_name = ""
    want_role = ""
    type_text = ""
    want_enter = False
    want_title = ""
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--press":
            mode = "press"
        elif a == "--type":
            mode = "type"
        elif a == "--read":
            mode = "read"
        elif a == "--read-window":
            mode = "read-window"
        elif a == "--windows":
            mode = "windows"
        elif a == "--title" and i + 1 < len(argv):
            i += 1
            want_title = argv[i]
        elif a == "--text" and i + 1 < len(argv):
            i += 1
            type_text = argv[i]
        elif a == "--enter":
            want_enter = True
        elif a == "--name" and i + 1 < len(argv):
            i += 1
            want_name = argv[i]
        elif a == "--role" and i + 1 < len(argv):
            i += 1
            want_role = argv[i]
        elif a == "--":
            if i + 1 < len(argv):
                i += 1
                query = argv[i]
        elif not query and not a.startswith("--"):
            query = a
        i += 1
    return mode, query, want_name, want_role, type_text, want_enter, want_title


def main() -> int:
    mode, query, want_name, want_role, type_text, want_enter, want_title = parse_cli(sys.argv[1:])
    press_mode = mode == "press"
    type_mode = mode == "type"
    read_mode = mode == "read"
    read_window_mode = mode == "read-window"
    windows_mode = mode == "windows"
    scan_mode = press_mode or type_mode or read_mode
    try:
        import gi
        gi.require_version("Gio", "2.0")
        from gi.repository import Gio, GLib
    except Exception as e:
        print(json.dumps({"ok": False, "error": f"python3-gi/Gio yok ({e})"}, ensure_ascii=False))
        return 0

    deadline = time.monotonic() + (
        PRESS_DEADLINE_SECONDS if press_mode
        else TYPE_DEADLINE_SECONDS if type_mode
        else READ_DEADLINE_SECONDS if (read_mode or read_window_mode)
        else WINDOWS_DEADLINE_SECONDS if windows_mode
        else DEADLINE_SECONDS
    )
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

    def call_try(dest, path, iface, method, params=None, ret_type=None):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return None, "deadline"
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
            ).unpack(), None
        except Exception as e:
            return None, str(e)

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
    early_exact = False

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
        nonlocal count, early_exact
        node_limit = 2500 if scan_mode else MAX_NODES
        if early_exact or depth > MAX_DEPTH or count >= node_limit or time.monotonic() > deadline:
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

        children_ancestors = ancestors + ({"dest": dest, "path": path, "role": role},)
        # --type modunda yalnızca yazılabilir rollerin isim/geometrisi okunur (hızlı tarama).
        if not type_mode or norm_tr(role) in WRITABLE_ROLES:
            name = get_prop(dest, path, "Name")
            desc = get_prop(dest, path, "Description")
            if name or desc:
                candidate = True
                if scan_mode:
                    # Yalnızca sorguyla eşleşebilecek uygun roldeki düğümlerin durum/geometrisini oku.
                    allowed_roles = PRESSABLE_ROLES if press_mode else WRITABLE_ROLES if type_mode else None
                    qn = norm_tr(query)
                    wn0 = norm_tr(want_name)
                    candidate = (
                        not is_password_role(role)
                        and (allowed_roles is None or norm_tr(role) in allowed_roles)
                        and bool(qn)
                        and (
                            rank_match(norm_tr(name), qn) is not None
                            or rank_match(norm_tr(desc), qn) is not None
                            or (bool(wn0) and norm_tr(name) == wn0)
                        )
                    )
                if candidate:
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
                                if scan_mode:
                                    item["_dest"] = dest
                                    item["_path"] = path
                                    item["_state"] = state
                                nodes.append(item)
                                if scan_mode:
                                    qn = norm_tr(query)
                                    nn = norm_tr(name or ""); dn = norm_tr(desc or ""); wn = norm_tr(want_name); wr = norm_tr(want_role)
                                    if (nn == qn or dn == qn or (wn and nn == wn)) and ((not wr) or norm_tr(role) == wr):
                                        early_exact = True

        kids = call(dest, path, "org.a11y.atspi.Accessible", "GetChildren", None, "(a(so))")
        if kids and not early_exact:
            for d, p in kids[0]:
                if early_exact:
                    break
                if d and p and p != "/org/a11y/atspi/null":
                    walk(d, p, depth + 1, children_ancestors)

    def state_words(state):
        if not state:
            return []
        ints = state if isinstance(state, (list, tuple)) else []
        return [int(x) for x in ints]

    def has_bit(words_, bit):
        idx = bit // 32
        return idx < len(words_) and bool(words_[idx] & (1 << (bit % 32)))

    def root_names():
        r = call(
            "org.a11y.atspi.Registry",
            "/org/a11y/atspi/accessible/root",
            "org.a11y.atspi.Accessible",
            "GetChildren",
            None,
            "(a(so))",
        )
        if not r:
            return []
        out = []
        for d, p in r[0]:
            if d and p:
                out.append(get_prop(d, p, "Name") or "")
        return sorted(out)

    def rank_match(text, q):
        if not text or not q:
            return None
        if text == q:
            return 0
        if text.startswith(q):
            return 1
        if q in text:
            if len(text) > len(q) * 4:
                return None
            return 2
        return None

    def press_selected():
        nonlocal deadline
        q = norm_tr(query)
        want_n = norm_tr(want_name)
        want_r = norm_tr(want_role)
        best = None
        for n in nodes:
            role = n.get("role", "")
            if is_password_role(role) or norm_tr(role) not in PRESSABLE_ROLES:
                continue
            name_n = norm_tr(n.get("name", ""))
            desc_n = norm_tr(n.get("description", ""))
            if not name_n and not desc_n:
                continue
            name_rank = rank_match(name_n, q)
            desc_rank = rank_match(desc_n, q)
            ranks = [v for v in (name_rank, (desc_rank + 3) if desc_rank is not None else None) if v is not None]
            if not ranks:
                continue
            rank = min(ranks)
            exact_bonus = 0
            if want_n:
                if name_n == want_n and (not want_r or norm_tr(role) == want_r):
                    exact_bonus = -10
                elif name_n != want_n:
                    exact_bonus = 2
            area = abs(int(n.get("width", 0)) * int(n.get("height", 0)))
            key = (exact_bonus, rank, len(name_n), area)
            if best is None or key < best[0]:
                best = (key, n)
        if best is None:
            return {"ok": True, "found": False, "pressed": False, "reason": "not_found"}
        node = best[1]
        dest = node.get("_dest")
        path = node.get("_path")
        name = node.get("name", "")
        role = node.get("role", "")
        base = {"ok": True, "found": True, "name": name, "role": role}
        if not dest or not path:
            return {**base, "pressed": False, "reason": "not_found"}

        # Aksiyon adını kontrol et: press / click / activate. 'action 0' körlemesine çağrılmaz.
        # AT-SPI D-Bus: NActions bir property'dir; GetName/GetActions tek çıktı argümanını
        # Gio'da '(s)' / '(a(sss))' tuple'ı olarak döner.
        n_actions = 0
        n_r = call(
            dest,
            path,
            "org.freedesktop.DBus.Properties",
            "Get",
            GLib.Variant("(ss)", (ACTION_IFACE, "NActions")),
            "(v)",
        )
        if n_r and n_r[0] is not None:
            try:
                n_actions = int(n_r[0])
            except Exception:
                n_actions = 0
        actions_list = None
        if n_actions <= 0:
            acts = call(dest, path, ACTION_IFACE, "GetActions", None, "(a(sss))")
            if acts and isinstance(acts[0], (list, tuple)):
                actions_list = acts[0]
                n_actions = len(actions_list)
        chosen_idx = None
        chosen_name = ""
        for idx in range(min(max(n_actions, 0), 32)):
            aname = ""
            nr = call(dest, path, ACTION_IFACE, "GetName", GLib.Variant("(i)", (idx,)), "(s)")
            if nr and isinstance(nr[0], str):
                aname = nr[0]
            elif actions_list is not None and idx < len(actions_list):
                row = actions_list[idx]
                if isinstance(row, (list, tuple)) and row and isinstance(row[0], str):
                    aname = row[0]
            if norm_tr(aname) in PRESS_ACTION_NAMES:
                chosen_idx = idx
                chosen_name = aname
                break
        if chosen_idx is None:
            return {**base, "pressed": False, "reason": "no_action"}

        # Basmadan önce durum + pencere listesi (doğrulama için).
        before_words = state_words(node.get("_state"))
        before_roots = root_names()
        deadline = max(deadline, time.monotonic() + 3.0)
        ret = call(dest, path, ACTION_IFACE, "DoAction", GLib.Variant("(i)", (chosen_idx,)), "(b)")
        ok_action = bool(ret and ret[0])
        if not ok_action:
            return {**base, "pressed": False, "reason": "do_action_failed", "action": chosen_name}

        time.sleep(0.25)
        after_r = call(dest, path, "org.a11y.atspi.Accessible", "GetState", None, "(au)")
        after_state = after_r[0] if after_r else None
        after_words = state_words(after_state)
        after_roots = root_names()

        change = None
        detail = ""
        if after_state is None:
            change = "target_gone"
        else:
            before_checked = has_bit(before_words, 4)
            after_checked = has_bit(after_words, 4)
            if before_checked != after_checked:
                change = "checked" if after_checked else "unchecked"
            else:
                for bit, label in ((10, "expanded"), (20, "pressed"), (23, "selected")):
                    if has_bit(before_words, bit) != has_bit(after_words, bit):
                        change = "state_changed"
                        detail = label
                        break
        if change is None and before_roots != after_roots:
            added = [x for x in after_roots if x not in before_roots]
            removed = [x for x in before_roots if x not in after_roots]
            if added and not removed:
                change = "window_opened"
                detail = ", ".join(added[:2])
            elif removed and not added:
                change = "window_closed"
                detail = ", ".join(removed[:2])
            else:
                change = "windows_changed"

        return {
            **base,
            "pressed": True,
            "action": chosen_name,
            "changed": change is not None,
            "change": change,
            "detail": detail,
        }

    def action_index(dest, path, names):
        n_actions = 0
        n_r = call(
            dest,
            path,
            "org.freedesktop.DBus.Properties",
            "Get",
            GLib.Variant("(ss)", (ACTION_IFACE, "NActions")),
            "(v)",
        )
        if n_r and n_r[0] is not None:
            try:
                n_actions = int(n_r[0])
            except Exception:
                n_actions = 0
        actions_list = None
        if n_actions <= 0:
            acts = call(dest, path, ACTION_IFACE, "GetActions", None, "(a(sss))")
            if acts and isinstance(acts[0], (list, tuple)):
                actions_list = acts[0]
                n_actions = len(actions_list)
        for idx in range(min(max(n_actions, 0), 32)):
            aname = ""
            nr = call(dest, path, ACTION_IFACE, "GetName", GLib.Variant("(i)", (idx,)), "(s)")
            if nr and isinstance(nr[0], str):
                aname = nr[0]
            elif actions_list is not None and idx < len(actions_list):
                row = actions_list[idx]
                if isinstance(row, (list, tuple)) and row and isinstance(row[0], str):
                    aname = row[0]
            if norm_tr(aname) in names:
                return idx, aname
        return None, ""

    def type_selected():
        nonlocal deadline
        q = norm_tr(query)
        if not q:
            return {"ok": True, "found": False, "written": False, "reason": "not_found"}
        want_n = norm_tr(want_name)
        want_r = norm_tr(want_role)
        best = None
        for n in nodes:
            role = n.get("role", "")
            if is_password_role(role) or norm_tr(role) not in WRITABLE_ROLES:
                continue
            name_n = norm_tr(n.get("name", ""))
            desc_n = norm_tr(n.get("description", ""))
            if not name_n and not desc_n:
                continue
            name_rank = rank_match(name_n, q)
            desc_rank = rank_match(desc_n, q)
            ranks = [v for v in (name_rank, (desc_rank + 3) if desc_rank is not None else None) if v is not None]
            if not ranks:
                continue
            rank = min(ranks)
            exact_bonus = 0
            if want_n:
                if name_n == want_n and (not want_r or norm_tr(role) == want_r):
                    exact_bonus = -10
                elif name_n != want_n:
                    exact_bonus = 2
            area = abs(int(n.get("width", 0)) * int(n.get("height", 0)))
            key = (exact_bonus, rank, len(name_n), area)
            if best is None or key < best[0]:
                best = (key, n)
        if best is None:
            return {"ok": True, "found": False, "written": False, "reason": "not_found"}
        node = best[1]
        dest = node.get("_dest")
        path = node.get("_path")
        name = node.get("name", "")
        role = node.get("role", "")
        base = {"ok": True, "found": True, "name": name, "role": role}
        if not dest or not path:
            return {**base, "written": False, "reason": "not_found"}
        if is_password_role(role) or norm_tr(role) not in WRITABLE_ROLES:
            return {**base, "written": False, "reason": "not_writable"}

        deadline = max(deadline, time.monotonic() + 5.0)
        # Önce arayüz listesi: EditableText yoksa hiç yazmayı deneme.
        ifs, if_err = call_try(dest, path, "org.a11y.atspi.Accessible", "GetInterfaces", None, "(as)")
        if if_err is None and ifs and isinstance(ifs[0], (list, tuple)):
            if EDITABLE_IFACE not in ifs[0]:
                return {**base, "written": False, "reason": "no_editable_text"}

        ret, err = call_try(dest, path, EDITABLE_IFACE, "SetTextContents", GLib.Variant("(s)", (type_text,)), "(b)")
        if err is not None:
            low = err.lower()
            if any(
                k in low
                for k in (
                    "unknownmethod", "unknowninterface", "unknownobject", "doesn't exist",
                    "does not exist", "not implemented", "not supported", "editabletext",
                )
            ):
                return {**base, "written": False, "reason": "no_editable_text", "detail": err[:200]}
            return {**base, "written": False, "reason": "set_failed", "detail": err[:200]}
        if not (ret and ret[0]):
            return {**base, "written": False, "reason": "set_failed"}

        # Yazıldıktan sonra geri oku ve karşılaştır (asla uydurma).
        actual = None
        verified = False
        for params in (
            GLib.Variant("(ii)", (0, -1)),
            GLib.Variant("(ii)", (0, 1_000_000)),
        ):
            txt_r, txt_err = call_try(dest, path, TEXT_IFACE, "GetText", params, "(s)")
            if txt_err is None and txt_r and isinstance(txt_r[0], str):
                actual = txt_r[0]
                verified = True
                break
        if not verified:
            cnt_r, cnt_err = call_try(dest, path, TEXT_IFACE, "GetCharacterCount", None, "(i)")
            if cnt_err is None and cnt_r and isinstance(cnt_r[0], (int, float)) and int(cnt_r[0]) >= 0:
                txt_r, txt_err = call_try(
                    dest, path, TEXT_IFACE, "GetText", GLib.Variant("(ii)", (0, int(cnt_r[0]))), "(s)"
                )
                if txt_err is None and txt_r and isinstance(txt_r[0], str):
                    actual = txt_r[0]
                    verified = True

        out = {**base, "written": True, "verified": verified}
        if verified:
            out["actual"] = actual

        if want_enter:
            idx, aname = action_index(dest, path, ENTER_ACTION_NAMES)
            if idx is None:
                out["enter"] = {"pressed": False, "reason": "no_action"}
            else:
                eret, eerr = call_try(dest, path, ACTION_IFACE, "DoAction", GLib.Variant("(i)", (idx,)), "(b)")
                if eerr is not None:
                    out["enter"] = {"pressed": False, "reason": "do_action_failed", "action": aname}
                else:
                    pressed = bool(eret and eret[0])
                    e = {"pressed": pressed, "action": aname}
                    if not pressed:
                        e["reason"] = "do_action_failed"
                    out["enter"] = e
        return out

    def read_text_of(dest, path):
        ifs, if_err = call_try(dest, path, "org.a11y.atspi.Accessible", "GetInterfaces", None, "(as)")
        if if_err is None and ifs and isinstance(ifs[0], (list, tuple)):
            if TEXT_IFACE not in ifs[0]:
                return None, "no_text"
        for params in (
            GLib.Variant("(ii)", (0, -1)),
            GLib.Variant("(ii)", (0, 1_000_000)),
        ):
            txt_r, txt_err = call_try(dest, path, TEXT_IFACE, "GetText", params, "(s)")
            if txt_err is None and txt_r and isinstance(txt_r[0], str):
                return txt_r[0], None
        cnt_r, cnt_err = call_try(dest, path, TEXT_IFACE, "GetCharacterCount", None, "(i)")
        if cnt_err is None and cnt_r and isinstance(cnt_r[0], (int, float)) and int(cnt_r[0]) >= 0:
            txt_r, txt_err = call_try(
                dest, path, TEXT_IFACE, "GetText", GLib.Variant("(ii)", (0, int(cnt_r[0]))), "(s)"
            )
            if txt_err is None and txt_r and isinstance(txt_r[0], str):
                return txt_r[0], None
        return None, "no_text"

    def read_selected():
        nonlocal deadline
        q = norm_tr(query) or norm_tr(want_name)
        want_n = norm_tr(want_name)
        want_r = norm_tr(want_role)
        best = None
        for n in nodes:
            role = n.get("role", "")
            if is_password_role(role):
                continue
            name_n = norm_tr(n.get("name", ""))
            desc_n = norm_tr(n.get("description", ""))
            if not name_n and not desc_n:
                continue
            name_rank = rank_match(name_n, q)
            desc_rank = rank_match(desc_n, q)
            ranks = [v for v in (name_rank, (desc_rank + 3) if desc_rank is not None else None) if v is not None]
            if not ranks:
                continue
            rank = min(ranks)
            exact_bonus = 0
            if want_n:
                if name_n == want_n and (not want_r or norm_tr(role) == want_r):
                    exact_bonus = -10
                elif name_n != want_n:
                    exact_bonus = 2
            area = abs(int(n.get("width", 0)) * int(n.get("height", 0)))
            key = (exact_bonus, rank, len(name_n), area)
            if best is None or key < best[0]:
                best = (key, n)
        if best is None:
            return {"ok": True, "found": False, "name": "", "role": "", "text": "", "truncated": False, "reason": "not_found"}
        node = best[1]
        dest = node.get("_dest")
        path = node.get("_path")
        name = node.get("name", "")
        role = node.get("role", "")
        base = {"ok": True, "found": True, "name": name, "role": role}
        if is_password_role(role):
            return {"ok": True, "found": False, "name": "", "role": "", "text": "", "truncated": False, "reason": "not_found"}
        if not dest or not path:
            return {**base, "text": "", "truncated": False, "reason": "not_found"}
        deadline = max(deadline, time.monotonic() + 3.0)
        text, err = read_text_of(dest, path)
        if err is not None or text is None:
            return {**base, "text": "", "truncated": False, "reason": "no_text"}
        truncated = len(text) > MAX_READ_CHARS
        if truncated:
            text = text[:MAX_READ_CHARS]
        return {**base, "text": text, "truncated": truncated}

    def get_children(dest, path):
        kids = call(dest, path, "org.a11y.atspi.Accessible", "GetChildren", None, "(a(so))")
        if not kids or not isinstance(kids[0], (list, tuple)):
            return []
        return [(d, p) for d, p in kids[0] if d and p and p != "/org/a11y/atspi/null"]

    def get_state_words(dest, path):
        st = call(dest, path, "org.a11y.atspi.Accessible", "GetState", None, "(au)")
        return state_words(st[0] if st else None)

    def find_window_nodes():
        found = []
        seen = set()

        def scan(dest, path, depth):
            if depth > 6 or time.monotonic() > deadline or len(found) >= 40:
                return
            if not dest or not path or (dest, path) in seen:
                return
            seen.add((dest, path))
            role_r = call(dest, path, "org.a11y.atspi.Accessible", "GetRoleName", None, "(s)")
            role = role_r[0] if role_r else ""
            if is_password_role(role):
                return
            if norm_tr(role) in ("window", "frame", "dialog", "desktop frame"):
                words_ = get_state_words(dest, path)
                if state_visible(words_):
                    found.append({
                        "dest": dest, "path": path, "role": role,
                        "name": get_prop(dest, path, "Name") or "", "state": words_,
                    })
                return
            if depth >= 5:
                return
            for d, p in get_children(dest, path):
                scan(d, p, depth + 1)

        for dest, path in root_list:
            if dest and path:
                scan(dest, path, 0)
        if not found:
            for dest, path in root_list:
                if not dest or not path:
                    continue
                role_r = call(dest, path, "org.a11y.atspi.Accessible", "GetRoleName", None, "(s)")
                role = role_r[0] if role_r else ""
                words_ = get_state_words(dest, path)
                if state_visible(words_) and not is_password_role(role):
                    found.append({
                        "dest": dest, "path": path, "role": role,
                        "name": get_prop(dest, path, "Name") or "", "state": words_,
                    })
        return found

    def pick_window(windows):
        tq = norm_tr(want_title)
        if tq:
            best = None
            for w in windows:
                nn = norm_tr(w.get("name", ""))
                if not nn:
                    continue
                r = rank_match(nn, tq)
                if r is None and (tq in nn or nn in tq):
                    r = 2
                if r is None:
                    continue
                key = (r, len(nn))
                if best is None or key < best[0]:
                    best = (key, w)
            return best[1] if best else None
        for w in windows:
            words_ = w.get("state") or []
            if has_bit(words_, 1) or has_bit(words_, 12):
                return w
        return windows[0] if windows else None

    def read_window():
        windows = find_window_nodes()
        w = pick_window(windows) if windows else None
        if w is None:
            return {"ok": True, "found": False, "name": "", "role": "", "text": "", "truncated": False, "items": []}
        items = []
        parts = []
        seen = set()
        total = 0
        truncated = False
        visited_w = set()

        def add_chunk(raw, role):
            nonlocal total, truncated
            t = " ".join(str(raw or "").split())
            if not t:
                return
            key = norm_tr(t)
            if not key or key in seen:
                return
            seen.add(key)
            if truncated:
                return
            sep = 1 if parts else 0
            remaining = MAX_READ_CHARS - total - sep
            if remaining <= 0:
                truncated = True
                return
            if len(t) > remaining:
                piece = t[:remaining]
                if piece:
                    parts.append(piece)
                    items.append({"name": piece, "role": role})
                    total += sep + len(piece)
                truncated = True
                return
            parts.append(t)
            items.append({"name": t, "role": role})
            total += sep + len(t)

        def collect(dest, path, depth):
            if depth > 30 or truncated or time.monotonic() > deadline:
                return
            if not dest or not path or (dest, path) in visited_w:
                return
            visited_w.add((dest, path))
            role_r = call(dest, path, "org.a11y.atspi.Accessible", "GetRoleName", None, "(s)")
            role = role_r[0] if role_r else ""
            if is_password_role(role):
                return
            rn = norm_tr(role)
            words_ = get_state_words(dest, path)
            if state_visible(words_) and rn in WINDOW_COLLECT_ROLES:
                nm = get_prop(dest, path, "Name")
                if nm:
                    add_chunk(nm, role)
                if rn in WINDOW_CONTENT_ROLES and not truncated:
                    txt, _err = read_text_of(dest, path)
                    if txt:
                        add_chunk(txt, role)
            if truncated:
                return
            for d, p in get_children(dest, path):
                collect(d, p, depth + 1)

        collect(w["dest"], w["path"], 0)
        text = "\n".join(parts)
        if len(text) > MAX_READ_CHARS:
            text = text[:MAX_READ_CHARS]
            truncated = True
        return {
            "ok": True, "found": True, "name": w.get("name", ""), "role": w.get("role", ""),
            "text": text, "truncated": truncated, "items": items,
        }

    root_list = list(roots[0])
    # Yaren (Electron) pencereleri önce taranır; kalanlarda yeni açılan uygulamalar önce gelir.
    electron_roots = [rp for rp in root_list if rp[0] and rp[1] and get_prop(rp[0], rp[1], "Name") == "electron"]
    other_roots = [rp for rp in root_list if rp not in electron_roots]
    root_list = electron_roots + list(reversed(other_roots))
    if not read_window_mode and not windows_mode:
        for dest, path in root_list:
            if dest and path:
                walk(dest, path, 0, ())

    if press_mode:
        print(json.dumps(press_selected(), ensure_ascii=False))
        return 0
    if type_mode:
        print(json.dumps(type_selected(), ensure_ascii=False))
        return 0
    if read_mode:
        print(json.dumps(read_selected(), ensure_ascii=False))
        return 0
    if read_window_mode:
        print(json.dumps(read_window(), ensure_ascii=False))
        return 0
    if windows_mode:
        windows = find_window_nodes()
        active = None
        for w in windows:
            words_ = w.get("state") or []
            if has_bit(words_, 1) or has_bit(words_, 12):
                active = w.get("name") or ""
                break
        print(json.dumps({
            "ok": True,
            "windows": [w.get("name") or "" for w in windows],
            "active": active,
        }, ensure_ascii=False))
        return 0

    print(json.dumps({"ok": True, "query": query, "nodes": nodes}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}, ensure_ascii=False))
        sys.exit(0)
