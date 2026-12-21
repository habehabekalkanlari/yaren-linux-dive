import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DAEMON = "http://127.0.0.1:4096";
const DATA_DIR = process.env.YAREN_DATA_DIR || join(homedir(), ".local/share/yaren-linux-dive");

/** Token daemon'dan değil, aynı token dosyasından okunur; tarayıcıya gömülmez. */
function readToken(): string {
  try {
    return readFileSync(join(DATA_DIR, "token"), "utf8").trim();
  } catch {
    return "";
  }
}

/** Proxy isteklerine Bearer başlığını sunucu tarafında ekler (tarayıcı token'ı görmez). */
function withAuth(proxy: any) {
  const inject = (proxyReq: any) => {
    const t = readToken();
    if (t) proxyReq.setHeader("authorization", `Bearer ${t}`);
  };
  proxy.on("proxyReq", inject);
  proxy.on("proxyReqWs", inject);
}

const api = [
  "/health",
  "/status",
  "/events",
  "/models",
  "/sessions",
  "/chat",
  "/screen",
  "/window",
  "/input",
  "/permissions",
  "/mode",
  "/live",
  "/git",
  "/mcp",
  "/composer",
  "/audit",
  "/settings",
  "/proposals",
  "/voice",
  "/presence",
  "/guide",
  "/tts",
  "/task",
  "/press",
  "/type",
  "/workflows",
  "/onboarding",
  "/capabilities",
  "/history",
  "/speculation",
  "/memory",
  "/agent",
  "/snap",
  "/confirm",
  "/multirun",
  "/schedules",
];

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2023",
    chunkSizeWarningLimit: 800,
    sourcemap: false,
  },
  server: {
    host: "127.0.0.1",
    proxy: {
      ...Object.fromEntries(api.map((p) => [p, { target: DAEMON, changeOrigin: true, configure: withAuth }])),
      "/terminal": { target: DAEMON, ws: true, changeOrigin: true, configure: withAuth },
    },
  },
});
