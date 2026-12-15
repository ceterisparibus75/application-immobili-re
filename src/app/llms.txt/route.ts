import { buildLlmsTxt } from "@/lib/llms-txt";

/** /llms.txt (format llmstxt.org), généré au build à partir des données du site. */
export const dynamic = "force-static";

export function GET() {
  return new Response(buildLlmsTxt(), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
