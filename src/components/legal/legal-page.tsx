import Link from "next/link";
import { SiteHeader, SiteFooter, SupportEmailLink } from "@/components/site-chrome";

const LEGAL_LINKS = [
  { href: "/privacy", label: "Privacy Policy" },
  { href: "/terms", label: "Terms of Service" },
  { href: "/cookies", label: "Cookie Policy" },
  { href: "/refunds", label: "Refund Policy" },
];

export const LEGAL_LAST_UPDATED = "31 December 2026";

/**
 * Shared shell for the legal pages: brand header, one readable column, the
 * cross-links between policies, and the standard footer.
 */
export function LegalPage({
  title,
  subtitle,
  updated = LEGAL_LAST_UPDATED,
  children,
}: {
  title: string;
  subtitle: string;
  updated?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <SiteHeader subtitle={title} />
      <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-6 sm:px-6">
        <h1 className="text-2xl font-bold tracking-tight text-foreground">{title}</h1>
        <p className="mt-1 text-xs text-muted-foreground">
          Last updated: {updated} · Mi-Reli, Mombasa, Kenya
        </p>
        <nav aria-label="Policies" className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {LEGAL_LINKS.map((item) => (
            <Link key={item.href} href={item.href} className="text-primary underline underline-offset-2">
              {item.label}
            </Link>
          ))}
        </nav>
        <p className="mt-4 text-sm leading-relaxed text-muted-foreground">{subtitle}</p>
        <div className="mt-6 space-y-6 text-sm leading-relaxed text-muted-foreground [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2 [&_h2]:text-base [&_h2]:font-semibold [&_h2]:text-foreground [&_li]:mt-1 [&_p]:mt-2 [&_section+section]:pt-2">
          {children}
        </div>
        <p className="mt-8 border-t pt-4 text-xs text-muted-foreground">
          Questions about this policy: <SupportEmailLink variant="footer" />.
        </p>
      </main>
      <SiteFooter />
    </div>
  );
}
