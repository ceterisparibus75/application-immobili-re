import { matchesTechnicalToken } from "./technical-access";

export function probeAuthorized(req: Request) {
  const token = process.env.MYGESTIA_PROBE_TOKEN;
  if (!token || token.length < 32) return false;
  return matchesTechnicalToken(req.headers.get("authorization"), token, "bearer");
}
