import type { Metadata } from "next";
import PublicShell from "@/components/public/PublicShell";
import LegalPage from "@/components/public/LegalPage";
import { terms } from "@/lib/legal/terms";
import { pickLang, site } from "@/lib/siteConfig";

export const metadata: Metadata = {
  title: `Termini — ${site.appName}`,
  alternates: { languages: { it: "/terms", en: "/terms?lang=en" } },
};

export default function TermsPage({ searchParams }: { searchParams: { lang?: string } }) {
  const lang = pickLang(searchParams.lang);
  return (
    <PublicShell lang={lang} path="/terms">
      <LegalPage doc={terms[lang]} />
    </PublicShell>
  );
}
