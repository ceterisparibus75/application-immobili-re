/// @vitest-environment node
import { expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET, POST } from "@/app/api/auth/[...nextauth]/route";
import { GET as shortText } from "@/app/llms.txt/route";
import { GET as longText } from "@/app/llms-full.txt/route";

// Test du raccordement des verbes HTTP uniquement. Aucun fournisseur d'identité réel.
const handlers = vi.hoisted(() => ({
  GET: vi.fn(async (_request: NextRequest) => Response.json({ fixture: "read" })),
  POST: vi.fn(async (_request: NextRequest) => Response.json({ fixture: "write" })),
}));
vi.mock("@/lib/auth", () => ({ handlers }));

for (const [method, handler, expected] of [["GET", GET, "read"], ["POST", POST, "write"]] as const) {
  it(method + " /api/auth transmet la requête au gestionnaire correspondant", async () => {
    vi.clearAllMocks();
    const req = new NextRequest("https://app.test/api/auth/fixture", { method });
    const result = await handler(req);
    expect(handlers[method]).toHaveBeenCalledWith(req);
    expect(handlers[method === "GET" ? "POST" : "GET"]).not.toHaveBeenCalled();
    expect(await result.json()).toEqual({ fixture: expected });
  });
}

it("GET /llms.txt et /llms-full.txt publient deux versions du texte public", async () => {
  const short = shortText();
  const full = longText();
  for (const response of [short, full]) {
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  }
  const summary = await short.text();
  const text = await full.text();
  expect(summary).toContain("https://www.mygestia.immo");
  expect(text).toContain(summary.trim());
  expect(text.length).toBeGreaterThan(summary.length);
});
