import { render, screen } from "@testing-library/react";
import { useSession } from "next-auth/react";
import { expect, it, vi } from "vitest";
import { SessionProvider } from "./session-provider";

function Utilisateur() {
  const { data } = useSession();
  return <span>{data?.user.id}</span>;
}

it("affiche la session déjà vérifiée sans seconde lecture à l’ouverture", () => {
  const request = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("requête inattendue"));
  try {
    const session = { user: { id: "gestionnaire-test" }, expires: "2030-01-01T00:00:00Z" };
    const view = render(<SessionProvider session={session}><Utilisateur /></SessionProvider>);
    expect(screen.getByText("gestionnaire-test")).toBeInTheDocument();
    expect(request).not.toHaveBeenCalled();
    view.unmount();
  } finally {
    request.mockRestore();
  }
});
