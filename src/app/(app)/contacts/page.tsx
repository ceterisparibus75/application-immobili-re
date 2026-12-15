import { headers } from "next/headers";
import { getContacts } from "@/actions/contact";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
} from "@/components/ui/card";
import { Plus, Phone, Mail, Building2, Upload } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { SyncTenantsButton } from "./_components/sync-tenants-button";
import { ExportContacts } from "@/components/exports/export-contacts";
import { ContactsEmptyState } from "./_components/contacts-empty-state";
import { requirePageSocietyAccess } from "@/lib/active-society";

export const metadata = { title: "Contacts" };

const TYPE_LABELS: Record<string, string> = {
  LOCATAIRE: "Locataire",
  PRESTATAIRE: "Prestataire",
  NOTAIRE: "Notaire",
  EXPERT: "Expert",
  SYNDIC: "Syndic",
  AGENCE: "Agence",
  AUTRE: "Autre",
};

const TYPE_COLORS: Record<string, string> = {
  LOCATAIRE: "bg-[var(--color-brand-light)] text-[var(--color-brand-blue)]",
  PRESTATAIRE: "bg-warning-soft text-warning",
  NOTAIRE: "bg-muted text-muted-foreground",
  EXPERT: "bg-success-soft text-success",
  SYNDIC: "bg-highlight-soft text-highlight",
  AGENCE: "bg-info-soft text-info",
  AUTRE: "bg-muted text-muted-foreground",
};

export default async function ContactsPage() {
  const h = await headers();
  const societyId = await requirePageSocietyAccess(h.get("x-society-id"));

  if (!societyId) redirect("/login");

  const contacts = await getContacts(societyId);

  const grouped = contacts.reduce<Record<string, typeof contacts>>(
    (acc, contact) => {
      const key = contact.contactType;
      if (!acc[key]) acc[key] = [];
      acc[key].push(contact);
      return acc;
    },
    {}
  );

  const typeOrder = [
    "LOCATAIRE",
    "PRESTATAIRE",
    "NOTAIRE",
    "EXPERT",
    "SYNDIC",
    "AGENCE",
    "AUTRE",
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-brand-deep)]">Contacts</h1>
          <p className="text-muted-foreground text-sm">
            {contacts.length} contact{contacts.length > 1 ? "s" : ""} enregistré
            {contacts.length > 1 ? "s" : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ExportContacts data={contacts} />
          <Button asChild variant="outline" className="gap-1.5">
            <Link href="/import/en-masse?type=contacts">
              <Upload className="h-4 w-4" />
              Import CSV
            </Link>
          </Button>
          <SyncTenantsButton societyId={societyId} />
          <Button asChild className="bg-brand-gradient-soft hover:opacity-90 text-white rounded-lg gap-1.5">
            <Link href="/contacts/nouveau">
              <Plus className="h-4 w-4" />
              Nouveau contact
            </Link>
          </Button>
        </div>
      </div>

      {contacts.length === 0 && (
        <ContactsEmptyState syncAction={<SyncTenantsButton societyId={societyId} />} />
      )}

      {typeOrder.map((type) => {
        const list = grouped[type];
        if (!list?.length) return null;
        return (
          <div key={type}>
            <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-widest mb-3">
              {TYPE_LABELS[type] ?? type}
              <span className="ml-2 normal-case font-normal">({list.length})</span>
            </h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {list.map((contact) => (
                <Link key={contact.id} href={`/contacts/${contact.id}`}>
                  <Card className="h-full border-0 shadow-brand bg-card rounded-xl hover:shadow-brand-lg transition-shadow cursor-pointer">
                    <CardContent className="p-4 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="font-medium text-sm leading-tight text-[var(--color-brand-deep)]">{contact.name}</p>
                          {contact.company && (
                            <p className="text-xs text-muted-foreground mt-0.5">{contact.company}</p>
                          )}
                          {contact.specialty && (
                            <p className="text-xs text-muted-foreground">{contact.specialty}</p>
                          )}
                        </div>
                        <span className={`inline-flex shrink-0 text-xs font-semibold px-2 py-0.5 rounded-full ${TYPE_COLORS[contact.contactType] ?? "bg-muted text-muted-foreground"}`}>
                          {TYPE_LABELS[contact.contactType]}
                        </span>
                      </div>
                      <div className="space-y-1">
                        {contact.phone && (
                          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                            <Phone className="h-3 w-3 text-muted-foreground" />
                            {contact.phone}
                          </div>
                        )}
                        {contact.mobile && !contact.phone && (
                          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                            <Phone className="h-3 w-3 text-muted-foreground" />
                            {contact.mobile}
                          </div>
                        )}
                        {contact.email && (
                          <div className="flex items-center gap-1.5 text-xs text-muted-foreground truncate">
                            <Mail className="h-3 w-3 shrink-0 text-muted-foreground" />
                            <span className="truncate">{contact.email}</span>
                          </div>
                        )}
                        {contact.city && (
                          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                            <Building2 className="h-3 w-3 text-muted-foreground" />
                            {contact.postalCode} {contact.city}
                          </div>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                </Link>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
