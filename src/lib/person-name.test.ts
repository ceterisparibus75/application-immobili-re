import { describe, expect, it } from "vitest";
import { splitFullName } from "./person-name";

describe("splitFullName", () => {
  it("sépare prénom et nom composé", () => {
    expect(splitFullName("Marie de la Tour")).toEqual({ firstName: "Marie", lastName: "de la Tour" });
  });
  it("gère un seul mot et l'absence de nom", () => {
    expect(splitFullName("Marie")).toEqual({ firstName: "Marie", lastName: "" });
    expect(splitFullName(null)).toEqual({ firstName: "", lastName: "" });
    expect(splitFullName("   ")).toEqual({ firstName: "", lastName: "" });
  });
});
