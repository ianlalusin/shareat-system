/**
 * T-737: the shared pieces of a server-paged, server-searched list. Pure SQL fragments and arithmetic - no table is named here.
 *
 * A list that grows pages in the database: one count query, one LIMIT/OFFSET query, a search that runs in SQL. A repo list function
 * returns `Paged<Row>` and the page renders it with `ListPager` (apps/erp/src/components/ListPager.tsx).
 *
 * ⭐ Query shape (spec ruling 2): a name search is `lower(col) LIKE lower('%word%')`, which a GIN `gin_trgm_ops` index on `lower(col)`
 * serves. Every whitespace-separated word must match at least one column, so "pork belly" still finds "Belly, Pork".
 */
import { and, sql, type SQL } from 'drizzle-orm';

/** The page size of a server-paged list (a screen layout choice, ruled 50 in T-737). */
export const LIST_PAGE_SIZE = 50;

export interface Paged<T> {
  rows: T[];
  /** Rows matching the filters, over every page. */
  total: number;
  /** The page shown, 1-based, already kept inside 1..pages. */
  page: number;
  pageSize: number;
}

/** The page `raw` asks for, kept inside 1..pages (a stale link past the end shows the last page, never an empty one). */
export function clampPage(raw: number, total: number, pageSize: number = LIST_PAGE_SIZE): number {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const p = Math.floor(raw);
  return Math.min(Math.max(1, p || 1), pages);
}

/** The words of a search box: whitespace-separated, blank ones dropped. */
export function searchWords(q: string): string[] {
  return q.split(/\s+/).filter(Boolean);
}

/** `word` with the LIKE wildcards and the escape character in it made literal. */
export function escapeLike(word: string): string {
  const bs = String.fromCharCode(92);
  let out = '';
  for (const ch of word) out += ch === bs || ch === '%' || ch === '_' ? bs + ch : ch;
  return out;
}

/** `%word%` with the LIKE wildcards and the escape character in `word` made literal. */
export function containsPattern(word: string): string {
  return `%${escapeLike(word)}%`;
}

/**
 * The WHERE fragment of a number lookup (invoice no., payment reference): `upper(col) LIKE upper('typed%')`, which a
 * `(org_id, upper(col) text_pattern_ops)` btree serves (spec ruling 2). Undefined for a blank `q`. `column` is the bare column.
 */
export function prefixCondition(q: string, column: SQL): SQL | undefined {
  const typed = q.trim();
  if (typed === '') return undefined;
  return sql`upper(${column}) like upper(${`${escapeLike(typed)}%`})`;
}

/**
 * The WHERE fragment for a search: for every word, at least one of `columns` contains it (case-insensitive). Undefined for a blank `q`.
 * Each column expression must be the one its trigram index is built on, e.g. `sql\`lower(items.name)\``.
 */
export function searchCondition(q: string, columns: readonly SQL[]): SQL | undefined {
  const words = searchWords(q);
  if (words.length === 0 || columns.length === 0) return undefined;
  const perWord = words.map((w) => {
    const pattern = containsPattern(w);
    const any = columns.map((c) => sql`${c} like lower(${pattern})`);
    return sql`(${sql.join(any, sql` or `)})`;
  });
  return and(...perWord);
}
