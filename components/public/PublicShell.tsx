import Link from "next/link";
import { site, hasPlaceholders, type Lang } from "@/lib/siteConfig";

const t = {
  it: { privacy: "Privacy", terms: "Termini", login: "Accedi", contact: "Contatti", other: "English" },
  en: { privacy: "Privacy", terms: "Terms", login: "Sign in", contact: "Contact", other: "Italiano" },
};

/** Cornice delle pagine pubbliche (sito, privacy, termini): niente login richiesto. */
export default function PublicShell({
  lang,
  path,
  children,
}: {
  lang: Lang;
  path: string;
  children: React.ReactNode;
}) {
  const l = t[lang];
  const q = lang === "en" ? "?lang=en" : "";
  const otherHref = lang === "en" ? path : `${path}?lang=en`;

  return (
    <div className="min-h-screen flex flex-col" style={{ background: "var(--bg-base)" }}>
      {hasPlaceholders() && (
        <div className="bg-red-700 text-white text-sm text-center px-4 py-2">
          Mancano dati in <code>lib/siteConfig.ts</code> (indirizzo/email): compilali prima di candidarti.
        </div>
      )}
      <header className="border-b" style={{ borderColor: "var(--border-hover)" }}>
        <nav className="max-w-3xl mx-auto px-5 h-14 flex items-center justify-between gap-4">
          <Link href={`/${q}`} className="font-semibold" style={{ color: "var(--text-primary)" }}>
            {site.appName}
          </Link>
          <div className="flex items-center gap-4 text-sm" style={{ color: "var(--text-muted)" }}>
            <Link href={otherHref} hrefLang={lang === "en" ? "it" : "en"}>{l.other}</Link>
            <Link
              href="/auth"
              className="px-3 py-1.5 rounded-card-sm font-medium text-white"
              style={{ background: "var(--green-primary)" }}
            >
              {l.login}
            </Link>
          </div>
        </nav>
      </header>

      <main className="flex-1 w-full max-w-3xl mx-auto px-5 py-10">{children}</main>

      <footer className="border-t text-sm" style={{ borderColor: "var(--border-hover)", color: "var(--text-faint)" }}>
        <div className="max-w-3xl mx-auto px-5 py-6 flex flex-wrap gap-x-5 gap-y-2 justify-between">
          <span>
            © {new Date().getFullYear()} {[site.operator.legalForm, site.operator.legalName].filter(Boolean).join(" ")}
          </span>
          <span className="flex gap-4">
            <Link href={`/privacy${q}`}>{l.privacy}</Link>
            <Link href={`/terms${q}`}>{l.terms}</Link>
            <a href={`mailto:${site.operator.email}`}>{l.contact}</a>
          </span>
        </div>
      </footer>
    </div>
  );
}
