"use client";

import { useState, useEffect } from "react";
import { useRouter, useParams } from "next/navigation";
import { updateContact } from "@/actions/contact";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ArrowLeft, Loader2 } from "lucide-react";
import Link from "next/link";
import { useSociety } from "@/providers/society-provider";

const TYPE_OPTIONS = [
  { value: "PRESTATAIRE", label: "Prestataire" },
  { value: "NOTAIRE", label: "Notaire" },
  { value: "EXPERT", label: "Expert" },
  { value: "SYNDIC", label: "Syndic" },
  { value: "AGENCE", label: "Agence" },
  { value: "LOCATAIRE", label: "Locataire" },
  { value: "AUTRE", label: "Autre" },
];

type ContactData = {
  id: string;
  contactType: string;
  name: string;
  company: string | null;
  specialty: string | null;
  email: string | null;
  phone: string | null;
  mobile: string | null;
  addressLine1: string | null;
  city: string | null;
  postalCode: string | null;
  notes: string | null;
  tenantId: string | null;
};

export default function ModifierContactPage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const { activeSociety } = useSociety();
  const [isLoading, setIsLoading] = useState(false);
  const [isFetching, setIsFetching] = useState(true);
  const [error, setError] = useState("");
  const [contact, setContact] = useState<ContactData | null>(null);

  useEffect(() => {
    fetch(`/api/contacts/${params.id}`)
      .then((r) => r.json())
      .then((data) => {
        setContact(data);
        setIsFetching(false);
      })
      .catch(() => setIsFetching(false));
  }, [params.id]);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!activeSociety || !contact) return;

    setError("");
    setIsLoading(true);

    const formData = new FormData(e.currentTarget);
    const data = Object.fromEntries(formData.entries()) as Record<string, string>;

    // Fiche liée à un locataire (A590, revue R17 M4) : type, nom, société,
    // courriel et téléphones viennent du locataire, ils ne sont pas envoyés
    // (absents = inchangés).
    const fromTenant = Boolean(contact.tenantId);
    const result = await updateContact(activeSociety.id, {
      id: contact.id,
      ...(fromTenant
        ? {}
        : {
            contactType: data.contactType as "PRESTATAIRE" | "NOTAIRE" | "EXPERT" | "SYNDIC" | "AGENCE" | "LOCATAIRE" | "AUTRE",
            name: data.name,
            company: data.company || null,
            email: data.email || null,
            phone: data.phone || null,
            mobile: data.mobile || null,
          }),
      specialty: data.specialty || null,
      addressLine1: data.addressLine1 || null,
      city: data.city || null,
      postalCode: data.postalCode || null,
      notes: data.notes || null,
    });

    setIsLoading(false);

    if (result.success) {
      router.push(`/contacts/${params.id}`);
    } else {
      setError(result.error ?? "Erreur inconnue");
    }
  }

  if (isFetching) {
    return <div className="text-sm text-muted-foreground p-6">Chargement...</div>;
  }

  if (!contact) {
    return <div className="text-sm text-destructive p-6">Contact introuvable</div>;
  }

  const fromTenant = Boolean(contact.tenantId);
  const tenantHint = fromTenant ? "Repris de la fiche du locataire" : undefined;

  return (
    <div className="space-y-6 max-w-2xl">
      <div className="flex items-center gap-4">
        <Button asChild aria-label="Retour" variant="ghost" size="icon">
          <Link href={`/contacts/${params.id}`}>
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Modifier le contact</h1>
          <p className="text-muted-foreground">{contact.name}</p>
        </div>
      </div>

      {error && (
        <div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          {error}
        </div>
      )}

      {fromTenant && (
        <div role="note" className="rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground">
          Ce contact est la fiche d&apos;annuaire d&apos;un locataire : le type, le nom, le courriel, les
          téléphones et le champ « Société » (représentant légal d&apos;une personne morale) sont repris de la fiche du locataire et ne se modifient que là (la synchronisation les
          rétablirait).{" "}
          <Link href={`/locataires/${contact.tenantId}/modifier`} className="font-medium text-foreground underline">
            Modifier la fiche du locataire
          </Link>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>Informations principales</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="contactType">Type *</Label>
                <NativeSelect
                  id="contactType"
                  name="contactType"
                  options={TYPE_OPTIONS}
                  defaultValue={contact.contactType}
                  required
                  disabled={fromTenant}
                  title={tenantHint}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="name">Nom / Prénom *</Label>
                <Input
                  id="name"
                  name="name"
                  defaultValue={contact.name}
                  required
                  readOnly={fromTenant}
                  title={tenantHint}
                />
              </div>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="company">Société</Label>
                <Input
                  id="company"
                  name="company"
                  defaultValue={contact.company ?? ""}
                  readOnly={fromTenant}
                  title={tenantHint}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="specialty">Spécialité / Fonction</Label>
                <Input
                  id="specialty"
                  name="specialty"
                  defaultValue={contact.specialty ?? ""}
                />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Coordonnées</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="phone">Téléphone fixe</Label>
                <Input
                  id="phone"
                  name="phone"
                  type="tel"
                  defaultValue={contact.phone ?? ""}
                  readOnly={fromTenant}
                  title={tenantHint}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="mobile">Mobile</Label>
                <Input
                  id="mobile"
                  name="mobile"
                  type="tel"
                  defaultValue={contact.mobile ?? ""}
                  readOnly={fromTenant}
                  title={tenantHint}
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                name="email"
                type="email"
                defaultValue={contact.email ?? ""}
                readOnly={fromTenant}
                title={tenantHint}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="addressLine1">Adresse</Label>
              <Input
                id="addressLine1"
                name="addressLine1"
                defaultValue={contact.addressLine1 ?? ""}
              />
            </div>
            <div className="grid gap-4 md:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="postalCode">Code postal</Label>
                <Input
                  id="postalCode"
                  name="postalCode"
                  defaultValue={contact.postalCode ?? ""}
                />
              </div>
              <div className="space-y-2 md:col-span-2">
                <Label htmlFor="city">Ville</Label>
                <Input
                  id="city"
                  name="city"
                  defaultValue={contact.city ?? ""}
                />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Notes</CardTitle>
          </CardHeader>
          <CardContent>
            <Textarea
              id="notes"
              name="notes"
              rows={3}
              defaultValue={contact.notes ?? ""}
            />
          </CardContent>
        </Card>

        <div className="flex justify-end gap-3">
          <Button asChild variant="outline">
            <Link href={`/contacts/${params.id}`}>
              Annuler
            </Link>
          </Button>
          <Button type="submit" disabled={isLoading}>
            {isLoading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Enregistrement...
              </>
            ) : (
              "Enregistrer"
            )}
          </Button>
        </div>
      </form>
    </div>
  );
}
