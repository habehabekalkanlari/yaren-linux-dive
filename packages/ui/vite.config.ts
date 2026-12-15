import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const DAEMON = "http://127.0.0.1:4096";
const api = ["/health", "/events", "/models", "/sessions", "/chat", "/screen", "/window", "/input", "/permissions", "/mode", "/live", "/git", "/mcp", "/composer", "/audit", "/settings"];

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
      ...Object.fromEntries(api.map((p) => [p, { target: DAEMON, changeOrigin: true }])),
      "/terminal": { target: DAEMON, ws: true, changeOrigin: true },
    },
  },
});
