// @vitest-environment jsdom
import React, { useState } from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IndexationBoundsDisclosure, isIndexationBoundsField } from "./indexation-bounds-disclosure";

function Harness({ errorField = null, focusRequest = 0 }: { errorField?: string | null; focusRequest?: number }) {
  const [upOnly, setUpOnly] = useState(false);
  const [floor, setFloor] = useState("3");
  const [cap, setCap] = useState("2");
  return (
    <IndexationBoundsDisclosure
      regime="ECHELLE_MOBILE"
      upOnly={upOnly}
      onUpOnlyChange={setUpOnly}
      floorPct={floor}
      onFloorPctChange={setFloor}
      capPct={cap}
      onCapPctChange={setCap}
      errorField={errorField}
      focusRequest={focusRequest}
    />
  );
}

function details(): HTMLDetailsElement {
  return screen.getByText("Plancher et plafond (facultatif)").closest("details") as HTMLDetailsElement;
}

describe("bloc « Plancher et plafond (facultatif) » du bail rapide", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("reconnaît les deux champs du bloc", () => {
    expect(isIndexationBoundsField("indexationFloorPct")).toBe(true);
    expect(isIndexationBoundsField("indexationCapPct")).toBe(true);
    expect(isIndexationBoundsField("baseRentHT")).toBe(false);
    expect(isIndexationBoundsField(null)).toBe(false);
  });

  it("est fermé à l'arrivée et contient les champs du bail complet", () => {
    render(<Harness />);
    expect(details().open).toBe(false);
    expect(screen.getByLabelText("Plancher de variation par révision (%)")).toBeTruthy();
    expect(screen.getByLabelText("Plafond de variation par révision (%)")).toBeTruthy();
  });

  it("ne s'ouvre pas pour une erreur d'un autre champ", () => {
    render(<Harness errorField="baseRentHT" focusRequest={1} />);
    act(() => vi.runAllTimers());
    expect(details().open).toBe(false);
  });

  it("s'ouvre et place le focus sur le champ fautif à l'envoi refusé", () => {
    const { rerender } = render(<Harness />);
    rerender(<Harness errorField="indexationCapPct" focusRequest={1} />);
    act(() => vi.runAllTimers());
    expect(details().open).toBe(true);
    expect(document.activeElement).toBe(screen.getByLabelText("Plafond de variation par révision (%)"));
  });

  it("se rouvre à un nouvel envoi refusé sur le même champ après avoir été refermé", () => {
    const { rerender } = render(<Harness errorField="indexationFloorPct" focusRequest={1} />);
    act(() => vi.runAllTimers());
    expect(details().open).toBe(true);
    details().open = false;
    fireEvent(details(), new Event("toggle"));
    expect(details().open).toBe(false);
    rerender(<Harness errorField="indexationFloorPct" focusRequest={2} />);
    act(() => vi.runAllTimers());
    expect(details().open).toBe(true);
    expect(document.activeElement).toBe(screen.getByLabelText("Plancher de variation par révision (%)"));
  });
});

describe("bail rapide : branchement du plancher et du plafond", () => {
  const page = readFileSync(resolve(process.cwd(), "src/app/(app)/baux/nouveau/rapide/page.tsx"), "utf8");

  it("contrôle le plancher et le plafond à l'envoi avec le contrôle partagé", () => {
    expect(page).toContain("checkIndexationClauseInput(indexationFloorPct, indexationCapPct)");
  });

  it("envoie les mêmes champs que le bail complet", () => {
    expect(page).toContain("indexationUpOnly: indexType ? indexationUpOnly : false");
    expect(page).toContain("indexationFloorPct: indexType && indexationFloorPct.trim() !== \"\" ? numberOrNull(indexationFloorPct) : null");
    expect(page).toContain("indexationCapPct: indexType && indexationCapPct.trim() !== \"\" ? numberOrNull(indexationCapPct) : null");
  });

  it("n'affiche le bloc qu'avec un indice", () => {
    expect(page).toMatch(/\{indexType && \(\s*<IndexationBoundsDisclosure/);
  });
});
