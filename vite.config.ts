import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Vite builds only the React app (into dist/). Wrangler bundles the Worker
// from src/worker and serves dist/ as static assets (see wrangler.jsonc).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
  server: {
    // `npm run dev:ui` gives hot reload; API calls go to `wrangler dev` on :8787.
    proxy: { "/api": { target: "http://localhost:8787", changeOrigin: false } },
  },
});
