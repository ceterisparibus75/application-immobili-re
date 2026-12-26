import Link from "next/link";
import { cn } from "@/lib/utils";

type Props = {
  link?: string | null;
  onRead?: () => void;
  onOpen?: () => void;
  className: string;
  children: React.ReactNode;
};

export function NotificationRow({ link, onRead, onOpen, className, children }: Props) {
  const interactive = cn(className, "cursor-pointer focus-visible:-outline-offset-2");
  if (link) {
    return (
      <Link href={link} className={interactive} onClick={() => {
        onRead?.();
        onOpen?.();
      }}>
        {children}
      </Link>
    );
  }
  if (!onRead) return <div className={className}>{children}</div>;
  return (
    <div role="button" tabIndex={0} className={interactive} onClick={onRead}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onRead();
        }
      }}>
      {children}
    </div>
  );
}
