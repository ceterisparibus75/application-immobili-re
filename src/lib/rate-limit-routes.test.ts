import { describe, it, expect } from "vitest";
import { selectPreAuthRateLimit } from "./rate-limit-routes";

describe("selectPreAuthRateLimit", () => {
  it.each([
    ["/login", "POST", "login"],
    ["/api/auth/callback/credentials", "POST", "login"],
    ["/api/auth/forgot-password", "POST", "login"],
    ["/api/auth/reset-password", "POST", "login"],
    ["/login/two-factor", "POST", "2fa"],
    ["/signup", "POST", "signup"],
    ["/signup/confirm", "POST", "signup"],
    ["/api/portal/login", "POST", "portal"],
    ["/api/portal/activate", "POST", "portal"],
    ["/api/documents/abc/analyze", "POST", "ai"],
    ["/api/supplier-invoices/abc/analyze", "POST", "ai"],
    ["/api/auth/session", "POST", "auth-api"],
  ] as const)("%s %s → %s", (path, method, expected) => {
    expect(selectPreAuthRateLimit(path, method)).toBe(expected);
  });

  it.each([
    ["/login", "GET"],
    ["/login/two-factor", "GET"],
    ["/signup/confirm", "GET"],
    ["/api/auth/session", "GET"],
    ["/api/auth/csrf", "GET"],
    ["/proprietaire", "POST"],
    ["/api/portal/documents", "POST"],
  ])("%s %s → aucune limite préalable", (path, method) => {
    expect(selectPreAuthRateLimit(path, method)).toBeNull();
  });
});
