"use client";

import { useId } from "react";
import { LIST_PAGE_SIZES } from "@/lib/list-query";
import { useListHref } from "./list-toolbar";

export function ListPageSizeSelect({
  current,
  pageSize,
}: {
  pathname?: string;
  current: Record<string, string>;
  pageSize: number;
}) {
  const { navigate } = useListHref(current);
  const id = useId();
  return (
    <span className="inline-flex items-center gap-1.5">
      <label htmlFor={id} className="sr-only">
        Lignes par page
      </label>
      <select
        id={id}
        value={pageSize}
        onChange={(event) => navigate({ taille: event.target.value })}
        className="h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {LIST_PAGE_SIZES.map((size) => (
          <option key={size} value={size}>
            {size} par page
          </option>
        ))}
      </select>
    </span>
  );
}
