/** T-563 R5 - the sentence on /tablet-setup while this browser's outbox still holds sales. */
export const pendingSalesSentence = (n: number): string =>
  `This tablet still has ${n} unsent ${n === 1 ? 'sale' : 'sales'}. Connect it to the internet and open the POS until they send, then set this tablet up again.`;

/** T-663 S-17 - the outbox could not be read. That is NOT "nothing is waiting": say so, and let the server's own rule be the backstop. */
export const PENDING_UNREADABLE_SENTENCE = "Couldn't read this tablet's waiting sales.";
