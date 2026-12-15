import { useRef, useState } from "react";
import { BASE } from "../api";
import { IconMic } from "./Icons";

/**
 * Sesli komut: bas-konuş. Kayıt tarayıcıda (mikrofon izni), metne çevirme daemon'da yerel whisper.cpp ile.
 * Mikrofon izni yoksa "Mikrofon kapalı" — metin UYDURULMAZ. Çıkan metin önce kutuya yazılır;
 * kullanıcı görür, Enter ile görev olarak çalıştırır.
 */
export function VoiceButton({ onText }: { onText: (t: string) => void }) {
  const [state, setState] = useState<"idle" | "rec" | "busy">("idle");
  const [msg, setMsg] = useState<string | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);

  async function start() {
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

  function stop() {
    rec.current?.state === "recording" && rec.current.stop();
  }

  return (
    <div className="relative">
      <button
        className={`btn-ghost h-8 ${state === "rec" ? "text-text bg-hover" : ""}`}
        title={state === "rec" ? "Bitir ve metne çevir" : "Sesli komut (yerel)"}
        disabled={state === "busy"}
        onClick={() => (state === "rec" ? stop() : start())}
      >
        <IconMic size={15} />
        {state === "rec" && <span className="text-[12px]">Dinliyor… bitir</span>}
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
