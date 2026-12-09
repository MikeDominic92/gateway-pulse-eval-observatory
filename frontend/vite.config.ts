import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// GatewayPulse frontend build.
// Dev server proxies /api to the local FastAPI backend (python run.py -> :8000).
// When no backend is reachable the app transparently switches to the
// deterministic in-browser mock engine (Standalone Preview mode).
declare const process: { env: Record<string, string | undefined> };
const apiTarget = process.env.GATEWAYPULSE_API_URL ?? "http://127.0.0.1:8000";
const apiProxy = { "/api": { target: apiTarget, changeOrigin: true } };
// `vite` (dev) proxies to the backend unless GATEWAYPULSE_STANDALONE=1.
// `vite preview` serves the static build standalone (mock engine) unless
// GATEWAYPULSE_API_URL is set explicitly, so an absent backend never yields 502s.
const devProxy = process.env.GATEWAYPULSE_STANDALONE === "1" ? {} : apiProxy;
const previewProxy = process.env.GATEWAYPULSE_API_URL ? apiProxy : {};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: devProxy,
  },
  preview: {
    host: "127.0.0.1",
    port: 4173,
    proxy: previewProxy,
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
});
