/**
 * T-728 S4 follow-up: the label sheet takes its item ids in the address (`/items/labels?ids=a,b,c`; a page cannot be POSTed to). 200 ids are
 * about 7.4 KB of address, past the 4-8 KB many proxies allow. So the list offers its labels in links of at most `LABELS_PER_LINK` ids
 * (about 1.9 KB each); every sheet is still a plain link a person can open, bookmark or reload.
 */
export const LABELS_PER_LINK = 50;

export interface LabelLink {
  readonly href: string;
  /** 1-based, inclusive: "1-50". */
  readonly from: number;
  readonly to: number;
}

export function labelLinks(ids: readonly string[], perLink: number = LABELS_PER_LINK): LabelLink[] {
  const out: LabelLink[] = [];
  for (let i = 0; i < ids.length; i += perLink) {
    const part = ids.slice(i, i + perLink);
    out.push({ href: `/items/labels?ids=${part.join(',')}`, from: i + 1, to: i + part.length });
  }
  return out;
}
