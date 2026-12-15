import { MailWarning } from "lucide-react";
import { Badge } from "@/components/ui/badge";

export function MissingTenantEmailBadge() {
  return (
    <Badge variant="outline" className="gap-1 text-warning border-warning-border bg-warning-soft">
      <MailWarning className="h-3 w-3" />
      Email locataire manquant
    </Badge>
  );
}
