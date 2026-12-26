import { NOINDEX_METADATA } from "@/lib/seo";
export const metadata = { title: "Retour DocuSign", ...NOINDEX_METADATA };
export default function SigningReturn() {
  return (
    <main className="mx-auto max-w-lg space-y-4 p-8">
      <h1 className="text-xl font-semibold">Retour de DocuSign</h1>
      <p>
        Fermez cet onglet et choisissez « Vérifier les signatures » dans votre dataroom. L’accès s’ouvrira après
        confirmation de toutes les signatures et archivage du certificat.
      </p>
      <p>Si vous avez fermé la dataroom, ouvrez à nouveau votre invitation et confirmez votre adresse.</p>
    </main>
  );
}
