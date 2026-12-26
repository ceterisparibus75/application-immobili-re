"use client";
import { useEffect, useState } from "react";
import { BookOpen, ChevronLeft, ChevronRight, RotateCw, ZoomIn, ZoomOut } from "lucide-react";
import { Dialog, DialogContent, DialogTrigger, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

type ReaderProps = {
  en?: boolean;
  token: string;
  documentId: string;
  fileName: string;
  headers: Record<string, string>;
  citation?: { page: number; onClose: () => void; onDenied: () => void };
};
export function PageReader({ en = false, token, documentId, fileName, headers, citation }: ReaderProps) {
  const [open, setOpen] = useState(!!citation);
  const [page, setPage] = useState(citation?.page ?? 1);
  const [total, setTotal] = useState(citation?.page ?? 1);
  const [zoom, setZoom] = useState(100);
  const [rotation, setRotation] = useState(0);
  const [view, setView] = useState<{ url: string; page: number } | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const auth = JSON.stringify(headers);
  const onDenied = citation?.onDenied;
  useEffect(() => {
    if (!open) return;
    const ctl = new AbortController();
    let blob: string | undefined;
    async function load() {
      const response = await fetch("/api/dataroom/" + encodeURIComponent(token), {
        method: "POST",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        headers: { ...JSON.parse(auth), "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "page", documentId, page }),
        signal: ctl.signal,
      });
      if (ctl.signal.aborted) return;
      if (onDenied && [401, 403, 404, 410].includes(response.status)) return onDenied();
      if (!response.ok || response.headers.get("content-type") !== "image/jpeg") throw Error();
      const image = await response.blob();
      if (ctl.signal.aborted) return;
      blob = URL.createObjectURL(image);
      setView({ url: blob, page });
      setTotal(Number(response.headers.get("x-page-count")) || 1);
    }
    load().catch(() => {
      if (!ctl.signal.aborted)
        setError(
          en
            ? "Page unavailable. Check your access or sign in again."
            : "Page indisponible. Vérifiez vos droits ou reconnectez-vous.",
        );
    });
    return () => {
      ctl.abort();
      if (blob) URL.revokeObjectURL(blob);
    };
  }, [open, page, token, documentId, auth, retry, en, onDenied]);
  function change(n: number) {
    setError("");
    setView(null);
    setRotation(0);
    setPage(n);
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v && citation) return citation.onClose();
        setOpen(v);
        setView(null);
        setError("");
      }}
    >
      {!citation && <DialogTrigger asChild>
        <Button type="button" size="sm" variant="outline">
          <BookOpen />
          {en ? "Read" : "Lire"}
        </Button>
      </DialogTrigger>}
      <DialogContent
        className="max-w-5xl h-[92dvh] grid-rows-[auto_auto_1fr] gap-3 p-4 print:hidden"
        onContextMenu={(e) => e.preventDefault()}
      >
        <div className="min-w-0 pr-8">
          <DialogTitle className="truncate">{fileName}</DialogTitle>
          <DialogDescription>
            {en
              ? "Protected viewer · Page requests from invited visitors are logged."
              : "Consultation protégée · Les pages demandées sur invitation sont journalisées."}
          </DialogDescription>
        </div>
        <div className="flex items-center flex-wrap gap-2 text-sm">
          <Button
            variant="outline"
            size="icon"
            aria-label={en ? "Previous page" : "Page précédente"}
            disabled={page <= 1}
            onClick={() => change(page - 1)}
          >
            <ChevronLeft />
          </Button>
          <select
            aria-label="Page"
            className="rounded border bg-background p-2"
            value={page}
            onChange={(e) => change(Number(e.target.value))}
          >
            {Array.from({ length: total }, (_, i) => (
              <option value={i + 1} key={i}>
                {i + 1} / {total}
              </option>
            ))}
          </select>
          <Button
            variant="outline"
            size="icon"
            aria-label={en ? "Next page" : "Page suivante"}
            disabled={page >= total}
            onClick={() => change(page + 1)}
          >
            <ChevronRight />
          </Button>
          <Button
            variant="ghost"
            className="ml-auto"
            size="icon"
            aria-label={en ? "Zoom out" : "Zoom arrière"}
            disabled={zoom <= 50}
            onClick={() => setZoom(zoom - 25)}
          >
            <ZoomOut />
          </Button>
          <span>{zoom} %</span>
          <Button
            variant="ghost"
            size="icon"
            aria-label={en ? "Zoom in" : "Zoom avant"}
            disabled={zoom >= 300}
            onClick={() => setZoom(zoom + 25)}
          >
            <ZoomIn />
          </Button>
          <Button
            variant="outline"
            size="icon"
            aria-label={en ? "Rotate page" : "Pivoter la page"}
            onClick={() => setRotation((rotation + 90) % 360)}
          >
            <RotateCw />
          </Button>
        </div>
        <div className="min-w-0 min-h-0 overflow-auto bg-muted p-3 rounded-lg text-center" key={page}>
          {error ? (
            <div role="alert">
              {error}{" "}
              <Button
                onClick={() => {
                  setError("");
                  setRetry(retry + 1);
                }}
              >
                {en ? "Try again" : "Réessayer"}
              </Button>
            </div>
          ) : view?.page === page ? (
            // eslint-disable-next-line @next/next/no-img-element -- Blob privé en mémoire, sans optimisation externe.
            <img
              draggable={false}
              src={view.url}
              alt={"Page " + page}
              className="mx-auto max-w-none shadow-md select-none"
              style={{
                width: zoom + "%",
                transform: "rotate(" + rotation + "deg)",
                transformOrigin: "center",
                marginBlock: rotation % 180 ? zoom * 0.3 + "%" : 0,
              }}
            />
          ) : (
            <p role="status">{en ? "Preparing your page…" : "Préparation de la page…"}</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
