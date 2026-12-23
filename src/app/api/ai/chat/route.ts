import { NextRequest, NextResponse } from "next/server";
import { aiChatRequestSchema } from "@/lib/ai-chat-input";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { chatWithAssistant } from "@/lib/ai-chatbot";
import { buildChatContext } from "@/lib/ai-chat-context";
import { aiQuotaResponse } from "@/lib/ai-quota";

export async function POST(req: NextRequest) {
  try {
    const routeContext = await requireActiveSocietyRouteContext({ access: { module: "dashboard", permission: "read" }, alsoRead: ["patrimoine", "baux", "locataires", "facturation"], minRole: "LECTURE" });
    if (routeContext instanceof NextResponse) return routeContext;

    const body = await req.json();
    const parsed = aiChatRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.errors.map((e) => e.message).join(", ") },
        { status: 400 }
      );
    }

    const aiQuota = await aiQuotaResponse(routeContext.societyId);
    if (aiQuota) return aiQuota;
    // Contexte juste et borné de la société active (A261).
    const chatContext = await buildChatContext({ societyId: routeContext.societyId, userId: routeContext.userId });

    const reply = await chatWithAssistant(parsed.data.messages, chatContext);

    return NextResponse.json({ reply });
  } catch (error) {
    console.error("[AI Chat]", error);
    return NextResponse.json({ error: "Erreur lors du traitement de la requête" }, { status: 500 });
  }
}
