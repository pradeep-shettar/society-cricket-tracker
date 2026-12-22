/**
 * A deliberately small Markdown reader for the in-app guides: headings,
 * paragraphs, numbered and bulleted lists, pipe tables, **bold**, `code` and
 * [links](https://…). It returns plain data that React renders as elements,
 * never as HTML, so nothing in a guide can run as code. Links are kept only
 * when they point at https:// or at a page of this app.
 */

export type Inline =
  | { kind: "text"; text: string }
  | { kind: "strong"; children: Inline[] }
  | { kind: "code"; text: string }
  | { kind: "link"; href: string; children: Inline[] };

export type Block =
  | { kind: "heading"; level: 1 | 2 | 3; text: string; id: string }
  | { kind: "paragraph"; content: Inline[] }
  | { kind: "list"; ordered: boolean; items: Inline[][] }
  | { kind: "table"; header: Inline[][]; rows: Inline[][][] };

/** A heading's anchor: "Getting in" → "getting-in". */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

/** Links that are safe to follow: https:// pages, or a path in this app. */
export function safeHref(href: string): string | null {
  if (/^https:\/\/[^\s]+$/i.test(href)) return href;
  if (/^\/(?!\/)[^\s]*$/.test(href)) return href;
  return null;
}

const INLINE = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ kind: "text", text: text.slice(last, at) });
    if (m[1] !== undefined) out.push({ kind: "strong", children: parseInline(m[1]) });
    else if (m[2] !== undefined) out.push({ kind: "code", text: m[2] });
    else if (m[3] !== undefined && m[4] !== undefined) {
      const href = safeHref(m[4]);
      const children = parseInline(m[3]);
      out.push(href ? { kind: "link", href, children } : { kind: "text", text: m[3] });
    }
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => parseInline(c.trim()));
const isSeparator = (line: string) => /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line.trim());

export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (trimmed === "") {
      i++;
      continue;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(trimmed);
    if (heading) {
      const text = (heading[2] ?? "").trim();
      blocks.push({ kind: "heading", level: (heading[1] ?? "#").length as 1 | 2 | 3, text, id: slugify(text) });
      i++;
      continue;
    }
    if (trimmed.startsWith("|") && isSeparator(lines[i + 1] ?? "")) {
      const header = cells(trimmed);
      const rows: Inline[][][] = [];
      i += 2;
      while (i < lines.length && (lines[i] ?? "").trim().startsWith("|")) {
        rows.push(cells(lines[i] ?? ""));
        i++;
      }
      blocks.push({ kind: "table", header, rows });
      continue;
    }
    const item = /^(\d+\.|[-*])\s+(.*)$/.exec(trimmed);
    if (item) {
      const ordered = /\d/.test(item[1] ?? "");
      const items: Inline[][] = [];
      while (i < lines.length) {
        const next = /^(\d+\.|[-*])\s+(.*)$/.exec((lines[i] ?? "").trim());
        if (!next || /\d/.test(next[1] ?? "") !== ordered) break;
        items.push(parseInline((next[2] ?? "").trim()));
        i++;
      }
      blocks.push({ kind: "list", ordered, items });
      continue;
    }
    // A paragraph runs until a blank line or the start of another block.
    const text: string[] = [trimmed];
    i++;
    while (i < lines.length) {
      const l = (lines[i] ?? "").trim();
      if (l === "" || /^#{1,3}\s/.test(l) || /^(\d+\.|[-*])\s/.test(l) || l.startsWith("|")) break;
      text.push(l);
      i++;
    }
    blocks.push({ kind: "paragraph", content: parseInline(text.join(" ")) });
  }
  return blocks;
}
