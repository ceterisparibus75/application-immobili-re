import { expect, it } from "vitest";
import { assignmentVersion } from "./assignment-version";

it("ignore l’ordre sans modifier les clés et distingue les échanges et le contexte", () => {
  const keys = ["b", "a"];
  const initial = assignmentVersion("s", "u", keys);
  expect(keys).toEqual(["b", "a"]);
  expect(assignmentVersion("s", "u", ["a", "b"])).toBe(initial);
  expect(assignmentVersion("s", "u", ["a", "c"])).not.toBe(initial);
  expect(assignmentVersion("autre", "u", keys)).not.toBe(initial);
  expect(assignmentVersion("s", "autre", keys)).not.toBe(initial);
});
