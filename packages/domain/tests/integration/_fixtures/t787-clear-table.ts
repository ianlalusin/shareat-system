/**
 * T-787: an online void of a dine-in table needs a cleared table. Cancels what is left on every queued line, directly in the database, so the audit rows and the till's state version
 * a test counts are untouched. `sql` is the test's own seeding connection.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function clearTable(sql: any, sessionId: string): Promise<void> {
  await sql`update table_session_lines set cancelled_qty = qty - served_qty, kitchen_status = case when served_qty > 0 then 'served' else 'cancelled' end
            where session_id = ${sessionId} and kitchen_status = 'queued'`;
}
