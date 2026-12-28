import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { completeTwoFactorLogin } from "@/actions/auth";
import { navigateAfterSecondFactor } from "../safe-callback-url";
import TwoFactorPage from "./page";

vi.mock("@/actions/auth", () => ({ completeTwoFactorLogin: vi.fn() }));
vi.mock("../safe-callback-url", () => ({ navigateAfterSecondFactor: vi.fn() }));
vi.mock("@/components/layout/logo-mygestia", () => ({ LogoMyGestia: () => null }));

beforeEach(() => {
  vi.clearAllMocks();
  render(<TwoFactorPage />);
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
