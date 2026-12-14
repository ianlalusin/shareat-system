import { describe, expect, it } from 'vitest';
import { unambiguousV1Picks } from '../src/app/settings/pos-link/v1-picks';

/** T-720 - the first Save of an old ERP store id also saves the picks that are not in doubt. */
const row = (v1ChannelId: string, suggested: string | null) => ({ v1ChannelId, v1Name: v1ChannelId, saved: null, suggested });

describe('T-720 unambiguousV1Picks', () => {
  it('keeps each suggested pick that names a channel once, and leaves out an unsuggested row [kills: saving nothing; saving a blank pick]', () => {
    expect(unambiguousV1Picks([row('a', 'grab'), row('b', 'fp'), row('c', null)])).toEqual([
      { v1ChannelId: 'a', salesChannelId: 'grab' },
      { v1ChannelId: 'b', salesChannelId: 'fp' },
    ]);
  });
  it('leaves out two old channels that suggest the same channel here, so the save is never refused for mapping it twice [kills: picking both]', () => {
    expect(unambiguousV1Picks([row('a', 'grab'), row('b', 'grab'), row('c', 'fp')])).toEqual([{ v1ChannelId: 'c', salesChannelId: 'fp' }]);
  });
});
