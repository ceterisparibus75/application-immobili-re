"use client";

import {readWorkspace,dueTasks} from "@/lib/dataroom-workspace";
import {RoomOperations} from "@/components/dataroom/room-operations";
import {DataroomVision} from "@/components/dataroom/vision";
import {DataroomSignatures} from "@/components/dataroom/dataroom-signatures";
import {InvestmentDesk} from "@/components/dataroom/investment-desk";
import {ClosingDesk} from "@/components/dataroom/closing-desk";
import {FolderTree} from "@/components/dataroom/folder-tree";
import {SellerReview} from "@/components/dataroom/seller-review";
import type {RoomTier} from "@/lib/dataroom-plans";
import { downloadReceipt, type Receipt } from "@/lib/dataroom-nda";
import { Invitations } from "./invitations";
import { PrepareRoom, RoomAssistant } from "./prepare-room";
import { externalGroups, canList } from "@/lib/dataroom-policy";
import { reviewRoom, batchRoomDocuments, searchRoomContent } from "@/actions/dataroom-preparation";
import { exportIndex } from "@/lib/dataroom-preparation";
import { matchesIndex, roomCategory, roomIndex, roomStatus } from "@/lib/dataroom-index";
import { documentFileHref } from "@/lib/document-current-version";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { DataroomStatusBadge, StatusBadge } from "@/components/ui/status-badge";
import { DATAROOM_QUESTION_STATUS_LABELS, DATAROOM_QUESTION_STATUS_TONES } from "@/lib/labels/dataroom-status";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import { formatDate } from "@/lib/utils";
import { monthlyReportScheduleNote } from "@/lib/dataroom-report-window";
import {
  getChecklistScore,
  getDataroomTemplate,
  PERMISSION_LABELS,
  type DataroomChecklistItem,
  type DataroomGroupPreset,
} from "@/lib/dataroom-templates";
import {
  ArrowLeft,
  Share2,
  FileText,
  Eye,
  Trash2,
  Lock,
  Calendar,
  Plus,
  Copy,
  Check,
  Archive,
  Send,
  ExternalLink,
  ChevronUp,
  ChevronDown,
  Mail,
  User,
  ShieldCheck,
  ListChecks,
  Users,
  MessageSquare,
  Palette,
  BarChart3,
  FileCog,
} from "lucide-react";
import {
  updateDataroom,
  deleteDataroom,
  activateDataroom,
  archiveDataroom,
  addDocumentsToDataroom,
  removeDocumentFromDataroom,
  reorderDocument,
  updateDataroomDocumentSettings,
  addDataroomQuestion,
  trackRoomQuestion,
  answerDataroomQuestion,
  setDataroomChecklistItem,
  updateDataroomReportSettings,
  renewDataroomShareLink,
} from "@/actions/dataroom";
import { DataroomDocumentPicker } from "./dataroom-document-picker";
import { takeNewShareToken } from "./share-link-handoff";
import { dataroomPasswordUpdate } from "@/lib/dataroom-password-input";
import { formatFileSize } from "@/lib/file-size";

const PURPOSE_OPTIONS = [
  { value: "VENTE", label: "Vente" },
  { value: "AUDIT", label: "Audit" },
  { value: "FINANCEMENT", label: "Financement" },
  { value: "DUE_DILIGENCE", label: "Due diligence" },
  { value: "AUTRE", label: "Autre" },
];

const NO_PURPOSE_VALUE = "__NO_PURPOSE__";

function getPurposeLabel(value: string | null): string {
  if (!value) return "";
  return PURPOSE_OPTIONS.find((o) => o.value === value)?.label ?? value;
}

export type DataroomFull = {
  docuSignEnabled?:boolean; workspace?:unknown; visionRules?:unknown;
  signatures: Receipt[];
  invitationsOnly: boolean;
  invitations: {
    id: string;
    email: string;
    groupId: string;
    delivery: string; createdAt?:Date;
    openedAt: Date | null;
    acceptedAt: Date | null;
    revokedAt: Date | null;
    expiresAt: Date;
    _count: { events: number };
    events: { id: string; documentId: string; kind: string; createdAt: Date }[];
  }[];
  id: string;
  name: string;
  description: string | null;
  purpose: string | null;
  status: string;
  hasPassword: boolean;
  expiresAt: Date | null;
  accessCount: number;
  lastAccessedAt: Date | null;
  createdAt: Date;
  createdBy: string | null;
  recipientEmail: string | null;
  recipientName: string | null;
  templateKey: string | null;
  accessMode: string;
  allowDownload: boolean;
  allowPrint: boolean;
  watermarkEnabled: boolean;
  ndaRequired: boolean;
  groups: unknown;
  checklist: unknown;
  qnaEnabled: boolean;
  qna: unknown;
  branding: unknown;
  reportSettings: unknown;
  creator: { name: string | null; email: string | null } | null;
  documents: {
    id: string;
    sortOrder: number;
    section: string | null;
    accessLevel: string;
    allowDownload: boolean | null;
    watermarkEnabled: boolean | null;
    visibleToGroups: unknown;
    document: {
      id: string;
      fileName: string;
      suggestedSection: string;
      expiresAt: Date | null;
      versionNumber: number;
      fileUrl: string;
      storagePath: string | null;
      fileSize: number | null;
      mimeType: string | null;
      category: string | null;
      createdAt: Date;
    };
  }[];
  accesses: {
    id: string;
    createdAt: Date;
    viewerName: string | null;
    viewerEmail: string | null;
    ipAddress: string | null;
  }[];
  _count: { documents: number; accesses: number };
  /** A268 : agrégats serveur sur toute la période. */
  accessStats: { totalAccesses: number; uniqueVisitors: number; accessesLast7Days: number };
};

type DataroomQuestion = {
  invitationId?: string;
  owner?: string;
  internalNote?: string;
  id: string;
  category: string;
  question: string;
  askedBy: string;
  askedAt: string;
  status: "OUVERTE" | "REPONDUE" | "CLOTUREE";
  answer?: string;
  answeredBy?: string;
  answeredAt?: string;
};

type BrandingSettings = {
  logoUrl?: string;
  accentColor?: string;
  welcomeTitle?: string;
  welcomeMessage?: string;
};

type ReportSettings = {
  enabled?: boolean;
  frequency?: "DAILY" | "WEEKLY" | "MONTHLY";
  recipients?: string;
  lastSentAt?: string;
  lastSentPeriod?: string;
};

function readGroups(value: unknown, templateKey: string | null): DataroomGroupPreset[] {
  if (Array.isArray(value)) return value as DataroomGroupPreset[];
  return getDataroomTemplate(templateKey).groups;
}

function readChecklist(value: unknown, templateKey: string | null): DataroomChecklistItem[] {
  if (Array.isArray(value)) return value as DataroomChecklistItem[];
  return getDataroomTemplate(templateKey).checklist;
}

function readQna(value: unknown): DataroomQuestion[] {
  return Array.isArray(value) ? (value as DataroomQuestion[]) : [];
}

function readBranding(value: unknown): BrandingSettings {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as BrandingSettings) : {};
}

function readReportSettings(value: unknown): ReportSettings {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as ReportSettings) : {};
}

export function DataroomDetail({ societyId, dataroom,canReview=false,tier="PRO" }: {canReview?:boolean; tier?:RoomTier; societyId: string; dataroom: DataroomFull }) {
  const router = useRouter();

  const [pending, startTransition] = useTransition();
  const [copied, setCopied] = useState(false);
  // Lien de partage : connu seulement à sa génération (création ou renouvellement).
  const [newShareToken, setNewShareToken] = useState<string | null>(null);
  const [renewingLink, startRenewingLink] = useTransition();
  useEffect(() => {
    const token = takeNewShareToken(dataroom.id);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (token) setNewShareToken(token);
  }, [dataroom.id]);
  const [editOpen, setEditOpen] = useState(false);
  const [addDocOpen, setAddDocOpen] = useState(false);

  const [editName, setEditName] = useState(dataroom.name);
  const [editDesc, setEditDesc] = useState(dataroom.description ?? "");
  const [editPurpose, setEditPurpose] = useState(dataroom.purpose ?? NO_PURPOSE_VALUE);
  const [editPassword, setEditPassword] = useState("");
  const [editRemovePassword, setEditRemovePassword] = useState(false);
  const [editExpires, setEditExpires] = useState(
    dataroom.expiresAt ? new Date(dataroom.expiresAt).toISOString().split("T")[0] : "",
  );
  const [editRecipientEmail, setEditRecipientEmail] = useState(dataroom.recipientEmail ?? "");
  const [editRecipientName, setEditRecipientName] = useState(dataroom.recipientName ?? "");
  const [editAccessMode, setEditAccessMode] = useState<"LINK" | "EMAIL_REQUIRED">(
    dataroom.accessMode === "EMAIL_REQUIRED" ? "EMAIL_REQUIRED" : "LINK",
  );
  const [editAllowDownload, setEditAllowDownload] = useState(dataroom.allowDownload);
  const [editAllowPrint, setEditAllowPrint] = useState(dataroom.allowPrint);
  const [editWatermarkEnabled, setEditWatermarkEnabled] = useState(dataroom.watermarkEnabled);
  const [editNdaRequired, setEditNdaRequired] = useState(dataroom.ndaRequired);
  const [detailChecklist, setDetailChecklist] = useState<DataroomChecklistItem[]>(
    readChecklist(dataroom.checklist, dataroom.templateKey),
  );

  const [selectedDocId, setSelectedDocId] = useState("");
  const [docSettingsOpen, setDocSettingsOpen] = useState(false);
  const [settingsDoc, setSettingsDoc] = useState<DataroomFull["documents"][number] | null>(null);
  const [docAccessLevel, setDocAccessLevel] = useState<"INHERIT" | "VISIBLE" | "HIDDEN">("INHERIT");
  const [docAllowDownload, setDocAllowDownload] = useState<"INHERIT" | "ALLOW" | "BLOCK">("INHERIT");
  const [docWatermark, setDocWatermark] = useState<"INHERIT" | "ON" | "OFF">("INHERIT");
  const [filterSection, setFilterSection] = useState("");
  const [filterText, setFilterText] = useState("");
  const [filterAccess, setFilterAccess] = useState("");
  const [docSection, setDocSection] = useState("");
  const [requestTo, setRequestTo] = useState("");
  const [qnaQuestion, setQnaQuestion] = useState("");
  const [qnaCategory, setQnaCategory] = useState("Général");
  const [answeringQuestionId, setAnsweringQuestionId] = useState<string | null>(null);
  const [answerText, setAnswerText] = useState("");
  const initialBranding = readBranding(dataroom.branding);
  const [brandingLogoUrl, setBrandingLogoUrl] = useState(initialBranding.logoUrl ?? "");
  const [brandingAccentColor, setBrandingAccentColor] = useState(initialBranding.accentColor ?? "#1B4F8A");
  const [brandingTitle, setBrandingTitle] = useState(initialBranding.welcomeTitle ?? "");
  const [brandingMessage, setBrandingMessage] = useState(initialBranding.welcomeMessage ?? "");
  const initialReportSettings = readReportSettings(dataroom.reportSettings);
  const [reportEnabled, setReportEnabled] = useState(initialReportSettings.enabled === true);
  const [reportFrequency, setReportFrequency] = useState<"DAILY" | "WEEKLY" | "MONTHLY">(
    initialReportSettings.frequency ?? "WEEKLY",
  );
  const [reportRecipients, setReportRecipients] = useState(initialReportSettings.recipients ?? "");
  const lastReportSentAt = initialReportSettings.lastSentAt ? new Date(initialReportSettings.lastSentAt) : null;

  const expired = dataroom.expiresAt && new Date(dataroom.expiresAt) <= new Date();
  const shareable = dataroom.hasPassword && !!dataroom.expiresAt && !expired && dataroom.status === "ACTIF";
  const shareUrl = shareable && newShareToken ? (typeof window !== "undefined" ? window.location.origin : "") + "/dataroom/share/" + newShareToken : null;

  async function renewShareLink() {
    const ok = await confirm({
      title: "Générer un nouveau lien de partage ?",
      description:
        "L'ancien lien cessera aussitôt de fonctionner : transmettez le nouveau à chaque destinataire. Il ne sera affiché qu'une fois.",
      confirmLabel: "Générer le lien",
    });
    if (!ok) return;
    startRenewingLink(async () => {
      const result = await renewDataroomShareLink(societyId, dataroom.id);
      if (result.success && result.data) {
        setNewShareToken(result.data.token);
        setCopied(false);
        toast.success("Nouveau lien généré : copiez-le maintenant");
      } else {
        toast.error(result.error ?? "Erreur");
      }
    });
  }
  const [inventoryQuestion, setInventoryQuestion] = useState("");
  const [review, setReview] = useState("");
  const [reviewing, startReview] = useTransition();
  const [tab, setTab] = useState("home");
  const [docGroups, setDocGroups] = useState<string[]>([]);
  const [selected, selectDocs] = useState<string[]>([]);
  const [destination, setDestination] = useState("");
  const [assistant, setAssistant] = useState("");
  const aiDoc = dataroom.documents.find((d) => d.document.id === assistant)?.document;
  const [contentMatches, setMatches] = useState<{ query: string; ids: string[] } | null>(null);
  const [bulkGroup, setBulkGroup] = useState("");
  const [audience, setAudience] = useState("");
  const recipients = externalGroups(dataroom);
  const groups = readGroups(dataroom.groups, dataroom.templateKey);
  const template = getDataroomTemplate(dataroom.templateKey);
  const checklistScore = getChecklistScore(detailChecklist);
  const qna = readQna(dataroom.qna);
  const { uniqueVisitors, accessesLast7Days, totalAccesses } = dataroom.accessStats;
  const restrictedDocuments = dataroom.documents.filter(
    (doc) => doc.accessLevel === "HIDDEN" || doc.allowDownload === false || doc.watermarkEnabled === true,
  ).length;

  const indexed = roomIndex(dataroom.documents, (d) => d.section?.trim() || roomCategory(d.document.category));
  const sections = [...new Set(indexed.map((d) => d.section))];
  const visibleRows = indexed.filter(
    ({ item, section, index }) =>
      (!filterSection || section === filterSection || section.startsWith(filterSection + "/")) &&
      (!filterAccess || (filterAccess === "hidden" ? item.accessLevel === "HIDDEN" : item.accessLevel !== "HIDDEN")) &&
      (matchesIndex(filterText, index, section, item.document.fileName, roomCategory(item.document.category)) ||
        (contentMatches?.query === filterText && contentMatches.ids.includes(item.document.id))),
  );
  const filtered = visibleRows.length !== indexed.length;
  const now=new Date();
  const liveInvites=dataroom.invitations.filter(i=>!i.revokedAt&&i.expiresAt>now);
  const tasks = [
    {target:"pieces",title:"Pièces expirées à vérifier",count:dataroom.documents.filter(d=>d.document.expiresAt&&d.document.expiresAt<=now).length},
    {target:"partage",title:"Invitations non ouvertes depuis 48 h",count:liveInvites.filter(i=>i.createdAt&&!i.openedAt&&Number(now)-Number(i.createdAt)>=172800000).length},
    {target:"partage",title:"Invitations expirant sous 7 jours",count:liveInvites.filter(i=>Number(i.expiresAt)-Number(now)<=604800000).length},
    {target:"pieces",title:"Dépôts en attente de validation",count:dataroom.documents.filter(d=>d.accessLevel==="HIDDEN"&&d.section==="Dépôts à vérifier").length},
    {target:"pilotage",title:"Actions internes en retard",count:tier==="PRO"?0:dueTasks(readWorkspace(dataroom.workspace).comments,now).filter(c=>c.late).length},
    {
      target: "preparation",
      title: "Points obligatoires à vérifier",
      count: detailChecklist.filter((c) => c.required && !c.done).length,
    },
    { target: "questions", title: "Questions ouvertes", count: qna.filter((q) => q.status === "OUVERTE").length },
    {
      target: "pieces",
      title: "Ajouter des pièces visibles",
      count: Number(!indexed.some((d) => d.item.accessLevel !== "HIDDEN")),
    },
    {
      target: "partage",
      title: expired ? "Accès expiré" : "Accès à revoir sous 7 jours",
      count: Number(["EXPIRE", "BIENTOT"].includes(roomStatus(dataroom, new Date()))),
    },
  ].filter((t) => t.count > 0);

  function batch(kind: "hide" | "show" | "classify" | "move" | "groups", ids = selected, section = destination) {
    startTransition(async () => {
      try {
        await batchRoomDocuments(societyId, dataroom.id, {
          ids,
          kind,
          section,
          groups: bulkGroup ? [bulkGroup] : undefined,
        });
        selectDocs([]);
        setAssistant("");
        toast.success("Pièces mises à jour");
      } catch {
        toast.error("Vérifiez votre sélection et réessayez (100 pièces maximum).");
      }
    });
  }
  const folders = [
    ...new Set([
      ...template.sections,
      ...sections.flatMap((s) =>
        s.split("/").map((_, i) =>
          s
            .split("/")
            .slice(0, i + 1)
            .join("/"),
        ),
      ),
    ]),
  ].sort((a, b) => a.localeCompare(b, "fr"));
  const duplicateNames = new Set<string>();
  const seen = new Set<string>();
  for (const d of dataroom.documents) {
    const name = d.document.fileName.toLowerCase();
    if (seen.has(name)) duplicateNames.add(name);
    seen.add(name);
  }
  function exportRoom(zip = false) {
    startTransition(async () => {
      try {
        const rows = roomIndex(
          dataroom.documents.filter((d) => canList(d, audience || undefined)),
          (d) => d.section || roomCategory(d.document.category),
        );
        const stamp = new Date().toISOString();
        const csv = exportIndex([
          ["Date UTC", "Dossier", "Public", "N°", "Section", "Fichier", "Version", "Accès"],
          ...rows.map(({ index, section, item: d }) => [
            stamp,
            dataroom.name,
            audience || "Lien général",
            index,
            section,
            d.document.fileName,
            String(d.document.versionNumber),
            dataroom.allowDownload &&
            d.allowDownload !== false &&
            (!audience || recipients.find((g) => g.id === audience)?.permission === "VIEW_DOWNLOAD")
              ? "Fichier"
              : "Fiche",
          ]),
        ]);
        let blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
        if (zip) {
          const JSZip = (await import("jszip")).default;
          const archive = new JSZip();
          archive.file("index.csv", csv);
          const safe = (s: string) =>
            s
              .replace(/[^a-zA-Z0-9À-ÿ ._-]/g, "_")
              .replace(/\.{2,}/g, "_")
              .trim() || "Documents";
          let size = 0;
          for (const row of rows) {
            const d = row.item.document;
            if (!d.storagePath || !d.fileSize || (size += d.fileSize) > 80000000) throw Error();
            const r = await fetch(documentFileHref(d, { download: true }));
            if (!r.ok || r.redirected) throw Error();
            archive.file(
              row.section.split("/").map(safe).join("/") + "/" + row.index + " " + safe(d.fileName),
              await r.blob(),
            );
          }
          blob = await archive.generateAsync({ type: "blob" });
        }
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "index-" + stamp.slice(0, 10) + (zip ? ".zip" : ".csv");
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      } catch {
        toast.error("Export interrompu. Vérifiez la disponibilité des fichiers et la limite de 80 Mo.");
      }
    });
  }
  function copyLink() {
    if (!shareUrl) return;
    navigator.clipboard.writeText(shareUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    toast.success("Lien copié");
  }

  function handleUpdate() {
    startTransition(async () => {
      const result = await updateDataroom(societyId, dataroom.id, {
        name: editName.trim(),
        description: editDesc.trim() || null,
        purpose:
          editPurpose === NO_PURPOSE_VALUE
            ? null
            : (editPurpose as "VENTE" | "AUDIT" | "FINANCEMENT" | "DUE_DILIGENCE" | "AUTRE"),
        // Champ vide = mot de passe conservé ; retrait seulement sur demande explicite.
        password: dataroomPasswordUpdate(editPassword, editRemovePassword),
        expiresAt: editExpires || null,
        recipientEmail: editRecipientEmail.trim() || null,
        recipientName: editRecipientName.trim() || null,
        accessMode: editAccessMode,
        allowDownload: editAllowDownload,
        allowPrint: editAllowPrint,
        watermarkEnabled: editWatermarkEnabled,
        ndaRequired: editNdaRequired,
      });
      if (result.success) {
        toast.success("Dataroom mise à jour");
        setEditOpen(false);
        setEditPassword("");
        setEditRemovePassword(false);
      } else {
        toast.error(result.error ?? "Erreur");
      }
    });
  }

  // A269 : mise à jour d'un seul élément ; la réponse du serveur (checklist à jour, avec les
  // coches des autres utilisateurs) remplace l'état local.
  function handleChecklistToggle(itemId: string, done: boolean) {
    const previous = detailChecklist;
    setDetailChecklist(previous.map((item) => (item.id === itemId ? { ...item, done } : item)));
    startTransition(async () => {
      const result = await setDataroomChecklistItem(societyId, dataroom.id, itemId, done);
      if (result.success && result.data) {
        setDetailChecklist(result.data.checklist);
      } else {
        setDetailChecklist(previous);
        toast.error(result.error ?? "Erreur");
      }
    });
  }

  function handleActivate() {
    startTransition(async () => {
      const result = await activateDataroom(societyId, dataroom.id);
      if (result.success) {
        toast.success("Dataroom activée — le lien de partage est maintenant disponible");
      } else {
        toast.error(result.error ?? "Erreur");
      }
    });
  }

  const confirm = useConfirm();
  async function handleArchive() {
    if (
      !(await confirm({
        title: "Archiver cette dataroom ?",
        description: "Le lien de partage sera désactivé.",
        confirmLabel: "Archiver",
      }))
    )
      return;
    startTransition(async () => {
      const result = await archiveDataroom(societyId, dataroom.id);
      if (result.success) {
        toast.success("Dataroom archivée");
      } else {
        toast.error(result.error ?? "Erreur");
      }
    });
  }

  async function handleDelete() {
    if (
      !(await confirm({
        title: "Supprimer définitivement cette dataroom ?",
        confirmLabel: "Supprimer",
        destructive: true,
      }))
    )
      return;
    startTransition(async () => {
      const result = await deleteDataroom(societyId, dataroom.id);
      if (result.success) {
        toast.success("Dataroom supprimée");
        router.push("/dataroom");
      } else {
        toast.error(result.error ?? "Erreur");
      }
    });
  }

  function handleAddDoc() {
    if (!selectedDocId) return;
    startTransition(async () => {
      const result = await addDocumentsToDataroom(societyId, dataroom.id, [selectedDocId], true);
      if (result.success) {
        toast.success(result.data?.added === 0 ? "Document déjà présent" : "Pièce ajoutée en mode masqué");
        setAddDocOpen(false);
        setSelectedDocId("");
      } else {
        toast.error(result.error ?? "Erreur");
      }
    });
  }

  async function handleRemoveDoc(documentId: string) {
    if (
      !(await confirm({
        title: "Retirer ce document de la dataroom ?",
        description: "Le document reste disponible dans la GED.",
        confirmLabel: "Retirer",
      }))
    )
      return;
    startTransition(async () => {
      const result = await removeDocumentFromDataroom(societyId, dataroom.id, documentId);
      if (result.success) {
        toast.success("Document retiré");
      } else {
        toast.error(result.error ?? "Erreur");
      }
    });
  }

  function handleReorder(documentId: string, direction: "up" | "down") {
    startTransition(async () => {
      const result = await reorderDocument(societyId, dataroom.id, documentId, direction);
      if (!result.success) toast.error(result.error ?? "Erreur");
    });
  }

  function openDocumentSettings(doc: DataroomFull["documents"][number]) {
    setSettingsDoc(doc);
    setDocAccessLevel(doc.accessLevel === "VISIBLE" || doc.accessLevel === "HIDDEN" ? doc.accessLevel : "INHERIT");
    setDocAllowDownload(doc.allowDownload === null ? "INHERIT" : doc.allowDownload ? "ALLOW" : "BLOCK");
    setDocWatermark(doc.watermarkEnabled === null ? "INHERIT" : doc.watermarkEnabled ? "ON" : "OFF");
    setDocGroups(Array.isArray(doc.visibleToGroups) ? doc.visibleToGroups : []);
    setDocSection(doc.section ?? "");
    setDocSettingsOpen(true);
  }

  function handleSaveDocumentSettings() {
    if (!settingsDoc) return;
    startTransition(async () => {
      const result = await updateDataroomDocumentSettings(societyId, dataroom.id, settingsDoc.document.id, {
        accessLevel: docAccessLevel,
        allowDownload: docAllowDownload === "INHERIT" ? null : docAllowDownload === "ALLOW",
        watermarkEnabled: docWatermark === "INHERIT" ? null : docWatermark === "ON",
        visibleToGroups: docGroups,
        section: docSection.trim() || null,
      });
      if (result.success) {
        toast.success("Permissions document mises à jour");
        setDocSettingsOpen(false);
      } else {
        toast.error(result.error ?? "Erreur");
      }
    });
  }

  function handleAddQuestion() {
    startTransition(async () => {
      const result = await addDataroomQuestion(societyId, dataroom.id, {
        question: qnaQuestion,
        category: qnaCategory,
        askedBy: "Interne",
        invitationId: requestTo || undefined,
      });
      if (result.success) {
        toast.success("Question ajoutée");
        setQnaQuestion("");
        setRequestTo("");
      } else {
        toast.error(result.error ?? "Erreur");
      }
    });
  }

  function handleAnswerQuestion(questionId: string) {
    startTransition(async () => {
      const result = await answerDataroomQuestion(societyId, dataroom.id, questionId, answerText);
      if (result.success) {
        toast.success("Réponse enregistrée");
        setAnsweringQuestionId(null);
        setAnswerText("");
      } else {
        toast.error(result.error ?? "Erreur");
      }
    });
  }

  function handleSaveBranding() {
    startTransition(async () => {
      const result = await updateDataroom(societyId, dataroom.id, {
        branding: {
          logoUrl: brandingLogoUrl.trim() || undefined,
          accentColor: brandingAccentColor.trim() || undefined,
          welcomeTitle: brandingTitle.trim() || undefined,
          welcomeMessage: brandingMessage.trim() || undefined,
        },
      });
      if (result.success) toast.success("Accueil des invités mis à jour");
      else toast.error(result.error ?? "Erreur");
    });
  }

  function handleSaveReportSettings() {
    startTransition(async () => {
      const result = await updateDataroomReportSettings(societyId, dataroom.id, {
        enabled: reportEnabled,
        frequency: reportFrequency,
        recipients: reportRecipients.trim(),
      });
      if (result.success) toast.success("Rapports programmés mis à jour");
      else toast.error(result.error ?? "Erreur");
    });
  }

  return (
    <div className="space-y-6">
      {/* En-tête */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-4">
        <Button asChild variant="ghost" size="sm">
          <Link href="/dataroom">
            <ArrowLeft className="h-4 w-4 mr-1" />
            Retour
          </Link>
        </Button>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight truncate">{dataroom.name}</h1>
            <DataroomStatusBadge status={expired && dataroom.status === "ACTIF" ? "EXPIRE" : dataroom.status} />
          </div>
          {dataroom.description && <p className="text-sm text-muted-foreground mt-1">{dataroom.description}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {process.env.NEXT_PUBLIC_TRANSFER_MENU === "on" && <Button asChild size="sm" variant="outline">
            <Link href={"/transferts?room=" + encodeURIComponent(dataroom.id)}>Envoyer des pièces</Link>
          </Button>}
          <Button size="sm" onClick={() => setTab("partage")}>
            <Users className="size-4" />
            Inviter
          </Button>
          <Dialog open={editOpen} onOpenChange={setEditOpen}>
            <DialogTrigger asChild>
              <Button variant="outline" size="sm">
                Modifier
              </Button>
            </DialogTrigger>
            <DialogContent className="max-w-lg max-h-[90vh] overflow-auto">
              <DialogHeader>
                <DialogTitle>Modifier la dataroom</DialogTitle>
                <DialogDescription>Mettez à jour les informations de la dataroom.</DialogDescription>
              </DialogHeader>
              <div className="space-y-3">
                <div>
                  <Label>Nom *</Label>
                  <Input value={editName} onChange={(e) => setEditName(e.target.value)} />
                </div>
                <div>
                  <Label>Description</Label>
                  <Textarea value={editDesc} onChange={(e) => setEditDesc(e.target.value)} rows={2} />
                </div>
                <div>
                  <Label>Objectif</Label>
                  <Select value={editPurpose} onValueChange={setEditPurpose}>
                    <SelectTrigger>
                      <SelectValue placeholder="Sélectionner un objectif..." />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_PURPOSE_VALUE}>Aucun</SelectItem>
                      {PURPOSE_OPTIONS.map((o) => (
                        <SelectItem key={o.value} value={o.value}>
                          {o.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label>Email destinataire</Label>
                    <Input
                      type="email"
                      value={editRecipientEmail}
                      onChange={(e) => setEditRecipientEmail(e.target.value)}
                      placeholder="contact@exemple.com"
                    />
                  </div>
                  <div>
                    <Label>Nom destinataire</Label>
                    <Input
                      value={editRecipientName}
                      onChange={(e) => setEditRecipientName(e.target.value)}
                      placeholder="Jean Dupont"
                    />
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  Le destinataire reçoit un email à chaque ajout de document.
                </p>
                <div>
                  <Label>Mot de passe</Label>
                  <Input
                    type="password"
                    value={editPassword}
                    onChange={(e) => setEditPassword(e.target.value)}
                    placeholder={
                      dataroom.hasPassword ? "Laisser vide pour conserver" : "12 caractères minimum pour activer"
                    }
                    disabled={editRemovePassword}
                  />
                  {dataroom.hasPassword && dataroom.status !== "ACTIF" && (
                    <label className="mt-2 flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={editRemovePassword}
                        onCheckedChange={(checked) => setEditRemovePassword(checked === true)}
                      />
                      Retirer le mot de passe avant de préparer un nouveau partage
                    </label>
                  )}
                </div>
                <div>
                  <Label>Date d'expiration obligatoire pour activer</Label>
                  <Input type="date" value={editExpires} onChange={(e) => setEditExpires(e.target.value)} />
                </div>
                <div>
                  <Label>Mode d'accès</Label>
                  <Select
                    value={editAccessMode}
                    onValueChange={(value) => setEditAccessMode(value as "LINK" | "EMAIL_REQUIRED")}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="LINK">Lien simple</SelectItem>
                      <SelectItem value="EMAIL_REQUIRED">Email visiteur obligatoire</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {[
                    { label: "Téléchargement autorisé", checked: editAllowDownload, onChange: setEditAllowDownload },
                    { label: "Impression autorisée", checked: editAllowPrint, onChange: setEditAllowPrint },
                    { label: "Filigrane dynamique", checked: editWatermarkEnabled, onChange: setEditWatermarkEnabled },
                    {
                      label: "Signature électronique de confidentialité (Business ou Enterprise)",
                      checked: editNdaRequired,
                      onChange: setEditNdaRequired,
                    },
                  ].map((option) => (
                    <label key={option.label} className="flex items-center gap-2 rounded-md border p-2 text-sm">
                      <Checkbox
                        disabled={tier==="PRO"&&!dataroom.ndaRequired&&option.label.startsWith("Signature")} checked={option.checked}
                        onCheckedChange={(checked) => option.onChange(checked === true)}
                      />
                      {option.label}
                    </label>
                  ))}
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setEditOpen(false)}>
                  Annuler
                </Button>
                <Button onClick={handleUpdate} disabled={pending}>
                  Enregistrer
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          {dataroom.status === "BROUILLON" && (
            <Button size="sm" onClick={handleActivate} disabled={pending || Boolean(expired)}>
              <Send className="h-4 w-4 mr-1" />
              Activer
            </Button>
          )}
          {dataroom.status === "ACTIF" && (
            <Button variant="outline" size="sm" onClick={handleArchive} disabled={pending}>
              <Archive className="h-4 w-4 mr-1" />
              Archiver
            </Button>
          )}
          {(dataroom.status === "BROUILLON" || dataroom.status === "ARCHIVE") && (
            <Button variant="destructive" size="sm" onClick={handleDelete} disabled={pending}>
              <Trash2 className="h-4 w-4 mr-1" />
              Supprimer
            </Button>
          )}
        </div>
      </div>

      <nav aria-label="Sections de la dataroom" className="flex gap-1 overflow-x-auto border-b lg:flex-wrap">
        {(
          [
            ["home", "Vue d’ensemble", BarChart3],
            ["pieces", "Documents", FileText],
            ["partage", "Accès", Users],
            ["questions", "Questions", MessageSquare],
            ["confidentialite", "Signatures", ShieldCheck],
            ["droits", "Publication et droits", Lock],
            ["pilotage", "Pilotage", ListChecks],
            ["finance", "Investissement", BarChart3],
            ["reports", "Rapports", Calendar],
            ["cloture", "Clôture", Archive],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            aria-current={tab === id ? "page" : undefined}
            className={
              "flex shrink-0 items-center gap-2 border-b-2 px-4 py-3 text-sm font-medium " +
              (tab === id ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:bg-muted")
            }
          >
            <Icon className="size-4" />
            {label}
          </button>
        ))}
      </nav>
      {(["droits","pilotage","finance"].includes(tab)&&tier==="PRO"||tab==="finance"&&tier==="BUSINESS")&&<div className="rounded-xl border bg-card p-5"><h2 className="font-semibold">Dataroom {tab==="finance"?"Enterprise":"Business"}</h2><p className="my-2 text-sm">{tab==="finance"?"Préparez vos dossiers investisseurs et bancaires et comparez les offres.":"Activez la lecture protégée, les permissions avancées et le suivi des participants."}</p><Link className="text-sm text-primary underline" href="/pricing#dataroom">Comparer les formules</Link></div>}
      {tab==="confidentialite"&&<DataroomSignatures societyId={societyId} dataroomId={dataroom.id}/>}
      {tier!=="PRO"&&tab==="droits"&&<DataroomVision societyId={societyId} dataroomId={dataroom.id}/>}
      {tier!=="PRO"&&tab==="pilotage"&&<RoomOperations societyId={societyId} room={dataroom} tier={tier}/>}
      {tier==="ENTERPRISE"&&tab==="finance"&&<InvestmentDesk societyId={societyId} dataroomId={dataroom.id} brochure={{name:dataroom.name,heading:initialBranding.welcomeTitle,color:initialBranding.accentColor}}/>}
      {tab==="cloture"&&<ClosingDesk room={dataroom} societyId={societyId}/>}
      {tab === "home" && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              [checklistScore + "%", "Préparation", "home"],
              [indexed.length, "Documents", "pieces"],
              [
                dataroom.invitations.filter((i) => !i.revokedAt && i.expiresAt > new Date()).length,
                "Invitations en cours",
                "partage",
              ],
              [totalAccesses, "Consultations", "reports"],
            ].map(([value, label, id]) => (
              <button
                key={label}
                onClick={() =>
                  id === "home" ? document.getElementById("preparation")?.scrollIntoView() : setTab(String(id))
                }
                className="rounded-xl border bg-card p-5 text-left hover:border-primary"
              >
                <strong className="block text-3xl tracking-tight">{value}</strong>
                <span className="text-sm text-muted-foreground">{label}</span>
              </button>
            ))}
          </div>
          <section className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4">
            <h2 className="font-semibold">À traiter</h2>
            {!tasks.length && <span className="text-sm text-muted-foreground">Aucun point en attente.</span>}
            {tasks.map((task) => (
              <button
                key={task.target}
                onClick={() =>
                  task.target === "preparation"
                    ? document.getElementById("preparation")?.scrollIntoView()
                    : setTab(task.target)
                }
                className="rounded-lg border px-3 py-2 text-sm hover:border-primary"
              >
                <strong className="mr-2 text-primary">{task.count}</strong>
                {task.title} →
              </button>
            ))}
          </section>
          <details className="rounded-xl border bg-card p-5 text-sm">
            <summary className="cursor-pointer font-semibold">
              Assistant IA · Détecter les pièces manquantes ou interroger le dossier
            </summary>
            <p className="my-3 text-muted-foreground">
              L’analyse utilise la checklist, les noms, catégories, tags et résumés GED, y compris les pièces masquées.
              Une unité IA par demande, jusqu’à 200 pièces. Les réponses restent à vérifier.
            </p>
            <div className="flex flex-wrap gap-2">
              <Input
                className="min-w-52 flex-1"
                maxLength={1500}
                aria-label="Question sur le dossier"
                placeholder="Laissez vide pour vérifier la checklist…"
                value={inventoryQuestion}
                onChange={(e) => setInventoryQuestion(e.target.value)}
              />
              <Button
                disabled={reviewing || !indexed.length}
                onClick={() =>
                  startReview(async () => {
                    setReview("");
                    try {
                      const r = await reviewRoom(societyId, dataroom.id, inventoryQuestion);
                      setReview(r.answer ?? r.error ?? "Analyse indisponible");
                    } catch {
                      setReview("Analyse interrompue. La checklist est inchangée.");
                    }
                  })
                }
              >
                {inventoryQuestion.trim() ? "Interroger le dossier" : "Vérifier les pièces"}
              </Button>
            </div>
            <p role="status" className="mt-3 whitespace-pre-wrap">
              {reviewing ? "Analyse en cours…" : review}
            </p>
          </details>
          <div id="preparation" className="grid scroll-mt-36 gap-4 lg:grid-cols-3">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <ListChecks className="h-4 w-4" />
                  Préparation
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div>
                  <div className="mb-2 flex items-center justify-between text-sm">
                    <span className="text-muted-foreground">{template.label}</span>
                    <span className="font-semibold">{checklistScore}%</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-muted">
                    <div className="h-full bg-primary" style={{ width: `${checklistScore}%` }} />
                  </div>
                </div>
                <div className="space-y-2">
                  {detailChecklist.length === 0 ? (
                    <p className="text-sm text-muted-foreground">Aucune checklist sur ce modèle.</p>
                  ) : (
                    detailChecklist.map((item) => (
                      <label key={item.id} className="flex items-start gap-2 text-sm">
                        <Checkbox
                          checked={item.done === true}
                          onCheckedChange={(checked) => handleChecklistToggle(item.id, checked === true)}
                          disabled={pending}
                        />
                        <span className={item.done ? "text-muted-foreground line-through" : ""}>
                          {item.label}
                          {item.required && " · Obligatoire"}
                          <span className="ml-1 text-xs text-muted-foreground">· {item.section}</span>
                          {!item.done && (
                            <small className="block text-muted-foreground">
                              {indexed.some(
                                (r) => r.section === item.section || r.item.document.suggestedSection === item.section,
                              )
                                ? "Section alimentée, à vérifier"
                                : "Aucune pièce repérée dans cette section"}
                            </small>
                          )}
                        </span>
                      </label>
                    ))
                  )}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <ShieldCheck className="h-4 w-4" />
                  Sécurité
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Accès</span>
                  <Badge variant="outline">
                    {dataroom.accessMode === "EMAIL_REQUIRED" ? "Email requis" : "Lien simple"}
                  </Badge>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Téléchargement</span>
                  <Badge variant={dataroom.allowDownload ? "default" : "secondary"}>
                    {dataroom.allowDownload ? "Autorisé" : "Bloqué"}
                  </Badge>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Impression</span>
                  <Badge variant={dataroom.allowPrint ? "default" : "secondary"}>
                    {dataroom.allowPrint ? "Autorisée" : "Bloquée"}
                  </Badge>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Filigrane</span>
                  <Badge variant={dataroom.watermarkEnabled ? "default" : "secondary"}>
                    {dataroom.watermarkEnabled ? "Actif" : "Inactif"}
                  </Badge>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Confidentialité</span>
                  <Badge variant={dataroom.docuSignEnabled||dataroom.ndaRequired ? "default" : "secondary"}>
                    {dataroom.docuSignEnabled?"DocuSign selon les groupes":dataroom.ndaRequired ? "Signature requise" : "Sans accord"}
                  </Badge>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Users className="h-4 w-4" />
                  Groupes
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {groups.map((group) => (
                  <div key={group.id} className="flex items-center justify-between gap-3 text-sm">
                    <span className="truncate">{group.name}</span>
                    <Badge variant="outline" className="shrink-0">
                      {PERMISSION_LABELS[group.permission]}
                    </Badge>
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>

          {/* Informations */}
          <Card>
            <CardContent className="pt-4 flex flex-wrap gap-x-6 gap-y-2 text-xs text-muted-foreground">
              <span>Créée le {formatDate(dataroom.createdAt)}</span>
              {dataroom.creator && <span>Par {dataroom.creator.name ?? dataroom.creator.email}</span>}
              {dataroom.purpose && <span>Objectif : {getPurposeLabel(dataroom.purpose)}</span>}
              {dataroom.hasPassword && (
                <span className="flex items-center gap-1">
                  <Lock className="h-3 w-3" />
                  Protégée par mot de passe
                </span>
              )}
              {dataroom.expiresAt && (
                <span className="flex items-center gap-1">
                  <Calendar className="h-3 w-3" />
                  Expire le {formatDate(dataroom.expiresAt)}
                </span>
              )}
              {dataroom.lastAccessedAt && <span>Dernier accès : {formatDate(dataroom.lastAccessedAt)}</span>}
            </CardContent>
          </Card>
        </>
      )}
      {tab === "partage" && (
        <>
          <Invitations room={dataroom} societyId={societyId} />
          {!dataroom.invitationsOnly && (
            <>
              {" "}
              <div id="partage" className="grid scroll-mt-36 gap-4 md:grid-cols-3">
                <Card>
                  <CardContent className="pt-4">
                    <div className="flex items-center gap-3">
                      <FileText className="h-8 w-8 text-muted-foreground" />
                      <div>
                        <p className="text-2xl font-bold">{dataroom._count.documents}</p>
                        <p className="text-xs text-muted-foreground">Documents</p>
                      </div>
                    </div>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="pt-4">
                    <div className="flex items-center gap-3">
                      <Eye className="h-8 w-8 text-muted-foreground" />
                      <div>
                        <p className="text-2xl font-bold">{dataroom.accessCount}</p>
                        <p className="text-xs text-muted-foreground">Accès total</p>
                      </div>
                    </div>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="pt-4">
                    {shareUrl ? (
                      <div className="space-y-2">
                        <p className="text-xs font-medium text-muted-foreground">Lien de partage</p>
                        <p className="text-xs text-warning">Copiez-le maintenant : il ne sera plus affiché.</p>
                        <div className="flex gap-1">
                          <Input value={shareUrl} readOnly className="text-xs h-8" />
                          <Button
                            aria-label="Copier le lien de partage"
                            variant="outline"
                            size="sm"
                            className="h-8 shrink-0"
                            onClick={copyLink}
                          >
                            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                          </Button>
                          <Button
                            asChild
                            aria-label="Ouvrir le lien de partage dans un nouvel onglet"
                            variant="outline"
                            size="sm"
                            className="h-8 shrink-0"
                          >
                            <a href={shareUrl} target="_blank" rel="noopener noreferrer">
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          </Button>
                        </div>
                      </div>
                    ) : shareable ? (
                      <div className="space-y-2">
                        <p className="text-xs font-medium text-muted-foreground">Lien de partage</p>
                        <p className="text-xs text-muted-foreground">
                          Pour votre sécurité, le lien n&apos;est affiché qu&apos;à sa génération.
                        </p>
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-8"
                          onClick={renewShareLink}
                          disabled={renewingLink}
                        >
                          <Share2 className="h-3.5 w-3.5 mr-1" />
                          Générer un nouveau lien
                        </Button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-3">
                        <Share2 className="h-8 w-8 text-muted-foreground" />
                        <div>
                          <p className="text-sm font-medium">{expired ? "Date de partage dépassée" : "Lien inactif"}</p>
                          {!expired && (
                            <p className="text-xs text-muted-foreground">
                              Une fois la dataroom activée, cliquez sur « Générer un nouveau lien » pour obtenir le lien
                              à transmettre.
                            </p>
                          )}
                          <p className="text-xs text-muted-foreground">
                            {expired
                              ? "Modifiez la date d’expiration pour partager ce dossier."
                              : "Activez la dataroom pour partager son lien."}
                          </p>
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </div>
            </>
          )}
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Palette className="h-4 w-4" />
                  Accueil des invités
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid grid-cols-[1fr_92px] gap-2">
                  <Input
                    value={brandingLogoUrl}
                    onChange={(e) => setBrandingLogoUrl(e.target.value)}
                    placeholder="URL logo externe"
                  />
                  <Input
                    value={brandingAccentColor}
                    onChange={(e) => setBrandingAccentColor(e.target.value)}
                    placeholder="#1B4F8A"
                  />
                </div>
                <Input
                  value={brandingTitle}
                  onChange={(e) => setBrandingTitle(e.target.value)}
                  placeholder="Titre d'accueil personnalisé"
                />
                <Textarea
                  value={brandingMessage}
                  onChange={(e) => setBrandingMessage(e.target.value)}
                  rows={2}
                  placeholder="Message visible sur la page externe"
                />
                <Button size="sm" onClick={handleSaveBranding} disabled={pending}>
                  Enregistrer l’accueil
                </Button>
              </CardContent>
            </Card>
          </div>{" "}
          {/* Destinataire externe */}
          {(dataroom.recipientEmail || dataroom.recipientName) && (
            <Card>
              <CardContent className="pt-4 flex items-center gap-4 text-sm">
                <div className="flex items-center gap-2 text-muted-foreground">
                  <User className="h-4 w-4 shrink-0" />
                  <span>{dataroom.recipientName ?? "Destinataire"}</span>
                </div>
                {dataroom.recipientEmail && (
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <Mail className="h-4 w-4 shrink-0" />
                    <span>{dataroom.recipientEmail}</span>
                  </div>
                )}
                <p className="text-xs text-muted-foreground ml-auto">Notifié à chaque ajout de document</p>
              </CardContent>
            </Card>
          )}
        </>
      )}
      {tab === "pieces" && (
        <>
          <PrepareRoom societyId={societyId} id={dataroom.id} />
          <FolderTree societyId={societyId} dataroomId={dataroom.id}/>
          {canReview&&tier==="ENTERPRISE"&&<SellerReview societyId={societyId} dataroomId={dataroom.id}/>}
          <Dialog
            open={!!aiDoc}
            onOpenChange={(v) => {
              if (!v) setAssistant("");
            }}
          >
            <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-4xl">
              <DialogHeader>
                <DialogTitle>Assistant documentaire</DialogTitle>
                <DialogDescription>{aiDoc?.fileName}</DialogDescription>
              </DialogHeader>
              {aiDoc && (
                <RoomAssistant
                  key={aiDoc.id}
                  room={dataroom}
                  societyId={societyId}
                  doc={aiDoc}
                  move={(folder) => batch("move", [aiDoc.id], folder)}
                />
              )}
            </DialogContent>
          </Dialog>
          {/* Documents */}
          <Card id="pieces" className="scroll-mt-36">
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-lg">
                Index interne des pièces · {visibleRows.length} / {indexed.length}
              </CardTitle>
              <Dialog open={addDocOpen} onOpenChange={setAddDocOpen}>
                <DialogTrigger asChild>
                  <Button size="sm">
                    <Plus className="h-4 w-4 mr-1" />
                    Ajouter un document
                  </Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Ajouter un document</DialogTitle>
                    <DialogDescription>La pièce sera masquée jusqu’à sa publication.</DialogDescription>
                  </DialogHeader>
                  <div>
                    <Label>Document</Label>
                    <DataroomDocumentPicker
                      societyId={societyId}
                      dataroomId={dataroom.id}
                      selectedId={selectedDocId}
                      onSelect={setSelectedDocId}
                    />
                  </div>
                  <DialogFooter>
                    <Button variant="outline" onClick={() => setAddDocOpen(false)}>
                      Annuler
                    </Button>
                    <Button onClick={handleAddDoc} disabled={pending || !selectedDocId}>
                      Ajouter
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            </CardHeader>
            <CardContent>
              <div className="mb-4 flex flex-wrap gap-2">
                {folders.map((f) => (
                  <Button
                    variant={filterSection === f ? "default" : "outline"}
                    size="sm"
                    key={f}
                    onClick={() => {
                      selectDocs([]);
                      setFilterSection(filterSection === f ? "" : f);
                    }}
                  >
                    {f} · {indexed.filter((r) => r.section === f || r.section.startsWith(f + "/")).length}
                  </Button>
                ))}
              </div>
              <div className="mb-3 flex flex-wrap gap-2">
                <Input
                  aria-label="Rechercher dans les pièces"
                  placeholder="N°, nom, section ou catégorie…"
                  className="max-w-xs"
                  value={filterText}
                  onChange={(e) => {
                    selectDocs([]);
                    setFilterText(e.target.value);
                  }}
                />
                <Button
                  disabled={pending || filterText.trim().length < 2}
                  variant="outline"
                  onClick={() =>
                    startTransition(async () => {
                      try {
                        setMatches({
                          query: filterText,
                          ids: await searchRoomContent(societyId, dataroom.id, filterText),
                        });
                      } catch {
                        toast.error("Recherche indisponible");
                      }
                    })
                  }
                >
                  Inclure le contenu
                </Button>
                <select
                  className="max-w-full rounded-md border bg-background px-2 text-sm"
                  aria-label="Section"
                  value={filterSection}
                  onChange={(e) => {
                    selectDocs([]);
                    setFilterSection(e.target.value);
                  }}
                >
                  <option value="">Toutes les sections</option>
                  {folders.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
                <select
                  className="rounded-md border bg-background px-2 text-sm"
                  aria-label="Visibilité"
                  value={filterAccess}
                  onChange={(e) => {
                    selectDocs([]);
                    setFilterAccess(e.target.value);
                  }}
                >
                  <option value="">Toutes les pièces</option>
                  <option value="hidden">Masquées</option>
                  <option value="shown">Non masquées</option>
                </select>
                {filtered && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setFilterSection("");
                      setFilterAccess("");
                      setFilterText("");
                    }}
                  >
                    Réinitialiser
                  </Button>
                )}
              </div>
              {selected.length > 0 && (
                <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-muted p-3 text-sm">
                  <strong>{selected.length} sélectionnées</strong>
                  <Input
                    className="max-w-48"
                    placeholder="Dossier/Sous-dossier"
                    value={destination}
                    onChange={(e) => setDestination(e.target.value)}
                  />
                  <Button size="sm" disabled={pending || !destination.trim()} onClick={() => batch("move")}>
                    Déplacer
                  </Button>
                  <Button size="sm" variant="outline" disabled={pending} onClick={() => batch("classify")}>
                    Classer par catégorie et tags IA
                  </Button>
                  <Button size="sm" variant="outline" disabled={pending} onClick={() => batch("hide")}>
                    Masquer
                  </Button>
                  <Button
                    size="sm"
                    disabled={pending}
                    onClick={async () => {
                      if (
                        await confirm({
                          title: "Rendre visibles les pièces sélectionnées selon leurs droits ?",
                          confirmLabel: "Publier",
                        })
                      )
                        batch("show");
                    }}
                  >
                    Publier
                  </Button>
                  <select
                    aria-label="Limiter au groupe"
                    className="rounded border bg-background p-2"
                    value={bulkGroup}
                    onChange={(e) => setBulkGroup(e.target.value)}
                  >
                    <option value="">Choisir un groupe</option>
                    {recipients.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                  <Button size="sm" disabled={pending || !bulkGroup} onClick={() => batch("groups")}>
                    Limiter à ce groupe
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => selectDocs([])}>
                    Annuler
                  </Button>
                </div>
              )}
              {visibleRows.length === 0 ? (
                <div className="text-center py-8">
                  <FileText className="h-10 w-10 text-muted-foreground/30 mx-auto mb-3" />
                  <p className="text-sm text-muted-foreground">
                    {filtered ? "Aucune pièce trouvée" : "Aucun document dans cette dataroom"}
                  </p>
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-8">
                        <Checkbox
                          aria-label="Sélectionner les 100 premières pièces visibles"
                          checked={visibleRows.slice(0, 100).every((r) => selected.includes(r.item.document.id))}
                          onCheckedChange={(v) =>
                            selectDocs(v ? visibleRows.slice(0, 100).map((r) => r.item.document.id) : [])
                          }
                        />{" "}
                        #
                      </TableHead>
                      <TableHead>Nom</TableHead>
                      <TableHead className="hidden sm:table-cell">Catégorie</TableHead>
                      <TableHead className="hidden md:table-cell">Taille</TableHead>
                      <TableHead className="w-32">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleRows.map(({ item: dd, position: i, index, section }) => (
                      <TableRow key={dd.id}>
                        <TableCell className="text-muted-foreground">
                          <Checkbox
                            aria-label={"Sélectionner " + dd.document.fileName}
                            checked={selected.includes(dd.document.id)}
                            onCheckedChange={(v) =>
                              selectDocs(
                                v ? [...selected, dd.document.id] : selected.filter((id) => id !== dd.document.id),
                              )
                            }
                          />{" "}
                          {index}
                        </TableCell>
                        <TableCell className="font-medium">
                          <span className="block text-xs text-muted-foreground">{section}</span>
                          {dd.document.fileName} · v{dd.document.versionNumber}
                          {duplicateNames.has(dd.document.fileName.toLowerCase()) && (
                            <Badge variant="outline">Même nom</Badge>
                          )}
                          {dd.document.expiresAt && dd.document.expiresAt < new Date() && (
                            <Badge variant="outline">Expirée</Badge>
                          )}
                          {!canList(dd) && dd.accessLevel !== "HIDDEN" && (
                            <Badge variant="outline">Groupes limités</Badge>
                          )}
                          <Button size="sm" variant="ghost" onClick={() => setAssistant(dd.document.id)}>
                            Aperçu et IA
                          </Button>
                          <span className="block text-xs text-muted-foreground">
                            {dd.accessLevel === "HIDDEN"
                              ? "Masquée"
                              : dataroom.allowDownload && dd.allowDownload !== false
                                ? "Téléchargement autorisé"
                                : "Fiche uniquement"}
                          </span>
                        </TableCell>
                        <TableCell className="hidden sm:table-cell text-xs text-muted-foreground">
                          {roomCategory(dd.document.category)}
                        </TableCell>
                        <TableCell className="hidden md:table-cell text-xs text-muted-foreground">
                          {formatFileSize(dd.document.fileSize)}
                        </TableCell>
                        <TableCell>
                          <div className="flex gap-0.5">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              onClick={() => handleReorder(dd.document.id, "up")}
                              disabled={pending || filtered || i === 0}
                              title="Monter"
                            >
                              <ChevronUp className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              onClick={() => handleReorder(dd.document.id, "down")}
                              disabled={pending || filtered || i === dataroom.documents.length - 1}
                              title="Descendre"
                            >
                              <ChevronDown className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              asChild
                              aria-label="Ouvrir"
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              title="Ouvrir"
                            >
                              <a href={documentFileHref(dd.document)} target="_blank" rel="noopener noreferrer">
                                <ExternalLink className="h-3.5 w-3.5" />
                              </a>
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              onClick={() => openDocumentSettings(dd)}
                              disabled={pending}
                              title="Permissions"
                            >
                              <FileCog className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-destructive"
                              onClick={() => handleRemoveDoc(dd.document.id)}
                              disabled={pending}
                              title="Retirer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          <Dialog open={docSettingsOpen} onOpenChange={setDocSettingsOpen}>
            <DialogContent className="max-w-lg max-h-[90vh] overflow-auto">
              <DialogHeader>
                <DialogTitle>Permissions du document</DialogTitle>
                <DialogDescription>{settingsDoc?.document.fileName}</DialogDescription>
              </DialogHeader>
              <div className="space-y-3">
                <div>
                  <Label>Section</Label>
                  <Input
                    value={docSection}
                    onChange={(e) => setDocSection(e.target.value)}
                    placeholder="Ex : Finances"
                  />
                </div>
                <div>
                  <p className="mb-1 text-sm font-medium">Limiter aux groupes cochés</p>
                  <p className="mb-2 text-xs text-muted-foreground">
                    Sans sélection, la pièce est accessible à tous les destinataires autorisés, y compris par lien
                    général.
                  </p>
                  {recipients.map((g) => (
                    <label key={g.id} className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={docGroups.includes(g.id)}
                        onCheckedChange={(v) =>
                          setDocGroups(v ? [...docGroups, g.id] : docGroups.filter((i) => i !== g.id))
                        }
                      />
                      {g.name}
                    </label>
                  ))}
                  <Label>Visibilité externe</Label>
                  <Select
                    value={docAccessLevel}
                    onValueChange={(value) => setDocAccessLevel(value as "INHERIT" | "VISIBLE" | "HIDDEN")}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="INHERIT">Hériter de la dataroom</SelectItem>
                      <SelectItem value="VISIBLE">Forcer visible</SelectItem>
                      <SelectItem value="HIDDEN">Masquer sur le lien externe</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Téléchargement</Label>
                  <Select
                    value={docAllowDownload}
                    onValueChange={(value) => setDocAllowDownload(value as "INHERIT" | "ALLOW" | "BLOCK")}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="INHERIT">Hériter de la dataroom</SelectItem>
                      <SelectItem value="ALLOW" disabled={!dataroom.allowDownload}>
                        Autoriser pour ce document
                      </SelectItem>
                      <SelectItem value="BLOCK">Bloquer pour ce document</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Filigrane</Label>
                  <Select
                    value={docWatermark}
                    onValueChange={(value) => setDocWatermark(value as "INHERIT" | "ON" | "OFF")}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="INHERIT">Hériter de la dataroom</SelectItem>
                      <SelectItem value="ON">Activer pour ce document</SelectItem>
                      <SelectItem value="OFF">Désactiver pour ce document</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setDocSettingsOpen(false)}>
                  Annuler
                </Button>
                <Button onClick={handleSaveDocumentSettings} disabled={pending}>
                  Enregistrer
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </>
      )}
      {tab === "questions" && (
        <>
          {" "}
          <Card id="questions" className="scroll-mt-36">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-lg">
                <MessageSquare className="h-5 w-5" />
                Questions et réponses
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <label className="flex gap-2 text-sm">
                <Checkbox
                  checked={dataroom.qnaEnabled}
                  disabled={pending}
                  onCheckedChange={(v) =>
                    startTransition(async () => {
                      const result = await updateDataroom(societyId, dataroom.id, { qnaEnabled: v === true });
                      if (!result.success) toast.error(result.error);
                    })
                  }
                />
                Autoriser les échanges privés avec les invités nominatifs
              </label>
              <select
                aria-label="Destinataire du point à traiter"
                className="max-w-full rounded border bg-background p-2 text-sm"
                value={requestTo}
                onChange={(e) => setRequestTo(e.target.value)}
              >
                <option value="">Point interne</option>
                {dataroom.qnaEnabled &&
                  dataroom.invitations
                    .filter(
                      (i) =>
                        !i.revokedAt &&
                        i.expiresAt > new Date() &&
                        recipients.some((g) => g.id === i.groupId && g.permission === "CONTRIBUTE"),
                    )
                    .map((i) => (
                      <option key={i.id} value={i.id}>
                        Demander une pièce à {i.email}
                      </option>
                    ))}
              </select>
              <div className="grid gap-3 md:grid-cols-[180px_1fr_auto]">
                <Select value={qnaCategory} onValueChange={setQnaCategory}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Général">Général</SelectItem>
                    <SelectItem value="Juridique">Juridique</SelectItem>
                    <SelectItem value="Financier">Financier</SelectItem>
                    <SelectItem value="Technique">Technique</SelectItem>
                    <SelectItem value="Fiscal">Fiscal</SelectItem>
                  </SelectContent>
                </Select>
                <Input
                  value={qnaQuestion}
                  onChange={(e) => setQnaQuestion(e.target.value)}
                  placeholder="Ajouter une question ou un point à traiter"
                />
                <Button onClick={handleAddQuestion} disabled={pending || qnaQuestion.trim().length < 3}>
                  {requestTo ? "Publier dans son espace" : "Ajouter"}
                </Button>
              </div>
              {qna.length === 0 ? (
                <p className="rounded-md border p-4 text-sm text-muted-foreground">Aucune question pour l'instant.</p>
              ) : (
                <div className="space-y-3">
                  {qna.map((item) => (
                    <div key={item.id} className="rounded-md border p-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="mb-2 flex items-center gap-2">
                            <StatusBadge tone={DATAROOM_QUESTION_STATUS_TONES[item.status]}>
                              {DATAROOM_QUESTION_STATUS_LABELS[item.status]}
                            </StatusBadge>
                            <Badge variant="outline">{item.category}</Badge>
                            <Badge variant="outline">
                              {item.invitationId
                                ? "Privé · " +
                                  (dataroom.invitations.find((i) => i.id === item.invitationId)?.email ?? "Invité")
                                : "Interne"}
                            </Badge>
                          </div>
                          <p className="font-medium">{item.question}</p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            Par {item.askedBy} · {formatDate(new Date(item.askedAt))}
                          </p>
                        </div>
                        {item.status === "OUVERTE" && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setAnsweringQuestionId(item.id);
                              setAnswerText("");
                            }}
                          >
                            Répondre
                          </Button>
                        )}
                      </div>
                      <details className="mt-2 text-sm">
                        <summary className="cursor-pointer">
                          Suivi interne{item.owner ? " · " + item.owner : ""}
                        </summary>
                        <form
                          className="mt-2 space-y-2"
                          onSubmit={(e) => {
                            e.preventDefault();
                            const fd = new FormData(e.currentTarget);
                            startTransition(async () => {
                              try {
                                await trackRoomQuestion(
                                  societyId,
                                  dataroom.id,
                                  item.id,
                                  String(fd.get("owner") ?? ""),
                                  String(fd.get("note") ?? ""),
                                  fd.has("closed"),
                                );
                                toast.success("Suivi enregistré");
                              } catch {
                                toast.error("Suivi non enregistré");
                              }
                            });
                          }}
                        >
                          <Input
                            name="owner"
                            defaultValue={item.owner}
                            maxLength={100}
                            placeholder="Responsable interne"
                          />
                          <Textarea
                            name="note"
                            defaultValue={item.internalNote}
                            maxLength={1500}
                            placeholder="Note interne invisible aux invités"
                          />
                          <label className="flex items-center gap-2">
                            <input type="checkbox" name="closed" defaultChecked={item.status === "CLOTUREE"} />
                            Clôturer
                          </label>
                          <Button disabled={pending} size="sm" variant="outline">
                            Enregistrer le suivi
                          </Button>
                        </form>
                      </details>
                      {item.answer && (
                        <div className="mt-3 rounded-md bg-muted p-3 text-sm">
                          <p>{item.answer}</p>
                          <p className="mt-2 text-xs text-muted-foreground">
                            Répondu par {item.answeredBy ?? "Utilisateur"}
                          </p>
                        </div>
                      )}
                      {answeringQuestionId === item.id && (
                        <div className="mt-3 space-y-2">
                          <Textarea
                            value={answerText}
                            onChange={(e) => setAnswerText(e.target.value)}
                            rows={3}
                            placeholder="Réponse"
                          />
                          <div className="flex justify-end gap-2">
                            <Button variant="outline" size="sm" onClick={() => setAnsweringQuestionId(null)}>
                              Annuler
                            </Button>
                            <Button
                              size="sm"
                              onClick={() => handleAnswerQuestion(item.id)}
                              disabled={pending || answerText.trim().length < 2}
                            >
                              {item.invitationId ? "Publier la réponse pour cet invité" : "Enregistrer"}
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}
      {tab === "reports" && (
        <>
          <section className="space-y-3 rounded-xl border bg-card p-5 text-sm">
            <h2 className="text-lg font-semibold">Accords de confidentialité signés</h2>
            {!dataroom.signatures?.length && <p className="text-muted-foreground">Aucun accord signé.</p>}
            {dataroom.signatures?.map((r) => (
              <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                <span>
                  {r.signer} · {r.email} · {new Date(r.signedAt).toLocaleString("fr-FR")}
                </span>
                <Button variant="outline" size="sm" onClick={() => downloadReceipt(r)}>
                  Télécharger le justificatif
                </Button>
              </div>
            ))}
          </section>
          <Invitations report room={dataroom} societyId={societyId} />
          <section className="space-y-3 rounded-xl border bg-card p-5 text-sm">
            <h2 className="text-lg font-semibold">Index de clôture</h2>
            <p>
              Inventaire interne par groupe. Les règles individuelles et les versions publiées sont contrôlées dans Clôture. Le ZIP interne contient les originaux, y compris
              les fiches sans téléchargement. Ne le transmettez pas aux invités.
            </p>
            <div className="flex flex-wrap gap-2">
              <select
                className="rounded border bg-background px-2"
                aria-label="Audience de l’index"
                value={audience}
                onChange={(e) => setAudience(e.target.value)}
              >
                <option value="">Lien général</option>
                {recipients.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
              <Button disabled={pending} onClick={() => exportRoom()}>
                Index CSV
              </Button>
              <Button disabled={pending} variant="outline" onClick={() => exportRoom(true)}>
                Archive ZIP interne
              </Button>
            </div>
          </section>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <BarChart3 className="h-4 w-4" />
                  Activité
                </CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-3 text-sm">
                <div className="rounded-md border p-3">
                  <p className="text-2xl font-semibold">{uniqueVisitors}</p>
                  <p className="text-xs text-muted-foreground">Visiteurs identifiés</p>
                </div>
                <div className="rounded-md border p-3">
                  <p className="text-2xl font-semibold">{accessesLast7Days}</p>
                  <p className="text-xs text-muted-foreground">Accès 7 jours (sur {totalAccesses} au total)</p>
                </div>
                <div className="rounded-md border p-3">
                  <p className="text-2xl font-semibold">{restrictedDocuments}</p>
                  <p className="text-xs text-muted-foreground">Docs restreints</p>
                </div>
                <div className="rounded-md border p-3">
                  <p className="text-2xl font-semibold">{qna.filter((item) => item.status === "OUVERTE").length}</p>
                  <p className="text-xs text-muted-foreground">Questions ouvertes</p>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Calendar className="h-4 w-4" />
                  Rapports programmés
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={reportEnabled} onCheckedChange={(checked) => setReportEnabled(checked === true)} />
                  Activer l'envoi automatique
                </label>
                <Select
                  value={reportFrequency}
                  onValueChange={(value) => setReportFrequency(value as "DAILY" | "WEEKLY" | "MONTHLY")}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="DAILY">Quotidien</SelectItem>
                    <SelectItem value="WEEKLY">Hebdomadaire</SelectItem>
                    <SelectItem value="MONTHLY">Mensuel (mois civil précédent)</SelectItem>
                  </SelectContent>
                </Select>
                <Input
                  value={reportRecipients}
                  onChange={(e) => setReportRecipients(e.target.value)}
                  placeholder="emails séparés par des virgules"
                />
                <p className="text-xs text-muted-foreground">
                  Statistiques de consultation envoyées par email chaque matin, une fois par jour, par semaine ou par
                  mois.
                  {reportFrequency === "MONTHLY"
                    ? ` ${monthlyReportScheduleNote(new Date(), initialReportSettings.lastSentPeriod)}`
                    : ""}
                  {lastReportSentAt
                    ? ` Dernier envoi : ${formatDate(lastReportSentAt)}.`
                    : " Aucun envoi pour l'instant."}
                </p>
                <Button size="sm" onClick={handleSaveReportSettings} disabled={pending}>
                  Enregistrer les rapports
                </Button>
              </CardContent>
            </Card>
          </div>

          {/* Historique des accès */}
          {dataroom.accesses.length > 0 && (
            <Card id="acces" className="scroll-mt-36">
              <CardHeader>
                <CardTitle className="text-lg">Historique des accès</CardTitle>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Visiteur</TableHead>
                      <TableHead className="hidden sm:table-cell">Email</TableHead>
                      <TableHead className="hidden md:table-cell">IP</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {dataroom.accesses.map((a) => (
                      <TableRow key={a.id}>
                        <TableCell className="text-xs">{formatDate(a.createdAt)}</TableCell>
                        <TableCell className="text-xs">{a.viewerName ?? "Anonyme"}</TableCell>
                        <TableCell className="hidden sm:table-cell text-xs">{a.viewerEmail ?? "—"}</TableCell>
                        <TableCell className="hidden md:table-cell text-xs font-mono">{a.ipAddress ?? "—"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
