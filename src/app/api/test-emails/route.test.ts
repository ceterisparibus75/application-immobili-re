// @vitest-environment node
import { expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "./route";

vi.mock("@/lib/email", () => ({}));
vi.mock("@/lib/env", () => ({ env: { TEST_EMAIL_TO: "test@example.invalid" } }));

it("désactive les courriels de test en production même avec un destinataire", async () => {
  vi.stubEnv("NODE_ENV", "production");
  try {
    expect((await POST(new NextRequest("https://app.test/api/test-emails"))).status).toBe(404);
  } finally { vi.unstubAllEnvs(); }
});
