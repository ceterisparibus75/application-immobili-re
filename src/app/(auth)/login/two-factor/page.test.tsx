import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { completeTwoFactorLogin } from "@/actions/auth";
import { navigateAfterSecondFactor } from "../safe-callback-url";
import TwoFactorPage from "./page";
import { requirePendingTwoFactorActionContext } from "@/lib/action-auth";
import { prisma } from "@/lib/prisma";

vi.mock("@/lib/action-auth", () => ({ requirePendingTwoFactorActionContext: vi.fn() }));
vi.mock("@/lib/action-society", () => ({ UnauthenticatedActionError: class extends Error {} }));
vi.mock("@/lib/prisma", () => ({ prisma: { user: { count: vi.fn() } } }));

vi.mock("@/actions/auth", () => ({ completeTwoFactorLogin: vi.fn() }));
vi.mock("../safe-callback-url", () => ({ navigateAfterSecondFactor: vi.fn() }));
vi.mock("@/components/layout/logo-mygestia", () => ({ LogoMyGestia: () => null }));

beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(requirePendingTwoFactorActionContext).mockResolvedValue({
    userId: "fictif", twoFactorNonce: "test", session: { user: { id: "fictif" } },
  });
  vi.mocked(prisma.user.count).mockResolvedValue(0);
  render(await TwoFactorPage());
  fireEvent.change(screen.getByLabelText(/Code d.authentification/), { target: { value: "123456" } });
});

it("navigue vers la destination du serveur uniquement après confirmation du second facteur", async () => {
  vi.mocked(completeTwoFactorLogin).mockResolvedValueOnce({ success: true, data: { redirectTo: "/proprietaire" } });
  expect(navigateAfterSecondFactor).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Vérifier" }));
  await waitFor(() => expect(navigateAfterSecondFactor).toHaveBeenCalledExactlyOnceWith("/proprietaire"));
});

it("reste sur le formulaire et autorise une correction si le second facteur est refusé", async () => {
  vi.mocked(completeTwoFactorLogin).mockResolvedValueOnce({ success: false, error: "Code invalide" });
  fireEvent.click(screen.getByRole("button", { name: "Vérifier" }));
  expect(await screen.findByText("Code invalide")).toBeVisible();
  expect(navigateAfterSecondFactor).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Vérifier" })).toBeEnabled();
});

it("accepte le format remis à l’activation et conserve la confirmation serveur", async () => {
  vi.mocked(completeTwoFactorLogin).mockResolvedValueOnce({ success: true, data: { redirectTo: "/proprietaire" } });
  fireEvent.click(screen.getByRole("button", { name: "Utiliser un code de secours" }));
  const input = screen.getByLabelText("Code de secours");
  expect(input).toHaveValue("");
  expect(input).toHaveAttribute("maxlength", "11");
  expect(input).toHaveAttribute("type", "password");
  const submit = screen.getByRole("button", { name: "Vérifier" });
  fireEvent.change(input, { target: { value: "ABCDE-1234" } });
  expect(submit).toBeDisabled();
  fireEvent.change(input, { target: { value: "ABCDE-12345" } });
  fireEvent.click(submit);
  expect(completeTwoFactorLogin).toHaveBeenCalledExactlyOnceWith("ABCDE-12345");
  await waitFor(() => expect(navigateAfterSecondFactor).toHaveBeenCalledExactlyOnceWith("/proprietaire"));
});

it("efface la saisie et le refus au retour à l’application", async () => {
  vi.mocked(completeTwoFactorLogin).mockResolvedValueOnce({ success: false, error: "Code invalide" });
  fireEvent.click(screen.getByRole("button", { name: "Utiliser un code de secours" }));
  fireEvent.change(screen.getByLabelText("Code de secours"), { target: { value: "abcde-12345" } });
  fireEvent.click(screen.getByRole("button", { name: "Vérifier" }));
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(navigateAfterSecondFactor).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Utiliser l’application" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByLabelText(/Code d.authentification/)).toHaveValue("");
  expect(screen.getByRole("button", { name: "Vérifier" })).toBeDisabled();
});

it("à épuisement, indique l’application et ne propose plus le secours", async () => {
  cleanup();
  vi.mocked(prisma.user.count).mockResolvedValueOnce(1);
  render(await TwoFactorPage());
  expect(prisma.user.count).toHaveBeenLastCalledWith({
    where: { id: "fictif", twoFactorEnabled: true, twoFactorRecoveryCodes: { isEmpty: true } },
  });
  expect(screen.getByRole("status")).toHaveTextContent("épuisés");
  expect(screen.queryByRole("button", { name: /secours/ })).toBeNull();
  expect(screen.getByLabelText(/Code d.authentification/)).toBeEnabled();
  expect(completeTwoFactorLogin).not.toHaveBeenCalled();
});
