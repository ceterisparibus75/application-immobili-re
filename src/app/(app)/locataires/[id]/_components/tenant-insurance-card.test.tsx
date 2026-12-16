// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const { setTenantInsuranceExpiry, refresh } = vi.hoisted(() => ({
  setTenantInsuranceExpiry: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("@/actions/tenant-insurance", () => ({ setTenantInsuranceExpiry }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

import { TenantInsuranceCard } from "./tenant-insurance-card";

describe("TenantInsuranceCard", () => {
  it("attestation sans date : ouverture du fichier et saisie de l'échéance par le gestionnaire", async () => {
    setTenantInsuranceExpiry.mockResolvedValue({ success: true });
    render(
      <TenantInsuranceCard
        societyId="soc-1"
        tenantId="t-1"
        status={{ label: "Échéance à renseigner", variant: "warning" }}
        uploadedAtLabel="01/10/2026"
        expiresAtLabel={null}
        expiresAtValue=""
        hasFile
      />
    );

    expect(screen.getByText("Échéance à renseigner")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Ouvrir l'attestation/ }).getAttribute("href")).toBe("/api/tenants/t-1/insurance-file");
    fireEvent.change(screen.getByLabelText("Saisir l'échéance"), { target: { value: "2027-09-30" } });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));

    await waitFor(() => expect(screen.getByText("Échéance enregistrée.")).toBeInTheDocument());
    expect(setTenantInsuranceExpiry).toHaveBeenCalledWith("soc-1", "t-1", "2027-09-30");
    expect(refresh).toHaveBeenCalled();
  });
});
