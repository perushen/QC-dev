import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// The interface is compiled into ../app/web/dist and served by the Python app from the same origin
// as the API, so there is no CORS, no API base URL and nothing secret in the bundle.
export default defineConfig({
  plugins: [react()],
  build: { outDir: "../app/web/dist", emptyOutDir: true, sourcemap: false },
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:8765" } },
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.{ts,tsx}"],
    setupFiles: ["tests/setup.ts"],
    restoreMocks: true,
    // One process per test file: the date tests switch the process time zone, which threads share.
    pool: "forks",
  },
});
