// What the desk reads in a page's HTML as written, without a parser: a start tag's attribute and the
// few entities a page's own escaping makes.

/** The value of attribute `name` in an HTML start tag, as written (entities not decoded); undefined without it. */
export function attribute(tag: string, name: string): string | undefined {
  return new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag)?.slice(1).find((v) => v !== undefined);
}

const ENTITIES: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", "#39": "'", "#34": '"' };

export function decodeEntities(value: string): string {
  return value.replace(/&(amp|quot|apos|lt|gt|#39|#34);/g, (whole, e: string) => ENTITIES[e] ?? whole);
}
