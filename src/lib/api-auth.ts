import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { isHalfLoggedSession } from "@/lib/auth-jwt";

export type AuthenticatedRouteContext = {
  userId: string;
};

export async function requireAuthenticatedRouteContext(): Promise<AuthenticatedRouteContext | NextResponse> {
  const session = await auth();
  if (!session?.user?.id || isHalfLoggedSession(session)) {
    return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  }

  return {
    userId: session.user.id,
  };
}

export async function getOptionalAuthenticatedRouteContext(): Promise<AuthenticatedRouteContext | null> {
  const session = await auth();
  if (!session?.user?.id || isHalfLoggedSession(session)) {
    return null;
  }

  return {
    userId: session.user.id,
  };
}
