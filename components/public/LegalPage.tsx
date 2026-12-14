import type { Block, LegalDoc } from "@/lib/legal/types";

function renderBlock(b: Block, i: number) {
  if (Array.isArray(b)) {
    return (
      <ul key={i} className="list-disc pl-5 space-y-1.5">
        {b.map((item, j) => <li key={j}>{item}</li>)}
      </ul>
    );
  }
  return <p key={i}>{b}</p>;
}

export default function LegalPage({ doc }: { doc: LegalDoc }) {
  return (
    <article className="space-y-8 leading-relaxed" style={{ color: "var(--text-secondary)" }}>
      <header className="space-y-3">
        <h1 className="text-2xl font-semibold" style={{ color: "var(--text-primary)" }}>{doc.title}</h1>
        {doc.intro.map(renderBlock)}
      </header>
      {doc.sections.map((s) => (
        <section key={s.title} className="space-y-3">
          <h2 className="text-lg font-semibold" style={{ color: "var(--text-primary)" }}>{s.title}</h2>
          {s.blocks.map(renderBlock)}
        </section>
      ))}
    </article>
  );
}
