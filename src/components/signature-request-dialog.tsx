"use client";

import { useState } from "react";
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
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { Send } from "lucide-react";
import { createSignatureRequestFromUrl } from "@/actions/signature";
import { useSociety } from "@/providers/society-provider";

interface SignatureRequestDialogProps {
  documentUrl: string;
  documentName: string;
  documentType: "BAIL" | "ETAT_DES_LIEUX" | "MANDAT" | "AUTRE";
  documentId?: string;
  leaseId?: string;
  societyId?: string;
  defaultSignerEmail?: string;
  defaultSignerName?: string;
  onSuccess?: () => void;
  trigger?: React.ReactNode;
  children?: React.ReactNode;
}

export function SignatureRequestDialog({
  documentUrl,
  documentName,
  documentType,
  documentId,
  leaseId,
  societyId: propSocietyId,
  defaultSignerEmail = "",
  defaultSignerName = "",
  onSuccess,
  trigger,
  children,
}: SignatureRequestDialogProps) {
  const { activeSociety } = useSociety();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [signerEmail, setSignerEmail] = useState(defaultSignerEmail);
  const [signerName, setSignerName] = useState(defaultSignerName);
  const [subject, setSubject] = useState(`Signature requise : ${documentName}`);
  const [message, setMessage] = useState("");

  const effectiveSocietyId = propSocietyId ?? activeSociety?.id;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!effectiveSocietyId) return;

    setLoading(true);
    try {
      const result = await createSignatureRequestFromUrl(effectiveSocietyId, {
        documentUrl,
        documentName,
        documentType,
        documentId,
        leaseId,
        signerEmail,
        signerName,
        subject: subject || undefined,
        message: message || undefined,
      });

      if (result.success && result.data?.alreadyPending) {
        toast.info(result.data.message ?? "Une demande de signature est déjà en cours pour ce document");
        setOpen(false);
        onSuccess?.();
      } else if (result.success) {
        toast.success("Demande de signature envoyée avec succès");
        setOpen(false);
        onSuccess?.();
      } else {
        toast.error(result.error ?? "Erreur lors de l'envoi");
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {trigger ?? children ?? (
          <Button variant="outline" size="sm">
            <Send className="h-4 w-4" />
            Envoyer à la signature
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Envoyer à la signature</DialogTitle>
          <DialogDescription>
            Le document &quot;{documentName}&quot; sera envoyé par email pour
            signature électronique via DocuSign.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="signerEmail">Email du signataire</Label>
            <Input
              id="signerEmail"
              type="email"
              value={signerEmail}
              onChange={(e) => setSignerEmail(e.target.value)}
              required
              placeholder="email@exemple.fr"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="signerName">Nom du signataire</Label>
            <Input
              id="signerName"
              value={signerName}
              onChange={(e) => setSignerName(e.target.value)}
              required
              placeholder="Prénom Nom"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="subject">Objet de l&rsquo;email</Label>
            <Input
              id="subject"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Objet..."
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="message">Message (optionnel)</Label>
            <Textarea
              id="message"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Message personnalise pour le signataire..."
              rows={3}
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
              disabled={loading}
            >
              Annuler
            </Button>
            <Button
              type="submit"
              disabled={loading || !signerEmail || !signerName}
            >
              {loading ? "Envoi en cours..." : "Envoyer"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
