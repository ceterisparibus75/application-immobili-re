"use client";
import { useState } from "react";
import { formatFileSize } from "@/lib/file-size";
import { usageFor } from "@/lib/transfer-details";
import { Input } from "@/components/ui/input";

export function TransferUsage({ rows, now }: { rows: Parameters<typeof usageFor>[0]; now: number }) {
  const [rate, setRate] = useState("");
  const price = Number(rate.replace(",", "."));
  const usage = usageFor(rows, now, price);
  return (
    <section aria-label="Consommation de la société" className="rounded-2xl border bg-card p-4 text-sm">
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          ["Transferts actifs", usage.active + " / 100"],
          ["Dont collectes", usage.received],
          ["Volume déclaré", formatFileSize(usage.total)],
          ["Dépôts confirmés", formatFileSize(usage.stored)],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-lg font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <details className="mt-2 border-t pt-2">
        <summary className="cursor-pointer font-medium text-primary">Estimer le coût de stockage</summary>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label>
            Prix du Go par mois en euros HT
            <Input
              className="mt-1"
              placeholder="Tarif du fournisseur"
              inputMode="decimal"
              maxLength={14}
              onChange={(e) => setRate(e.target.value)}
              value={rate}
            />
          </label>
          <output className="pb-2 font-semibold">
            {/^\d+([.,]\d+)?$/.test(rate)
              ? usage.monthly.toLocaleString("fr-FR", {
                  style: "currency",
                  currency: "EUR",
                  maximumFractionDigits: 4,
                }) + " HT / mois"
              : "Saisissez un tarif"}
          </output>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Simulation si le volume des dépôts confirmés actifs restait constant un mois. Hors GED, fichiers en
          attente de purge, trafic, forfaits et antivirus. {usage.pending} analyse(s) en attente.
        </p>
      </details>
    </section>
  );
}
