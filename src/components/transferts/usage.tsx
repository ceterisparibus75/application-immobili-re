"use client";
import { useState } from "react";
import { formatFileSize } from "@/lib/file-size";
import { usageFor, usageByClient } from "@/lib/transfer-details";
import { Input } from "@/components/ui/input";

export function TransferUsage({ rows, now }: { rows: Parameters<typeof usageByClient>[0]; now: number }) {
  const [rate, setRate] = useState("");
  const [query, setQuery] = useState("");
  const clients = usageByClient(rows, now);
  const filtered = clients.filter((c) => c.client.includes(query.trim().toLowerCase()));
  const valid = /^\d+([.,]\d+)?$/.test(rate);
  const price = Number(rate.replace(",", "."));
  const usage = usageFor(rows, now, price);
  function exportRows() {
    const table = [
      [
        "Adresse",
        "Transferts",
        "Collectes",
        "Octets déclarés répartis",
        "Octets stockés répartis",
        "Demandes de téléchargement",
        "Estimation mensuelle EUR HT",
      ],
      ...filtered.map((c) => [
        c.client,
        c.transfers,
        c.collections,
        c.declared,
        c.stored,
        c.requests,
        valid ? ((price * c.stored) / 1e9).toFixed(6).replace(".", ",") : "",
      ]),
    ];
    const cell = (value: string | number) =>
      '"' +
      String(value)
        .replace(/^[=+@-]/, "'$&")
        .replaceAll('"', '""') +
      '"';
    const blob = new Blob(["\ufeff" + table.map((row) => row.map(cell).join(";")).join("\r\n")], {
      type: "text/csv;charset=utf-8",
    });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "consommations-transferts.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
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
      <details className="mt-3 border-t pt-3">
        <summary className="cursor-pointer font-medium text-primary">
          Consommation par client ({clients.length})
        </summary>
        <p className="my-2 text-xs text-muted-foreground">
          Une ligne par adresse pour les transferts actifs de cette société. Le volume est réparti à parts
          égales entre les destinataires initiaux. Les demandes de téléchargement ne garantissent pas la
          réception. Le tarif de stockage ci-dessus permet une estimation mensuelle, hors trafic.
        </p>
        <div className="flex flex-wrap gap-2 items-center">
          <Input
            aria-label="Filtrer les clients"
            placeholder="Rechercher une adresse"
            className="max-w-xs"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button type="button" className="underline" disabled={!filtered.length} onClick={exportRows}>
            Exporter le résultat en CSV
          </button>
        </div>
        <div className="mt-3 max-h-80 overflow-auto">
          <table className="w-full text-left text-xs tabular-nums">
            <thead className="sticky top-0 bg-card">
              <tr>
                {[
                  "Adresse",
                  "Transferts",
                  "Collectes",
                  "Déclaré",
                  "Stocké",
                  "Demandes de téléchargement",
                  "HT / mois",
                ].map((h) => (
                  <th key={h} className="p-2">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map((c) => (
                <tr key={c.client} className="border-t">
                  <th className="break-all p-2 font-medium">{c.client}</th>
                  {[
                    c.transfers,
                    c.collections,
                    formatFileSize(c.declared),
                    formatFileSize(c.stored),
                    c.requests,
                    valid
                      ? ((price * c.stored) / 1e9).toLocaleString("fr-FR", {
                          style: "currency",
                          currency: "EUR",
                          maximumFractionDigits: 4,
                        })
                      : "—",
                  ].map((item, i) => (
                    <td key={i} className="whitespace-nowrap p-2">
                      {item}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {!filtered.length && <p className="py-2">Aucun client correspondant.</p>}
        </div>
      </details>
    </section>
  );
}
