"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { closingManifest, registerClosingCopy, verifyClosingCopy } from "@/actions/dataroom-closing";
import { downloadAgreement } from "@/actions/dataroom-signatures";
import { receiptText } from "@/lib/dataroom-nda";
import { exportIndex } from "@/lib/dataroom-preparation";
import { closingPath, closingTitle } from "@/lib/dataroom-closing";
import type { DataroomFull } from "@/app/(app)/dataroom/_components/dataroom-detail";

export function ClosingDesk({ societyId, room }: { societyId: string; room: DataroomFull }) {
  const [scope, setScope] = useState("buyer");
  const [invitationId, target] = useState("");
  const [pending, busy] = useState(false);
  const [message, setMessage] = useState("");
  async function archiveDigest(file: Blob) {
    if (!file.size || file.size > 85_000_000) throw Error();
    const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, "0")).join("");
  }
  async function verify(file: File) {
    busy(true);
    setMessage("Comparaison de l’empreinte de la copie…");
    try {
      const match = await verifyClosingCopy(societyId, room.id, await archiveDigest(file));
      setMessage(
        match
          ? "Copie identique à celle enregistrée le " + new Date(match).toLocaleString("fr-FR") + "."
          : "Empreinte absente du journal. Vérifiez le dossier, la date et la version de cette copie.",
      );
    } catch {
      setMessage("Contrôle indisponible. Vérifiez vos droits et la taille du ZIP.");
    } finally {
      busy(false);
    }
  }
  async function build(form: FormData) {
    busy(true);
    setMessage("Contrôle des accès…");
    try {
      const input = { scope, invitationId, selection: form.getAll("piece") };
      const { files, issued, internal, recipient } = await closingManifest(societyId, room.id, input);
      const zip = new (await import("jszip")).default();
      const rows = [["Chemin", "Octets", "SHA-256"]];
      let total = 0;
      async function add(name: string, bytes: Uint8Array) {
        total += bytes.byteLength;
        if (total > 80000000) throw Error();
        const hash = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
        const digest = Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, "0")).join("");
        rows.push([name, String(bytes.length), digest]);
        zip.file(name, bytes);
        return digest;
      }
      const text = (name: string, value: string) => add(name, new TextEncoder().encode(value));
      for (const [i, f] of files.entries()) {
        setMessage("Lecture des pièces · " + (i + 1) + " / " + files.length);
        const response = await fetch("/api/storage/view?dl=1&path=" + encodeURIComponent(f.storagePath), {
          cache: "no-store",
        });
        if (!response.ok || response.redirected) throw Error();
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length !== f.size) throw Error();
        const hash = await add(closingPath(i, f.name), bytes);
        if (f.digest && hash !== f.digest) throw Error();
      }
      if (internal) {
        await text("Dossier-interne.json", JSON.stringify({ ...internal, signatures: undefined }, null, 2));
        for (const proof of internal.signatures) await text("Accords/" + proof.id + ".txt", receiptText(proof));
        for (const proof of internal.proofs)
          for (const part of ["original", "signed", "certificate"] as const) {
            const data = await downloadAgreement(societyId, proof.id, part);
            await add(
              "Accords/" + proof.id + "-" + part + ".pdf",
              Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
            );
          }
      } else {
        const fresh = await closingManifest(societyId, room.id, input);
        if (fresh.recipient !== recipient || JSON.stringify(fresh.files) !== JSON.stringify(files)) throw Error();
      }
      const { PDFDocument, StandardFonts } = await import("pdf-lib");
      const pdf = await PDFDocument.create(),
        font = await pdf.embedFont(StandardFonts.Helvetica);
      const clean = (s: string) => s.replace(/[^ -~À-ÿ]/g, "?").slice(0, 92);
      for (let start = 0; start < files.length; start += 34) {
        const page = pdf.addPage([595, 842]);
        [
          room.name,
          closingTitle(scope) + " / " + recipient,
          issued,
          ...files.slice(start, start + 34).map((f, i) => String(i + start + 1) + "   v" + f.version + "   " + f.name),
        ].forEach((line, i) => page.drawText(clean(line), { x: 32, y: 800 - i * 21, font, size: i === 0 ? 13 : 10 }));
      }
      await add("Bordereau.pdf", await pdf.save());
      zip.file("Empreintes.csv", exportIndex(rows));
      const a = document.createElement("a");
      const archive = await zip.generateAsync({ type: "blob" });
      await registerClosingCopy(societyId, room.id, await archiveDigest(archive));
      a.href = URL.createObjectURL(archive);
      a.download = "cloture-" + scope + "-" + issued.slice(0, 10) + ".zip";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      setMessage(files.length + " pièce(s) incluses. Archive locale préparée pour " + recipient + ".");
    } catch {
      setMessage(
        "Aucune archive créée. Vérifiez la signature, les droits, la disponibilité des fichiers et la limite de 80 Mo.",
      );
    } finally {
      busy(false);
    }
  }
  return (
    <form
      className="space-y-4 rounded-xl border bg-card p-5 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        void build(new FormData(e.currentTarget));
      }}
    >
      <h2 className="text-lg font-semibold">Bordereau et archive de clôture</h2>
      <p>
        Préparez les copies externes avant d’archiver la dataroom. L’export crée un ZIP local avec bordereau PDF et
        empreintes SHA-256. Aucun envoi automatique.
      </p>
      <fieldset disabled={pending} className="space-y-4">
        <div className="flex flex-wrap gap-3">
          {["buyer", "notary", "owner"].map((x) => (
            <label key={x} className="rounded-lg border p-3">
              <input
                type="radio"
                name="scope"
                checked={scope === x}
                onChange={() => {
                  setScope(x);
                  setMessage("");
                }}
              />{" "}
              {closingTitle(x)}
            </label>
          ))}
        </div>
        {scope === "owner" ? (
          <p className="font-semibold text-destructive">
            Contient des originaux internes, y compris les pièces masquées, les échanges, les accès et les
            justificatifs. Ne jamais transmettre cette archive.
          </p>
        ) : (
          <>
            <p>
              Seules les pièces téléchargeables sans masquage ni filigrane de cette invitation active et ouverte sont
              éligibles. Les pièces protégées restent dans le portail.
            </p>
            <select
              required
              aria-label="Invitation de référence"
              className="max-w-full rounded border p-2"
              value={invitationId}
              onChange={(e) => target(e.target.value)}
            >
              <option value="">Choisir une invitation</option>
              {room.invitations
                .filter((i) => i.openedAt && !i.revokedAt)
                .map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.email} · {i.groupId} · {i.expiresAt.toLocaleDateString("fr-FR")}
                  </option>
                ))}
            </select>
            {scope === "notary" && (
              <div className="max-h-60 overflow-auto">
                {room.documents
                  .filter((d) => d.accessLevel !== "HIDDEN")
                  .map((d) => (
                    <label className="block" key={d.id}>
                      <input type="checkbox" name="piece" value={d.document.id} /> {d.document.fileName}
                    </label>
                  ))}
              </div>
            )}
          </>
        )}
        <Button disabled={pending}>Générer le ZIP · 80 Mo maximum</Button>
      </fieldset>
      <label className="block space-y-2 border-t pt-4">
        <span className="font-medium">Contrôler une copie ZIP locale</span>
        <span className="block text-muted-foreground">
          Seule son empreinte est comparée au journal de cette dataroom. Le fichier reste sur votre appareil.
        </span>
        <input
          type="file"
          className="block w-full text-sm"
          accept=".zip"
          disabled={pending}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) void verify(file);
          }}
        />
      </label>
      <p role="status">{message}</p>
    </form>
  );
}
