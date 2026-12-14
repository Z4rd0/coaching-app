import type { Metadata } from "next";
import PublicShell from "@/components/public/PublicShell";
import LegalPage from "@/components/public/LegalPage";
import { privacy } from "@/lib/legal/privacy";
import { pickLang, site } from "@/lib/siteConfig";

export const metadata: Metadata = {
  title: `Privacy — ${site.appName}`,
  alternates: { languages: { it: "/privacy", en: "/privacy?lang=en" } },
};

export default function PrivacyPage({ searchParams }: { searchParams: { lang?: string } }) {
  const lang = pickLang(searchParams.lang);
  return (
    <PublicShell lang={lang} path="/privacy">
      <LegalPage doc={privacy[lang]} />
    </PublicShell>
  );
}
