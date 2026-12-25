import { customerSource, type CustomerSource } from '@/data/customer-source';

/** The "Demo - sample data" banner is true only on the sample fixture (never a production build, DEF-1092), and never on /lobby, which is live (T-581 R3). */
export function showDemoBanner(pathname: string | null, source: CustomerSource = customerSource()): boolean {
  return source === 'fixture' && !(pathname ?? '').startsWith('/lobby');
}
