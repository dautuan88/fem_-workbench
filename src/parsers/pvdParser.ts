export interface PvdEntry {
  timestep: number;
  file: string;
  part?: string;
}

export function parsePvdEntries(xmlText: string): PvdEntry[] {
  const entries: PvdEntry[] = [];
  const tagRe = /<DataSet\s+([^>]*?)\/?\s*>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(xmlText)) !== null) {
    const attrsStr = m[1];
    const attrs: Record<string, string> = {};
    const attrRe = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let am: RegExpExecArray | null;
    while ((am = attrRe.exec(attrsStr)) !== null) {
      attrs[am[1].toLowerCase()] = am[2] ?? am[3] ?? '';
    }
    if (attrs.file) {
      entries.push({
        timestep: parseFloat(attrs.timestep ?? '0') || 0,
        file: attrs.file,
        part: attrs.part,
      });
    }
  }
  entries.sort((a, b) => a.timestep - b.timestep);
  return entries;
}

export function parsePvtuPieces(xmlText: string): string[] {
  const pieces: string[] = [];
  const pieceRe = /<Piece\s+([^>]*?)\/?\s*>/gi;
  let m: RegExpExecArray | null;
  while ((m = pieceRe.exec(xmlText)) !== null) {
    const srcMatch = /Source\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[1]);
    const rel = srcMatch?.[1] ?? srcMatch?.[2];
    if (rel) pieces.push(rel);
  }
  return pieces;
}
