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
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);

  const load = useCallback(async (search: string, nextPage: number) => {
    const current = ++sequence.current;
    setLoading(true);
    setError(null);
    try {
      const result = await searchDocumentsForDataroom(societyId, dataroomId, { query: search, page: nextPage });
      if (current !== sequence.current) return;
      setItems((previous) => (nextPage === 0 ? result.items : [...previous, ...result.items]));
      setHasMore(result.hasMore);
      setPage(nextPage);
    } catch {
      if (current === sequence.current) setError("Impossible de charger les documents. Réessayez.");
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  }, [societyId, dataroomId]);

  useEffect(() => {
    const timer = setTimeout(() => void load(query.trim(), 0), query ? 300 : 0);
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
      {hasMore && !loading && (
        <Button type="button" variant="outline" size="sm" onClick={() => void load(query.trim(), page + 1)}>
          Afficher plus
        </Button>
      )}
    </div>
  );
}
