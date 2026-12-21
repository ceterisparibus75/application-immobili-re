import { timingSafeEqual } from "node:crypto";

export function probeAuthorized(req: Request) {
  const token = process.env.MYGESTIA_PROBE_TOKEN;
  if (!token || token.length < 32) return false;
  const expected = Buffer.from("Bearer " + token);
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  return expected.length === given.length && timingSafeEqual(expected, given);
}
