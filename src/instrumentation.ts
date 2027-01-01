import * as Sentry from "@sentry/nextjs";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.VERCEL_ENV === "preview" && process.env.MG92_PRIVATE === "1") {
      (await import("./lib/reprise-transport")).restrictPreviewTransport();
    }
    await import("../sentry.server.config");
    // Messages Zod en français (aussi chargé par src/lib/prisma.ts).
    await import("@/lib/zod-fr");
  }

  if (process.env.NEXT_RUNTIME === "edge") {
    await import("../sentry.edge.config");
  }
}

export const onRequestError = Sentry.captureRequestError;
