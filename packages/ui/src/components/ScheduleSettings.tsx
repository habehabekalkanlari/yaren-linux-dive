import { useEffect, useState } from "react";
import { api } from "../api";
import { IconTrash } from "./Icons";

type Schedule = { id: string; text: string; time: string; enabled: number; last_run_date: string | null };

/**
 * Ayarlar > Zamanlanmış görevler: metin + saat (her gün) + aktif/pasif.
 * Saati gelince görev dry-run başlar, her eylem izin kartı bekler; izinsiz canlı çalışmaz.
 */
export function ScheduleSettings() {
  const [items, setItems] = useState<Schedule[]>([]);
  const [text, setText] = useState("");
  const [time, setTime] = useState("09:00");
  const [err, setErr] = useState<string | null>(null);

  const load = () => api<{ schedules: Schedule[] }>("/schedules").then((r) => setItems(r.schedules)).catch(() => {});
  useEffect(() => {
    load();
  }, []);

  async function add() {
    setErr(null);
    try {
      await api("/schedules", { body: { text, time, enabled: true } });
      setText("");
      load();
    } catch (e) {
      setErr((e as Error).message);
    }
  }
  async function toggle(s: Schedule) {
    await api(`/schedules/${s.id}`, { method: "PATCH", body: { enabled: !s.enabled } }).catch((e) => setErr((e as Error).message));
    load();
  }
  async function remove(s: Schedule) {
    await api(`/schedules/${s.id}`, { method: "DELETE" });
    load();
  }

  return (
    <div className="flex flex-col gap-2">
      {items.map((s) => (
        <div key={s.id} className="flex items-center gap-2 border border-line rounded-md px-2.5 h-9">
          <span className="mono text-text w-12">{s.time}</span>
          <span className={`truncate flex-1 ${s.enabled ? "text-text" : "text-muted"}`} title={s.text}>
            {s.text}
          </span>
          <button
            role="switch"
            aria-checked={!!s.enabled}
            className={`text-[11px] border rounded px-1.5 h-6 ${s.enabled ? "border-muted text-text" : "border-line text-muted"}`}
            onClick={() => toggle(s)}
            title={s.enabled ? "Pasif yap" : "Aktif yap"}
          >
            {s.enabled ? "aktif" : "pasif"}
          </button>
          <button className="text-muted hover:text-text" title="Sil" onClick={() => remove(s)}>
            <IconTrash size={13} />
          </button>
        </div>
      ))}
      <div className="flex gap-2">
        <input className="input flex-1" value={text} placeholder="Görev (ör. Gelen kutusunu özetle)" onChange={(e) => setText(e.target.value)} />
        <input className="input mono w-24" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        <button className="btn-primary" onClick={add} disabled={!text.trim()}>
          Ekle
        </button>
      </div>
      <span className="text-[12px] text-muted">Her gün bu saatte dry-run başlar; her eylem izin kartı bekler. Uygulama kapalıysa kaçan çalıştırma sonradan yapılmaz.</span>
      {err && <span className="text-[12px] text-text">{err}</span>}
    </div>
  );
}
