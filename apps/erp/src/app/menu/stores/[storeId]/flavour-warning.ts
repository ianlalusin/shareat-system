/** T-681 S1: a flavour is on sale at a store only with an offer row; an item whose flavours are ALL off here shows none on the POS. Say so where the switches are. */
export const FLAVOURS_OFF_WARNING = 'None of these flavours is on sale at this store, so the POS shows no flavour for this item. Switch one on.';
export const flavoursOffEverywhere = (all: readonly { on: boolean }[]): boolean => all.length > 0 && all.every((x) => !x.on);
