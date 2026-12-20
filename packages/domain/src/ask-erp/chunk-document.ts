/**
 * T-752 - cuts one private document (a manual the owner pasted into the AI hub) into the chunks `searchKnowledge` scores. Pure: no database, no network.
 *
 * A heading line (a markdown `#` line, or a short line written wholly in capitals) does not become text: it becomes the TITLE of every chunk under it ("<document title> - <heading>").
 * The rest is split on blank lines and packed into chunks of at most `MAX_CHUNK_CHARS` characters; a paragraph longer than that is cut at the last space (or hard, if there is none).
 * Nothing is dropped: every character of the body that is not a heading or whitespace is in exactly one chunk, in order.
 */
import type { KnowledgeAudience, KnowledgeChunk } from './knowledge';

/** The longest a chunk may be (the spec's number). */
export const MAX_CHUNK_CHARS = 1200;

export interface PrivateDocument {
  readonly id: string;
  readonly title: string;
  readonly audience: KnowledgeAudience;
  readonly body: string;
}

const MARKDOWN_HEADING = /^#{1,6}\s+(.+?)\s*#*\s*$/;
const SHOUTED_HEADING = /^[A-Z0-9][A-Z0-9 &/,'()-]{2,79}$/;

function headingOf(line: string): string | null {
  const t = line.trim();
  const md = MARKDOWN_HEADING.exec(t);
  if (md) return md[1] ?? null;
  // a short line in capitals with a letter in it and no full stop: "STORE OPENING CHECKLIST"
  if (SHOUTED_HEADING.test(t) && /[A-Z]{2}/.test(t) && !t.endsWith('.')) return t;
  return null;
}

/** Cuts one paragraph that is longer than the limit: at the last space within the limit when there is a sensible one, else hard. */
function cutLong(paragraph: string): string[] {
  const out: string[] = [];
  let rest = paragraph;
  while (rest.length > MAX_CHUNK_CHARS) {
    const window = rest.slice(0, MAX_CHUNK_CHARS);
    const space = window.lastIndexOf(' ');
    const at = space >= MAX_CHUNK_CHARS / 2 ? space : MAX_CHUNK_CHARS;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest !== '') out.push(rest);
  return out.filter((p) => p !== '');
}

/** The chunks of one document, in reading order. An empty body gives none. */
export function chunkDocument(doc: PrivateDocument): KnowledgeChunk[] {
  const lines = doc.body.replace(/\r\n?/g, '\n').split('\n');
  const sections: { heading: string | null; paragraphs: string[] }[] = [{ heading: null, paragraphs: [] }];
  let current: string[] = [];
  const flush = (): void => {
    if (current.length > 0) sections[sections.length - 1]!.paragraphs.push(current.join('\n').trim());
    current = [];
  };
  for (const line of lines) {
    const heading = headingOf(line);
    if (heading !== null) {
      flush();
      sections.push({ heading, paragraphs: [] });
    } else if (line.trim() === '') {
      flush();
    } else {
      current.push(line.trim());
    }
  }
  flush();

  const chunks: KnowledgeChunk[] = [];
  for (const section of sections) {
    const title = section.heading ? `${doc.title} - ${section.heading}` : doc.title;
    const pieces = section.paragraphs.filter((p) => p !== '').flatMap((p) => (p.length > MAX_CHUNK_CHARS ? cutLong(p) : [p]));
    let packed = '';
    const emit = (): void => {
      if (packed === '') return;
      chunks.push({ id: `doc:${doc.id}:${chunks.length}`, source: doc.title, audience: doc.audience, title, text: packed });
      packed = '';
    };
    for (const piece of pieces) {
      if (packed !== '' && packed.length + 2 + piece.length > MAX_CHUNK_CHARS) emit();
      packed = packed === '' ? piece : `${packed}\n\n${piece}`;
    }
    emit();
  }
  return chunks;
}
