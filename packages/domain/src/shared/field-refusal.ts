/**
 * T-689 - routing a refusal to the control that caused it. The combined save of a record (one Edit button, one form) calls the
 * existing rule owners in a stated order; when one of them refuses, the screen must mark THAT field. This tags the throw with the
 * field and keeps the original error whole: the sentence is still the rule owner's own, never reworded here.
 *
 * It is routing, not validation: nothing here decides whether a refusal is warranted.
 */
export class FieldRefusal extends Error {
  readonly field: string;
  readonly inner: unknown;

  constructor(field: string, inner: unknown) {
    super(inner instanceof Error ? inner.message : String(inner));
    this.name = 'FieldRefusal';
    this.field = field;
    this.inner = inner;
  }
}

/** The error to throw for a failure at `field`. An error already tagged keeps its first (innermost) field. */
export function refuseAtField(field: string, err: unknown): FieldRefusal {
  return err instanceof FieldRefusal ? err : new FieldRefusal(field, err);
}

/** Splits a caught error into its field (when tagged) and the original error to turn into a sentence. */
export function fieldOfRefusal(err: unknown): { field: string | undefined; error: unknown } {
  return err instanceof FieldRefusal ? { field: err.field, error: err.inner } : { field: undefined, error: err };
}

/**
 * T-689 L5. The rule owner names the control a refusal is about: `atField('code', () => validateItemCodeOverride(...))` stamps the
 * `field` on a refusal thrown inside (the first, innermost stamp wins) and rethrows the same error. Nothing is reworded.
 */
export async function atField<T>(field: string, fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof Error && !(err instanceof FieldRefusal) && (err as { field?: string }).field === undefined) Object.assign(err, { field });
    throw err;
  }
}

/** The control a caught refusal names (set by the rule owner), else `fallback`: the step that was running. */
export function fieldOfError(err: unknown, fallback: string): string {
  const f = err instanceof Error && !(err instanceof FieldRefusal) ? (err as { field?: unknown }).field : undefined;
  return typeof f === 'string' ? f : fallback;
}
