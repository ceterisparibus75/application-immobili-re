"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FileText, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { searchDocumentsForDataroom } from "@/actions/dataroom";

type PickerItem = { id: string; fileName: string; category: string | null };

/**
 * Sélecteur de document de la GED pour une dataroom (A273, audit du 16/12/2026).
 * Monté à l'ouverture du dialogue : recherche paginée côté serveur (20 par page), seuls
 * l'identifiant, le nom et la catégorie transitent. Une réponse dépassée est ignorée.
 * Contre-audit A273 : « Afficher plus » transmet le curseur renvoyé par la page précédente
 * (aucun numéro de page, aucun plafond) ; le bouton disparaît quand le serveur annonce la fin.
 * Revue adverse du 16/12/2026 : le curseur est mémorisé avec la recherche qui l'a produit et
 * n'est renvoyé qu'avec elle ; pendant l'attente de 300 ms d'une nouvelle saisie, le bouton
 * est masqué (la liste affichée ne correspond plus à la saisie).
 */
export function DataroomDocumentPicker({
  societyId,
  dataroomId,
  selectedId,
  onSelect,
}: {
  societyId: string;
  dataroomId: string;
  selectedId: string;
  onSelect: (documentId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<PickerItem[]>([]);
  /** Page suivante : curseur ET recherche qui l'a produit (jamais l'un sans l'autre). */
  const [nextPage, setNextPage] = useState<{ query: string; cursor: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);

  const load = useCallback(async (search: string, cursor: string | null) => {
    const current = ++sequence.current;
    setLoading(true);
    setError(null);
    try {
      const result = await searchDocumentsForDataroom(societyId, dataroomId, { query: search, cursor });
      if (current !== sequence.current) return;
      setItems((previous) => (cursor === null ? result.items : [...previous, ...result.items]));
      setNextPage(result.hasMore && result.nextCursor ? { query: search, cursor: result.nextCursor } : null);
    } catch {
      if (current === sequence.current) setError("Impossible de charger les documents. Réessayez.");
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  }, [societyId, dataroomId]);

  useEffect(() => {
    const timer = setTimeout(() => void load(query.trim(), null), query ? 300 : 0);
    return () => clearTimeout(timer);
  }, [query, load]);

  return (
    <div className="space-y-2">
      <Input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Rechercher un document…"
        aria-label="Rechercher un document"
      />
      <div role="listbox" aria-label="Documents de la GED" className="max-h-72 overflow-y-auto rounded-md border">
        {items.map((doc) => (
          <button
            key={doc.id}
            type="button"
            role="option"
            aria-selected={doc.id === selectedId}
            onClick={() => onSelect(doc.id)}
            className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted ${doc.id === selectedId ? "bg-accent font-medium" : ""}`}
          >
            <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{doc.fileName}</span>
            {doc.category && <span className="ml-auto shrink-0 text-xs text-muted-foreground">{doc.category}</span>}
          </button>
        ))}
        {!loading && !error && items.length === 0 && (
          <p className="px-3 py-4 text-sm text-muted-foreground">
            {query.trim()
              ? `Aucun document ne correspond à « ${query.trim()} ».`
              : "Aucun document disponible : tous les documents de la GED sont déjà dans cette dataroom."}
          </p>
        )}
        {loading && (
          <p className="flex items-center gap-2 px-3 py-3 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />Chargement…
          </p>
        )}
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {nextPage && !loading && nextPage.query === query.trim() && (
        <Button type="button" variant="outline" size="sm" onClick={() => void load(nextPage.query, nextPage.cursor)}>
          Afficher plus
        </Button>
      )}
    </div>
  );
}
