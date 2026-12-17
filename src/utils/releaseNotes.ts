export interface ParsedReleaseBlock {
  type: "heading" | "bullet" | "text";
  text: string;
}

/** Strips raw Markdown syntax (`###`, **, `` ` ``, bracketed control tags) for clean Fluent display. */
export function parseReleaseNotes(raw: string): ParsedReleaseBlock[] {
  if (!raw || !raw.trim()) return [];
  const blocks: ParsedReleaseBlock[] = [];
  const lines = raw.split(/\r?\n/);

  for (const line of lines) {
    let clean = line
      .replace(/\[(?:major-reinstall|reinstall-required|extension-update)\]/gi, "")
      .replace(/`([^`]*)`/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .trim();

    if (!clean) continue;

    const headingMatch = clean.match(/^#{1,4}\s+(.*)$/);
    if (headingMatch?.[1]) {
      blocks.push({ type: "heading", text: headingMatch[1].trim() });
      continue;
    }

    const bulletMatch = clean.match(/^[-*+]\s+(.*)$/);
    if (bulletMatch?.[1]) {
      blocks.push({ type: "bullet", text: bulletMatch[1].trim() });
      continue;
    }

    blocks.push({ type: "text", text: clean });
  }

  return blocks;
}
