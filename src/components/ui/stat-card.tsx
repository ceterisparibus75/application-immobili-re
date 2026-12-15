import type { ComponentType, ReactNode } from "react";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { STATUS_TONE_TEXT_CLASSES, type StatusTone } from "@/lib/labels/status-tone";
import { cn } from "@/lib/utils";

/** Ton de la pastille d'icône : couleur de marque (`primary`) ou ton sémantique. */
export type StatCardTone = "primary" | StatusTone;

const ICON_TONE_CLASSES: Record<StatCardTone, string> = {
  primary: "bg-primary/10 text-primary",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
  info: "bg-info-soft text-info",
  neutral: "bg-neutral-soft text-neutral",
  highlight: "bg-highlight-soft text-highlight",
};

export type StatCardProps = {
  /** Intitulé de l'indicateur (au-dessus de la valeur). */
  label: ReactNode;
  /** Valeur affichée, déjà formatée (montant, nombre, pourcentage). */
  value: ReactNode;
  /** Icône facultative (lucide), placée dans une pastille à droite. */
  icon?: ComponentType<{ className?: string }>;
  /** Couleur de la pastille d'icône (défaut : couleur de marque). */
  tone?: StatCardTone;
  /** Couleur de la valeur quand elle porte un sens (impayé = danger, remboursé = success…). */
  valueTone?: StatusTone;
  /** Précision sous la valeur (texte secondaire, badge). */
  detail?: ReactNode;
  /** Carte cliquable vers une page de détail. */
  href?: string;
  className?: string;
  valueClassName?: string;
};

/**
 * Carte d'indicateur commune de l'application connectée — à utiliser pour toute rangée
 * d'indicateurs (jamais de carte refaite à la main dans une page). Textes ≥ 12 px,
 * couleurs par jetons sémantiques.
 */
export function StatCard({
  label,
  value,
  icon: Icon,
  tone = "primary",
  valueTone,
  detail,
  href,
  className,
  valueClassName,
}: StatCardProps) {
  const carte = (
    <Card className={cn("h-full", href && "transition-shadow hover:shadow-md", className)}>
      <CardContent className="flex items-start justify-between gap-3 p-4">
        <div className="min-w-0">
          <p className="text-xs font-medium text-muted-foreground">{label}</p>
          <p className={cn("mt-1 text-2xl font-bold", valueTone && STATUS_TONE_TEXT_CLASSES[valueTone], valueClassName)}>
            {value}
          </p>
          {detail ? <div className="mt-1 text-xs text-muted-foreground">{detail}</div> : null}
        </div>
        {Icon ? (
          <div className={cn("shrink-0 rounded-lg p-2", ICON_TONE_CLASSES[tone])} aria-hidden="true">
            <Icon className="h-5 w-5" />
          </div>
        ) : null}
      </CardContent>
    </Card>
  );

  if (!href) return carte;
  return (
    <Link href={href} className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {carte}
    </Link>
  );
}
