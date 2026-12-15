import { ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/utils";

export function DeliveryProofBadge({ sentAt }: { sentAt: Date }) {
  return (
    <Badge variant="outline" className="gap-1 border-success-border bg-success-soft text-success">
      <ShieldCheck className="h-3 w-3" />
      Preuve d'envoi {formatDate(sentAt)}
    </Badge>
  );
}
