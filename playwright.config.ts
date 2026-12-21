import { defineConfig, devices } from "@playwright/test"

// Serveur local : port réglable (E2E_PORT) pour ne pas réutiliser par erreur un autre
// serveur déjà lancé sur 3000. Toujours « localhost » : AUTH_URL et cookies en dépendent (A285).
const localPort = process.env.E2E_PORT || "3000"
const baseURL = process.env.E2E_BASE_URL || `http://localhost:${localPort}`
const shouldStartLocalServer = !process.env.E2E_BASE_URL

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: process.env.CI ? "html" : "list",
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], channel: "chrome" },
    },
  ],
  webServer: shouldStartLocalServer ? {
    command: `npm run build && TRUSTED_IP_HEADER=x-forwarded-for npm run start -- -p ${localPort}`,
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 360_000,
    env: {
      // Jamais de migration depuis un test : `npm run build` lancerait sinon prisma migrate deploy.
      SKIP_PRISMA_MIGRATE: "1",
      // Fuseau des fonctions Vercel : les dates calculées côté serveur restent celles de la production.
      TZ: "UTC",
      DATABASE_URL: process.env.DATABASE_URL || "postgresql://fake:fake@127.0.0.1:65432/fake?connect_timeout=1",
      DIRECT_URL: process.env.DIRECT_URL || "postgresql://fake:fake@127.0.0.1:65432/fake?connect_timeout=1",
      AUTH_SECRET: process.env.AUTH_SECRET || "e2e-test-secret-with-at-least-32-chars",
      AUTH_URL: baseURL,
      ENCRYPTION_KEY: process.env.ENCRYPTION_KEY || "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      NEXT_PUBLIC_APP_NAME: "E2E Tests",
      RESEND_API_KEY: process.env.RESEND_API_KEY || "e2e-stub-key",
      EMAIL_FROM: "e2e@example.com",
    },
  } : undefined,
})
