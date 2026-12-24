// The little Markdown that shows up in README excerpts written as prose: bold and links.
// Everything else stays as the README wrote it.

export type ExcerptPart =
  | { type: "text" | "bold"; text: string }
  | { type: "link"; text: string; href: string };

// Links are https only, so an excerpt can't put any other kind of address on the page.
const MARKUP = /\*\*([^*]+)\*\*|\[([^[\]]+)\]\((https:\/\/[^\s()]+)\)/g;

export function parseExcerptInline(source: string): ExcerptPart[] {
  const parts: ExcerptPart[] = [];
  let end = 0;
  for (const match of source.matchAll(MARKUP)) {
    const [whole, bold, label, href] = match;
    if (match.index > end) parts.push({ type: "text", text: source.slice(end, match.index) });
    parts.push(bold ? { type: "bold", text: bold } : { type: "link", text: label, href });
    end = match.index + whole.length;
  }
  if (end < source.length) parts.push({ type: "text", text: source.slice(end) });
  return parts;
}

/** A numbered list, one step a line. The page numbers the steps itself. */
export const excerptSteps = (excerpt: string) =>
  excerpt.split("\n").map((line) => parseExcerptInline(line.replace(/^\d+\. /, "")));

/** One paragraph, without the README's hard wrapping. */
export const excerptParagraph = (excerpt: string) =>
  parseExcerptInline(excerpt.split("\n").join(" "));
