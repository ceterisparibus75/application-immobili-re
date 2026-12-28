import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { assessVersions, VersionReview } from "./version-review";

const versions = [{ id: "1", versionNumber: 1, fileName: "Bail.pdf" }];
const hash = "ab".repeat(32);
const hashes = [hash, hash.toUpperCase(), hash];

it("compare trente séries fictives et signale les divergences indépendamment", () => {
  for (let count = 1; count <= 30; count++) {
    const history = Array.from({ length: count }, (_, i) => ({ id: String(count - i), versionNumber: count - i, fileName: "Bail.pdf" }));
    expect(assessVersions(history, String(count), hashes, null)).toEqual([]);
    expect(assessVersions(history, String(count), [hash, "c".repeat(64), "d".repeat(64)], null)).toHaveLength(2);
  }
});

it("ne conclut pas sur une donnée manquante, incohérente ou périmée", () => {
  for (const invalid of ["", "x".repeat(64), hash.slice(1), hash + "0"]) {
    expect(assessVersions(versions, "1", [invalid, invalid, invalid], null)).toHaveLength(1);
  }
  expect(assessVersions([...versions, ...versions], "1", hashes, null)).toHaveLength(1);
  expect(assessVersions([{ ...versions[0], versionNumber: 3 }], "1", hashes, null)).toHaveLength(1);
  expect(assessVersions(versions, "", hashes, null)).toHaveLength(1);
});

it("efface la saisie au changement de société ou de version et contrôle le classement actuel", () => {
  const panel = (societyId: string, revisions = versions) =>
    <VersionReview category="bail" versions={revisions} societyId={societyId} />;
  const { rerender } = render(panel("a"));
  const field = () => screen.getByLabelText("Version actuelle");
  fireEvent.change(field(), { target: { value: hash } });
  rerender(panel("b"));
  expect(field()).toHaveValue("");
  fireEvent.change(field(), { target: { value: hash } });
  rerender(panel("b", [{ id: "2", versionNumber: 2, fileName: "Avenant.pdf" }, ...versions]));
  expect(field()).toHaveValue("");
  expect(screen.getByText(/bail initial/)).toBeInTheDocument();
});
