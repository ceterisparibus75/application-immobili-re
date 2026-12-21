import { afterEach, expect, it, vi } from "vitest";
import { trustedIp } from "./trusted-ip";

afterEach(() => { vi.unstubAllEnvs(); });
it("exige un proxy configuré en production autonome", () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VERCEL", "0");
  vi.stubEnv("TRUSTED_IP_HEADER", "");
  const headers = new Headers({ "x-real-ip": "192.0.2.1" });
  expect(trustedIp(headers)).toBeUndefined();
  vi.stubEnv("TRUSTED_IP_HEADER", "x-real-ip");
  expect(trustedIp(headers)).toBe("192.0.2.1");
});
