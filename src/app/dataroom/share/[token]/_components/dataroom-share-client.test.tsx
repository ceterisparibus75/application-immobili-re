import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DataroomShareClient } from "./dataroom-share-client";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("fige la saisie pendant la demande et le renvoi, puis permet de reprendre après une panne", async () => {
  let finish!: (response: Response) => void;
  const delayed = () => new Promise<Response>((resolve) => { finish = resolve; });
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ agreement: "Accord fictif" }))
    .mockImplementationOnce(delayed)
    .mockImplementationOnce(delayed);
  vi.stubGlobal("fetch", request);
  render(<DataroomShareClient token="test" meta={{ ndaRequired: true, hasPassword: true, accessMode: "EMAIL_REQUIRED" }} />);
  const password = screen.getByPlaceholderText("Saisir le mot de passe");
  const email = screen.getByPlaceholderText("jean@exemple.com");
  const name = screen.getByPlaceholderText("Jean Dupont");
  fireEvent.change(password, { target: { value: "mot de passe fictif" } });
  fireEvent.change(email, { target: { value: "test@example.org" } });
  fireEvent.change(name, { target: { value: "Jean Dupont" } });
  fireEvent.click(screen.getByText("Lire l’accord de confidentialité"));
  const consent = await screen.findByRole("checkbox");
  fireEvent.click(consent);
  fireEvent.click(screen.getByText("Recevoir mon code de signature"));
  for (const field of [password, email, name, consent]) expect(field).toBeDisabled();
  finish(Response.json({ challenge: "defi" }));
  const code = await screen.findByPlaceholderText("123456");
  fireEvent.change(code, { target: { value: "123456" } });
  const sign = screen.getByText("Signer et accéder");
  expect(sign).toBeEnabled();
  fireEvent.click(screen.getByText("Renvoyer un code"));
  for (const field of [password, email, name, consent, code, sign]) expect(field).toBeDisabled();
  finish(Response.json({ error: "Envoi interrompu" }, { status: 503 }));
  await waitFor(() => expect(email).toBeEnabled());
  expect(screen.getByText("Envoi interrompu")).toBeVisible();
  fireEvent.change(email, { target: { value: "autre@example.org" } });
  expect(screen.getByText("Lire l’accord de confidentialité")).toBeEnabled();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByPlaceholderText("123456")).toBeNull();
});

it("libère le formulaire après 30 s et ignore la réponse tardive pendant la reprise", async () => {
  vi.useFakeTimers();
  let late!: (r: Response) => void;
  let retry!: (r: Response) => void;
  const request = vi.fn()
    .mockImplementationOnce(() => new Promise<Response>(resolve => { late = resolve; }))
    .mockImplementationOnce(() => new Promise<Response>(resolve => { retry = resolve; }))
    .mockResolvedValueOnce(Response.json({ challenge: "renvoi" }));
  vi.stubGlobal("fetch", request);
  render(<DataroomShareClient token="test" meta={{ ndaRequired: false, hasPassword: true, accessMode: "EMAIL_REQUIRED" }} />);
  const email = screen.getByPlaceholderText("jean@exemple.com");
  fireEvent.change(screen.getByPlaceholderText("Saisir le mot de passe"), { target: { value: "test" } });
  fireEvent.change(email, { target: { value: "test@example.org" } });
  const send = screen.getByText("Recevoir un code par email");
  fireEvent.click(send);
  act(() => { vi.advanceTimersByTime(30_000); });
  expect(email).toBeEnabled();
  expect(screen.getByText(/Délai dépassé/)).toBeVisible();
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][1].signal.aborted).toBe(true);
  fireEvent.click(send);
  await act(async () => { late(Response.json({ challenge: "ancien" })); });
  expect(email).toBeDisabled();
  expect(screen.queryByPlaceholderText("123456")).toBeNull();
  await act(async () => { retry(Response.json({ challenge: "nouveau" })); });
  const code = screen.getByPlaceholderText("123456");
  fireEvent.change(code, { target: { value: "123456" } });
  await act(async () => { fireEvent.click(screen.getByText("Renvoyer un code")); });
  expect(code).toHaveValue("");
  expect(email).toBeEnabled();
  act(() => { vi.advanceTimersByTime(30_000); });
  expect(screen.queryByText(/Délai dépassé/)).toBeNull();
});

it.each([true, false])("permet de changer de langue avant validation Enterprise (anglais initial %s)", (english) => {
  render(<DataroomShareClient token="test" meta={{ ndaRequired: false, hasPassword: true, accessMode: "EMAIL_REQUIRED", english }} />);
  expect(screen.getByPlaceholderText(english ? "Enter password" : "Saisir le mot de passe")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: english ? "Français" : "English" }));
  expect(screen.getByPlaceholderText(english ? "Saisir le mot de passe" : "Enter password")).toBeVisible();
  expect(screen.getByText(english ? "Espace documentaire sécurisé" : "Secure document room")).toBeVisible();
  expect(screen.queryByRole("link")).toBeNull();
});
