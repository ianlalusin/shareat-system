/** T-720: the suggested picks that name one v2 channel only; if two old ERP channels suggest the same one, neither is picked for the person. */
export function unambiguousV1Picks(
  rows: readonly { readonly v1ChannelId: string; readonly suggested: string | null }[],
): { v1ChannelId: string; salesChannelId: string }[] {
  const uses = new Map<string, number>();
  for (const r of rows) if (r.suggested) uses.set(r.suggested, (uses.get(r.suggested) ?? 0) + 1);
  return rows.flatMap((r) => (r.suggested && uses.get(r.suggested) === 1 ? [{ v1ChannelId: r.v1ChannelId, salesChannelId: r.suggested }] : []));
}
