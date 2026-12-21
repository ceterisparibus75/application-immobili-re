import { isIP } from "node:net";

export function trustedIp(headers: Pick<Headers, "get">): string | undefined {
  const sources = process.env.VERCEL === "1"
    ? ["x-vercel-forwarded-for"]
    : process.env.NODE_ENV === "production"
      ? (process.env.TRUSTED_IP_HEADER ? [process.env.TRUSTED_IP_HEADER] : [])
      : ["x-vercel-forwarded-for", "x-real-ip", "x-forwarded-for"];
  for (const header of sources) {
    const value = headers.get(header)?.split(",").at(-1)?.trim();
    if (value && isIP(value)) return value;
  }
  return undefined;
}
