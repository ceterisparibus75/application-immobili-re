"use server";

import { redirect } from "next/navigation";
import { createSociety } from "@/actions/society";
import { auth } from "@/lib/auth";
import type { CreateSocietyInput } from "@/validations/society";

export async function createAndOpenSociety(
  input: CreateSocietyInput,
  options: { acceptEndOfPeriodWarning: boolean },
) {
  const result = await createSociety(input, options);
  if (!result.success) return result;

  // Le cookie est posé par createSociety. Rediriger dans la même réponse
  // évite de recharger le formulaire avec les nouvelles obligations du profil.
  const session = await auth();
  redirect(session && "enrollmentRequired" in session && session.enrollmentRequired
    ? "/login/enroll"
    : "/dashboard");
}
