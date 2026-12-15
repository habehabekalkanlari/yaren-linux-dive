import { localFetch, type Provider } from "./config";
import type { ChatMsg, StreamEvent } from "./models";

async function* lines(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<string> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const onAbort = () => reader.cancel().catch(() => {});
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done || signal.aborted) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const l = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (l) yield l;
      }
    }
    if (buf.trim() && !signal.aborted) yield buf.trim();
  } finally {
    signal.removeEventListener("abort", onAbort);
    try { reader.releaseLock(); } catch {}
  }
}

/** Akışlı sohbet. signal iptal edilirse sağlayıcı bağlantısı kapanır (Durdur). */
export async function* streamChat(
  provider: Provider,
  model: string,
  messages: ChatMsg[],
  signal: AbortSignal,
): AsyncGenerator<StreamEvent> {
  const headers = { "content-type": "application/json" };
  if (provider.kind === "ollama") {
    const r = await localFetch(`${provider.base}/api/chat`, {
      method: "POST",
      signal,
      headers,
      body: JSON.stringify({
        model,
        stream: true,
        keep_alive: "5m",
        messages: messages.map((m) => ({ role: m.role, content: m.content, ...(m.images?.length ? { images: m.images } : {}) })),
      }),
    });
    if (!r.ok || !r.body) throw new Error(`Ollama HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
    for await (const line of lines(r.body, signal)) {
      const j = JSON.parse(line);
      if (j.error) throw new Error(`Ollama: ${j.error}`);
      if (j.message?.content) yield { type: "token", text: j.message.content };
      if (j.done) {
        if (j.prompt_eval_count != null) yield { type: "usage", prompt: j.prompt_eval_count, completion: j.eval_count ?? 0 };
        yield { type: "done", reason: j.done_reason ?? "stop" };
        return;
      }
    }
    yield { type: "done", reason: signal.aborted ? "aborted" : "eof" };
    return;
  }
  // OpenAI uyumlu (LM Studio, llama-server)
  const r = await localFetch(`${provider.base}/v1/chat/completions`, {
    method: "POST",
    signal,
    headers,
    body: JSON.stringify({
      model,
      stream: true,
      stream_options: { include_usage: true },
      messages: messages.map((m) =>
        m.images?.length
          ? {
              role: m.role,
              content: [
                { type: "text", text: m.content },
                ...m.images.map((b) => ({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${b}` } })),
              ],
            }
          : { role: m.role, content: m.content },
      ),
    }),
  });
  if (!r.ok || !r.body) throw new Error(`${provider.label} HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  for await (const line of lines(r.body, signal)) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (data === "[DONE]") break;
    const j = JSON.parse(data);
    const delta = j.choices?.[0]?.delta?.content;
    if (delta) yield { type: "token", text: delta };
    if (j.usage) yield { type: "usage", prompt: j.usage.prompt_tokens ?? 0, completion: j.usage.completion_tokens ?? 0 };
  }
  yield { type: "done", reason: signal.aborted ? "aborted" : "stop" };
}
