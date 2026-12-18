import { defineConfig, devices } from "@playwright/test";
import { SERVER_KEY_CANARY } from "./e2e/canary";

// Browser tests run against the real Python application (FastAPI + the committed bundle in
// app/web/dist) on a throwaway data directory. Build first (`npm run build`) so the bundle under
// test is the source you are looking at.
const PORT = Number(process.env.RC_E2E_PORT ?? 8811);
const PYTHON = process.env.RC_PYTHON ?? (process.platform === "win32" ? "python" : "python3");

export default defineConfig({
  testDir: "e2e",
  // One server and one data directory, reset before every test: tests must not run side by side.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [["list"]],
  timeout: 30_000,
  expect: { timeout: 6_000 },
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    locale: "en-GB",
    timezoneId: "Africa/Johannesburg",
    colorScheme: "light",
    trace: "off",
    video: "off",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
  webServer: {
    command: `${PYTHON} e2e/server.py ${PORT}`,
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    // The server starts in built-in (mock) mode, so nothing reads this value: it is there so the
    // guardrail tests can prove that whatever sits in the server's environment stays on the server.
    env: { ANTHROPIC_API_KEY: SERVER_KEY_CANARY },
    stdout: "ignore",
    stderr: "pipe",
  },
});
