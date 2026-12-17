import { describe, expect, it } from 'vitest';
import { LOBBY_NO_ROW_NOTE, lobbyRows } from '../src/app/settings/customer-app/lib';

/** T-741 S1: the lobby panel's read view text, for a store with a row and a store with none. */
describe('T-741 S1 LobbySection view text', () => {
  it('a store with a row shows its five values', () => {
    const rows = lobbyRows({ enabled: true, paused: true, maxLiveEntries: 25, birthdayEnabled: false, claimsEnabled: true, hasRow: true });
    expect(rows.map((r) => `${r.label}: ${r.value}`)).toEqual(['Check-in: On', 'Paused: Yes', 'Most waiting parties: 25', 'Birthday songs: Off', 'Discount claims: On']);
  });
  it('a store with no row shows the defaults and the set-up note', () => {
    const rows = lobbyRows({ enabled: false, paused: false, maxLiveEntries: 60, birthdayEnabled: true, claimsEnabled: true, hasRow: false });
    expect(rows.map((r) => r.value)).toEqual(['Off', 'No', '60', 'On', 'On']);
    expect(LOBBY_NO_ROW_NOTE).toBe('Check-in has not been set up at this store yet.');
  });
});
