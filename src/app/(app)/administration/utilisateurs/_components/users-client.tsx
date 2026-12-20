"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  assignUserToSociety,
  createUser,
  removeUserFromSociety,
} from "@/actions/user";
import { toast } from "sonner";
import { Loader2, Pencil, UserMinus, Check, X, ShieldCheck } from "lucide-react";
import type { UserRole } from "@/generated/prisma/client";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { withEndOfPeriodConfirmation } from "@/lib/end-of-period-confirm";
import { adminPassword } from "@/components/security/admin-grant";
import { useConfirm } from "@/components/ui/confirm-dialog";

const ROLE_OPTIONS = [
  { value: "ADMIN_SOCIETE", label: "Administrateur Société" },
  { value: "GESTIONNAIRE", label: "Gestionnaire" },
  { value: "COMPTABLE", label: "Comptable" },
  { value: "LECTURE", label: "Lecture seule" },
];

// ─── Mode "manage" : changer le rôle ou retirer un membre ───────────────────
interface ManageProps {
  mode: "manage";
  societyId: string;
  userId: string;
  currentRole: UserRole;
}

// ─── Mode "add-existing" : ajouter un utilisateur existant ──────────────────
interface AddExistingProps {
  mode: "add-existing";
  societyId: string;
  availableUsers: { id: string; email: string; name: string | null; firstName: string | null }[];
}

// ─── Mode "create" : créer un nouvel utilisateur ────────────────────────────
interface CreateProps {
  mode: "create";
  societyId: string;
}

type UsersClientProps = ManageProps | AddExistingProps | CreateProps;

export default function UsersClient(props: UsersClientProps) {
  const router = useRouter();

  if (props.mode === "manage") return <ManageUser {...props} onDone={() => router.refresh()} />;
  if (props.mode === "add-existing") return <AddExistingUser {...props} onDone={() => router.refresh()} />;
  return <CreateUser {...props} onDone={() => router.refresh()} />;
}

// ─── Composant pour gérer un membre existant ────────────────────────────────
function ManageUser({
  societyId,
  userId,
  currentRole,
  onDone,
}: ManageProps & { onDone: () => void }) {
  const confirmEndOfPeriod = useConfirm();
  const [isPending, startTransition] = useTransition();
  const [editing, setEditing] = useState(false);
  const [role, setRole] = useState<string>(currentRole);

  function handleChangeRole() {
    startTransition(async () => {
      const grantPassword0 = await adminPassword(role, confirmEndOfPeriod);
      if (grantPassword0 === null) return;
      const result = await withEndOfPeriodConfirmation((acceptEndOfPeriodWarning) => assignUserToSociety({
        userId,
        societyId,
        role: role as UserRole,
      },
        { acceptEndOfPeriodWarning, currentPassword: grantPassword0 }), confirmEndOfPeriod);
      if (result.success) {
        toast.success("Rôle mis à jour");
        setEditing(false);
        onDone();
      } else {
        toast.error(result.error ?? "Erreur lors de la mise à jour");
      }
    });
  }

  function handleRemove() {
    startTransition(async () => {
      const result = await removeUserFromSociety(userId, societyId);
      if (result.success) {
        toast.success("Utilisateur retiré de la société");
        onDone();
      } else {
        toast.error(result.error ?? "Erreur lors du retrait");
      }
    });
  }

  if (editing) {
    return (
      <div className="flex items-center gap-2">
        <Select value={role} onValueChange={(val) => setRole(val as UserRole)}>
          <SelectTrigger className="w-44 h-8 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ROLE_OPTIONS.map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button aria-label="Enregistrer le rôle"
          size="sm"
          variant="ghost"
          className="h-8 w-8 p-0 text-success"
          onClick={handleChangeRole}
          disabled={isPending}
        >
          {isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
        </Button>
        <Button aria-label="Annuler la modification du rôle"
          size="sm"
          variant="ghost"
          className="h-8 w-8 p-0"
          onClick={() => setEditing(false)}
          disabled={isPending}
        >
          <X className="h-3 w-3" />
        </Button>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-1 justify-end">
      <Button asChild
          variant="ghost"
          size="sm"
          className="h-8 w-8 p-0"
          title="Permissions par module"
        >
        <Link href={`/administration/utilisateurs/${userId}/permissions`}>
          <ShieldCheck className="h-3 w-3" />
        </Link>
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className="h-8 w-8 p-0"
        onClick={() => setEditing(true)}
        title="Changer le rôle"
      >
        <Pencil className="h-3 w-3" />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className="h-8 w-8 p-0 text-warning hover:text-warning hover:bg-warning-soft"
        onClick={handleRemove}
        disabled={isPending}
        title="Retirer de la société"
      >
        {isPending ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          <UserMinus className="h-3 w-3" />
        )}
      </Button>
    </div>
  );
}

// ─── Composant pour ajouter un utilisateur existant ─────────────────────────
function AddExistingUser({
  societyId,
  availableUsers,
  onDone,
}: AddExistingProps & { onDone: () => void }) {
  const confirmEndOfPeriod = useConfirm();
  const [isPending, startTransition] = useTransition();
  const [selectedUserId, setSelectedUserId] = useState("");
  const [role, setRole] = useState("GESTIONNAIRE");

  const userOptions = availableUsers.map((u) => ({
    value: u.id,
    label: `${u.name ?? ""}${u.firstName ? " " + u.firstName : ""} — ${u.email}`,
  }));

  function handleAdd() {
    if (!selectedUserId) return;
    startTransition(async () => {
      const grantPassword1 = await adminPassword(role, confirmEndOfPeriod);
      if (grantPassword1 === null) return;
      const result = await withEndOfPeriodConfirmation((acceptEndOfPeriodWarning) => assignUserToSociety({
        userId: selectedUserId,
        societyId,
        role: role as UserRole,
      },
        { acceptEndOfPeriodWarning, currentPassword: grantPassword1 }), confirmEndOfPeriod);
      if (result.success) {
        toast.success("Utilisateur ajouté à la société");
        setSelectedUserId("");
        onDone();
      } else {
        toast.error(result.error ?? "Erreur lors de l'ajout");
      }
    });
  }

  return (
    <div className="flex items-end gap-3 flex-wrap">
      <div className="space-y-2 flex-1 min-w-48">
        <Label>Utilisateur</Label>
        <Select value={selectedUserId} onValueChange={(val) => setSelectedUserId(val)}>
          <SelectTrigger>
            <SelectValue placeholder="Sélectionner un utilisateur..." />
          </SelectTrigger>
          <SelectContent>
            {userOptions.map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-2 w-48">
        <Label>Rôle</Label>
        <Select value={role} onValueChange={(val) => setRole(val as UserRole)}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ROLE_OPTIONS.map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <Button
        onClick={handleAdd}
        disabled={!selectedUserId || isPending}
      >
        {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
        Ajouter
      </Button>
    </div>
  );
}

// ─── Composant pour créer un nouvel utilisateur ─────────────────────────────
function CreateUser({
  societyId,
  onDone,
}: CreateProps & { onDone: () => void }) {
  const confirmEndOfPeriod = useConfirm();
  const [isPending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    const data = Object.fromEntries(formData.entries()) as Record<string, string>;
    const form = e.currentTarget;

    startTransition(async () => {
      // Création, rattachement à la société et invitation en une seule action
      const grantPassword2 = await adminPassword(data.role, confirmEndOfPeriod);
      if (grantPassword2 === null) return;
      const result = await withEndOfPeriodConfirmation((acceptEndOfPeriodWarning) => createUser({
        email: data.email,
        name: data.name,
        firstName: data.firstName,
        societyId,
        role: data.role as UserRole,
      },
        { acceptEndOfPeriodWarning, currentPassword: grantPassword2 }), confirmEndOfPeriod);

      if (!result.success || !result.data) {
        // Courriel refusé : le compte est rattaché, l'invitation reste à renvoyer (motif affiché).
        toast.error(result.error ?? "Erreur lors de la création", { duration: 15000 });
        if (result.data?.id) {
          form.reset();
          setOpen(false);
          onDone();
        }
        return;
      }

      if (!result.data.alreadyActive) {
        toast.success("Utilisateur créé — un email d'activation lui a été envoyé");
        form.reset();
        setOpen(false);
        onDone();
        return;
      }

      // Compte déjà actif : simple rattachement à la société
      const existingUserId = result.data.id;
      const assignResult = await withEndOfPeriodConfirmation((acceptEndOfPeriodWarning) => assignUserToSociety({
        userId: existingUserId,
        societyId,
        role: data.role as UserRole,
      },
        { acceptEndOfPeriodWarning, currentPassword: grantPassword2 }), confirmEndOfPeriod);

      if (assignResult.success) {
        toast.success("Utilisateur existant ajouté à la société");
        form.reset();
        setOpen(false);
        onDone();
      } else {
        toast.error(assignResult.error ?? "Erreur lors de l'assignation");
      }
    });
  }

  if (!open) {
    return (
      <Button variant="outline" onClick={() => setOpen(true)}>
        Créer un utilisateur
      </Button>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4 max-w-lg">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="name">Nom *</Label>
          <Input id="name" name="name" required />
        </div>
        <div className="space-y-2">
          <Label htmlFor="firstName">Prénom</Label>
          <Input id="firstName" name="firstName" />
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="email">Email *</Label>
          <Input id="email" name="email" type="email" required />
        </div>
        <div className="space-y-2">
          <Label htmlFor="role">Rôle *</Label>
          <select id="role" name="role" required className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm">
            {ROLE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </div>
      </div>
      <p className="text-xs text-muted-foreground bg-muted/50 rounded-lg p-3">
        Un email sera envoyé à l&apos;adresse indiquée avec un lien pour créer son mot de passe.
      </p>
      <div className="flex gap-3">
        <Button type="submit" disabled={isPending}>
          {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          Créer
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => setOpen(false)}
          disabled={isPending}
        >
          Annuler
        </Button>
      </div>
    </form>
  );
}
