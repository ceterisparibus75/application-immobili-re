import { describe, expect, it } from "vitest";
import { z } from "zod";
import "./zod-fr";

function firstMessage(schema: z.ZodTypeAny, value: unknown): string | undefined {
  const result = schema.safeParse(value);
  return result.success ? undefined : result.error.issues[0]?.message;
}

describe("messages Zod en français", () => {
  it("traduit les messages par défaut", () => {
    expect(firstMessage(z.string().min(3), "ab")).toBe("Doit contenir au moins 3 caractères");
    expect(firstMessage(z.string().max(1), "ab")).toBe("Doit contenir au plus 1 caractère");
    expect(firstMessage(z.string().min(1), "")).toBe("Ce champ est requis");
    expect(firstMessage(z.object({ a: z.string() }), {})).toBe("Ce champ est requis");
    expect(firstMessage(z.string().email(), "x")).toBe("Adresse e-mail invalide");
    expect(firstMessage(z.number().positive(), -1)).toBe("Doit être supérieur à 0");
    expect(firstMessage(z.number().max(10), 11)).toBe("Doit être inférieur ou égal à 10");
    expect(firstMessage(z.enum(["A", "B"]), "C")).toBe("Choix invalide");
    expect(firstMessage(z.coerce.number(), "abc")).toBe("Nombre invalide");
    expect(firstMessage(z.array(z.string()).nonempty(), [])).toBe("Doit contenir au moins 1 élément");
  });

  it("affiche les bornes numériques au format français", () => {
    expect(firstMessage(z.number().min(0.01), 0)).toBe("Doit être supérieur ou égal à 0,01");
    expect(firstMessage(z.number().max(99.5), 100)).toBe("Doit être inférieur ou égal à 99,5");
    expect(firstMessage(z.number().max(1_000_000), 2_000_000)).toBe("Doit être inférieur ou égal à 1\u202f000\u202f000");
    expect(firstMessage(z.number().multipleOf(0.5), 0.3)).toBe("Doit être un multiple de 0,5");
  });

  it("garde les messages écrits dans le schéma", () => {
    expect(firstMessage(z.string().min(2, "Nom trop court"), "a")).toBe("Nom trop court");
  });

  it("ne laisse passer aucun message anglais courant", () => {
    const schema = z.object({
      nom: z.string().min(2),
      email: z.string().email(),
      age: z.number().int().min(18),
    });
    const result = schema.safeParse({ nom: "a", email: "x", age: 1.5 });
    expect(result.success).toBe(false);
    if (!result.success) {
      for (const issue of result.error.issues) {
        expect(issue.message).not.toMatch(/String must|Required|Invalid|Expected|Number must/);
      }
    }
  });
});
