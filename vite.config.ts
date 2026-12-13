import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import netlify from "@netlify/vite-plugin";

// The Netlify plugin emulates Functions, Blobs and redirects inside `vite dev`, so `npm run dev` is the whole app.
export default defineConfig({
  // Edge function emulation needs a local Deno, so it stays off: in dev /d/:token is the plain app page, without the
  // link-preview tags and card that netlify/edge-functions/day-sheet-preview adds on Netlify.
  plugins: [react(), tailwindcss(), netlify({ edgeFunctions: { enabled: false } })],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@shared": fileURLToPath(new URL("./shared", import.meta.url)),
    },
  },
  server: {
    port: 5173,
    // Generated function bundles, the local store and captured pages are not app source: never reload the page for them.
    watch: { ignored: ["**/.netlify/**", "**/.local-store/**", "**/fixtures/**", "**/reference/**", "**/private-data/**", "**/seed/**"] },
  },
  build: { outDir: "dist", sourcemap: false },
});
