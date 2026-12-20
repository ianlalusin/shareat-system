import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LOBBY_NO_ROW_NOTE, lobbyRows } from '../src/app/settings/customer-app/lib';

/** T-741 S1: the lobby panel's read view text, for a store with a row and a store with none. */
describe('T-741 S1 LobbySection view text', () => {
  it('a store with a row shows its eight values', () => {
    const rows = lobbyRows({ enabled: true, paused: true, maxLiveEntries: 25, birthdayEnabled: false, claimsEnabled: true, checkinsPerIpHour: 8, entryTtlHours: 2, partyMax: 12, hasRow: true });
    expect(rows.map((r) => `${r.label}: ${r.value}`)).toEqual(['Check-in: On', 'Paused: Yes', 'Most waiting parties: 25', 'Birthday songs: Off', 'Discount claims: On', 'Check-ins from one network: 8 an hour', 'Hours a waiting party is kept: 2', 'Largest party: 12']);
  });
  it('a store with no row shows the defaults and the set-up note', () => {
    const rows = lobbyRows({ enabled: false, paused: false, maxLiveEntries: 60, birthdayEnabled: true, claimsEnabled: true, checkinsPerIpHour: 5, entryTtlHours: 3, partyMax: 30, hasRow: false });
    expect(rows.map((r) => r.value)).toEqual(['Off', 'No', '60', 'On', 'On', '5 an hour', '3', '30']);
    expect(LOBBY_NO_ROW_NOTE).toBe('Check-in has not been set up at this store yet.');
  });
  it('T-757: the check-ins-per-network field says a mobile carrier is a network too, in one hint [kills: hint not extended]', () => {
    const src = readFileSync(new URL('../src/app/settings/customer-app/LobbySection.tsx', import.meta.url), 'utf8');
    const hint = 'A whole number from 1 to 50. Guests on one Wi-Fi or one mobile carrier share a network, so set this higher at a busy store.';
    expect(src).toContain(`label="Check-ins from one network, an hour" hint="${hint}"`);
    expect(src.split('Check-ins from one network').length - 1).toBe(1);
  });
});
