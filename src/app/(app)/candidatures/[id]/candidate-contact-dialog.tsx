"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Pencil } from "lucide-react";
import { updateCandidate } from "@/actions/candidate";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useScrollToError } from "@/hooks/use-scroll-to-error";

export type CandidateContact = {
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  company: string | null;
};

type CandidateContactDialogProps = {
  societyId: string;
  candidateId: string;
  contact: CandidateContact;
  /** Ouvre la boîte dès l'affichage (courriel manquant signalé à la conversion). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Champ qui reçoit le curseur à l'ouverture. */
  focusField?: "email";
};

function readString(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

/** Modification des coordonnées d'une candidature existante (audit Codex A132). */
export function CandidateContactDialog({
  societyId,
  candidateId,
  contact,
  open: controlledOpen,
  onOpenChange,
  focusField,
}: CandidateContactDialogProps) {
  const router = useRouter();
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (value: boolean) => {
    if (onOpenChange) onOpenChange(value);
    else setInternalOpen(value);
  };
  const [error, setError] = useState("");
  const errorRef = useScrollToError(error);
  const [isPending, startTransition] = useTransition();

  // onSubmit (et non action=) : le formulaire n'est pas vidé quand un contrôle échoue.
  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    setError("");
    const firstName = readString(formData, "firstName");
    const lastName = readString(formData, "lastName");
    if (!firstName || !lastName) {
      setError("Le prénom et le nom sont obligatoires.");
      return;
    }

    startTransition(async () => {
      const result = await updateCandidate(societyId, {
        id: candidateId,
        firstName,
        lastName,
        email: readString(formData, "email"),
        phone: readString(formData, "phone"),
        company: readString(formData, "company"),
      });
      if (!result.success) {
        setError(result.error ?? "Enregistrement impossible");
        return;
      }
      toast.success("Coordonnées enregistrées");
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" className="w-full gap-1.5">
          <Pencil className="h-4 w-4" aria-hidden="true" />
          Modifier les coordonnées
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Modifier les coordonnées</DialogTitle>
          <DialogDescription>
            Le courriel est nécessaire pour créer le locataire depuis cette candidature.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="candidate-firstName">Prénom *</Label>
              <Input id="candidate-firstName" name="firstName" required defaultValue={contact.firstName} autoComplete="given-name" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="candidate-lastName">Nom *</Label>
              <Input id="candidate-lastName" name="lastName" required defaultValue={contact.lastName} autoComplete="family-name" />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="candidate-email">Courriel</Label>
            <Input
              id="candidate-email"
              name="email"
              type="email"
              defaultValue={contact.email ?? ""}
              autoComplete="email"
              autoFocus={focusField === "email"}
              placeholder="prenom.nom@exemple.fr"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="candidate-phone">Téléphone</Label>
            <Input id="candidate-phone" name="phone" type="tel" defaultValue={contact.phone ?? ""} autoComplete="tel" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="candidate-company">Société / employeur</Label>
            <Input id="candidate-company" name="company" defaultValue={contact.company ?? ""} />
          </div>

          {error && (
            <div ref={errorRef} tabIndex={-1} role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive outline-none">
              {error}
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={isPending}>
              Annuler
            </Button>
            <Button type="submit" disabled={isPending}>
              {isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {isPending ? "Enregistrement..." : "Enregistrer"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
