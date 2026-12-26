import { ImapFlow } from "imapflow";
import { z } from "zod";

export const planSchema = z
  .object({
    original: z.string().regex(/^<[^<>\s@]+@[^<>\s@]+>$/),
    notice: z.string().optional(),
    society: z.string().cuid(),
    document: z.string().cuid(),
    from: z.string().email(),
    to: z.string().email(),
    subject: z
      .string()
      .min(10)
      .max(190)
      .regex(/^[^\r\n]+$/),
    sent: z.string().datetime(),
    due: z.string().datetime(),
    keywords: z.array(z.string().trim().min(3)).min(1),
    text: z.string().min(20).max(3000),
    enabled: z.boolean(),
  })
  .strict();
export type Plan = z.infer<typeof planSchema>;
type Entry = {
  id: string;
  from: string[];
  to: string[];
  subject: string;
  refs: string;
  time: number;
  sent: boolean;
};
const norm = (s: string) =>
  s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
export function decide(p: Plan, rows: Entry[]) {
  const start = Date.parse(p.sent);
  const target = norm(p.subject);
  const originals = rows.filter(
    (r) =>
      r.sent &&
      r.id === p.original &&
      r.time >= start &&
      r.time < start + 60000 &&
      r.from.includes(p.from) &&
      r.to.includes(p.to) &&
      norm(r.subject) === target,
  );
  const original = originals[0];
  if (
    originals.length !== 1 ||
    !original ||
    !/^<[^<>\s@]+@[^<>\s@]+>$/.test(original.id)
  )
    throw Error("original");
  const domain = p.to.slice(p.to.indexOf("@"));
  for (const r of rows) {
    if (!Number.isFinite(r.time) || !r.from.length) throw Error("incomplete");
    if (r === original || r.time < start) continue;
    if (
      p.notice &&
      r.id === p.notice &&
      !r.sent &&
      r.from.length === 1 &&
      r.from[0] === p.to &&
      r.to.includes(p.from) &&
      /^auto-submitted:\s*auto-generated\s*$/im.test(r.refs) &&
      norm(r.subject).startsWith("réponse automatique")
    )
      continue;
    if (
      r.refs.includes(original.id) ||
      r.id === original.id ||
      [...r.from, ...r.to].some((a) => a.endsWith(domain)) ||
      p.keywords.some((k) => norm(r.subject).includes(norm(k)))
    )
      return null;
  }
  return original.id;
}

export async function inspect(p: Plan, pass: string) {
  const c = new ImapFlow({
    host: "mail.gandi.net",
    port: 993,
    secure: true,
    auth: { user: p.from, pass },
    logger: false,
    disableAutoIdle: true,
    disableCompression: true,
    connectionTimeout: 10000,
    socketTimeout: 16000,
    tls: { rejectUnauthorized: true },
  });
  let failed = false;
  c.on("error", () => {
    failed = true;
  });
  const timer = setTimeout(() => {
    failed = true;
    c.close();
  }, 70000);
  try {
    await c.connect();
    const priority = (path: string) =>
      path === "INBOX" ? 2 : path === "Sent Messages" ? 1 : 0;
    const folders = async () =>
      (await c.list())
        .filter((f) => !f.flags.has("\\Noselect"))
        .sort(
          (a, b) =>
            priority(a.path) - priority(b.path) || a.path.localeCompare(b.path),
        );
    const list = await folders();
    if (
      !list.some((f) => f.path.toUpperCase() === "INBOX") ||
      !list.some((f) => f.specialUse === "\\Sent")
    )
      throw Error("folders");
    const rows: Entry[] = [];
    const snapshots = [];
    for (const f of list) {
      const box = await c.mailboxOpen(f.path, { readOnly: true });
      if (!box.readOnly) throw Error("readonly");
      snapshots.push([
        f.path,
        box.uidNext,
        String(box.uidValidity),
        box.exists,
      ]);
      if (!box.exists) continue;
      const ids = await c.search(
        { since: new Date(Date.parse(p.sent) - 86400000) },
        { uid: true },
      );
      if (!Array.isArray(ids) || rows.length + ids.length > 12000)
        throw Error("search");
      for (let n = 0; n < ids.length; n += 200) {
        const batch = ids.slice(n, n + 200);
        const missing = new Set(batch);
        for await (const msg of c.fetch(
          batch,
          {
            envelope: true,
            internalDate: true,
            headers: ["references", "in-reply-to", "auto-submitted"],
          },
          { uid: true },
        )) {
          const e = msg.envelope;
          if (
            !missing.delete(msg.uid) ||
            !e ||
            !msg.internalDate ||
            !msg.headers
          )
            throw Error("fetch");
          rows.push({
            id: e.messageId ?? "",
            subject: e.subject ?? "",
            time: new Date(msg.internalDate).getTime(),
            refs: msg.headers.toString(),
            sent:
              f.specialUse === "\\Sent" ||
              f.path === "Sent Messages" ||
              f.path === "Sent",
            from: (e.from ?? [])
              .map((x) => x.address?.toLowerCase() ?? "")
              .filter(Boolean),
            to: [...(e.to ?? []), ...(e.cc ?? []), ...(e.bcc ?? [])]
              .map((x) => x.address?.toLowerCase() ?? "")
              .filter(Boolean),
          });
        }
        if (missing.size) throw Error("incomplete");
      }
    }
    const latest = [];
    for (const f of await folders()) {
      const status = await c.status(f.path, {
        uidNext: true,
        uidValidity: true,
        messages: true,
      });
      if (!status) throw Error("status");
      latest.push([
        f.path,
        status.uidNext,
        String(status.uidValidity),
        status.messages,
      ]);
    }
    if (failed || JSON.stringify(latest) !== JSON.stringify(snapshots))
      throw Error("changed");
    return decide(p, rows);
  } finally {
    clearTimeout(timer);
    c.close();
  }
}

export async function execute(
  p: Plan,
  ops: {
    now: () => number;
    scan: () => Promise<string | null>;
    claim: (blocked: boolean) => Promise<boolean>;
    deliver: (original: string) => Promise<void>;
  },
) {
  const due = Date.parse(p.due);
  const inWindow = () => ops.now() >= due && ops.now() < due + 3600000;
  if (!p.enabled || !inWindow() || due <= Date.parse(p.sent)) return "off";
  const original = await ops.scan();
  if (original !== null && original !== p.original)
    throw Error("unexpected original");
  if (!inWindow()) return "off";
  if (!(await ops.claim(!original))) return "duplicate";
  if (!original) return "blocked";
  if (!inWindow()) throw Error("expired");
  await ops.deliver(original);
  return "sent";
}
