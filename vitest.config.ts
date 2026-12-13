import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Tests are plain Node tests for engine/ and netlify/functions/. No Vite app plugins here on purpose.
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@shared": fileURLToPath(new URL("./shared", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["engine/**/*.test.ts", "netlify/**/*.test.ts", "shared/**/*.test.ts", "src/**/*.test.ts", "src/**/*.test.tsx"],
    testTimeout: 20000,
    // Only `npm run coverage` turns this on, so `npm test` stays as fast as it was.
    coverage: {
      provider: "v8",
      include: ["engine/**/*.{ts,tsx}", "netlify/functions/**/*.{ts,tsx}", "shared/**/*.{ts,tsx}", "src/**/*.{ts,tsx}"],
      exclude: [
        "**/*.test.{ts,tsx}",
        "**/*.test-helper.ts",
        "netlify/functions/tests/**",
        // Type declarations only: nothing in them runs.
        "shared/types.ts",
        "shared/api.ts",
        "**/*.d.ts",
        // The dev kit: a mock API, sample data and a component gallery for `vite --config src/dev/vite.mock.config.ts`.
        "src/dev/**",
      ],
      reporter: ["text-summary", "json-summary", "html"],
      reportsDirectory: "coverage",
    },
  },
});
