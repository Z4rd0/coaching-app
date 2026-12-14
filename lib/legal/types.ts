/** Un blocco è un paragrafo (string) o un elenco puntato (string[]). */
export type Block = string | string[];
export type Section = { title: string; blocks: Block[] };
export type LegalDoc = { title: string; intro: Block[]; sections: Section[] };
