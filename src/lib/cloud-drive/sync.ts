import { logical, signalKey, type Progress } from "./progress";
import { prisma } from "@/lib/prisma";
import { encrypt, decrypt } from "@/lib/encryption";
import { requireSocietyAccess } from "@/lib/permissions";
import {
  downloadSocietyStorageFile,
  isSocietyStoragePath,
} from "@/lib/society-storage";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import { isBankDocument, bankSelection } from "@/lib/bank-document";
import {
  verifyDocumentMagicBytes,
  validateDocumentUploadMetadata,
} from "@/lib/document-upload-security";
import {
  googleAccess,
  AccessChanged,
  type AccessStamp,
  config,
  exchange,
  hash,
  nonce,
  supported,
  upload,
  list,
  download,
  max,
  type Remote,
  type Provider,
} from "./providers";

export const categories = {
  facture: "Factures et avoirs",
  quittance: "Quittances",
  bail: "Baux",
  avenant: "Avenants",
} as const;
export type Category = keyof typeof categories;
export function parseCategories(raw: unknown): Category[] {
  if (
    !Array.isArray(raw) ||
    raw.length > Object.keys(categories).length ||
    raw.some((x) => typeof x !== "string" || !Object.hasOwn(categories, x))
  )
    throw Error();
  return [...new Set<Category>(raw)].sort();
}
export function canExport(
  selected: Category[] | undefined,
  category?: string | null,
) {
  return (
    !!category &&
    Object.hasOwn(categories, category) &&
    !!selected?.includes(category as Category)
  );
}
export const presetKey = (sid: string) => "drive-exports:v1:" + sid;
export async function preset(sid: string) {
  const row = await prisma.appSetting.findUnique({
    where: { key: presetKey(sid) },
  });
  if (!row) return [];
  return parseCategories(JSON.parse(row.value));
}
export type Connection = {
  progress?: Progress;
  exports?: Category[];
  pilot?: {
    reused?: boolean;
    destination?: "Pilote" | "GED";
    reference: string;
    sha: string;
    remote: string;
    checked: string;
  };
  societyId: string;
  userId: string;
  provider: Provider;
  refresh: string;
  since: string;
  run: string;
  checked?: string;
  issue?: boolean;
  issueReason?: string;
  issueAttempt?: string;
  root?: Folder;
  accessStamp?: AccessStamp;
  browser?: Browser;
  scan?: Scan;
  cache?: Record<string, string>;
  active?: boolean;
  review?: Pair[];
  ignored?: string[];
  known?: string[];
  copies?: number;
};
const prefix = "cloud-drive:v1:";
export const keyFor = (society: string) => prefix + society;
export function decode(key: string, value: string) {
  const c = JSON.parse(decrypt(value)) as Connection;
  if (
    !supported(c.provider) ||
    key !== keyFor(c.societyId) ||
    !c.refresh ||
    !c.userId ||
    !c.run ||
    !Number.isFinite(Date.parse(c.since))
  )
    throw Error();
  return c;
}
export async function allowed(user: string, society: string) {
  await requireSocietyAccess(user, society, {
    module: "documents",
    permission: "write",
    minRole: "ADMIN_SOCIETE",
  });
  for (const moduleName of ["banque", "facturation"] as const)
    await requireSocietyAccess(user, society, {
      module: moduleName,
      permission: "read",
    });
  const u = await prisma.user.findFirst({
    where: { id: user, isActive: true },
    select: { id: true },
  });
  if (
    !u ||
    !(await prisma.society.count({ where: { id: society, isDemo: false } }))
  )
    throw Error();
}
export async function connect(
  societyId: string,
  userId: string,
  provider: Provider,
  refresh: string,
) {
  await allowed(userId, societyId);
  const c: Connection = {
    societyId,
    userId,
    provider,
    refresh,
    exports: await preset(societyId),
    since: new Date().toISOString(),
    run: nonce(),
  };
  await prisma.$transaction([
    prisma.appSetting.create({
      data: { key: keyFor(societyId), value: encrypt(JSON.stringify(c)) },
    }),
    prisma.auditLog.create({
      data: {
        societyId,
        userId,
        entity: "CloudDrive",
        entityId: societyId,
        action: "CREATE",
        details: { provider, since: c.since },
      },
    }),
  ]);
}
const reservation = "cloud-root:v1:";
export function overlaps(a: string[], b: string[]) {
  return a.includes(b[b.length - 1]) || b.includes(a[a.length - 1]);
}
export async function disconnect(societyId: string, userId: string) {
  await allowed(userId, societyId);
  await prisma.$transaction([
    prisma.appSetting.deleteMany({ where: { key: keyFor(societyId) } }),
    prisma.appSetting.deleteMany({ where: { key: signalKey(societyId) } }),
    prisma.appSetting.deleteMany({
      where: { key: reservation + hash(societyId) },
    }),
    prisma.auditLog.create({
      data: {
        societyId,
        userId,
        entity: "CloudDrive",
        entityId: societyId,
        action: "UPDATE",
        details: { event: "DISCONNECT" },
      },
    }),
  ]);
}

type Folder = {
  ancestors?: string[];
  id: string;
  name: string;
  cursor?: string;
};
type Browser = { folder: Folder; dirs: Folder[]; next?: string };
export type FileRef = Remote & {
  parentId?: string;
  comparisonOnly?: boolean;
  category?: string | null;
  path: string;
  side: "Drive" | "GED";
  sha: string;
};
type Scan = {
  policy?: number;
  inbox?: string | null;
  queue: Folder[];
  items: FileRef[];
  skipped: number;
  read: number;
  ready?: boolean;
  matched?: number;
  blocked?: string;
};
export type Pair = {
  key: string;
  file: FileRef;
  conflict: boolean;
  against?: string;
  historical?: boolean;
};
export function identity(x: FileRef) {
  return hash(JSON.stringify([x.side, x.id, x.rev, x.size, x.path]));
}
export function compare(
  items: FileRef[],
  known: string[] = [],
  ignored: string[] = [],
) {
  const pairs: Pair[] = [],
    matched = new Set<string>(),
    seen = new Set<string>();
  const sides = new Map<string, Set<string>>(),
    names = new Map<string, FileRef[]>();
  // Private index: excluded records never become export candidates or conflict labels.
  const protectedHashes = new Set(
    items.filter((x) => x.comparisonOnly && x.side === "GED").map((x) => x.sha),
  );
  for (const x of items) {
    if (x.comparisonOnly) continue;
    const group = sides.get(x.sha) ?? new Set<string>();
    group.add(x.side);
    sides.set(x.sha, group);
    const k = logical(x.name);
    const g = names.get(k) ?? [];
    g.push(x);
    names.set(k, g);
  }
  for (const x of items) {
    if (x.comparisonOnly) continue;
    if (
      sides.get(x.sha)!.size > 1 ||
      (x.side === "Drive" && protectedHashes.has(x.sha))
    ) {
      matched.add(x.sha);
      continue;
    }
    if (seen.has(x.sha)) continue;
    seen.add(x.sha);
    const other = names.get(logical(x.name))!.filter((y) => y.sha !== x.sha);
    const key = hash(
      JSON.stringify([identity(x), x.sha, other.map((y) => y.sha).sort()]),
    );
    if (!ignored.includes(key))
      pairs.push({
        key,
        file: x,
        conflict: other.length > 0 || known.includes(x.sha),
        against: other[0]?.path,
      });
  }
  return { pairs, matched: [...matched] };
}
export function protectedPath(path: string) {
  const label = path
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ");
  return (
    isBankDocument({ fileName: path }) ||
    /(?:^| )(?:banques?|bancaires?|rib|iban|sepa|prelevements?|mandats? sdd|releves? de comptes?|passeports?|pieces? d identite|bulletins? (?:de )?paie)(?: |$|[0-9])/.test(
      label,
    )
  );
}
export async function ged(societyId: string, includeProtected = false) {
  const docs = await prisma.document.findMany({
    where: { societyId, deletedAt: null },
    select: {
      ...bankSelection,
      id: true,
      storagePath: true,
      fileName: true,
      fileSize: true,
      createdAt: true,
      versionOf: true,
      versionNumber: true,
    },
  });
  const latest = new Map<string, (typeof docs)[number]>();
  const roots = new Set(docs.filter((x) => !x.versionOf).map((x) => x.id));
  for (const d of docs) {
    const ref = d.versionOf ?? d.id;
    if (
      roots.has(ref) &&
      (latest.get(ref)?.versionNumber ?? -1) < d.versionNumber
    )
      latest.set(ref, d);
  }
  const out: FileRef[] = [];
  for (const d of includeProtected ? docs : latest.values()) {
    const path = d.storagePath;
    if (!path || !isSocietyStoragePath(path, societyId)) continue;
    const comparisonOnly =
      latest.get(d.versionOf ?? d.id)?.id !== d.id ||
      !["invoices", "documents", "quittances"].includes(path.split("/")[0]) ||
      path.includes("/reprise-interne-") ||
      protectedPath(d.fileName) ||
      protectedPath(path) ||
      isBankDocument(d);
    if (comparisonOnly && !includeProtected) continue;
    out.push({
      comparisonOnly,
      category: d.category,
      id: d.id,
      name: d.fileName,
      dir: false,
      size: Number(d.fileSize),
      rev: d.createdAt.toISOString(),
      path,
      side: "GED",
      sha: "",
    });
  }
  return out;
}
export function eligible(x: Remote) {
  return (
    !!x.rev &&
    x.size > 0 &&
    x.size <= max &&
    /\.pdf$/i.test(x.name) &&
    !/[\/\\\x00-\x1f]/.test(x.name) &&
    !protectedPath(x.name)
  );
}
async function bytes(c: Connection, access: string, x: FileRef) {
  const b =
    x.side === "GED"
      ? (await downloadSocietyStorageFile(x.path, c.societyId))?.buffer
      : await download(c.provider, access, x);
  if (
    !b ||
    b.length !== x.size ||
    !verifyDocumentMagicBytes(b.subarray(0, 16), "application/pdf") ||
    !validateDocumentUploadMetadata({
      fileName: x.name,
      fileSize: b.length,
      mimeType: "application/pdf",
    }).ok
  )
    throw Error();
  return b;
}
class Refusal extends Error {}
export async function verifiedInvoice(
  sid: string,
  ref: string,
  selected?: Category[],
): Promise<FileRef> {
  if (!canExport(selected, "facture") || !/^[A-Z0-9-]{3,48}$/.test(ref))
    throw new Refusal(
      "Vérifiez la référence et l’autorisation d’exporter les factures.",
    );
  const invoice = await prisma.invoice.findFirst({
    where: {
      societyId: sid,
      invoiceNumber: ref,
      invoiceType: { notIn: ["AVOIR", "QUITTANCE"] },
      status: { notIn: ["BROUILLON", "ANNULEE"] },
      cancelledAt: null,
      sentAt: { not: null },
    },
    select: { id: true, fileUrl: true },
  });
  const path = invoice?.fileUrl;
  if (
    !invoice ||
    !path ||
    !isSocietyStoragePath(path, sid) ||
    !path.startsWith("invoices/" + sid + "/") ||
    protectedPath(path) ||
    path.includes("/reprise-interne-")
  )
    throw new Refusal(
      "Facture envoyée introuvable ou chemin d’original non autorisé.",
    );
  const docs = await prisma.document.findMany({
    where: { societyId: sid, storagePath: path, deletedAt: null },
    take: 2,
    select: {
      ...bankSelection,
      id: true,
      createdAt: true,
      versionOf: true,
      versionNumber: true,
      fileSize: true,
      fullText: true,
    },
  });
  const d = docs[0];
  if (
    docs.length !== 1 ||
    !d ||
    d.versionOf ||
    d.versionNumber !== 1 ||
    d.versions.length ||
    d.category !== "facture" ||
    !d.fileName.startsWith(ref + "_") ||
    !path.endsWith("/" + d.fileName)
  )
    throw new Refusal(
      "L’original GED est absent, ambigu ou remplacé par une autre version.",
    );
  // Exception strictement locale au PDF émis, jamais au document GED ni aux scans.
  const text = (d.fullText ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  if (
    isBankDocument({ ...d, bankRestricted: false }) ||
    /\b(rib|sepa|pain[.]001|releve (?:de compte|d.identite bancaire)|bank (?:account )?statement|solde (?:initial|final)|ancien solde|nouveau solde)\b/.test(
      text,
    ) ||
    (d.bankRestricted &&
      (!text.includes(ref.toLowerCase()) ||
        !/\b(facture|appel de loyer)\b/.test(text) ||
        !/coordonnees bancaires/.test(text)))
  )
    throw new Refusal(
      "Document bancaire protégé ou contenu commercial non identifiable. Aucune dérogation autorisée.",
    );
  const records = await prisma.emailDeliveryProof.findMany({
    where: {
      societyId: sid,
      invoiceId: invoice.id,
      status: { in: ["SENT", "DELIVERED"] },
    },
    select: {
      entityType: true,
      entityId: true,
      providerMessageId: true,
      attachmentSha256: true,
      attachmentStoragePath: true,
      attachmentMimeType: true,
      attachmentFileName: true,
      attachmentSizeBytes: true,
    },
  });
  const sha = records[0]?.attachmentSha256;
  if (
    !sha ||
    !/^[a-f0-9]{64}$/.test(sha) ||
    records.some(
      (r) =>
        r.entityType !== "INVOICE" ||
        r.entityId !== invoice.id ||
        !r.providerMessageId ||
        r.attachmentSha256 !== sha ||
        r.attachmentStoragePath !== path ||
        r.attachmentMimeType !== "application/pdf" ||
        r.attachmentFileName !== d.fileName ||
        r.attachmentSizeBytes !== d.fileSize,
    )
  )
    throw new Refusal(
      "Preuve d’envoi absente, incomplète ou différente du PDF de la GED.",
    );
  const file: FileRef = {
    category: "facture",
    side: "GED",
    id: d.id,
    name: d.fileName,
    dir: false,
    size: Number(d.fileSize),
    rev: d.createdAt.toISOString(),
    path,
    sha,
  };
  if (!eligible(file))
    throw new Refusal("Le PDF est protégé, invalide ou dépasse 15 Mo.");
  return file;
}
async function transfer(
  c: Connection,
  access: string,
  pair: Pair,
  explicit?: { ref: string; destination: "Pilote" | "GED" },
) {
  const { societyId, userId, provider } = c,
    x = pair.file;
  if (!c.root || x.comparisonOnly || !eligible(x) || protectedPath(x.path))
    throw Error();
  if (
    !explicit &&
    x.side === "GED" &&
    (!canExport(c.exports, x.category) ||
      !(await ged(societyId)).some(
        (d) =>
          identity(d) === identity(x) &&
          d.category === x.category &&
          canExport(c.exports, d.category),
      ))
  )
    throw Error();
  if (
    x.side === "Drive" &&
    provider === "google" &&
    c.active &&
    automatic(c, pair)
  ) {
    if (!c.accessStamp || !x.parentId) throw new AccessChanged();
    await googleAccess(
      access,
      x.parentId,
      c.accessStamp,
      c.root.id,
      true,
      inboxName,
    );
    await googleAccess(access, x.id, c.accessStamp, x.parentId, false, x.name);
  }
  const b = await bytes(c, access, x).catch(() => {
    throw new Refusal("PDF source inaccessible, incomplet ou invalide.");
  });
  if (hash(b) !== x.sha)
    throw new Refusal("Empreinte du PDF différente de l’original attendu.");
  if (explicit) {
    if (c.active || provider !== "google" || !c.accessStamp || x.side !== "GED")
      throw new AccessChanged();
    await allowed(userId, societyId);
    const fresh = await verifiedInvoice(societyId, explicit.ref, c.exports);
    if (identity(fresh) !== identity(x) || fresh.sha !== x.sha)
      throw new Refusal("La facture a changé pendant le contrôle.");
  }
  const latest = await prisma.appSetting.findUnique({
    where: { key: keyFor(societyId) },
  });
  if (!latest || decode(latest.key, latest.value).run !== c.run) throw Error();
  let reused = false;
  if (x.side === "GED") {
    const stem =
      x.name
        .slice(0, -4)
        .normalize("NFKD")
        .replace(/[^a-zA-Z0-9_ -]/g, "_")
        .trim()
        .slice(0, 75) || "Document";
    const filename =
      stem + "_" + hash(x.id).slice(0, 12) + "_" + x.sha.slice(0, 20);
    const remote = await upload(
      provider,
      access,
      c.root.id,
      ["MyGestia", societyId, explicit?.destination ?? "GED"],
      explicit ? explicit.ref + "_original_" + x.sha.slice(0, 20) : filename,
      b,
      c.accessStamp,
      () => {
        reused = true;
      },
    ).catch((error: unknown) => {
      if (!explicit || error instanceof AccessChanged) throw error;
      throw new Refusal(
        "Écriture Google non confirmée. Une copie peut déjà exister. Vérifiez le dossier avant de réessayer.",
      );
    });
    if (explicit) {
      const readback = await download(provider, access, {
        ...x,
        id: remote,
      }).catch(() => {
        throw new Refusal(
          "Relecture Google impossible. La copie peut déjà être présente. Relancez le contrôle avec la même référence.",
        );
      });
      if (hash(readback) !== x.sha)
        throw new Refusal(
          "Copie à vérifier dans Drive. Empreinte de relecture différente.",
        );
      c.pilot = {
        reused,
        destination: explicit.destination,
        reference: explicit.ref,
        remote,
        sha: x.sha,
        checked: new Date().toISOString(),
      };
    }
    await prisma.auditLog.create({
      data: {
        societyId,
        userId,
        entity: "CloudDrive",
        entityId: x.id,
        action: "EXPORT",
        details: {
          provider,
          sha256: x.sha,
          remote: hash(remote),
          pilot: explicit?.destination === "Pilote",
          originalVerified: !!explicit,
          reused,
          conflict: pair.conflict,
        },
      },
    });
  } else {
    const path = "documents/" + societyId + "/cloud/" + x.sha + ".pdf";
    if (
      await prisma.document.count({ where: { societyId, storagePath: path } })
    )
      throw Error();
    const bucket = createClient(
      env.NEXT_PUBLIC_SUPABASE_URL!,
      env.SUPABASE_SERVICE_ROLE_KEY!,
    ).storage.from(env.SUPABASE_STORAGE_BUCKET ?? "documents");
    const { error } = await bucket.upload(path, b, {
      contentType: "application/pdf",
      upsert: false,
    });
    if (error && !/already exists|duplicate/i.test(error.message))
      throw Error();
    const copy = await downloadSocietyStorageFile(path, societyId);
    if (!copy || hash(copy.buffer) !== x.sha) throw Error();
    await prisma.$transaction(async (tx) => {
      const d = await tx.document.create({
        data: {
          societyId,
          fileName: pair.conflict
            ? x.name.slice(0, -4).slice(0, 180) +
              "_Drive_" +
              x.sha.slice(0, 12) +
              ".pdf"
            : x.name,
          fileSize: b.length,
          fileUrl: path,
          storagePath: path,
          mimeType: "application/pdf",
          category: "autre",
          userTags: ["Drive", "À classer"],
        },
      });
      await tx.auditLog.create({
        data: {
          societyId,
          userId,
          entity: "Document",
          entityId: d.id,
          action: "CREATE",
          details: {
            provider,
            sha256: x.sha,
            source: "Drive",
            conflict: pair.conflict,
          },
        },
      });
    });
  }
  if (explicit?.destination === "Pilote") return;
  if (!reused) c.copies = (c.copies || 0) + 1;
  c.known = [...new Set([...(c.known || []), x.sha])];
}
export const inboxName = "MyGestia - Imports";
export function automatic(c: Connection, p: Pair) {
  if (p.conflict || p.historical || p.file.comparisonOnly) return false;
  if (p.file.side === "GED") return canExport(c.exports, p.file.category);
  return (
    c.provider === "google" &&
    !!c.root &&
    !!c.scan?.inbox &&
    p.file.parentId === c.scan.inbox &&
    p.file.path === c.root.name + "/" + inboxName + "/" + p.file.name &&
    eligible(p.file) &&
    !protectedPath(p.file.path)
  );
}
// A variant is historical only when both sides contain the same proved outgoing copy.
export function markHistory(
  items: FileRef[],
  pairs: Pair[],
  proofs: Map<string, Set<string | null>>,
) {
  const gedHashes = new Set(
    items.filter((x) => x.side === "GED").map((x) => x.sha),
  );
  const originals = new Set<string>();
  for (const x of items) {
    if (x.side !== "Drive" || !gedHashes.has(x.sha)) continue;
    const k = logical(x.name),
      p = proofs.get(k);
    if (p?.size === 1 && p.has(x.sha)) originals.add(k);
  }
  for (const p of pairs) {
    if (p.file.side === "Drive" && originals.has(logical(p.file.name))) {
      p.historical = true;
      p.conflict = true;
    }
  }
}
async function classify(sid: string, items: FileRef[], pairs: Pair[]) {
  const refs = [
    ...new Set(
      pairs
        .filter((p) => p.file.side === "Drive")
        .map((p) => logical(p.file.name))
        .filter((k) => /^[a-z0-9]{2,16}-20\d\d-\d{4,}$/.test(k))
        .map((k) => k.toUpperCase()),
    ),
  ];
  if (!refs.length) return;
  const invoices = await prisma.invoice.findMany({
    where: { societyId: sid, invoiceNumber: { in: refs } },
    select: { id: true, invoiceNumber: true },
  });
  const byId = new Map(
    invoices.map((i) => [i.id, i.invoiceNumber?.toLowerCase()]),
  );
  const proofs = new Map<string, Set<string | null>>();
  for (const row of await prisma.emailDeliveryProof.findMany({
    where: {
      societyId: sid,
      invoiceId: { in: [...byId.keys()] },
      status: { in: ["SENT", "DELIVERED"] },
    },
    select: { invoiceId: true, attachmentSha256: true },
  })) {
    const ref = row.invoiceId && byId.get(row.invoiceId);
    if (!ref) continue;
    const set = proofs.get(ref) ?? new Set<string | null>();
    set.add(row.attachmentSha256);
    proofs.set(ref, set);
  }
  markHistory(items, pairs, proofs);
}
function start(c: Connection) {
  if (!c.root || protectedPath(c.root.name)) throw Error();
  c.scan = {
    policy: 2,
    queue: [{ ...c.root }],
    items: [],
    skipped: 0,
    read: 0,
  };
  c.review = undefined;
}
async function advance(c: Connection, access: string, deadline: number) {
  if (c.scan?.policy !== 2 || c.scan.ready) start(c);
  const scan = c.scan!;
  for (let i = 0; i < 100 && scan.queue.length && Date.now() < deadline; i++) {
    const f = scan.queue[0];
    const page = await list(c.provider, access, f.id, f.cursor);
    for (const x of page.items) {
      const path = f.name + "/" + x.name;
      if (x.dir) {
        if (f.id === c.root?.id && x.name === inboxName)
          scan.inbox = scan.inbox === undefined ? x.id : null;
        if (
          !protectedPath(path) &&
          path !== c.root?.name + "/MyGestia/" + c.societyId + "/Pilote"
        )
          scan.queue.push({ id: x.id, name: path });
        else scan.skipped++;
      } else if (!protectedPath(path) && eligible(x))
        scan.items.push({ ...x, parentId: f.id, side: "Drive", path, sha: "" });
      else scan.skipped++;
    }
    if (page.next) f.cursor = page.next;
    else scan.queue.shift();
    if (scan.items.length > 20000 || scan.queue.length > 5000) {
      start(c);
      throw Error();
    }
    if (!scan.queue.length) {
      const driveSizes = new Set(scan.items.map((x) => x.size));
      for (const x of await ged(c.societyId, true)) {
        if (!canExport(c.exports, x.category)) x.comparisonOnly = true;
        if (
          x.comparisonOnly
            ? driveSizes.has(x.size) && /\.pdf$/i.test(x.name)
            : eligible(x)
        )
          scan.items.push(x);
        else scan.skipped++;
      }
    }
  }
  if (scan.queue.length) return;
  const cache = (c.cache ??= {});
  let work = 0;
  while (scan.read < scan.items.length && Date.now() < deadline && work < 24) {
    const x = scan.items[scan.read],
      k = identity(x);
    if (
      x.side === "Drive" &&
      c.provider === "google" &&
      x.checksum &&
      /^[a-f0-9]{64}$/.test(x.checksum)
    )
      cache[k] = x.checksum;
    if (!cache[k]) {
      scan.blocked = x.comparisonOnly ? "Document protégé" : x.name;
      cache[k] = hash(await bytes(c, access, x));
      scan.blocked = undefined;
      work++;
    }
    x.sha = cache[k];
    scan.read++;
  }
  if (scan.read !== scan.items.length) return;
  c.cache = Object.fromEntries(scan.items.map((x) => [identity(x), x.sha]));
  const { pairs, matched } = compare(scan.items, c.known, c.ignored);
  c.known = [...new Set([...(c.known || []), ...matched])];
  await classify(c.societyId, scan.items, pairs);
  scan.matched = matched.length;
  c.review = pairs;
  scan.ready = true;
  if (c.active) {
    for (const pair of pairs.filter((p) => automatic(c, p)).slice(0, 5)) {
      if (Date.now() > deadline) break;
      await transfer(c, access, pair);
      c.review = c.review.filter((p) => p.key !== pair.key);
    }
  }
}
export async function operate(
  sid: string,
  user: string | null,
  op: string,
  arg = "",
  attempt?: string,
) {
  const key = keyFor(sid),
    lock = "cloud-lock:" + sid,
    owner = nonce();
  await prisma.appSetting.deleteMany({
    where: { key: lock, createdAt: { lt: new Date(Date.now() - 120000) } },
  });
  if (
    !(
      await prisma.appSetting.createMany({
        data: [{ key: lock, value: owner }],
        skipDuplicates: true,
      })
    ).count
  )
    return false;
  try {
    const active = await prisma.appSetting.findUnique({ where: { key } });
    if (!active) return false;
    const c = decode(key, active.value);
    if (user !== null && user !== c.userId) throw Error();
    if (op === "inspect" && (user !== null || c.active || !c.root))
      return false;
    if (
      user === null &&
      (!c.root ||
        (!c.active &&
          c.scan?.ready &&
          (op !== "inspect" || c.scan.policy === 2)))
    )
      return true;
    const wasActive = !!c.active;
    c.progress ??= wasActive ? { activated: c.checked ?? c.since } : {};
    const previousProgress = { ...c.progress };
    let version = active.value;
    const save = async () => {
      const value = encrypt(JSON.stringify(c));
      const signal = signalKey(sid);
      const summary = JSON.stringify({
        active: !!c.active,
        progress: c.progress,
      });
      await prisma.$transaction(async (tx) => {
        const changed = await tx.appSetting.updateMany({
          where: { key, value: version },
          data: { value },
        });
        if (changed.count !== 1) throw Error();
        await tx.appSetting.upsert({
          where: { key: signal },
          create: { key: signal, value: summary },
          update: { value: summary },
        });
      });
      version = value;
    };
    try {
      const { userId, societyId, provider } = c;
      if (!config(provider)) throw Error();
      await allowed(userId, societyId);
      if (op === "scope" && user !== null && !c.active) {
        c.exports = parseCategories(JSON.parse(arg));
        if (c.root) start(c);
        await save();
        return true;
      }
      if (op === "pause") {
        c.active = false;
        await save();
        return true;
      }
      const token = await exchange(provider, { refresh: c.refresh });
      c.refresh = token.refresh;
      await save();
      if (c.root && provider === "google") {
        if (!c.accessStamp) throw new AccessChanged();
        await googleAccess(
          token.access,
          c.root.id,
          c.accessStamp,
          c.root.ancestors?.at(-1),
        );
      }
      if (
        c.root &&
        provider === "google" &&
        user !== null &&
        (op === "pilot" || op === "original") &&
        !c.active
      ) {
        const file = await verifiedInvoice(sid, arg, c.exports);
        await transfer(
          c,
          token.access,
          { file, conflict: false, key: identity(file) },
          { ref: arg, destination: op === "pilot" ? "Pilote" : "GED" },
        );
      } else if (!c.root && ["browse", "next", "select"].includes(op)) {
        const b = c.browser;
        if (arg && arg !== hash(JSON.stringify(b))) throw Error();
        const folder = b?.folder ?? { id: "", name: "" };
        if (op === "select") {
          if (!b || !folder.id) throw Error();
          if (provider === "google")
            c.accessStamp = await googleAccess(
              token.access,
              folder.id,
              undefined,
              folder.ancestors?.at(-1),
            );
          // Reserve the selected subtree and persist selection atomically.
          const chain = [...(folder.ancestors ?? []), folder.id].map((id) =>
            hash(provider + "|" + id),
          );
          const value = encrypt(
            JSON.stringify({ ...c, root: folder, browser: undefined }),
          );
          await prisma.$transaction(
            async (tx) => {
              const roots = await tx.appSetting.findMany({
                where: { key: { startsWith: reservation } },
                select: { value: true },
              });
              if (roots.some((row) => overlaps(chain, JSON.parse(row.value))))
                throw Error();
              await tx.appSetting.create({
                data: {
                  key: reservation + hash(sid),
                  value: JSON.stringify(chain),
                },
              });
              if (
                !(
                  await tx.appSetting.updateMany({
                    where: { key, value: version },
                    data: { value },
                  })
                ).count
              )
                throw Error();
            },
            { isolationLevel: "Serializable" },
          );
          version = value;
          c.root = { ...folder, cursor: undefined };
          c.browser = undefined;
          start(c);
        } else {
          const data = await list(
            provider,
            token.access,
            folder.id,
            op === "next" ? b?.next : undefined,
          );
          c.browser = {
            folder,
            dirs: data.items
              .filter(
                (x) => x.dir && !protectedPath(folder.name + "/" + x.name),
              )
              .map((x) => ({
                ancestors: [...(folder.ancestors ?? []), folder.id].filter(
                  Boolean,
                ),
                id: x.id,
                name: folder.name + "/" + x.name,
              })),
            next: data.next,
          };
        }
      } else if (!c.root && op === "open" && c.browser) {
        const folder = c.browser.dirs.find(
          (f) => hash(JSON.stringify(f)) === arg,
        );
        if (!folder) throw Error();
        const data = await list(provider, token.access, folder.id);
        c.browser = {
          folder,
          dirs: data.items
            .filter((x) => x.dir && !protectedPath(folder.name + "/" + x.name))
            .map((x) => ({
              ancestors: [...(folder.ancestors ?? []), folder.id].filter(
                Boolean,
              ),
              id: x.id,
              name: folder.name + "/" + x.name,
            })),
          next: data.next,
        };
      } else if (!c.root && op === "root") {
        c.browser = undefined;
      } else if (c.root && op === "restart") {
        c.active = false;
        start(c);
      } else if (c.root && op === "skip" && c.scan?.blocked && !c.active) {
        const x = c.scan.items[c.scan.read];
        if (!x || x.comparisonOnly || identity(x) !== arg) throw Error();
        c.scan.items.splice(c.scan.read, 1);
        c.scan.skipped++;
        c.scan.blocked = undefined;
      } else if (c.root && (op === "scan" || op === "inspect"))
        await advance(c, token.access, Date.now() + 25000);
      else if (
        c.root &&
        op === "activate" &&
        c.exports?.length &&
        c.scan?.ready &&
        c.scan.policy === 2 &&
        !c.issue &&
        c.review
      ) {
        if (!wasActive)
          c.progress = {
            summary: c.progress.summary,
            completed: c.progress.completed,
            activated: new Date().toISOString(),
          };
        c.active = true;
        await prisma.auditLog.create({
          data: {
            societyId,
            userId,
            entity: "CloudDrive",
            entityId: sid,
            action: "UPDATE",
            details: { event: "ACTIVATE", provider, folder: hash(c.root.id) },
          },
        });
      } else if (
        c.review &&
        user !== null &&
        (op === "copy" || op === "approveBoth" || op === "ignore")
      ) {
        const pair = c.review.find((x) => x.key === arg);
        if (!pair) throw Error();
        if (op !== "ignore") {
          if (pair.historical || pair.conflict !== (op === "approveBoth"))
            throw Error();
          await transfer(c, token.access, pair);
        } else c.ignored = [...(c.ignored ?? []), arg];
        c.review = c.review.filter((x) => x.key !== arg);
      } else throw Error();
      c.issueAttempt = undefined;
      c.issueReason = undefined;
      c.issue = false;
      c.checked = new Date().toISOString();
      if (op === "scan" || op === "inspect") {
        if (c.scan?.ready) {
          c.progress.completed = c.checked;
          c.progress.summary = {
            examined: c.scan.read,
            conflicts:
              c.review?.filter((x) => x.conflict && !x.historical).length ?? 0,
            remaining: c.review?.filter((x) => automatic(c, x)).length ?? 0,
          };
        }
        if (user === null && op === "scan" && c.active) {
          c.progress.succeeded = c.checked;
          c.progress.interrupted = undefined;
        }
      }
      await save();
      return true;
    } catch (error) {
      c.progress = previousProgress;
      c.issueAttempt = attempt;
      c.issueReason =
        error instanceof Refusal
          ? error.message
          : error instanceof AccessChanged
            ? "Le partage, le propriétaire ou l’emplacement du dossier ne correspond plus au contrôle initial."
            : undefined;
      if (c.provider === "google") c.active = false;
      if (wasActive && (!c.active || user === null))
        c.progress.interrupted ??= new Date().toISOString();
      c.issue = true;
      c.checked = new Date().toISOString();
      await save();
      return false;
    }
  } finally {
    await prisma.appSetting.deleteMany({ where: { key: lock, value: owner } });
  }
}
export async function runCloud() {
  const time = Date.now();
  const keys = await prisma.appSetting.findMany({
    where: { key: { startsWith: prefix } },
    select: { key: true },
    orderBy: { key: "asc" },
  });
  let ok = true;
  const offset = keys.length ? Math.floor(time / 900000) % keys.length : 0;
  for (const { key } of [...keys.slice(offset), ...keys.slice(0, offset)]) {
    if (Date.now() - time > 20000) break;
    try {
      if (!(await operate(key.slice(prefix.length), null, "scan"))) ok = false;
    } catch {
      ok = false;
    }
  }
  return ok;
}
