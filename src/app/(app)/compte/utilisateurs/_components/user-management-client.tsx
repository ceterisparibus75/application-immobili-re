"use client";

import { displayName } from "@/lib/user-display-name";
import { useState, useTransition, useCallback } from "react";
import {
  Card, CardContent, CardDescription, CardHeader, CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Users, UserPlus, ChevronDown, ChevronRight, Plus, Trash2,
  Loader2, Building2, Mail, Send, ShieldCheck, RotateCcw, Save,
} from "lucide-react";
import { toast } from "sonner";
import {
  createUser, assignUserToSociety, removeUserFromSociety,
  resendInvitation, getModulePermissions, updateModulePermissions,
  resetModulePermissions,
} from "@/actions/user";
import type { ManagedUser, AvailableSociety } from "@/actions/user";
import { EmailCopyToggle } from "./email-copy-toggle";
import {
  DISPLAY_MODULES,
  MODULE_LABELS,
  getDefaultPermissions,
  type ModulePermissions,
  type Module,
  type Permission,
} from "@/lib/permissions-shared";
import type { UserRole } from "@/generated/prisma/client";
import { withEndOfPeriodConfirmation } from "@/lib/end-of-period-confirm";
import { adminPassword } from "@/components/security/admin-grant";
import { useConfirm } from "@/components/ui/confirm-dialog";

const ROLE_OPTIONS = [
  { value: "ADMIN_SOCIETE", label: "Administrateur" },
  { value: "GESTIONNAIRE", label: "Gestionnaire" },
  { value: "COMPTABLE", label: "Comptable" },
  { value: "LECTURE", label: "Lecture seule" },
] as const;

const ROLE_LABELS: Record<string, string> = {
  SUPER_ADMIN: "Super Admin",
  ADMIN_SOCIETE: "Admin",
  GESTIONNAIRE: "Gestionnaire",
  COMPTABLE: "Comptable",
  LECTURE: "Lecture",
};

const ROLE_VARIANT: Record<string, "default" | "secondary" | "outline"> = {
  SUPER_ADMIN: "default",
  ADMIN_SOCIETE: "default",
  GESTIONNAIRE: "secondary",
  COMPTABLE: "outline",
  LECTURE: "outline",
};

function formatDateTime(iso: string | null): string {
  if (!iso) return "Jamais";
  return new Intl.DateTimeFormat("fr-FR", {
    day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  }).format(new Date(iso));
}

// ── Props ───────────────────────────────────────────────────────────────────

type Props = {
  users: ManagedUser[];
  societies: AvailableSociety[];
  currentUserId: string;
};

// ── Composant principal ─────────────────────────────────────────────────────

export function UserManagementClient({ users, societies, currentUserId }: Props) {
  const [expandedUser, setExpandedUser] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [assignTarget, setAssignTarget] = useState<ManagedUser | null>(null);

  const uniqueUsers = users.length;
  const uniqueProps = new Set(societies.map((s) => s.proprietaireId)).size;

  return (
    <div className="space-y-6">
      {/* Stats */}
      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardContent className="pt-6">
            <p className="text-xs text-muted-foreground">Utilisateurs</p>
            <p className="text-2xl font-bold">{uniqueUsers}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <p className="text-xs text-muted-foreground">Sociétés</p>
            <p className="text-2xl font-bold">{societies.length}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <p className="text-xs text-muted-foreground">Propriétaires</p>
            <p className="text-2xl font-bold">{uniqueProps}</p>
          </CardContent>
        </Card>
      </div>

      {/* Table utilisateurs */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Users className="h-5 w-5" />
                Utilisateurs ({uniqueUsers})
              </CardTitle>
              <CardDescription>
                Gérez les accès aux propriétaires et sociétés
              </CardDescription>
            </div>
            <Button size="sm" onClick={() => setShowCreate(true)}>
              <UserPlus className="h-4 w-4 mr-2" />
              Créer un utilisateur
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {users.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12">
              <Users className="h-10 w-10 text-muted-foreground mb-3" />
              <p className="text-sm text-muted-foreground">Aucun utilisateur</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/50">
                    <th className="w-8 p-3" />
                    <th className="text-left p-3 font-medium">Utilisateur</th>
                    <th className="text-left p-3 font-medium">Accès</th>
                    <th className="text-center p-3 font-medium">BCC</th>
                    <th className="text-left p-3 font-medium">Dernière connexion</th>
                    <th className="p-3 w-24" />
                  </tr>
                </thead>
                <tbody>
                  {users.map((user) => {
                    const isExpanded = expandedUser === user.id;
                    const isSelf = user.id === currentUserId;
                    const firstSocietyId = user.accesses[0]?.societyId;

                    return (
                      <UserRow
                        key={user.id}
                        user={user}
                        isExpanded={isExpanded}
                        isSelf={isSelf}
                        firstSocietyId={firstSocietyId}
                        currentUserId={currentUserId}
                        onToggleExpand={() =>
                          setExpandedUser(isExpanded ? null : user.id)
                        }
                        onAssign={() => setAssignTarget(user)}
                      />
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Dialogues */}
      {showCreate && (
        <CreateUserDialog
          societies={societies}
          onClose={() => setShowCreate(false)}
        />
      )}
      {assignTarget && (
        <AssignAccessDialog
          user={assignTarget}
          societies={societies}
          onClose={() => setAssignTarget(null)}
        />
      )}
    </div>
  );
}

// ── Ligne utilisateur (avec détails dépliables) ─────────────────────────────

function UserRow({
  user, isExpanded, isSelf, firstSocietyId, currentUserId,
  onToggleExpand, onAssign,
}: {
  user: ManagedUser;
  isExpanded: boolean;
  isSelf: boolean;
  firstSocietyId: string | undefined;
  currentUserId: string;
  onToggleExpand: () => void;
  onAssign: () => void;
}) {
  const [resending, startResend] = useTransition();
  const neverLoggedIn = !user.lastLoginAt;

  function handleResend(e: React.MouseEvent) {
    e.stopPropagation();
    startResend(async () => {
      const result = await resendInvitation(user.id);
      if (result.success) {
        toast.success("Invitation renvoyée par email");
      } else {
        toast.error(result.error ?? "Erreur lors du renvoi");
      }
    });
  }

  return (
    <>
      <tr className="border-b hover:bg-muted/30 cursor-pointer" onClick={onToggleExpand}>
        <td className="p-3 text-muted-foreground">
          {isExpanded ? (
            <ChevronDown className="h-4 w-4" />
          ) : (
            <ChevronRight className="h-4 w-4" />
          )}
        </td>
        <td className="p-3">
          <div>
            <span className="font-medium">
              {displayName(user)}
            </span>
            {isSelf && (
              <Badge variant="outline" className="ml-2 text-xs">
                Vous
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground">{user.email}</p>
        </td>
        <td className="p-3">
          <div className="flex flex-wrap gap-1">
            {user.accesses.map((a) => (
              <Badge
                key={`${a.societyId}`}
                variant={ROLE_VARIANT[a.role] ?? "outline"}
                className="text-xs whitespace-nowrap"
              >
                {a.societyName} · {ROLE_LABELS[a.role] ?? a.role}
              </Badge>
            ))}
          </div>
        </td>
        <td className="p-3 text-center" onClick={(e) => e.stopPropagation()}>
          {firstSocietyId && (
            <EmailCopyToggle
              userId={user.id}
              societyId={firstSocietyId}
              enabled={user.emailCopyEnabled}
              canToggle={true}
            />
          )}
        </td>
        <td className="p-3 text-xs">
          {neverLoggedIn ? (
            user.invitationSentAt ? (
              <span className="text-warning font-medium" title={`Invitation envoyée le ${formatDateTime(user.invitationSentAt)}`}>
                En attente d&apos;activation
              </span>
            ) : (
              <span className="text-danger font-medium" title={user.invitationError ?? undefined}>
                Invitation à renvoyer
                {user.invitationError && (
                  <span className="block font-normal text-muted-foreground">Échec : {user.invitationError}</span>
                )}
              </span>
            )
          ) : (
            <span className="text-muted-foreground">{formatDateTime(user.lastLoginAt)}</span>
          )}
        </td>
        <td className="p-3 text-right" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-end gap-1.5">
            {neverLoggedIn && !isSelf && (
              <Button
                variant="ghost"
                size="sm"
                onClick={handleResend}
                disabled={resending}
                title="Renvoyer l'invitation"
                className="text-muted-foreground hover:text-primary"
              >
                {resending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={onAssign}>
              <Plus className="h-3 w-3 mr-1" /> Accès
            </Button>
          </div>
        </td>
      </tr>

      {/* Détails dépliés */}
      {isExpanded && (
        <tr className="border-b bg-muted/20">
          <td />
          <td colSpan={5} className="p-4">
            <p className="text-xs font-medium text-muted-foreground mb-3 uppercase tracking-wider">
              Détail des accès
            </p>
            <div className="space-y-2">
              {user.accesses.map((a) => (
                <AccessRow
                  key={a.societyId}
                  access={a}
                  userId={user.id}
                  isSelf={user.id === currentUserId}
                />
              ))}
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="mt-3 text-xs"
              onClick={onAssign}
            >
              <Plus className="h-3 w-3 mr-1" /> Ajouter un accès
            </Button>
          </td>
        </tr>
      )}
    </>
  );
}

// ── Ligne d'accès (propriétaire → société) ──────────────────────────────────

function AccessRow({
  access, userId, isSelf,
}: {
  access: ManagedUser["accesses"][0];
  userId: string;
  isSelf: boolean;
}) {
  const confirmEndOfPeriod = useConfirm();
  const [isPending, startTransition] = useTransition();
  const [role, setRole] = useState(access.role);
  const [editing, setEditing] = useState(false);
  const [showPermissions, setShowPermissions] = useState(false);

  function handleRoleChange(newRole: string) {
    setRole(newRole);
    startTransition(async () => {
      const grantPassword0 = await adminPassword(newRole, confirmEndOfPeriod);
      if (grantPassword0 === null) return;
      const result = await withEndOfPeriodConfirmation((acceptEndOfPeriodWarning) => assignUserToSociety({
        userId,
        societyId: access.societyId,
        role: newRole as "ADMIN_SOCIETE" | "GESTIONNAIRE" | "COMPTABLE" | "LECTURE",
      },
        { acceptEndOfPeriodWarning, currentPassword: grantPassword0 }), confirmEndOfPeriod);
      if (result.success) {
        toast.success("Rôle mis à jour");
        setEditing(false);
      } else {
        toast.error(result.error ?? "Erreur");
        setRole(access.role);
      }
    });
  }

  function handleRemove() {
    if (isSelf) {
      toast.error("Vous ne pouvez pas retirer votre propre accès");
      return;
    }
    startTransition(async () => {
      const result = await removeUserFromSociety(userId, access.societyId);
      if (result.success) {
        toast.success("Accès retiré");
      } else {
        toast.error(result.error ?? "Erreur");
      }
    });
  }

  return (
    <>
      <div className="flex items-center gap-3 rounded-lg border bg-background px-3 py-2">
        <Building2 className="h-4 w-4 text-muted-foreground shrink-0" />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium truncate">{access.societyName}</p>
          <p className="text-xs text-muted-foreground">{access.proprietaireLabel}</p>
        </div>

        {editing ? (
          <Select value={role} onValueChange={handleRoleChange} disabled={isPending}>
            <SelectTrigger className="w-40 h-8 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ROLE_OPTIONS.map((r) => (
                <SelectItem key={r.value} value={r.value}>
                  {r.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <Badge
            variant={ROLE_VARIANT[role] ?? "outline"}
            className="cursor-pointer text-xs"
            onClick={() => setEditing(true)}
          >
            {ROLE_LABELS[role] ?? role}
          </Badge>
        )}

        <Button
          variant="ghost"
          size="sm"
          className="h-8 w-8 p-0 text-muted-foreground hover:text-primary"
          onClick={() => setShowPermissions(true)}
          title="Permissions par module"
        >
          <ShieldCheck className="h-3.5 w-3.5" />
        </Button>

        {!isSelf && (
          <Button aria-label="Retirer l'utilisateur"
            variant="ghost"
            size="sm"
            className="h-8 w-8 p-0 text-muted-foreground hover:text-destructive"
            onClick={handleRemove}
            disabled={isPending}
          >
            {isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Trash2 className="h-3.5 w-3.5" />
            )}
          </Button>
        )}
      </div>

      {showPermissions && (
        <PermissionsDialog
          userId={userId}
          societyId={access.societyId}
          societyName={access.societyName}
          role={role}
          onClose={() => setShowPermissions(false)}
        />
      )}
    </>
  );
}

// ── Dialogue : Créer un utilisateur ─────────────────────────────────────────

function CreateUserDialog({
  societies, onClose,
}: {
  societies: AvailableSociety[];
  onClose: () => void;
}) {
  const confirmEndOfPeriod = useConfirm();
  const [isPending, startTransition] = useTransition();
  const [name, setName] = useState("");
  const [firstName, setFirstName] = useState("");
  const [email, setEmail] = useState("");
  const [selectedSociety, setSelectedSociety] = useState(societies[0]?.id ?? "");
  const [role, setRole] = useState("GESTIONNAIRE");

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !email.trim() || !selectedSociety) {
      toast.error("Veuillez remplir tous les champs obligatoires");
      return;
    }

    const selectedRole = role as "ADMIN_SOCIETE" | "GESTIONNAIRE" | "COMPTABLE" | "LECTURE";
    startTransition(async () => {
      // Création, rattachement à la société et invitation en une seule action
      const grantPassword1 = await adminPassword(selectedRole, confirmEndOfPeriod);
      if (grantPassword1 === null) return;
      const createResult = await withEndOfPeriodConfirmation((acceptEndOfPeriodWarning) => createUser({ name, firstName, email, societyId: selectedSociety, role: selectedRole }, { acceptEndOfPeriodWarning, currentPassword: grantPassword1 }), confirmEndOfPeriod);
      if (!createResult.success || !createResult.data) {
        // Courriel refusé : le compte est rattaché, l'invitation reste à renvoyer (motif affiché).
        toast.error(createResult.error ?? "Erreur lors de la création", { duration: 15000 });
        if (createResult.data?.id) onClose();
        return;
      }

      if (!createResult.data.alreadyActive) {
        toast.success("Utilisateur créé et invité par email");
        onClose();
        return;
      }

      // Compte déjà actif : simple rattachement à la société
      const existingUserId = createResult.data.id;
      const assignResult = await withEndOfPeriodConfirmation((acceptEndOfPeriodWarning) => assignUserToSociety({
        userId: existingUserId,
        societyId: selectedSociety,
        role: selectedRole,
      },
        { acceptEndOfPeriodWarning, currentPassword: grantPassword1 }), confirmEndOfPeriod);
      if (assignResult.success) {
        toast.success("Utilisateur existant ajouté à la société");
        onClose();
      } else {
        toast.error(assignResult.error ?? "Erreur lors de l'assignation");
      }
    });
  }

  // Grouper les sociétés par propriétaire
  const grouped = societies.reduce<Record<string, AvailableSociety[]>>((acc, s) => {
    const key = s.proprietaireLabel;
    if (!acc[key]) acc[key] = [];
    acc[key].push(s);
    return acc;
  }, {});

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Créer un utilisateur</DialogTitle>
          <DialogDescription>
            Un email d&apos;invitation sera envoyé pour créer son mot de passe.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="c-name">Nom *</Label>
              <Input
                id="c-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="c-firstName">Prénom</Label>
              <Input
                id="c-firstName"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="c-email">Email *</Label>
            <Input
              id="c-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>

          <div className="space-y-1.5">
            <Label>Société *</Label>
            <Select value={selectedSociety} onValueChange={setSelectedSociety}>
              <SelectTrigger>
                <SelectValue placeholder="Choisir une société" />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(grouped).map(([propLabel, socs]) => (
                  <div key={propLabel}>
                    <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                      {propLabel}
                    </p>
                    {socs.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name}
                      </SelectItem>
                    ))}
                  </div>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label>Rôle *</Label>
            <Select value={role} onValueChange={setRole}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ROLE_OPTIONS.map((r) => (
                  <SelectItem key={r.value} value={r.value}>
                    {r.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={isPending}>
              Annuler
            </Button>
            <Button type="submit" disabled={isPending}>
              {isPending ? (
                <><Loader2 className="h-4 w-4 animate-spin mr-2" /> Création...</>
              ) : (
                <><UserPlus className="h-4 w-4 mr-2" /> Créer</>
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── Dialogue : Ajouter un accès à un utilisateur existant ───────────────────

function AssignAccessDialog({
  user, societies, onClose,
}: {
  user: ManagedUser;
  societies: AvailableSociety[];
  onClose: () => void;
}) {
  const confirmEndOfPeriod = useConfirm();
  const [isPending, startTransition] = useTransition();

  // Exclure les sociétés déjà assignées
  const existingIds = new Set(user.accesses.map((a) => a.societyId));
  const available = societies.filter((s) => !existingIds.has(s.id));

  const [selectedSociety, setSelectedSociety] = useState(available[0]?.id ?? "");
  const [role, setRole] = useState("GESTIONNAIRE");

  // Grouper par propriétaire
  const grouped = available.reduce<Record<string, AvailableSociety[]>>((acc, s) => {
    const key = s.proprietaireLabel;
    if (!acc[key]) acc[key] = [];
    acc[key].push(s);
    return acc;
  }, {});

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedSociety) {
      toast.error("Veuillez sélectionner une société");
      return;
    }

    startTransition(async () => {
      const grantPassword3 = await adminPassword(role, confirmEndOfPeriod);
      if (grantPassword3 === null) return;
      const result = await withEndOfPeriodConfirmation((acceptEndOfPeriodWarning) => assignUserToSociety({
        userId: user.id,
        societyId: selectedSociety,
        role: role as "ADMIN_SOCIETE" | "GESTIONNAIRE" | "COMPTABLE" | "LECTURE",
      },
        { acceptEndOfPeriodWarning, currentPassword: grantPassword3 }), confirmEndOfPeriod);
      if (result.success) {
        toast.success("Accès ajouté");
        onClose();
      } else {
        toast.error(result.error ?? "Erreur");
      }
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Ajouter un accès</DialogTitle>
          <DialogDescription>
            Donner à {displayName(user)} accès
            à une société supplémentaire.
          </DialogDescription>
        </DialogHeader>

        {available.length === 0 ? (
          <div className="py-6 text-center">
            <Mail className="h-8 w-8 text-muted-foreground mx-auto mb-2" />
            <p className="text-sm text-muted-foreground">
              Cet utilisateur a déjà accès à toutes vos sociétés.
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label>Société</Label>
              <Select value={selectedSociety} onValueChange={setSelectedSociety}>
                <SelectTrigger>
                  <SelectValue placeholder="Choisir une société" />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(grouped).map(([propLabel, socs]) => (
                    <div key={propLabel}>
                      <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                        {propLabel}
                      </p>
                      {socs.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.name}
                        </SelectItem>
                      ))}
                    </div>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>Rôle</Label>
              <Select value={role} onValueChange={setRole}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ROLE_OPTIONS.map((r) => (
                    <SelectItem key={r.value} value={r.value}>
                      {r.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose} disabled={isPending}>
                Annuler
              </Button>
              <Button type="submit" disabled={isPending}>
                {isPending ? (
                  <><Loader2 className="h-4 w-4 animate-spin mr-2" /> Ajout...</>
                ) : (
                  <><Plus className="h-4 w-4 mr-2" /> Ajouter</>
                )}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ── Dialogue : Matrice de permissions par module ───────────────────────────────

const PERMISSION_LABELS: Record<Permission, string> = {
  read: "Lecture",
  write: "Écriture",
  delete: "Suppression",
};

const PERMISSIONS_LIST: Permission[] = ["read", "write", "delete"];

function PermissionsDialog({
  userId, societyId, societyName, role, onClose,
}: {
  userId: string;
  societyId: string;
  societyName: string;
  role: string;
  onClose: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [permissions, setPermissions] = useState<ModulePermissions | null>(null);
  const [isCustom, setIsCustom] = useState(false);
  const [isPending, startTransition] = useTransition();

  const defaults = getDefaultPermissions(role as UserRole);

  // Charger les permissions à l'ouverture
  useState(() => {
    (async () => {
      const result = await getModulePermissions(userId, societyId);
      if (result.success && result.data) {
        setPermissions(result.data.modulePermissions);
        setIsCustom(result.data.isCustom);
      } else {
        setPermissions(getDefaultPermissions(role as UserRole));
      }
      setLoading(false);
    })();
  });

  const hasPermission = useCallback(
    (module: Module, permission: Permission): boolean => {
      return permissions?.[module]?.includes(permission) ?? false;
    },
    [permissions]
  );

  const isDefault = useCallback(
    (module: Module, permission: Permission): boolean => {
      return defaults[module]?.includes(permission) ?? false;
    },
    [defaults]
  );

  const togglePermission = useCallback(
    (module: Module, permission: Permission) => {
      setPermissions((prev) => {
        if (!prev) return prev;
        const current = prev[module] ?? [];
        let updated: Permission[];

        if (current.includes(permission)) {
          updated = current.filter((p) => p !== permission);
        } else {
          updated = [...current, permission];
          if ((permission === "write" || permission === "delete") && !updated.includes("read")) {
            updated = ["read", ...updated];
          }
        }

        if (permission === "read" && !updated.includes("read")) {
          updated = [];
        }

        return { ...prev, [module]: updated };
      });
    },
    []
  );

  function handleSave() {
    if (!permissions) return;
    startTransition(async () => {
      const result = await updateModulePermissions({
        userId,
        societyId,
        modulePermissions: permissions,
      });
      if (result.success) {
        setIsCustom(true);
        toast.success("Permissions mises à jour");
      } else {
        toast.error(result.error ?? "Erreur lors de la sauvegarde");
      }
    });
  }

  function handleReset() {
    startTransition(async () => {
      const result = await resetModulePermissions(userId, societyId);
      if (result.success) {
        setPermissions(getDefaultPermissions(role as UserRole));
        setIsCustom(false);
        toast.success("Permissions réinitialisées");
      } else {
        toast.error(result.error ?? "Erreur");
      }
    });
  }

  function handleResetLocal() {
    setPermissions(getDefaultPermissions(role as UserRole));
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5" />
            Permissions — {societyName}
          </DialogTitle>
          <DialogDescription>
            Personnalisez les droits par module. Les cases surlignées correspondent
            aux permissions par défaut du rôle ({ROLE_LABELS[role] ?? role}).
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : permissions ? (
          <div className="space-y-4">
            {isCustom && (
              <Badge variant="outline" className="text-xs">
                Permissions personnalisées
              </Badge>
            )}

            <div className="overflow-x-auto border rounded-lg">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/50">
                    <th className="text-left p-3 font-medium min-w-[160px]">Module</th>
                    {PERMISSIONS_LIST.map((perm) => (
                      <th key={perm} className="text-center p-3 font-medium w-28">
                        {PERMISSION_LABELS[perm]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {DISPLAY_MODULES.map((module) => (
                    <tr key={module} className="border-b hover:bg-muted/30">
                      <td className="p-3 font-medium text-sm">{MODULE_LABELS[module]}</td>
                      {PERMISSIONS_LIST.map((perm) => {
                        const checked = hasPermission(module, perm);
                        const isDefaultPerm = isDefault(module, perm);
                        return (
                          <td
                            key={perm}
                            className={`text-center p-3 ${isDefaultPerm ? "bg-primary/5" : ""}`}
                          >
                            <div className="flex items-center justify-center">
                              <Checkbox
                                checked={checked}
                                onCheckedChange={() => togglePermission(module, perm)}
                                disabled={isPending}
                                aria-label={`${MODULE_LABELS[module]} — ${PERMISSION_LABELS[perm]}`}
                              />
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between flex-wrap gap-3 pt-1">
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleResetLocal}
                  disabled={isPending}
                >
                  <RotateCcw className="h-4 w-4 mr-1.5" />
                  Défaut du rôle
                </Button>
                {isCustom && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleReset}
                    disabled={isPending}
                  >
                    Supprimer la personnalisation
                  </Button>
                )}
              </div>
              <Button onClick={handleSave} disabled={isPending}>
                {isPending ? (
                  <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                ) : (
                  <Save className="h-4 w-4 mr-1.5" />
                )}
                Enregistrer
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground py-6 text-center">
            Impossible de charger les permissions.
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
