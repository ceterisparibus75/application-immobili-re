// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { refresh, confirm } = vi.hoisted(() => ({ refresh: vi.fn(), confirm: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => confirm }));

import { GdprRequestActions } from "./gdpr-request-actions";

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

describe("GdprRequestActions", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("Approuver : demande confirmation, appelle la route et affiche le résultat", async () => {
    confirm.mockResolvedValue(true);
    fetchMock.mockResolvedValue(jsonResponse(200, { message: "Demande traitée avec succès", status: "completed" }));
    render(<GdprRequestActions requestId="req-1" requestType="deletion" requesterName="Alice" />);

    fireEvent.click(screen.getByRole("button", { name: /Approuver/ }));

    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Demande traitée avec succès"));
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ destructive: true }));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/rgpd/requests/req-1/process",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ action: "approve" }) })
    );
    expect(refresh).toHaveBeenCalled();
  });

  it("Approuver annulé : aucun appel", async () => {
    confirm.mockResolvedValue(false);
    render(<GdprRequestActions requestId="req-1" requestType="deletion" requesterName="Alice" />);
    fireEvent.click(screen.getByRole("button", { name: /Approuver/ }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("export vide : seconde confirmation puis envoi avec confirmEmpty", async () => {
    confirm.mockResolvedValue(true);
    fetchMock
      .mockResolvedValueOnce(jsonResponse(409, { code: "EXPORT_EMPTY", error: "Aucune donnée n'a été trouvée" }))
      .mockResolvedValueOnce(jsonResponse(200, { message: "Demande traitée avec succès" }));
    render(<GdprRequestActions requestId="req-2" requestType="access" requesterName="Bob" />);

    fireEvent.click(screen.getByRole("button", { name: /Approuver/ }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(confirm).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Aucune donnée trouvée" }));
    expect(fetchMock.mock.calls[1][1].body).toBe(JSON.stringify({ action: "approve", confirmEmpty: true }));
  });

  it("Refuser : exige un motif et l'envoie", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { message: "Demande refusée" }));
    render(<GdprRequestActions requestId="req-3" requestType="deletion" requesterName="Carla" />);

    fireEvent.click(screen.getByRole("button", { name: /^Refuser$/ }));
    const submit = await screen.findByRole("button", { name: /Refuser la demande/ });
    expect((submit as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("Motif du refus"), { target: { value: "Identité non vérifiée" } });
    fireEvent.click(submit);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/rgpd/requests/req-3/process",
        expect.objectContaining({ body: JSON.stringify({ action: "refuse", reason: "Identité non vérifiée" }) })
      )
    );
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Demande refusée"));
  });

  it("erreur de la route : message affiché", async () => {
    confirm.mockResolvedValue(true);
    fetchMock.mockResolvedValue(jsonResponse(409, { error: "Alice a un bail en cours — effacement impossible" }));
    render(<GdprRequestActions requestId="req-4" requestType="deletion" requesterName="Alice" />);
    fireEvent.click(screen.getByRole("button", { name: /Approuver/ }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("bail en cours"));
  });

  it("A253 (contre-audit) — traitement commencé : « Reprendre le traitement », pas de bouton Refuser", async () => {
    confirm.mockResolvedValue(true);
    fetchMock.mockResolvedValue(jsonResponse(200, { message: "Demande traitée avec succès", status: "completed" }));
    render(<GdprRequestActions requestId="req-9" requestType="deletion" requesterName="Alice" canRefuse={false} />);

    expect(screen.queryByRole("button", { name: /Refuser/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Reprendre le traitement/ }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: "Reprendre le traitement" }));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/rgpd/requests/req-9/process",
      expect.objectContaining({ body: JSON.stringify({ action: "approve" }) })
    );
  });

  it("revue adverse — demande interrompue : « Clôturer manuellement » exige un motif et l'envoie", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { message: "Demande clôturée manuellement", status: "completed" }));
    render(<GdprRequestActions requestId="req-10" requestType="deletion" requesterName="Alice" canRefuse={false} canCloseManually />);

    fireEvent.click(screen.getByRole("button", { name: /Clôturer manuellement/ }));
    const submit = await screen.findByRole("button", { name: /Clôturer la demande/ });
    expect((submit as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("Motif de la clôture"), { target: { value: "Homonyme au bail en cours" } });
    fireEvent.click(submit);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/rgpd/requests/req-10/process",
        expect.objectContaining({ body: JSON.stringify({ action: "close", reason: "Homonyme au bail en cours" }) })
      )
    );
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Demande clôturée manuellement"));
    expect(refresh).toHaveBeenCalled();
  });

  it("revue adverse — pas de clôture manuelle hors demande interrompue", () => {
    render(<GdprRequestActions requestId="req-11" requestType="deletion" requesterName="Alice" />);
    expect(screen.queryByRole("button", { name: /Clôturer manuellement/ })).toBeNull();
  });
});
