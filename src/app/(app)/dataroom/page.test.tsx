import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import DataroomPage from "./page";

const context = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth-session", () => ({ getFullSession: async () => ({ user: { id: "manager" } }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "active" }) }) }));
vi.mock("@/lib/active-society", () => ({ requirePageSocietyContext: context }));
vi.mock("@/lib/dataroom-entitlements", () => ({ dataroomTier: async () => "ENTERPRISE" }));
vi.mock("@/actions/dataroom", () => ({ getDatarooms: async () => [] }));
vi.mock("./_components/dataroom-list", () => ({ DataroomList: () => null }));
vi.mock("@/lib/permissions", async importOriginal => importOriginal());

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

it.each([
  ["ADMIN_SOCIETE", ["read", "write"], true, true, true],
  ["ADMIN_SOCIETE", ["read"], true, false, false],
  ["ADMIN_SOCIETE", ["read", "write"], false, true, false],
  ["GESTIONNAIRE", ["read", "write"], true, false, true],
  ["LECTURE", ["read"], true, false, false],
] as const)("affiche les outils autorisés pour %s, droits %j, activation %s", async (role, documents, enabled, supervision, transfers) => {
  vi.stubEnv("TRANSFERS_ENABLED", String(enabled));
  context.mockResolvedValue({ societyId: "active", access: { role, modulePermissions: { documents } } });
  render(await DataroomPage());
  expect(context).toHaveBeenCalledWith("active", { module: "documents", permission: "read" });
  expect(!!screen.queryByRole("link", { name: "Supervision" })).toBe(supervision);
  expect(!!screen.queryByRole("link", { name: "Transferts" })).toBe(transfers);
});
