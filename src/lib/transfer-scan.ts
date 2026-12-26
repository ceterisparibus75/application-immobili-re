import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { execFile } from "node:child_process";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { transferEnabled, transferStorage, transferRevision, TRANSFER_BUCKET } from "./transfer";
import { validUploadPath } from "./transfer-source";
import { isSocietyStoragePath } from "./society-storage";
import {
  isDangerousFileContent,
  verifyDocumentMagicBytes,
  hasAllowedDocumentExtension,
} from "./document-upload-security";

class Invalid extends Error {}
export function checkTransferBytes(name: string, mime: string, bytes: Uint8Array) {
  if (
    !hasAllowedDocumentExtension(name, mime) ||
    isDangerousFileContent(bytes) ||
    !verifyDocumentMagicBytes(bytes, mime)
  )
    throw new Invalid();
}

async function antivirus(path: string) {
  await new Promise<void>((resolve, reject) => {
    execFile(
      "clamscan",
      [
        "--no-summary",
        "--alert-exceeds-max=yes",
        "--max-filesize=2000M",
        "--max-scansize=4000M",
        "--fail-if-cvd-older-than=2",
        path,
      ],
      {
        timeout: 900000,
        env: {
          PATH: process.env.PATH,
          LANG: "C",
          NODE_ENV: process.env.NODE_ENV,
          CVD_CERTS_DIR: process.env.CVD_CERTS_DIR,
        },
      },
      (error, stdout, stderr) => {
        if (error?.code === 1 && stdout.includes(" FOUND")) return reject(new Invalid());
        if (error || stderr.trim() || stdout.trim() !== path + ": OK") return reject(Error("Analyse indisponible"));
        resolve();
      },
    );
  });
}

// Un processus indépendant de la durée maximale des fonctions HTTP.
export async function scanNext() {
  if (!transferEnabled()) throw Error("Transferts désactivés");
  const now = new Date();
  const active = {
    status: "DRAFT",
    purgedAt: null,
    expiresAt: { gt: now },
    society: { isActive: true, isDemo: false },
  };
  const file = await prisma.transferFile.findFirst({
    where: {
      status: "PENDING",
      OR: [{ documentId: { not: null } }, { storageRevision: { not: null } }],
      nextScanAt: { lte: now },
      transfer: active,
    },
    include: { transfer: true },
    orderBy: [{ nextScanAt: "asc" }, { id: "asc" }],
  });
  if (!file) return "empty";
  const lease = new Date(+now + 45 * 60000);
  const claim = await prisma.transferFile.updateMany({
    where: { id: file.id, nextScanAt: file.nextScanAt, status: "PENDING" },
    data: { nextScanAt: lease },
  });
  if (!claim.count) return "busy";
  const where = {
    id: file.id,
    status: "PENDING",
    nextScanAt: lease,
    transfer: { ...active, expiresAt: { gt: new Date() } },
  };
  const bucket = file.documentId ? (env.SUPABASE_STORAGE_BUCKET ?? "documents") : TRANSFER_BUCKET;
  let dir: string | undefined;
  try {
    if (
      file.documentId
        ? !isSocietyStoragePath(file.path, file.transfer.societyId)
        : !validUploadPath(file.transfer, file)
    )
      throw new Invalid();
    if (file.size > BigInt(2000000000) || file.size <= BigInt(0)) throw new Invalid();
    const revision = () => transferRevision(bucket, file.path, file.size);
    const before = await revision();
    if (file.storageRevision && file.storageRevision !== before) throw new Invalid();
    const { data, error } = await transferStorage().storage.from(bucket).createSignedUrl(file.path, 120);
    if (error || !data?.signedUrl) throw Error();
    const res = await fetch(data.signedUrl, { redirect: "error", signal: AbortSignal.timeout(900000) });
    if (!res.ok || !res.body) throw Error();
    dir = await mkdtemp(join(tmpdir(), "mgscan-"));
    const path = join(dir, "document");
    const hash = createHash("sha256");
    let size = 0,
      header = Buffer.alloc(0);
    async function* read() {
      const reader = res.body!.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > Number(file!.size)) throw new Invalid();
          if (header.length < 4096) header = Buffer.concat([header, value.subarray(0, 4096 - header.length)]);
          hash.update(value);
          yield value;
        }
      } finally {
        await reader.cancel();
      }
    }
    await pipeline(read(), createWriteStream(path, { flags: "wx", mode: 0o600 }));
    if (size !== Number(file.size)) throw Error();
    checkTransferBytes(file.name, file.mime, header);
    const digest = hash.digest("hex");
    if (file.digest && file.digest !== digest) throw new Invalid();
    await antivirus(path);
    if (before !== (await revision())) throw new Invalid();
    const updated = await prisma.transferFile.updateMany({
      where: { ...where, transfer: { ...active, expiresAt: { gt: new Date() } } },
      data: { status: "CLEAN", digest, storageRevision: before },
    });
    return updated.count ? "clean" : "obsolete";
  } catch (e) {
    const rejected = e instanceof Invalid;
    await prisma.transferFile.updateMany({
      where,
      data: rejected ? { status: "REJECTED" } : { nextScanAt: new Date(Date.now() + 120000) },
    });
    return rejected ? "rejected" : "retry";
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
