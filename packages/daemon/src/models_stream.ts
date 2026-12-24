import type { ActiveProvider } from "./providers";
import { httpError, type ChatMsg, type StreamEvent } from "./models";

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
    try { reader.releaseLock(); } catch { /* kilit zaten bırakılmış olabilir */ }
  }
}

/** Akışlı sohbet. signal iptal edilirse sağlayıcı bağlantısı kapanır (Durdur). */
export async function* streamChat(
  provider: ActiveProvider,
  model: string,
  messages: ChatMsg[],
  signal: AbortSignal,
): AsyncGenerator<StreamEvent> {
  const headers = { "content-type": "application/json", ...provider.headers() };
  if (provider.kind === "ollama") {
    const r = await provider.fetch(`${provider.base}/api/chat`, {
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
    if (!r.ok || !r.body) throw new Error(`${provider.label}: ${await httpError(r)}`);
    for await (const line of lines(r.body, signal)) {
      const j = JSON.parse(line);
      if (j.error) throw new Error(`Ollama: ${j.error}`);
      if (j.message?.thinking) yield { type: "reasoning", text: String(j.message.thinking) }; // Ollama thinking modelleri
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
  // OpenAI uyumlu (LM Studio, llama-server, Özel). base /v1 dahil.
  const r = await provider.fetch(`${provider.base}/chat/completions`, {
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
  if (!r.ok || !r.body) throw new Error(`${provider.label}: ${await httpError(r)}`);
  for await (const line of lines(r.body, signal)) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (data === "[DONE]") break;
    const j = JSON.parse(data);
    if (j.error) throw new Error(`${provider.label}: ${typeof j.error === "string" ? j.error : (j.error.message ?? JSON.stringify(j.error))}`);
    const d0 = j.choices?.[0]?.delta;
    const reasoningDelta = d0?.reasoning_content ?? d0?.reasoning; // DeepSeek / OpenRouter / llama.cpp
    if (reasoningDelta) yield { type: "reasoning", text: String(reasoningDelta) };
    if (d0?.content) yield { type: "token", text: d0.content };
    if (j.usage) yield { type: "usage", prompt: j.usage.prompt_tokens ?? 0, completion: j.usage.completion_tokens ?? 0 };
  }
  yield { type: "done", reason: signal.aborted ? "aborted" : "stop" };
}
