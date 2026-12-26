import {
  Activity,
  BarChart3,
  BookOpen,
  Bot,
  BriefcaseBusiness,
  Building,
  Building2,
  ClipboardCheck,
  Code,
  Contact,
  CreditCard,
  FileBarChart,
  FileText,
  FolderLock,
  FolderOpen,
  HelpCircle,
  Home,
  KeyRound,
  Landmark,
  Layers,
  LayoutDashboard,
  Mail,
  MailCheck,
  Merge,
  MessageSquare,
  Package,
  Receipt,
  ScrollText,
  Signature,
  Send,
  Settings,
  Shield,
  Sparkles,
  TrendingUp,
  UmbrellaOff,
  Upload,
  User,
  UserSearch,
  Users,
  Wallet,
  Workflow,
  Wrench,
} from "lucide-react";
import type { ComponentType } from "react";

/**
 * Menu de l'application (6 rubriques du 14/12/2026 + entrée directe « À traiter »
 * ajoutée le 26/12/2026, décision DSI — file de travail unifiée, src/lib/work-queue.ts).
 * Source unique pour la barre horizontale (top-nav.tsx) et le tiroir mobile
 * (mobile-sidebar.tsx). Toute nouvelle page se range dans une de ces rubriques.
 */

/** Condition d'affichage d'une entrée (calculée par (app)/layout.tsx). */
export type NavRequirement = "thirdPartyManagement" | "signatureCenter";

export interface NavItem {
  name: string;
  href: string;
  icon: ComponentType<{ className?: string }>;
  /** Sous-titre à l'intérieur d'une rubrique (ex. « Compte », « Administration »). */
  section?: string;
  requires?: NavRequirement;
}

export interface NavGroup {
  id: string;
  title: string;
  icon: ComponentType<{ className?: string }>;
  items: NavItem[];
  /**
   * Préfixes d'URL rattachés à la rubrique même sans entrée dédiée
   * (fiches, sous-pages, pages masquées par une condition).
   */
  roots: string[];
  /** Rubrique réduite à un lien direct (Tableau de bord). */
  direct?: boolean;
}

export interface NavigationFeatureFlags {
  showThirdPartyManagement: boolean;
  showSignatureCenter?: boolean;
}

export const DASHBOARD_ITEM: NavItem = {
  name: "Tableau de bord",
  href: "/dashboard",
  icon: LayoutDashboard,
};

export const NAV_RUBRIQUES: NavGroup[] = [
  {
    id: "tableau-de-bord",
    title: "Tableau de bord",
    icon: LayoutDashboard,
    direct: true,
    items: [DASHBOARD_ITEM],
    roots: ["/dashboard"],
  },
  {
    id: "a-traiter",
    title: "À traiter",
    icon: ClipboardCheck,
    direct: true,
    items: [{ name: "À traiter", href: "/a-traiter", icon: ClipboardCheck }],
    roots: ["/a-traiter"],
  },
  {
    id: "patrimoine",
    title: "Patrimoine",
    icon: Building2,
    items: [
      { name: "Vue d'ensemble", href: "/patrimoine", icon: Home },
      { name: "Immeubles", href: "/patrimoine/immeubles", icon: Building2 },
      { name: "Lots", href: "/patrimoine/lots", icon: Layers },
      { name: "Propriétaires", href: "/proprietaire", icon: BriefcaseBusiness },
      { name: "Sociétés", href: "/societes", icon: Building },
      { name: "Copropriété", href: "/copropriete", icon: Building },
      { name: "Saisonnier", href: "/saisonnier", icon: UmbrellaOff },
      { name: "Évaluations IA", href: "/patrimoine/evaluations", icon: Bot },
    ],
    roots: ["/patrimoine", "/proprietaire", "/societes", "/copropriete", "/saisonnier"],
  },
  {
    id: "locatif",
    title: "Locatif",
    icon: Users,
    items: [
      { name: "Vue d'ensemble", href: "/location", icon: Home },
      { name: "Mise en location", href: "/location/mise-en-location", icon: ClipboardCheck },
      { name: "Locataires", href: "/locataires", icon: Users },
      { name: "Baux", href: "/baux", icon: FileText },
      { name: "Import bail PDF", href: "/baux/import", icon: Upload },
      { name: "Modèles de bail", href: "/baux/modeles", icon: FileText },
      { name: "Révisions", href: "/baux/revisions", icon: TrendingUp },
      { name: "Candidatures", href: "/candidatures", icon: UserSearch },
      { name: "Tickets locataires", href: "/tickets", icon: MessageSquare },
      { name: "Contacts", href: "/contacts", icon: Contact },
    ],
    roots: ["/location", "/locataires", "/baux", "/candidatures", "/tickets", "/contacts"],
  },
  {
    id: "finances",
    title: "Finances",
    icon: Wallet,
    items: [
      { name: "Vue d'ensemble", href: "/finances", icon: BarChart3 },
      { name: "Facturation", href: "/facturation", icon: Receipt },
      { name: "Relances", href: "/relances", icon: Mail },
      { name: "Banque", href: "/banque", icon: Landmark },
      { name: "Factures fournisseurs", href: "/banque/factures-fournisseurs", icon: Package },
      { name: "Charges", href: "/charges", icon: ScrollText },
      { name: "Emprunts", href: "/emprunts", icon: Wallet },
    ],
    roots: ["/finances", "/facturation", "/relances", "/banque", "/charges", "/emprunts"],
  },
  {
    id: "comptabilite",
    title: "Comptabilité et rapports",
    icon: BookOpen,
    items: [
      { name: "Comptabilité", href: "/comptabilite", icon: BookOpen },
      { name: "Prévisionnel", href: "/comptabilite/previsionnel", icon: BarChart3 },
      { name: "Cash-flow", href: "/cashflow", icon: BarChart3 },
      { name: "Rapports", href: "/rapports", icon: FileBarChart },
      {
        name: "Décompte de gestion tiers",
        href: "/releves-gestion",
        icon: FileText,
        requires: "thirdPartyManagement",
      },
    ],
    roots: ["/comptabilite", "/cashflow", "/rapports", "/releves-gestion"],
  },
  {
    id: "documents-reglages",
    title: "Documents et réglages",
    icon: FolderOpen,
    items: [
      { name: "Documents", href: "/documents", icon: FolderOpen, section: "Documents" },
      ...(process.env.NEXT_PUBLIC_TRANSFER_MENU === "on" ? [{ name: "Transferts", href: "/transferts", icon: Send, section: "Documents" } as const] : []),
      { name: "Dataroom", href: "/dataroom", icon: FolderLock, section: "Documents" },
      { name: "Signatures", href: "/signatures", icon: Signature, section: "Documents", requires: "signatureCenter" },
      { name: "Courriers", href: "/courriers", icon: Mail, section: "Documents" },
      { name: "Preuves d'envoi", href: "/documents/preuves-envoi", icon: MailCheck, section: "Documents" },
      { name: "Import données", href: "/import", icon: Upload, section: "Documents" },
      { name: "Assistant IA", href: "/assistant", icon: Sparkles, section: "Automatisation" },
      { name: "Workflows", href: "/workflows", icon: Workflow, section: "Automatisation" },
      { name: "API / Développeurs", href: "/api-docs", icon: Code, section: "Automatisation" },
      { name: "Clés API et webhooks", href: "/parametres/api", icon: KeyRound, section: "Automatisation" },
      { name: "Paramètres", href: "/parametres", icon: Settings, section: "Réglages" },
      { name: "Facturation électronique", href: "/parametres/facturation", icon: ScrollText, section: "Réglages" },
      { name: "RGPD", href: "/rgpd", icon: Shield, section: "Réglages" },
      { name: "Mon profil", href: "/compte", icon: User, section: "Compte" },
      { name: "Utilisateurs", href: "/compte/utilisateurs", icon: Users, section: "Compte" },
      { name: "Abonnement", href: "/compte/abonnement", icon: CreditCard, section: "Compte" },
      { name: "Administration", href: "/administration", icon: Wrench, section: "Administration" },
      { name: "Supervision", href: "/administration/supervision", icon: Activity, section: "Administration" },
      { name: "Journal d'audit", href: "/administration/audit", icon: ScrollText, section: "Administration" },
      { name: "Fusions", href: "/administration/fusions", icon: Merge, section: "Administration" },
      { name: "Centre d'aide", href: "/aide", icon: HelpCircle, section: "Aide" },
    ],
    roots: [
      "/documents",
      "/dataroom",
      "/transferts",
      "/signatures",
      "/courriers",
      "/import",
      "/assistant",
      "/workflows",
      "/api-docs",
      "/parametres",
      "/settings",
      "/notifications",
      "/rgpd",
      "/compte",
      "/administration",
      "/aide",
    ],
  },
];

function isRequirementMet(requirement: NavRequirement | undefined, flags: NavigationFeatureFlags) {
  if (requirement === "signatureCenter") return flags.showSignatureCenter === true;
  if (requirement === "thirdPartyManagement") return flags.showThirdPartyManagement;
  return true;
}

/** Rubriques visibles, entrées conditionnelles filtrées. */
export function getNavRubriques(flags: NavigationFeatureFlags): NavGroup[] {
  return NAV_RUBRIQUES.map((group) => ({
    ...group,
    items: group.items.filter((item) => isRequirementMet(item.requires, flags)),
  })).filter((group) => group.items.length > 0);
}

export function matchesPath(href: string, pathname: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}

export interface ActiveNav {
  /** Rubrique de la page courante (ouverte d'office dans le tiroir mobile). */
  groupId: string | null;
  /** Entrée la plus précise correspondant à la page (aria-current="page"). */
  href: string | null;
}

/**
 * Entrée active = correspondance la plus longue (« /baux/revisions » l'emporte
 * sur « /baux »). À défaut, la rubrique se déduit de ses préfixes `roots`.
 */
export function findActiveNav(pathname: string, groups: NavGroup[]): ActiveNav {
  let best: { groupId: string; href: string } | null = null;
  for (const group of groups) {
    for (const item of group.items) {
      if (matchesPath(item.href, pathname) && (!best || item.href.length > best.href.length)) {
        best = { groupId: group.id, href: item.href };
      }
    }
  }
  if (best) return best;

  let bestRoot: { groupId: string; length: number } | null = null;
  for (const group of groups) {
    for (const root of group.roots) {
      if (matchesPath(root, pathname) && (!bestRoot || root.length > bestRoot.length)) {
        bestRoot = { groupId: group.id, length: root.length };
      }
    }
  }
  return { groupId: bestRoot?.groupId ?? null, href: null };
}

/** Entrées d'une rubrique regroupées par sous-titre, dans l'ordre de déclaration. */
export function groupItemsBySection(items: NavItem[]): { section: string | null; items: NavItem[] }[] {
  const sections: { section: string | null; items: NavItem[] }[] = [];
  for (const item of items) {
    const section = item.section ?? null;
    const last = sections[sections.length - 1];
    if (last && last.section === section) last.items.push(item);
    else sections.push({ section, items: [item] });
  }
  return sections;
}
