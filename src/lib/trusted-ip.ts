import { isIP } from "node:net";

export function trustedIp(headers: Pick<Headers, "get">): string | undefined {
  for (const header of ["x-vercel-forwarded-for", "x-real-ip", "x-forwarded-for"]) {
    const value = headers.get(header)?.split(",").at(-1)?.trim();
    if (value && isIP(value)) return value;
  }
  return undefined;
}
