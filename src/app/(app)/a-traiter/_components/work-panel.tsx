"use client";

import { useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";

export function WorkPanel({ title, description, back, children, compact }: {
  title: string; description: string; back: string; children: ReactNode; compact: boolean;
}) {
  const router = useRouter();
  const [leaving, start] = useTransition();
  function close() {
    start(() => router.replace(back, { scroll: false }));
    window.dispatchEvent(new Event("work-queue:changed"));
  }
  return (
    <Sheet open onOpenChange={open => { if (!open) close(); }}>
      <SheetContent className={`w-full p-0 ${compact ? "sm:max-w-xl" : "sm:max-w-[min(96vw,80rem)]"}`}>
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b bg-background px-5 py-4">
          <div className="min-w-0">
            <SheetTitle className="break-words">{title}</SheetTitle>
            <SheetDescription className="break-words">{description}</SheetDescription>
          </div>
          <Button size="sm" variant="outline" onClick={close} disabled={leaving}>
            <X className="size-4" /> Fermer
          </Button>
        </div>
        <div className="p-4 sm:p-6">{children}</div>
      </SheetContent>
    </Sheet>
  );
}
