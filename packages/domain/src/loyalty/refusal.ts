/** T-734 - every loyalty refusal in plain words. None carries a code, a phone or a password. */
import { formatBusinessDateTime } from '@shareat/core/datetime';

const when = (d: Date): string => formatBusinessDateTime(d, { dateStyle: 'medium', timeStyle: 'short' });

export const LOYALTY_SENTENCES = {
  OFF: 'Loyalty points are not on at this store.',
  NO_CODE: 'Type or scan the loyalty code first.',
  UNKNOWN: 'That is not a loyalty code. Check the code and type it again.',
  IS_VOUCHER: 'That is a voucher code. Use Voucher.',
  EXPIRED: (at: Date) => `This code ran out at ${when(at)}. The member can make a new one in the app.`,
  USED: 'This code was already used.',
  CANCELLED: 'This code was cancelled.',
  RELEASED: 'This code was given back and cannot be used.',
  OTHER_TABLE: 'This code was made for another table.',
  NOT_AT_STORE: 'This reward is not offered at this store.',
  REWARD_OFF: 'This reward is not available any more.',
  CARD_BY_CASHIER: 'This card was added by the cashier, so it can earn points but not spend them. The member has to join the table in the app and make the code there.',
  CARD_NOT_LINKED: 'This member has not joined this table in the app, so the code cannot be used here.',
  PER_VISIT: (n: number) => (n === 1 ? 'This reward can be used once per visit, and it has been used.' : `This reward can be used ${n} times per visit, and that limit is reached.`),
  STORE_CAP: 'This reward has reached its limit at this store.',
  BALANCE: (have: number, need: number) => `Not enough points: ${have} available, ${need} needed.`,
  NO_MEMBER: 'That member does not exist.',
  MEMBER_GONE: 'That member was deleted.',
  TABLE_NOT_OPEN: 'That table is not open.',
  ALREADY_CARD: 'This table already has a loyalty card.',
  PHONE_BAD: 'Enter a Philippine mobile number, like 0917 123 4567.',
  PHONE_TAKEN: 'That phone number already has a card. Sign in instead.',
  PASSWORD_SHORT: 'Choose a password of at least 8 characters.',
  PASSWORD_LONG: 'Choose a password of at most 72 characters.',
  NAME: 'Enter your name (1 to 120 characters).',
  CONSENT: 'Please accept the privacy notice to sign up.',
  WRONG: 'That phone number or password is not right.',
  PAUSED: (minutes: number) => `Too many tries. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
  ADJUST_REASON: 'Say why in a few words (at least 3 characters).',
  ADJUST_ZERO: 'Enter a number of points, more or less than zero.',
  ADJUST_HELD: (held: number) => `That would leave fewer points than the ${held} held for codes now.`,
  DELETE_ON_BILL: 'This member has a code on an open bill. Finish or void that bill first.',
} as const;
