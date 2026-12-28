import { beforeEach, expect, it, vi } from "vitest";
import type { CreateSocietyInput } from "@/validations/society";
import { createAndOpenSociety } from "./create-and-open";

const mocks = vi.hoisted(() => ({
  createSociety: vi.fn(),
  auth: vi.fn(),
  redirect: vi.fn(() => { throw new Error("navigation"); }),
}));
vi.mock("@/lib/auth", () => ({ auth: mocks.auth }));
vi.mock("@/actions/society", () => ({ createSociety: mocks.createSociety }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

const input = { name: "SCI Fictive" } as CreateSocietyInput;
const options = { acceptEndOfPeriodWarning: false };
beforeEach(() => vi.clearAllMocks());

it("attend la confirmation sans ouvrir la société ni lire la session", async () => {
  const result = { success: false, confirmationRequired: "Confirmer" };
  mocks.createSociety.mockResolvedValueOnce(result);
  expect(await createAndOpenSociety(input, options)).toEqual(result);
  expect(mocks.auth).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it.each([[true, "/login/enroll"], [false, "/dashboard"]] as const)(
  "après création, activation requise %s, une seule navigation vers %s",
  async (enrollmentRequired, destination) => {
    mocks.createSociety.mockResolvedValueOnce({ success: true, data: { id: "S" } });
    mocks.auth.mockResolvedValueOnce({ enrollmentRequired });
    await expect(createAndOpenSociety(input, options)).rejects.toThrow("navigation");
    expect(mocks.createSociety).toHaveBeenCalledExactlyOnceWith(input, options);
    expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith(destination);
  },
);
