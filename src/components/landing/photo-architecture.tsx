import Image from "next/image";

/**
 * Emplacements de photographies d'architecture du site vitrine.
 *
 * AUCUNE PHOTO N'EST FOURNIE À CE JOUR : chaque emplacement affiche un fond de
 * remplacement (dégradé bleu nuit, reflet cuivre, trame de façade en CSS).
 *
 * Pour ajouter une photo :
 *   1. déposer le fichier dans `public/images/vitrine/` (JPEG ou WebP, droits d'usage
 *      acquis, sans personne identifiable) aux dimensions indiquées ci-dessous ;
 *   2. renseigner `src` (ex. "/images/vitrine/accueil-hero.jpg") et un `alt` descriptif
 *      en français dans PHOTOS_ARCHITECTURE.
 * Le texte posé sur la photo reste du HTML ; le voile bleu nuit (classe
 * `vitrine-photo-voile`) garantit son contraste quelle que soit la photo.
 */
export const PHOTOS_ARCHITECTURE = {
  /** Fond du haut de l'accueil — paysage, 2400 × 1400 px minimum, façade ou perspective d'immeuble. */
  "accueil-hero": { src: null as string | null, alt: "" },
  /** Page « À propos » — portrait 4:5, 1200 × 1500 px minimum, détail d'architecture. */
  "a-propos": { src: null as string | null, alt: "" },
  /** Fond de l'appel final (accueil et pages « logiciel ») — paysage, 2400 × 1000 px minimum. */
  "appel-final": { src: null as string | null, alt: "" },
} satisfies Record<string, { src: string | null; alt: string }>;

export type EmplacementPhoto = keyof typeof PHOTOS_ARCHITECTURE;

interface PhotoArchitectureProps {
  emplacement: EmplacementPhoto;
  className?: string;
  /** Attribut sizes de next/image (défaut : pleine largeur). */
  sizes?: string;
  priority?: boolean;
  /** Voile bleu nuit sur la photo (texte posé dessus) : à garder si du texte la recouvre. */
  voile?: boolean;
}

/**
 * Photo d'architecture ou, à défaut, fond de remplacement décoratif (aria-hidden).
 * Le parent fixe la taille (position relative + hauteur ou ratio).
 */
export function PhotoArchitecture({ emplacement, className = "", sizes = "100vw", priority = false, voile = true }: PhotoArchitectureProps) {
  const photo = PHOTOS_ARCHITECTURE[emplacement];
  if (!photo.src) {
    return (
      <div
        aria-hidden="true"
        data-emplacement-photo={emplacement}
        className={`vitrine-photo-placeholder absolute inset-0 ${className}`}
      />
    );
  }
  return (
    <div data-emplacement-photo={emplacement} className={`absolute inset-0 ${className}`}>
      <Image src={photo.src} alt={photo.alt} fill sizes={sizes} priority={priority} className="object-cover" />
      {voile && <div aria-hidden="true" className="vitrine-photo-voile absolute inset-0" />}
    </div>
  );
}
