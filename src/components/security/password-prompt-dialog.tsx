"use client";

import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/**
 * Demande du mot de passe avant une action sensible (revue de sécurité du 20/12/2026) :
 * compte Stripe connecté ou déconnecté. `onSubmit` reçoit le mot de passe ; le
 * contrôle et la limite d'essais sont faits côté serveur.
 */
export function PasswordPromptDialog({
  open,
  title,
  description,
  confirmLabel,
  pending,
  onCancel,
  onSubmit,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  pending?: boolean;
  onCancel: () => void;
  onSubmit: (password: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onCancel() : undefined)}>
      <DialogContent>
        {/* Contenu démonté à la fermeture : le mot de passe saisi est oublié. */}
        <PasswordForm
          title={title}
          description={description}
          confirmLabel={confirmLabel}
          pending={pending}
          onCancel={onCancel}
          onSubmit={onSubmit}
        />
      </DialogContent>
    </Dialog>
  );
}

function PasswordForm({
  title,
  description,
  confirmLabel,
  pending,
  onCancel,
  onSubmit,
}: {
  title: string;
  description: string;
  confirmLabel: string;
  pending?: boolean;
  onCancel: () => void;
  onSubmit: (password: string) => void;
}) {
  const [password, setPassword] = useState("");
  return (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (password) onSubmit(password);
          }}
          className="space-y-4"
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="password-prompt">Votre mot de passe</Label>
            <Input
              id="password-prompt"
              type="password"
              autoComplete="current-password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onCancel}>
              Annuler
            </Button>
            <Button type="submit" disabled={!password || pending}>
              {confirmLabel}
            </Button>
          </DialogFooter>
        </form>
  );
}
