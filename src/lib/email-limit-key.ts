import { createHmac } from "node:crypto";

export function emailLimitKey(email: string): string {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET requis");
  return createHmac("sha256", secret).update("rate-limit:v1:" + email.trim().toLowerCase()).digest("hex");
}
