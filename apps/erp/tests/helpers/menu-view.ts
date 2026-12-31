/** T-794: what the À la carte list needs beside its rows, and the row fields its price columns read. */
import type { ItemsView } from '../../src/app/menu/ItemsTab';
import type { PriceView } from '../../src/app/menu/row-price';

export const menuView = (o: Partial<ItemsView> = {}): ItemsView => ({
  categories: [
    { id: 'cat-drinks', name: 'Drinks', status: 'active' },
    { id: 'cat-sides', name: 'Sides', status: 'active' },
  ] as unknown as ItemsView['categories'],
  overview: [],
  show: 'all',
  q: '',
  typed: {},
  refusal: null,
  redirectToken: '',
  ...o,
});

export const boxView = (value: string, live = true): PriceView => ({ kind: 'box', value, live, tip: null, suggestion: null });

export const priced = (store = '150.00', online = '150.00') => ({ store: boxView(store), online: boxView(online) });
