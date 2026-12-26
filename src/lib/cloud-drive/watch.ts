import { prisma } from "@/lib/prisma";
import { sendSecurityAlertEmail } from "@/lib/email";
import { createHash } from "node:crypto";
import { decode, keyFor } from "./sync";
import { incident, signalKey, type Progress } from "./progress";

export async function watchDrives(now: Date) {
  const prefix = keyFor("");
  const accounts = await prisma.appSetting.findMany({
    where: { key: { startsWith: prefix } },
    select: { key: true },
  });
  if (!accounts.length) return true;
  const signals = new Map(
    (
      await prisma.appSetting.findMany({
        where: {
          key: {
            in: accounts.map((a) => signalKey(a.key.slice(prefix.length))),
          },
        },
        select: { key: true, value: true },
      })
    ).map((a) => [a.key, a.value]),
  );
  let ok = true;
  for (const { key } of accounts) {
    const sid = key.slice(prefix.length);
    try {
      const current = signals.get(signalKey(sid));
      const status = current
        ? (JSON.parse(current) as { active: boolean; progress: Progress })
        : null;
      if (
        status &&
        !incident(
          status.progress,
          status.active,
          accounts.length,
          now.getTime(),
        )
      )
        continue;
      const row = await prisma.appSetting.findUnique({ where: { key } });
      if (!row) continue;
      const c = decode(key, row.value);
      const since = incident(
        c.progress ?? { activated: c.checked ?? c.since },
        !!c.active,
        accounts.length,
        now.getTime(),
      );
      if (!since) continue;
      const id = createHash("sha256")
        .update(
          JSON.stringify([
            sid,
            c.run,
            c.progress?.succeeded ?? c.progress?.activated ?? since,
          ]),
        )
        .digest("hex");
      const marker = "drive-alert:v1:" + sid;
      const sent = await prisma.appSetting.findUnique({
        where: { key: marker },
      });
      if (sent?.value === id) continue;
      const result = await sendSecurityAlertEmail({
        to: "contact@mygestia.immo",
        title: "MyGestia — synchronisation Drive interrompue",
        introHtml:
          "Connexion " +
          createHash("sha256").update(sid).digest("hex").slice(0, 12) +
          " · " +
          (c.progress?.interrupted
            ? "Échec du contrôle."
            : "Aucun passage automatique réussi depuis deux rotations."),
        warning:
          "Ouvrez Mon Drive pour vérifier le dernier inventaire. Ne relancez pas de copie avant vérification.",
        ctaLabel: "Mon Drive",
        manageUrl: "https://app.mygestia.immo/documents/drive",
        idempotencyKey: "drive-" + id,
      });
      if (!result.success) {
        ok = false;
        continue;
      }
      await prisma.appSetting.upsert({
        where: { key: marker },
        create: { key: marker, value: id },
        update: { value: id },
      });
    } catch {
      ok = false;
    }
  }
  return ok;
}
