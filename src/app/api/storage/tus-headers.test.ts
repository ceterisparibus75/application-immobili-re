import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createTusUploadToken } from "@/lib/tus-upload-token";
import { POST as create } from "./tus-create/route";
import { POST as patch } from "./tus-patch/route";

vi.mock("@/lib/api-society", () => ({
  requireActiveSocietyRouteContext: async () => ({ societyId: "test", userId: "user" }),
}));
vi.mock("@/lib/env", () => ({ env: process.env }));

const origin = "https://storage.example.invalid";
const tusUrl = origin + "/storage/v1/upload/resumable/test";
const secret = "sb_secret_" + "aB_4-".repeat(6) + "x";
const encode = (obj: object) => Buffer.from(JSON.stringify(obj)).toString("base64url");
const jwt = [encode({ alg: "HS256", typ: "JWT" }), encode({ role: "service_role", iss: "supabase" }), "a".repeat(43)].join(".");
const fetchStub = vi.fn();
const logs = vi.fn();
beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", origin);
  vi.stubEnv("SUPABASE_STORAGE_BUCKET", "documents");
  vi.stubEnv("AUTH_SECRET", "test-only");
  vi.stubGlobal("fetch", fetchStub);
  vi.spyOn(console, "error").mockImplementation(logs);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fetchStub.mockReset();
  logs.mockReset();
});

function request(route: "create" | "patch") {
  const url = "https://app.example.invalid/api/storage/tus-" + route;
  if (route === "create") {
    return create(new NextRequest(url, { method: "POST", body: JSON.stringify({
      societyId: "test", filename: "test.pdf", entityFolder: "general", fileSize: 5, mimeType: "application/pdf",
    }) }));
  }
  return patch(new NextRequest(url, { method: "POST", body: "%PDF-", headers: {
    "x-tus-url": tusUrl, "x-upload-offset": "0",
    "x-tus-token": createTusUploadToken({ tusUrl, societyId: "test", userId: "user" }),
  } }));
}

for (const route of ["create", "patch"] as const) {
  for (const [format, key] of [["secret", secret], ["JWT", jwt]] as const) {
    describe(route + " · " + format, () => {
      beforeEach(() => { vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", key); });
      it("transmet exactement les en-têtes attendus", async () => {
        fetchStub.mockResolvedValue(new Response(null, {status: 200, headers: { Location: tusUrl, "Upload-Offset": "5" }}));
        const response = await request(route);
        expect(response.status).toBe(200);
        expect(await response.text()).not.toContain(key);
        expect(fetchStub).toHaveBeenCalledOnce();
        const [url, options] = fetchStub.mock.calls[0];
        expect(url).toBe(route === "create" ? origin + "/storage/v1/upload/resumable" : tusUrl);
        expect(options.method).toBe(route === "create" ? "POST" : "PATCH");
        expect(options.redirect).toBe("error");
        expect(options.headers).toEqual({
          apikey: key, ...(format === "JWT" ? { Authorization: "Bearer " + key } : {}),
          "Tus-Resumable": "1.0.0",
          ...(route === "create" ? {
            "Content-Length": "0", "Upload-Length": "5", "x-upsert": "false",
            "Upload-Metadata": expect.stringMatching(/^bucketName [^,]+,objectName [^,]+,contentType [^,]+,cacheControl [^,]+$/),
          } : { "Upload-Offset": "0", "Content-Length": "5", "Content-Type": "application/offset+octet-stream" }),
        });
      });
      it("refuse une clé tronquée avant transport", async () => {
        vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", key.slice(0,-1));
        const response = await request(route);
        expect(response.status).toBe(503);
        expect(fetchStub).not.toHaveBeenCalled();
        expect((await response.text()) + JSON.stringify(logs.mock.calls)).not.toContain(key.slice(0,-1));
      });
      it.each(["réponse", "exception", "en-tête"])("ne divulgue pas la clé dans une %s", async mode => {
        if (mode === "exception") fetchStub.mockRejectedValue(new Error(key));
        else if (mode === "réponse") fetchStub.mockResolvedValue(new Response(key, {status: 403}));
        else fetchStub.mockResolvedValue(new Response(null, {headers: {Location: tusUrl + key, "Upload-Offset": key}}));
        const response = await request(route);
        expect(response.status).toBe(mode === "en-tête" ? 502 : 500);
        expect(await response.text()).not.toContain(key);
        expect(logs.mock.calls.flat().map(String).join(" ")).not.toContain(key);
      });
    });
  }
}
