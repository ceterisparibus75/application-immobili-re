import Link from "next/link";
import { cookies } from "next/headers";
import { Cloud, Folder, FolderSync, ArrowRight } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { requirePageSocietyAccess } from "@/lib/active-society";
import { getOptionalSocietyActionContext } from "@/lib/action-society";
import {
  allowed,
  keyFor,
  decode,
  identity,
  categories,
  preset,
  type Category,
} from "@/lib/cloud-drive/sync";
import {
  providers,
  config,
  hash,
  type Provider,
} from "@/lib/cloud-drive/providers";
import { driveAction } from "./actions";
export const metadata = { title: "Mon Drive" };
export const maxDuration = 60;
const box = "rounded-xl border bg-card p-5 space-y-3";
const primary =
  "rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground font-medium";
const secondary =
  "rounded-lg border px-3 py-2 text-sm font-medium hover:bg-muted";
const messages: Record<string, string> = {
  failed:
    "Action interrompue. Vérifiez le compte et les autorisations, puis réessayez.",
  password: "Confirmation du mot de passe refusée.",
  host: "Ouvrez MyGestia sur son domaine de connexion configuré.",
  connected: "Compte connecté. Choisissez le dossier de cette société.",
  disconnected:
    "Connexion retirée. Les copies existantes sont conservées. Vous pouvez aussi retirer l’autorisation dans votre Drive.",
  ok: "Opération enregistrée.",
};
function Password() {
  return (
    <input
      className="w-full rounded-lg border p-2 text-sm"
      required
      name="currentPassword"
      autoComplete="current-password"
      type="password"
      aria-label="Mot de passe MyGestia"
      placeholder="Mot de passe MyGestia"
    />
  );
}
export default async function Drive({
  searchParams,
}: {
  searchParams: Promise<{ result?: string; page?: string; view?: string }>;
}) {
  const sid = await requirePageSocietyAccess(
    (await cookies()).get("active-society-id")?.value,
    { module: "documents", permission: "read" },
  );
  const ctx = await getOptionalSocietyActionContext(sid, {
    module: "documents",
    permission: "write",
    minRole: "ADMIN_SOCIETE",
  });
  const can =
    ctx &&
    (await allowed(ctx.userId, sid)
      .then(() => true)
      .catch(() => false));
  if (!ctx || !can)
    return (
      <section className={box}>
        <h1>Mon Drive</h1>
        <p>
          La connexion du Drive nécessite un administrateur de société autorisé
          à gérer les documents et à consulter la banque et la facturation.
        </p>
        <Link href="/documents">Retour aux documents</Link>
      </section>
    );
  const key = keyFor(sid);
  const [row, soc, q] = await Promise.all([
    prisma.appSetting.findUnique({ where: { key } }),
    prisma.society.findUniqueOrThrow({
      where: { id: sid },
      select: { name: true },
    }),
    searchParams,
  ]);
  const c = row ? decode(key, row.value) : null;
  const selected = c ? (c.exports ?? []) : await preset(sid);
  const action = (op: string, arg = "") => driveAction.bind(null, sid, op, arg);
  const button = (op: string, title: string, arg = "") => (
    <form action={action(op, arg)}>
      <button className={secondary}>{title}</button>
    </form>
  );
  const b = c?.browser,
    scan = c?.scan;
  const review = c?.review ?? [];
  const filtered = review.filter((r) =>
    q.view === "conflicts"
      ? r.conflict
      : q.view === "Drive" || q.view === "GED"
        ? r.file.side === q.view
        : true,
  );
  const page = Math.min(
    Math.max(1, Math.floor(Number(q.page) || 1)),
    Math.max(1, Math.ceil(filtered.length / 25)),
  );
  const view = encodeURIComponent(q.view || "");
  return (
    <main className="mx-auto max-w-6xl space-y-5">
      <Link href="/documents" className="text-sm text-primary">
        ← Documents
      </Link>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold">
            <FolderSync />
            Mon Drive
          </h1>
          <p className="text-muted-foreground">
            {soc.name} · Synchronisation avec la GED
          </p>
        </div>
        <Link className={secondary} href="/facturation/facturier">
          Facturier
        </Link>
      </header>
      {q.result && Object.hasOwn(messages, q.result) && (
        <p role="status" className="rounded-lg bg-muted p-3">
          {messages[q.result]}{" "}
          {q.result === "host" && config("google") && (
            <a
              className="underline"
              href={config("google")!.origin + "/documents/drive"}
            >
              Ouvrir Mon Drive
            </a>
          )}
        </p>
      )}
      {!c ? (
        <>
          <section className={box}>
            <h2 className="font-semibold">Connecter un Drive professionnel</h2>
            <p>
              Exports autorisés après connexion ·{" "}
              {selected.map((k) => categories[k]).join(", ") || "aucun"}.
              Choisissez le compte professionnel puis un dossier réservé à{" "}
              {soc.name}. MyGestia compare les PDF avant la première copie. Les
              autres sociétés restent indépendantes.
            </p>
            <p className="text-sm text-muted-foreground">
              Le fournisseur peut demander un accès en lecture et écriture à
              tout le Drive pour parcourir les dossiers existants. MyGestia
              limite la synchronisation au dossier choisi. Aucun fichier ne sera
              supprimé.
            </p>
          </section>
          <div className="grid gap-4 md:grid-cols-3">
            {(Object.keys(providers) as Provider[]).map((p) => (
              <section key={p} className={box}>
                <Cloud className="text-primary" />
                <h2 className="text-lg font-semibold">{providers[p].name}</h2>
                {config(p) ? (
                  <form action={action("connect", p)} className="space-y-3">
                    {p === "google" && (
                      <p className="text-sm">
                        Test privé réservé au compte Google invité. Google
                        demande un accès à tout le Drive. Choisissez un dossier
                        exclusif à cette société, sans documents personnels.
                      </p>
                    )}
                    <Password />
                    <button className={primary}>Connecter mon Drive</button>
                  </form>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    En attente de configuration par MyGestia
                  </p>
                )}
              </section>
            ))}
          </div>
        </>
      ) : (
        <>
          <section className={box}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold">
                {providers[c.provider].name} ·{" "}
                {c.active
                  ? "Synchronisation active"
                  : c.root
                    ? "Comparaison seule"
                    : "Dossier à choisir"}
              </h2>
              {c.checked && (
                <span className="text-sm">
                  Dernier contrôle ·{" "}
                  {new Date(c.checked).toLocaleString("fr-FR", {
                    timeZone: "Europe/Paris",
                  })}
                </span>
              )}
            </div>
            {c.issue && (
              <p role="alert" className="text-warning">
                Contrôle incomplet. Vérifiez les droits sur le dossier et les
                fichiers avant de reprendre.
              </p>
            )}
            {c.userId !== ctx.userId ? (
              <p>
                Un autre administrateur a connecté son compte. Seul cet
                administrateur peut parcourir son Drive.
              </p>
            ) : !c.root ? (
              <>
                <p>
                  Ouvrez le dossier de la société. Les sous-dossiers seront
                  inclus. Évitez les espaces partagés avec des tiers.
                </p>
                {!b ? (
                  button("browse", "Parcourir mes dossiers")
                ) : (
                  <>
                    {" "}
                    <div className="flex flex-wrap gap-2 items-center">
                      <Folder />
                      <strong className="break-all">
                        {b.folder.name || "Racine"}
                      </strong>
                      {button("root", "Revenir au début")}
                    </div>
                    {b.folder.id &&
                      button(
                        "select",
                        "Comparer ce dossier à la GED",
                        hash(JSON.stringify(b)),
                      )}
                    <div className="grid gap-2 md:grid-cols-2">
                      {b.dirs.map((d) => (
                        <div key={d.id}>
                          {button(
                            "open",
                            "Ouvrir " + d.name.split("/").pop(),
                            hash(JSON.stringify(d)),
                          )}
                        </div>
                      ))}
                    </div>
                    {b.next &&
                      button(
                        "next",
                        "Dossiers suivants",
                        hash(JSON.stringify(b)),
                      )}
                  </>
                )}
              </>
            ) : (
              <>
                <p className="break-all">{c.root.name}</p>
                {c.accessStamp && (
                  <p className="text-sm">
                    Accès Google contrôlés · 1 propriétaire ·{" "}
                    {c.accessStamp.editors} en écriture ·{" "}
                    {c.accessStamp.readers} en lecture ou commentaire. Les
                    destinataires du dossier pourront consulter les copies. Si
                    les droits changent, les copies sont suspendues. Vérifiez le
                    partage avant toute reprise.
                  </p>
                )}
                <p className="text-sm">
                  PDF jusqu’à 15 Mo. Les dossiers bancaires, les pièces
                  sensibles identifiées et les reprises internes sont exclues.
                  Les imports restent à classer dans la GED. Aucune écriture
                  comptable n’est créée.
                </p>
                <div className="flex flex-wrap gap-2">
                  {button(
                    "scan",
                    scan?.ready
                      ? "Actualiser la comparaison"
                      : "Poursuivre la comparaison",
                  )}
                  {c.active && button("pause", "Suspendre les copies")}
                </div>
              </>
            )}
          </section>
          {c.userId === ctx.userId && (
            <section className={box}>
              <h2 className="font-semibold">
                Catégories exportées depuis la GED
              </h2>
              <form action={action("scope")} className="space-y-3">
                <fieldset
                  disabled={!!c.active}
                  className="flex flex-wrap gap-4"
                >
                  {(Object.keys(categories) as Category[]).map((k) => (
                    <label key={k}>
                      <input
                        type="checkbox"
                        name="category"
                        value={k}
                        defaultChecked={selected.includes(k)}
                      />{" "}
                      {categories[k]}
                    </label>
                  ))}
                </fieldset>
                <p className="text-sm">
                  Les catégories décochées restent dans la GED. La sélection ne
                  limite pas les imports. Pour la modifier, suspendez les
                  copies. L’enregistrement relance la comparaison sans activer
                  la synchronisation.
                </p>
                {!c.active && (
                  <button className={secondary}>
                    Enregistrer les catégories
                  </button>
                )}
              </form>
            </section>
          )}
          {c.root &&
            c.userId === ctx.userId &&
            c.provider === "google" &&
            !c.active &&
            selected.includes("facture") && (
              <section className={box}>
                <h2 className="font-semibold">
                  Tester un transfert depuis le serveur
                </h2>
                <p className="text-sm">
                  Un seul original envoyé est copié dans MyGestia/{sid}/Pilote.
                  Son empreinte doit correspondre à la preuve d’envoi et à la
                  relecture depuis Google. Aucun envoi au locataire.
                </p>
                <form action={action("pilot")} className="space-y-3">
                  <input
                    required
                    name="reference"
                    aria-label="Référence de facture"
                    placeholder="Référence de facture"
                    maxLength={48}
                    className="rounded-lg border p-2"
                  />
                  <label className="block">
                    <input type="checkbox" required name="confirmPilot" />{" "}
                    J’autorise cette copie dans le dossier sélectionné avec ses
                    droits actuels.
                  </label>
                  <button className={secondary}>Tester une copie unique</button>
                </form>
                {c.pilot && (
                  <p className="break-all text-sm">
                    <a
                      className="underline"
                      href={
                        "https://drive.google.com/open?id=" +
                        encodeURIComponent(c.pilot.remote)
                      }
                    >
                      Dernière copie vérifiée · {c.pilot.reference}
                    </a>{" "}
                    · {new Date(c.pilot.checked).toLocaleString("fr-FR")} ·
                    SHA-256 {c.pilot.sha}
                  </p>
                )}
              </section>
            )}
          {c.root && c.userId === ctx.userId && scan && (
            <>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
                {[
                  ["PDF examinés", scan.read],
                  ["Identiques", scan.matched ?? 0],
                  ["Fichiers écartés", scan.skipped],
                  ["Conflits", review.filter((r) => r.conflict).length],
                  ["Copies réalisées", c.copies || 0],
                ].map(([label, n]) => (
                  <section className={box} key={label}>
                    <p className="text-sm text-muted-foreground">{label}</p>
                    <strong className="text-2xl">{n}</strong>
                  </section>
                ))}
              </div>
              {scan.blocked && (
                <div className={box}>
                  <p>
                    Lecture interrompue pour {scan.blocked}. Corrigez la pièce
                    ou écartez-la de cet inventaire.
                  </p>
                  {!c.active &&
                    button(
                      "skip",
                      "Écarter cette pièce",
                      identity(scan.items[scan.read]),
                    )}
                </div>
              )}
              {c.issue &&
                button("restart", "Suspendre et recommencer l’inventaire")}
              {!scan.ready ? (
                <p>
                  Inventaire en cours · {scan.queue.length} dossiers en attente.
                  Prochain passage automatique sous 15 minutes.
                </p>
              ) : (
                <>
                  <section className={box}>
                    <h2 className="font-semibold">
                      Écarts à examiner · {review.length}
                    </h2>
                    <p className="text-sm">
                      Les PDF identiques sont écartés, y compris les copies déjà
                      conservées en historique. Pour un conflit, conserver les
                      deux crée une copie distincte. Ignorer laisse les deux
                      côtés inchangés.
                    </p>
                    <nav className="flex flex-wrap gap-3 text-sm text-primary">
                      {[
                        ["", "Tous"],
                        ["conflicts", "Conflits"],
                        ["Drive", "Depuis le Drive"],
                        ["GED", "Depuis la GED"],
                      ].map(([v, title]) => (
                        <Link key={v} href={"?view=" + v}>
                          {title}
                        </Link>
                      ))}
                    </nav>
                    {filtered.slice((page - 1) * 25, page * 25).map((r) => (
                      <article
                        key={r.key}
                        className="flex flex-wrap items-center justify-between gap-3 border-t py-3"
                      >
                        <div className="min-w-0 flex-1">
                          <strong className="break-all">{r.file.name}</strong>
                          <p className="flex items-center gap-2 text-sm">
                            {r.file.side}
                            <ArrowRight size={14} />
                            {r.file.side === "GED" ? "Drive" : "GED"} ·{" "}
                            {Math.ceil(r.file.size / 1024)} Ko
                          </p>
                          <p className="break-all text-xs text-muted-foreground">
                            {r.file.side === "Drive"
                              ? r.file.path
                              : r.file.sha.slice(0, 16)}
                          </p>
                          {r.conflict && (
                            <p className="break-all text-sm text-warning">
                              Conflit ·{" "}
                              {r.against?.split("/").pop() ||
                                "Copie précédemment rapprochée"}
                            </p>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {button(
                            "copy",
                            r.conflict ? "Conserver les deux" : "Copier",
                            r.key,
                          )}
                          {button("ignore", "Ignorer", r.key)}
                        </div>
                      </article>
                    ))}
                    <div className="flex gap-4">
                      {page > 1 && (
                        <Link href={"?view=" + view + "&page=" + (page - 1)}>
                          Précédent
                        </Link>
                      )}
                      {page * 25 < filtered.length && (
                        <Link href={"?view=" + view + "&page=" + (page + 1)}>
                          Suivant
                        </Link>
                      )}
                    </div>
                  </section>
                  {!c.active && selected.length > 0 && (
                    <form className={box} action={action("activate")}>
                      <h2 className="font-semibold">
                        Activer les copies dans les deux sens
                      </h2>
                      <p>
                        Seules les catégories enregistrées seront exportées. Les
                        PDF du Drive admissibles sans conflit seront importés
                        toutes les 15 minutes. Les exports vont dans MyGestia/
                        {sid}/GED sous le dossier sélectionné. Les suppressions
                        ne sont jamais répercutées.
                      </p>
                      <label className="block">
                        <input type="checkbox" required name="approve" /> Je
                        confirme que ce dossier est réservé à {soc.name} et que
                        son partage est adapté.
                      </label>
                      <Password />
                      <button className={primary}>
                        Activer la synchronisation
                      </button>
                    </form>
                  )}
                </>
              )}
            </>
          )}
          <details className={box}>
            <summary className="cursor-pointer">Déconnecter ce Drive</summary>
            <form className="space-y-3" action={action("disconnect")}>
              <p>Les fichiers déjà copiés restent en place.</p>
              <Password />
              <button className={secondary}>Déconnecter</button>
            </form>
          </details>
        </>
      )}
    </main>
  );
}
