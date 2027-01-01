import { ChevronDown } from "lucide-react";
import type { ComponentPropsWithoutRef } from "react";

// Le sélecteur natif WebKit ignore la hauteur minimale.
export function TouchSelect({ className, ...props }: ComponentPropsWithoutRef<"select">) {
  return (
    <span className="relative inline-flex min-w-0 max-w-full">
      <select {...props} className={className + " h-11 appearance-none pr-8"} />
      <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-2 top-1/2 size-4 -translate-y-1/2" />
    </span>
  );
}
