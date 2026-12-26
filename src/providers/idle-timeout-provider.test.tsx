import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { IdleTimeoutProvider } from "./idle-timeout-provider";

const mocks = vi.hoisted(() => ({ update: vi.fn(), signOut: vi.fn() }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ update: mocks.update }), signOut: mocks.signOut }));
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

it("conserve l’alerte si le serveur ne confirme pas le renouvellement", async () => {
  vi.useFakeTimers();
  mocks.update.mockRejectedValueOnce(new Error("réseau")).mockResolvedValueOnce({ user: { id: "u" } });
  render(<IdleTimeoutProvider>Test</IdleTimeoutProvider>);
  await act(() => vi.advanceTimersByTimeAsync(540_000));
  const renew = () => fireEvent.click(screen.getByText("Rester connecté"));
  await act(async () => { renew(); });
  expect(screen.getByRole("alert")).toBeTruthy();
  await act(async () => { renew(); });
  expect(screen.queryByText("Session inactive")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(600_000));
  expect(mocks.signOut).toHaveBeenCalledOnce();
});
