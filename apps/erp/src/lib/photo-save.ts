/** T-791 - a photo that is the whole form saves by itself, so its refusal is returned to the tile instead of redirected to a banner. */
import { markOutcome } from '@shareat/core/speed';

export interface PhotoRefusal {
  readonly error: string;
}

/** Success never returns (the action redirects). */
export type PhotoAction = (formData: FormData) => Promise<PhotoRefusal | void>;

export function photoRefused(error: string): PhotoRefusal {
  markOutcome('refused');
  return { error };
}
