import { useEffect, useRef, useState } from "react";
import { api, BASE, postStream } from "../api";
import { useStore } from "../store";
import { IconMic } from "./Icons";

type VoiceStatus = {
  ok: boolean;
  reason?: string;
  hint?: string;
  model?: string;
  ear?: { ok: boolean; reason?: string; hint?: string; model?: string };
};

/**
 * Sesli komut (yerel):
 * - Yerel kulak (Earlybird-29M) hazırsa CANLI: konuşurken metin kutuya akar (SSE /voice/ear/stream);
 *   "bitir" denince kalan ses çözülür (final) ve metin kutuda kalır. Mikrofonu daemon (parec) açar,
 *   ses bu makineden çıkmaz.
 * - Kulak yoksa eski yol: kayıt tarayıcıda (mikrofon izni) → POST /voice/transcribe (whisper.cpp).
 * Mikrofon/model yoksa açıkça söylenir; metin UYDURULMAZ.
 */
export function VoiceButton({ onText }: { onText: (t: string) => void }) {
  const [state, setState] = useState<"idle" | "rec" | "live" | "stopping" | "busy">("idle");
  const [msg, setMsg] = useState<string | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const earCtrl = useRef<AbortController | null>(null);
  const earSaw = useRef<{ final: boolean; error: boolean }>({ final: false, error: false });
  const [ear, setEar] = useState<VoiceStatus | null>(null);
  const [loaded, setLoaded] = useState(false); // kulak modeli yüklendi mi? (ilk sefer ~20-30 sn)
  const warmed = useRef(false);
  const wakeTick = useStore((s) => s.wakeTick);

  useEffect(() => {
    api<VoiceStatus>("/voice/status").then(setEar).catch(() => setEar(null));
  }, []);

  /**
   * Uyandırma kelimesi (daemon SSE `wake`) → canlı dinlemeyi başlat.
   * Sayfa açılırken eski sayaç değeri tetiklemesin diye ilk değer yok sayılır;
   * zaten dinliyorsa (earCtrl / MediaRecorder) yeni oturum AÇILMAZ.
   */
  const seenWake = useRef(wakeTick);
  useEffect(() => {
    if (wakeTick === seenWake.current) return;
    seenWake.current = wakeTick;
    if (earCtrl.current || rec.current) return;
    void startLive();
  }, [wakeTick]);

  /** Üzerine gelince modeli arka planda ısıt (ilk basış beklemesin); bir kez denenir. */
  function hoverWarm() {
    if (warmed.current || state !== "idle") return;
    if (ear && !ear.ear?.ok) return;
    warmed.current = true;
    void api("/voice/ear/prewarm", { body: {} }).catch(() => {});
  }

  async function status(): Promise<VoiceStatus | null> {
    if (ear?.ear?.ok) return ear;
    const s = await api<VoiceStatus>("/voice/status")
      .then((x) => (setEar(x), x))
      .catch(() => null);
    return s ?? ear;
  }

  async function startLive() {
    setMsg(null);
    setLoaded(false);
    earSaw.current = { final: false, error: false };
    const ctrl = new AbortController();
    earCtrl.current = ctrl;
    setState("live");
    try {
      await postStream(
        "/voice/ear/stream",
        {},
        (ev, d) => {
          if (ev === "ready") setLoaded(true);
          else if (ev === "update") {
            if (typeof d.text === "string" && d.text) onText(d.text);
          } else if (ev === "final") {
            earSaw.current.final = true;
            if (typeof d.text === "string" && d.text) onText(d.text);
            else setMsg("Konuşma algılanmadı");
          } else if (ev === "error") {
            earSaw.current.error = true;
            setMsg(String(d.message ?? "Kulak hatası"));
          }
        },
        ctrl.signal,
      );
    } catch (e) {
      if (!ctrl.signal.aborted) {
        earSaw.current.error = true;
        setMsg((e as Error).message);
      }
    } finally {
      if (earCtrl.current === ctrl) earCtrl.current = null;
      setState((st) => (st === "live" || st === "stopping" ? "idle" : st));
      if (!ctrl.signal.aborted && !earSaw.current.final && !earSaw.current.error) setMsg("Ses akışı kesildi (final gelmedi)");
    }
  }

  async function stopLive() {
    setState("stopping");
    await api("/voice/ear/stop", { body: {} }).catch(() => {});
    const ctrl = earCtrl.current;
    // güvenlik: final 6 sn içinde gelmezse akışı kes
    setTimeout(() => {
      if (earCtrl.current === ctrl) ctrl?.abort();
    }, 6000);
  }

  async function startLegacy() {
    setMsg(null);
    let stream: MediaStream;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new DOMException("yok", "NotFoundError");
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      const name = (e as DOMException).name;
      setMsg(name === "NotFoundError" ? "Mikrofon bulunamadı" : "Mikrofon kapalı");
      return;
    }
    chunks.current = [];
    const mr = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "" });
    mr.ondataavailable = (ev) => ev.data.size && chunks.current.push(ev.data);
    mr.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      setState("busy");
      try {
        const blob = new Blob(chunks.current, { type: mr.mimeType || "audio/webm" });
        const r = await fetch(`${BASE}/voice/transcribe`, {
          method: "POST",
          headers: { "content-type": "application/octet-stream", "x-audio-type": blob.type },
          body: blob,
        });
        const j = await r.json().catch(() => ({}));
        if (j.ok && j.text) onText(j.text);
        else setMsg(j.error ?? "Metne çevrilemedi");
      } catch (e) {
        setMsg(`Metne çevrilemedi: ${(e as Error).message}`);
      } finally {
        setState("idle");
      }
    };
    rec.current = mr;
    mr.start();
    setState("rec");
  }

  function stopLegacy() {
    rec.current?.state === "recording" && rec.current.stop();
  }

  async function onClick() {
    if (state === "live") return void stopLive();
    if (state === "rec") return stopLegacy();
    if (state !== "idle") return;
    const s = await status();
    if (s?.ear?.ok) return void startLive();
    if (s && !s.ok) {
      // Ne kulak ne whisper var: kayıt açmadan nedenini söyle (metin uydurma yok)
      return setMsg([s.ear?.reason ?? s.reason, s.ear?.hint ?? s.hint].filter(Boolean).join(" — ") || "Sesli komut kullanılamıyor");
    }
    void startLegacy();
  }

  const listening = state === "live" || state === "rec";
  const busy = state === "stopping" || state === "busy";
  return (
    <div className="relative">
      <button
        className={`btn-ghost h-8 ${listening ? "text-text bg-hover" : ""}`}
        title={listening ? "Bitir ve metni kullan" : "Sesli komut (yerel)"}
        aria-label="Sesli komut"
        disabled={busy}
        onClick={onClick}
        onPointerEnter={hoverWarm}
      >
        <IconMic size={15} />
        {state === "live" && !loaded && <span className="text-[12px]">Kulak yükleniyor…</span>}
        {listening && (state !== "live" || loaded) && <span className="text-[12px]">Dinliyor… bitir</span>}
        {state === "stopping" && <span className="text-[12px]">Bitiriliyor…</span>}
        {state === "busy" && <span className="text-[12px]">Çevriliyor…</span>}
      </button>
      {msg && (
        <div className="absolute bottom-10 left-0 card px-3 py-2 w-72 text-[12px] text-text z-20 shadow-xl" role="alert" onClick={() => setMsg(null)}>
          {msg}
        </div>
      )}
    </div>
  );
}
