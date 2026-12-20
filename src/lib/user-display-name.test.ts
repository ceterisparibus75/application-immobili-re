import { expect, it } from "vitest";
import { displayName } from "./user-display-name";

it.each([
  [{ firstName: "Alice", lastName: "Martin", name: "Alice Martin" }, "Alice Martin"],
  [{ firstName: "Alice", name: "Martin" }, "Alice Martin"],
  [{ firstName: "Anne Marie", name: "Anne Marie Martin" }, "Anne Marie Martin"],
  [{ firstName: "Anne", name: "Annette" }, "Anne Annette"],
  [{ firstName: "Martin", lastName: "Martin" }, "Martin Martin"],
  [{ email: "a@example.invalid" }, "a@example.invalid"],
] as const)("T09 — %j", (profile, expected) => {
  expect(displayName(profile)).toBe(expected);
});
