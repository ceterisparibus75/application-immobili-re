"use client";
import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { guidedReview } from "@/lib/dataroom-seller-review";
import { searchSellerInventory } from "@/actions/dataroom-seller-review";

export function SellerReview({ societyId, dataroomId }: { societyId: string; dataroomId: string }) {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<Awaited<ReturnType<typeof searchSellerInventory>>>();
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState("");
  async function search(form: FormData) {
    setBusy(true);
    setResult(undefined);
    setAsked(query.trim());
    try {
      setResult(
        await searchSellerInventory(societyId, dataroomId, {
          question: query,
          section: String(form.get("section") ?? ""),
          publishedOnly: !form.has("hidden"),
        }),
      );
    } catch {
      setResult({ error: "Recherche indisponible. Vérifiez vos droits et réessayez." });
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="min-w-0 rounded-xl border bg-card p-4 text-sm">
      <summary className="cursor-pointer font-semibold">Recherche par sens et audit immobilier guidé</summary>
      <p className="my-3 text-muted-foreground">
        Choisissez une piste d’audit ou formulez votre recherche. L’IA analyse les noms, rubriques, tags,
        dates et résumés des pièces de la GED, sans lire les originaux. Une unité IA par analyse, 200 pièces
        maximum.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void search(new FormData(e.currentTarget));
        }}
      >
        <fieldset disabled={busy} className="min-w-0 space-y-3">
          <div className="flex flex-wrap gap-2">
            {guidedReview.map((item) => (
              <Button
                type="button"
                key={item.title}
                size="sm"
                variant={item.question === query ? "default" : "outline"}
                onClick={() => setQuery(item.question)}
              >
                {item.title}
              </Button>
            ))}
          </div>
          <textarea
            required
            minLength={4}
            maxLength={900}
            aria-label="Recherche par sens"
            className="w-full rounded-lg border bg-background p-3"
            rows={3}
            placeholder="Quels documents évoquent une obligation de remise en état ?"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Input
            aria-label="Section exacte"
            name="section"
            maxLength={120}
            placeholder="Section exacte, facultative"
          />
          <label className="block">
            <input type="checkbox" name="hidden" /> Inclure également les pièces masquées de cette dataroom
          </label>
          <p className="text-xs text-muted-foreground">
            Usage interne, sans simulation des droits d’un invité. Inventaire transmis à Anthropic, hors
            pièces bancaires détectées. Vérifiez les recommandations sur les originaux.
          </p>
          <Button size="sm" type="submit" disabled={query.trim().length < 4}>
            {busy ? "Analyse en cours…" : "Rechercher avec l’IA"}
          </Button>
        </fieldset>
      </form>
      {result?.error && (
        <p role="alert" className="mt-3 text-destructive">
          {result.error}
        </p>
      )}
      {result?.hits && (
        <section aria-live="polite" className="mt-4 space-y-3">
          <h4 className="font-medium">
            {result.hits.length} résultat(s) sur {result.count} pièces
          </h4>
          <p className="break-words text-xs text-muted-foreground">{asked}</p>
          {!!result.discarded && (
            <p>{result.discarded} piste(s) écartée(s), en double ou sans citation vérifiable.</p>
          )}
          {result.hits.map((h) => (
            <article key={h.id} className="space-y-2 rounded-lg bg-muted/50 p-3">
              <Link
                className="break-all font-semibold underline"
                href={"/documents?documentId=" + encodeURIComponent(h.id)}
              >
                {h.name} · v{h.version}
              </Link>
              {h.internal && <span> · Masquée</span>}
              {h.expired && <span className="text-destructive"> · Expirée</span>}
              <blockquote className="break-words border-l-2 pl-3 text-xs">« {h.excerpt} »</blockquote>
              <p className="break-words">{h.review}</p>
            </article>
          ))}
        </section>
      )}
    </details>
  );
}
