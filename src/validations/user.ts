import { strongPasswordSchema } from "@/validations/auth";
import { z } from "zod";

export const loginSchema = z.object({
  email: z.string().email("Adresse email invalide"),
  password: z.string().min(1, "Le mot de passe est requis"),
});

// Création depuis l'administration (17/12/2026) : le compte est créé ET rattaché à la société
// dans la même opération (plus de compte sans société), comme l'invitation d'un contact.
export const createUserSchema = z.object({
  email: z.string().email("Adresse email invalide"),
  name: z.string().min(2, "Le nom doit contenir au moins 2 caractères"),
  firstName: z.string().optional().or(z.literal("")),
  societyId: z.string().cuid("Société invalide"),
  role: z.enum([
    "SUPER_ADMIN",
    "ADMIN_SOCIETE",
    "GESTIONNAIRE",
    "COMPTABLE",
    "LECTURE",
  ]),
});

export const updateUserSchema = z.object({
  id: z.string().cuid(),
  name: z.string().min(2).optional(),
  firstName: z.string().optional().or(z.literal("")),
  email: z.string().email().optional(),
  isActive: z.boolean().optional(),
});

export const assignUserToSocietySchema = z.object({
  userId: z.string().cuid(),
  societyId: z.string().cuid(),
  role: z.enum([
    "SUPER_ADMIN",
    "ADMIN_SOCIETE",
    "GESTIONNAIRE",
    "COMPTABLE",
    "LECTURE",
  ]),
});

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, "Le mot de passe actuel est requis"),
    newPassword: strongPasswordSchema,
    confirmPassword: z.string(),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: "Les mots de passe ne correspondent pas",
    path: ["confirmPassword"],
  });

// ─── RBAC v2 : Module permissions validation ─────────────────────────────────

const moduleEnum = z.enum([
  "patrimoine",
  "baux",
  "locataires",
  "facturation",
  "comptabilite",
  "banque",
  "relances",
  "rapports",
  "rgpd",
  "administration",
  "contacts",
  "documents",
]);

const permissionEnum = z.enum(["read", "write", "delete"]);

const modulePermissionsSchema = z.record(
  moduleEnum,
  z.array(permissionEnum)
);

export const updateModulePermissionsSchema = z.object({
  userId: z.string().cuid("ID utilisateur invalide"),
  societyId: z.string().cuid("ID société invalide"),
  modulePermissions: modulePermissionsSchema,
});

export type UpdateModulePermissionsInput = z.infer<typeof updateModulePermissionsSchema>;

// ─── Type exports ─────────────────────────────────────────────────────────────

export type LoginInput = z.infer<typeof loginSchema>;
export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
export type AssignUserToSocietyInput = z.infer<typeof assignUserToSocietySchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
