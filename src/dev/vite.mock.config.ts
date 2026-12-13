/**
 * DEV ONLY. Runs the UI against sample data instead of the Netlify functions:
 *   npx vite --config src/dev/vite.mock.config.ts --port 5175 --strictPort
 * Mock sign-in: demo@nappr.test / demo.
 */
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { mockApi } from "./mockApi";

const root = fileURLToPath(new URL("../..", import.meta.url));

export default defineConfig({
  root,
  plugins: [mockApi(), react(), tailwindcss()],
  // Other builders write to .netlify/ and engine/ constantly; don't reload the UI for that.
  server: { watch: { ignored: ["**/.netlify/**", "**/engine/**", "**/netlify/**", "**/seed/**", "**/fixtures/**"] } },
  optimizeDeps: {
    include: ["@radix-ui/react-tabs", "@radix-ui/react-dialog", "@radix-ui/react-dropdown-menu", "cmdk", "maplibre-gl", "sonner", "lucide-react"],
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("..", import.meta.url)),
      "@shared": fileURLToPath(new URL("../../shared", import.meta.url)),
    },
  },
});
