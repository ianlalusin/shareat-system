/**
 * T-680 - where an old /menu/catalogue address lands on the one-page Menu. The catalogue's Type filter picks the matching tab; its Status / Only filters ride on
 * the Categories tab as `show`. The search text is not carried (the flash cookie has no free-text slot). Pure, so a test can pin every mapping.
 */
import { isUuid } from '../lib';

export interface CatalogueQuery {
  type?: string;
  status?: string;
  filter?: string;
  store?: string;
}
export interface MenuNav {
  tab: 'items' | 'packages' | 'refills' | 'categories';
  store?: string;
  show?: 'norule' | 'notoffered' | 'retired';
}

export function catalogueRedirect(sp: CatalogueQuery): MenuNav {
  const store = sp.store && isUuid(sp.store) ? { store: sp.store } : {};
  if (sp.type === 'a_la_carte') return { tab: 'items', ...store };
  if (sp.type === 'package') return { tab: 'packages', ...store };
  if (sp.type === 'refill') return { tab: 'refills', ...store };
  const show = sp.status === 'retired' ? 'retired' : sp.filter === 'no_rule' ? 'norule' : sp.filter === 'not_offered' ? 'notoffered' : null;
  return { tab: 'categories', ...store, ...(show ? { show } : {}) };
}
