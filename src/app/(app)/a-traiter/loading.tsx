export default function Loading() {
  return (
    <div className="space-y-6 max-w-5xl">
      <div>
        <div className="h-7 w-40 rounded bg-muted" />
        <div className="h-4 w-64 rounded bg-muted mt-2" />
      </div>
      <div className="rounded-xl border border-border/50 bg-card p-6 space-y-3">
        <div className="h-4 w-1/3 rounded bg-muted" />
        <div className="h-3 w-2/3 rounded bg-muted" />
        <div className="h-3 w-1/2 rounded bg-muted" />
        <div className="h-3 w-3/4 rounded bg-muted" />
      </div>
    </div>
  );
}
