/**
 * T-764 (audit A) - the shape of a store id arriving from a form. `all`, `all:<id>` and anything else that is not a uuid is client input that must never reach a gate or a
 * query as a store id: a server action that takes a store id from a form passes it through here first and shows the same sentence the field rule uses.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function storeIdFromForm(value: string): string {
  if (!UUID.test(value)) throw new Error('Choose a store.');
  return value;
}
