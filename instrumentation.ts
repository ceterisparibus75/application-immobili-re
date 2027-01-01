import * as Sentry from "@sentry/nextjs";
import { registerOTel } from "@vercel/otel";

export async function register() {
  if (process.env.VERCEL_ENV === "preview" && process.env.MG92_PRIVATE === "1") {
    if (process.env.NEXT_RUNTIME === "nodejs") {
      (await import("./src/lib/reprise-transport")).restrictPreviewTransport();
    }
    return;
  }
  registerOTel({ serviceName: "mygestia" });

  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./sentry.server.config");
  }

  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }
}

export const onRequestError = Sentry.captureRequestError;
