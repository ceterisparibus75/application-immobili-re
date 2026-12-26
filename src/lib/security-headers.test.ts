// @vitest-environment node
import { expect, it, vi } from "vitest";

vi.mock("@sentry/nextjs/config", () => ({ withSentryConfig: (config: unknown) => config }));

it("restreint les images au projet configuré et conserve SAMEORIGIN sur les fichiers", async () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://projet.supabase.co");
  try {
    const { default: config } = await import("../../next.config");
    expect(config.images?.remotePatterns).toEqual([
      { protocol: "https", hostname: "projet.supabase.co", port: "", pathname: "/storage/v1/object/**" },
    ]);
    const rules = await config.headers!();
    const all = rules.find(rule => rule.source === "/(.*)");
    expect(all?.headers).toContainEqual({ key: "X-Frame-Options", value: "SAMEORIGIN" });
    expect(rules.flatMap(rule => rule.headers)).toContainEqual({
      key: "Cross-Origin-Opener-Policy", value: "same-origin",
    });
  } finally { vi.unstubAllEnvs(); }
});
