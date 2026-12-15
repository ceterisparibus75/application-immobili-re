import { buildLlmsFullTxt } from "@/lib/llms-txt";

/** /llms-full.txt : /llms.txt plus le texte des pages principales, généré au build. */
export const dynamic = "force-static";

export function GET() {
  return new Response(buildLlmsFullTxt(), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
