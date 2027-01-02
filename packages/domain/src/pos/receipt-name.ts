/**
 * T-805 - the customer's receipt names a line without its flavours (Ian, 1 Jan 2027). A saved line name is `Item - size + Option, Option`, sometimes followed by
 * ` (up to N)`, ` (extra head)` or ` (up to N) - extra head` (`lineName` and the bundle lines in `order.ts`). Sizes, paid extras and a flavour that changes the price stay: they explain the price.
 * Nothing saved changes, and the kitchen ticket and the bill on screen keep the flavour.
 */
import { menuRepo, type Tx } from '@shareat/db';
import { isFlavourGroup } from '../menu/flavours';

const BRACKET = /(?: \(up to \d+\)(?: - extra head)?| \(extra head\))$/;

/** `name` without these flavours in its trailing option list; untouched when they are not all there (an option renamed since). */
export function receiptLineName(name: string, flavourNames: readonly string[]): string {
  if (flavourNames.length === 0) return name;
  const tail = BRACKET.exec(name)?.[0] ?? '';
  const head = name.slice(0, name.length - tail.length);
  const at = head.lastIndexOf(' + ');
  if (at < 0) return name;
  const options = head.slice(at + 3).split(', ');
  for (const flavour of flavourNames) {
    const found = options.indexOf(flavour);
    if (found < 0) return name;
    options.splice(found, 1);
  }
  return `${head.slice(0, at)}${options.length ? ` + ${options.join(', ')}` : ''}${tail}`;
}

interface NamedLine {
  readonly name: string;
  readonly optionValueIds: readonly string[] | null;
}

/** The receipt name of each line, by one read of every option on them (retired options included). */
export async function receiptNamer(tx: Tx, orgId: string, lines: readonly NamedLine[]): Promise<(line: NamedLine) => string> {
  const ids = [...new Set(lines.flatMap((l) => l.optionValueIds ?? []))];
  const flavours = new Map((await menuRepo.optionValuesWithGroup(tx, orgId, ids)).filter((v) => !v.priced && isFlavourGroup({ role: v.role, name: v.groupName })).map((v) => [v.id, v.name]));
  return (line) => receiptLineName(line.name, (line.optionValueIds ?? []).flatMap((id) => flavours.get(id) ?? []));
}
