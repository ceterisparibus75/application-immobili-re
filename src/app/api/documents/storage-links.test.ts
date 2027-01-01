// @vitest-environment node
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { POST as register } from "./register/route";
import { POST as upload } from "./upload/route";
import { POST as stream } from "./upload-stream/route";
import { POST as leasePdf } from "../leases/upload-pdf/route";

const store = vi.hoisted(() => ({ upload: vi.fn().mockResolvedValue({ error: null }) }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ storage: { from: () => store } }),
}));
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_SUPABASE_URL: "https://storage.test", SUPABASE_SERVICE_ROLE_KEY: "test" },
}));
vi.mock("@/lib/api-society", () => ({
  requireActiveSocietyRouteContext: async () => ({ societyId: "soc-1", userId: "user-1" }),
}));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));

beforeEach(() => {
  store.upload.mockClear();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response()));
  prismaMock.document.create.mockResolvedValue({ id: "doc-1" } as never);
  prismaMock.lease.findFirst.mockResolvedValue({ id: "lease-1", societyId: "soc-1" } as never);
});

afterEach(() => { vi.unstubAllGlobals(); });

it.each(["upload", "upload-stream", "register"])("%s refuse une catégorie libre avant le dépôt", async mode => {
  const form = new FormData();
  if (mode === "upload") form.set("societyId", "soc-1");
  const category = "hors-catalogue";
  form.set("category", category);
  const request = new NextRequest("http://localhost/api/documents/" + mode, {
    method: "POST",
    headers: mode === "upload-stream" ? { "x-category": category } : {},
    body: mode === "register" ? JSON.stringify({ category }) : form,
  });
  const handler = mode === "upload" ? upload : mode === "register" ? register : stream;
  const response = await handler(request);
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "Catégorie inconnue" });
  expect(store.upload).not.toHaveBeenCalled();
  expect(prismaMock.document.create).not.toHaveBeenCalled();
});

it.each(["upload", "upload-stream", "bail"])("%s conserve uniquement le chemin ou le lien interne du fichier déposé", async mode => {
  const file = new File(["%PDF-1.7\ncontenu"], "piece.pdf", { type: "application/pdf" });
  const form = new FormData();
  if (mode === "upload") form.set("societyId", "soc-1");
  form.set("file", file);
  if (mode === "upload") form.set("category", "document_immeuble");
  if (mode === "bail") form.set("leaseId", "lease-1");
  const route = mode === "bail" ? "leases/upload-pdf" : "documents/" + mode;
  const request = new NextRequest("http://localhost/api/" + route, {
    method: "POST",
    ...(mode === "upload-stream" ? {
      headers: { "content-type": file.type, "x-filename": file.name, "x-filesize": String(file.size) },
      body: file,
    } : { body: form }),
  });
  const handler = mode === "bail" ? leasePdf : mode === "upload-stream" ? stream : upload;
  const response = await handler(request);
  expect(response.status).toBe(200);
  expect(store.upload).toHaveBeenCalledTimes(1);
  const path = store.upload.mock.calls[0][0];
  expect(path).toMatch(mode === "bail" ? /^leases\/soc-1\// : /^documents\/soc-1\//);
  const fileUrl = mode === "bail" ? "/api/storage/view?path=" + encodeURIComponent(path) : path;
  expect(prismaMock.document.create.mock.calls[0][0].data).toMatchObject({ storagePath: path, fileUrl });
  if (mode === "bail") {
    expect(prismaMock.lease.update.mock.calls[0][0].data).toMatchObject({ leaseFileStoragePath: path, leaseFileUrl: fileUrl });
    expect(await response.json()).toMatchObject({ fileUrl });
  } else {
    expect(await response.json()).toMatchObject({ document: { fileUrl } });
  }
});

it.each([[], ["soc-2"], ["soc-1", "soc-2"]].map(ids => ({ ids })))("refuse avant dépôt si société absente, périmée ou multiple $ids", async ({ ids }) => {
  const form = new FormData();
  form.set("file", new File(["%PDF-1.7\ncontenu"], "piece.pdf", { type: "application/pdf" }));
  for (const id of ids) form.append("societyId", id);
  const response = await upload(new NextRequest("http://localhost/api/documents/upload", { method: "POST", body: form }));
  expect(response.status).toBe(409);
  expect(store.upload).not.toHaveBeenCalled();
  expect(prismaMock.document.create).not.toHaveBeenCalled();
});
