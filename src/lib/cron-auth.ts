import { matchesTechnicalToken } from "./technical-access";
import { env } from "@/lib/env";

/**
 * Verify a CRON_SECRET using constant-time comparison to prevent timing attacks.
 * Returns true if the provided value matches the expected CRON_SECRET.
 */
export function verifyCronSecret(provided: string | null | undefined): boolean {
  return matchesTechnicalToken(provided, env.CRON_SECRET, "bearer-or-raw");
}
