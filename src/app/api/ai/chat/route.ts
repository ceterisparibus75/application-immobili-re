import { NextRequest, NextResponse } from "next/server";
import { aiChatRequestSchema } from "@/lib/ai-chat-input";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { prisma } from "@/lib/prisma";
import { chatWithAssistant, type ChatContext } from "@/lib/ai-chatbot";
import { aiQuotaResponse } from "@/lib/ai-quota";

export async function POST(req: NextRequest) {
  try {
    const routeContext = await requireActiveSocietyRouteContext({ minRole: "LECTURE" });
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
    // Build context
    const society = await prisma.society.findUnique({
      where: { id: routeContext.societyId },
      select: { name: true },
    });
    const user = await prisma.user.findUnique({
      where: { id: routeContext.userId },
      select: { name: true },
    });

    const buildings = await prisma.building.findMany({
      where: { societyId: routeContext.societyId },
      select: { name: true, city: true, postalCode: true },
      take: 10,
    });

    const chatContext: ChatContext = {
      societyName: society?.name ?? "Société",
      userName: user?.name ?? "Utilisateur",
      scope: {
        buildings: buildings.map((b) => ({
          name: b.name,
          address: `${b.city} ${b.postalCode}`,
          lotsCount: 0,
        })),
      },
    };

    const reply = await chatWithAssistant(parsed.data.messages, chatContext);

    return NextResponse.json({ reply });
  } catch (error) {
    console.error("[AI Chat]", error);
    return NextResponse.json({ error: "Erreur lors du traitement de la requête" }, { status: 500 });
  }
}
