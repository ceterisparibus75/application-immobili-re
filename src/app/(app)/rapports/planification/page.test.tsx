import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const { getReportSchedules, toggleReportSchedule, deleteReportSchedule, createReportSchedule } = vi.hoisted(() => ({
  getReportSchedules: vi.fn(),
  toggleReportSchedule: vi.fn(),
  deleteReportSchedule: vi.fn(),
  createReportSchedule: vi.fn(),
}));

vi.mock("@/actions/report-schedule", () => ({ getReportSchedules, toggleReportSchedule, deleteReportSchedule, createReportSchedule }));
vi.mock("@/providers/society-provider", () => ({ useSociety: () => ({ activeSociety: { id: "society-1" } }) }));

import PlanificationPage from "./page";

const WARNING = "Un rapport est peut-être en cours d'envoi : s'il a déjà commencé à partir, il sera envoyé quand même.";

const schedule = (nextRunAt: Date) => ({
  id: "schedule-1",
  name: "Reporting mensuel",
  frequency: "MENSUEL",
  reportTypes: ["SUIVI_MENSUEL"],
  recipients: ["a@x.fr"],
  isActive: true,
  lastSentAt: null,
  nextRunAt,
  createdBy: { name: "Test", email: "t@x.fr" },
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  knownRejections: [],
});

describe("Planification — A446 : prévenir qu'un rapport est peut-être en cours d'envoi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    toggleReportSchedule.mockResolvedValue({ success: true });
    deleteReportSchedule.mockResolvedValue({ success: true });
  });

  it("pause d'une planification due : confirmation avec l'avertissement, désactivée après accord", async () => {
    getReportSchedules.mockResolvedValue({ success: true, data: { schedules: [schedule(new Date(Date.now() - 60_000))] } });
    render(<PlanificationPage />);
    fireEvent.click(await screen.findByRole("switch"));
    expect(await screen.findByText(WARNING)).toBeTruthy();
    expect(toggleReportSchedule).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Désactiver" }));
    await waitFor(() => expect(toggleReportSchedule).toHaveBeenCalledWith("society-1", "schedule-1", false));
  });

  it("pause d'une planification à échéance lointaine : désactivée sans avertissement", async () => {
    getReportSchedules.mockResolvedValue({ success: true, data: { schedules: [schedule(new Date(Date.now() + 20 * 86_400_000))] } });
    render(<PlanificationPage />);
    fireEvent.click(await screen.findByRole("switch"));
    await waitFor(() => expect(toggleReportSchedule).toHaveBeenCalledWith("society-1", "schedule-1", false));
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  it("suppression d'une planification due : l'avertissement figure dans la confirmation", async () => {
    getReportSchedules.mockResolvedValue({ success: true, data: { schedules: [schedule(new Date(Date.now() - 60_000))] } });
    render(<PlanificationPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Supprimer la planification" }));
    expect(await screen.findByText(WARNING)).toBeTruthy();
  });

  it("suppression d'une planification à échéance lointaine : pas d'avertissement", async () => {
    getReportSchedules.mockResolvedValue({ success: true, data: { schedules: [schedule(new Date(Date.now() + 20 * 86_400_000))] } });
    render(<PlanificationPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Supprimer la planification" }));
    await screen.findByText("Supprimer la planification ?");
    expect(screen.queryByText(WARNING)).toBeNull();
  });
});

describe("Planification — rapport vide (décision du 17/12/2026)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("affiche le dernier passage « rien à signaler » quand il est postérieur au dernier envoi", async () => {
    getReportSchedules.mockResolvedValue({
      success: true,
      data: {
        schedules: [{
          ...schedule(new Date("2027-01-01T08:00:00.000Z")),
          lastSentAt: new Date("2026-11-01T08:00:00.000Z"),
          lastNothingToReportAt: new Date("2026-12-01T08:00:00.000Z"),
        }],
      },
    });
    render(<PlanificationPage />);
    expect(await screen.findByText(/Dernier passage : rien à signaler/)).toBeTruthy();
  });

  it("ne l'affiche pas quand un envoi a eu lieu depuis", async () => {
    getReportSchedules.mockResolvedValue({
      success: true,
      data: {
        schedules: [{
          ...schedule(new Date("2027-01-01T08:00:00.000Z")),
          lastSentAt: new Date("2026-12-01T08:00:00.000Z"),
          lastNothingToReportAt: new Date("2026-11-01T08:00:00.000Z"),
        }],
      },
    });
    render(<PlanificationPage />);
    expect(await screen.findByText(/Dernier envoi/)).toBeTruthy();
    expect(screen.queryByText(/rien à signaler/)).toBeNull();
  });
});
