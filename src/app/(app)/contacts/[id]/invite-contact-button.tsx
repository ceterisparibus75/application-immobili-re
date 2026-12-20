"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { UserPlus } from "lucide-react";
import { useRouter } from "next/navigation";
import { inviteContactAsUser } from "@/actions/contact";
import type { ContactInvitationStatus } from "@/lib/contact-invitation";
import { formatDate } from "@/lib/utils";
import { toast } from "sonner";
import { withEndOfPeriodConfirmation } from "@/lib/end-of-period-confirm";
import { adminPassword } from "@/components/security/admin-grant";
import { useConfirm } from "@/components/ui/confirm-dialog";

const ROLES = [
  { value: "LECTURE", label: "Lecture seule" },
  { value: "COMPTABLE", label: "Comptable" },
  { value: "GESTIONNAIRE", label: "Gestionnaire" },
  { value: "ADMIN_SOCIETE", label: "Administrateur" },
] as const;

export function InviteContactButton({
  contactId,
  contactName,
  contactEmail,
  societyId,
  invitation,
}: {
  contactId: string;
  contactName: string;
  contactEmail: string | null;
  societyId: string;
  /** État de l'invitation (A165-A166) : « à renvoyer » tant que la messagerie n'a pas accepté le courriel. */
  invitation?: ContactInvitationStatus | null;
}) {
  const confirmEndOfPeriod = useConfirm();
  const router = useRouter();
  const isResend = invitation?.state === "TO_SEND" || invitation?.state === "SENT";
  const [open, setOpen] = useState(false);
  const [role, setRole] = useState("LECTURE");
  const [isPending, startTransition] = useTransition();

  function handleInvite() {
    startTransition(async () => {
      const grantPassword0 = await adminPassword(role, confirmEndOfPeriod);
      if (grantPassword0 === null) return;
      const result = await withEndOfPeriodConfirmation((acceptEndOfPeriodWarning) => inviteContactAsUser(societyId, contactId, role, { acceptEndOfPeriodWarning, currentPassword: grantPassword0 }), confirmEndOfPeriod);
      if (!result.success) {
        // Un échec d'envoi laisse le compte rattaché : l'état « à renvoyer » s'affiche.
        toast.error(result.error);
        router.refresh();
      } else {
        toast.success(
          isResend
            ? `Invitation renvoyée à ${contactName}`
            : `${contactName} a été invité(e) avec le rôle ${ROLES.find((r) => r.value === role)?.label}`,
        );
        setOpen(false);
        router.refresh();
      }
    });
  }

  if (!contactEmail) return null;
  if (invitation?.state === "ACTIVE") {
    return <span className="text-xs text-muted-foreground">Utilisateur de la société</span>;
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {invitation?.state === "TO_SEND" && (
        <span className="text-xs text-warning" role="status" title={invitation.error ?? undefined}>
          Invitation à renvoyer
        </span>
      )}
      {invitation?.state === "SENT" && invitation.sentAt && (
        <span className="text-xs text-muted-foreground">
          Invitation envoyée le {formatDate(invitation.sentAt)}
        </span>
      )}
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <UserPlus className="h-4 w-4" />
          {isResend ? "Renvoyer l'invitation" : "Inviter comme utilisateur"}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{isResend ? `Renvoyer l'invitation à ${contactName}` : `Inviter ${contactName}`}</DialogTitle>
          <DialogDescription>
            {isResend
              ? `Un nouveau mot de passe temporaire sera envoyé à ${contactEmail}. Le rôle déjà attribué dans la société est conservé.`
              : `Un compte utilisateur sera créé pour ${contactEmail} avec un mot de passe temporaire envoyé par email.`}
            {invitation?.state === "TO_SEND" && invitation.error ? ` Dernier échec d'envoi : ${invitation.error}.` : ""}
          </DialogDescription>
        </DialogHeader>
        {!isResend && (
        <div className="space-y-3 py-4">
          <div>
            <label className="text-sm font-medium mb-1.5 block">Rôle dans la société</label>
            <Select value={role} onValueChange={setRole}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ROLES.map((r) => (
                  <SelectItem key={r.value} value={r.value}>
                    {r.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>Annuler</Button>
          <Button onClick={handleInvite} disabled={isPending}>
            {isPending ? "Invitation…" : isResend ? "Renvoyer l'invitation" : "Envoyer l'invitation"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
