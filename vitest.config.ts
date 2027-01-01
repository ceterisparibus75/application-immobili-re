import { defineConfig } from "vitest/config"
import { resolve } from "path"

const interfaces = process.env.COVERAGE_INTERFACES === "1"

export default defineConfig({
  resolve: {
    alias: { "@": resolve(__dirname, "./src") },
  },
  test: {
    globals: true,
    // jsdom : nécessaire pour tester les composants React (localStorage, window, document).
    // Les tests purs (src/lib/**) peuvent s'exécuter en node — opt-out possible par
    // fichier via `/// @vitest-environment node` si performance critique.
    environment: "jsdom",
    testTimeout: 60_000,
    setupFiles: ["./src/test/setup.ts"],
    exclude: ["src/lib/supplier-workbench/[1-4]/controle.test.mjs", "**/node_modules/**", "**/dist/**", "**/.claude/**", "**/e2e/**"],
    coverage: {
      provider: "v8",
      reportsDirectory: interfaces ? "coverage-interfaces" : "coverage",
      include: interfaces
        ? ["src/app/**/route.ts", "src/app/**/page.tsx", "src/components/**/*.tsx"]
        : ["src/lib/**", "src/actions/**", "src/validations/**"],
      // Cliquet : seuils calés sur la couverture mesurée (nov. 2026) — à remonter avec les nouveaux tests.
      thresholds: interfaces ? {} : { lines: 75, functions: 72, statements: 74, branches: 67 },
    },
  },
})
