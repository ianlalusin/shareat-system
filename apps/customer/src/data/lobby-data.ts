import type { LobbyBirthday, LobbyClaim, LobbyClaimInput, LobbyCheckInInput, LobbyEntrySummary, LobbyMyEntry, LobbyResult } from './http-lobby-data';

/**
 * T-455 S4 - the one door every lobby screen uses to reach data. The http client (S3 routes + the store read) and the fixture both implement it.
 * Nothing here takes an entry id or a queue code: the diner is the cookie, and the store code is the only thing a screen names.
 */

/** What the diner sees before checking in. `storeName` is empty and `accepting` is false for every store the diner cannot join. */
export interface LobbyStoreView {
  storeCode: string;
  storeName: string;
  accepting: boolean;
  /** T-741 S2: the largest party this store takes (`lobby_stores.party_max`); the check-in stepper and its check stop here. */
  partyMax: number;
}

export interface LobbyData {
  getStore(storeCode: string): Promise<LobbyResult<LobbyStoreView>>;
  checkIn(input: LobbyCheckInInput): Promise<LobbyResult<LobbyEntrySummary & { created: boolean }>>;
  myEntry(storeCode: string): Promise<LobbyResult<LobbyMyEntry>>;
  cancel(storeCode: string): Promise<LobbyResult<{ entryId: string; status: 'cancelled' }>>;
  /** T-455 S6a: the birthday-song request of this phone's place in line. null = nothing asked yet. */
  birthday(storeCode: string): Promise<LobbyResult<LobbyBirthday | null>>;
  requestBirthday(storeCode: string, celebrantName: string | null): Promise<LobbyResult<LobbyBirthday | null>>;
  cancelBirthday(storeCode: string): Promise<LobbyResult<LobbyBirthday | null>>;
  /** T-455 S7a: the senior / PWD discount claims of this phone's place in line (typed; masked IDs only). */
  claims(storeCode: string): Promise<LobbyResult<LobbyClaim[]>>;
  submitClaim(input: LobbyClaimInput): Promise<LobbyResult<LobbyClaim[]>>;
  cancelClaim(storeCode: string, claimId: string): Promise<LobbyResult<LobbyClaim[]>>;
}
