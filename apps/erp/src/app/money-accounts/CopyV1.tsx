import Link from 'next/link';
import { NEW_ACCOUNT, type V1AccountsProposal } from '@shareat/domain';
import { Banner, Checkbox, DialogActions, Select, Table, Td, Th } from '@/components/ui';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { copyV1AccountsAction } from './actions';
import { CUSTODIAN_LABEL, INSTRUMENT_LABEL } from './lib';

export function CopyV1({ storeId, proposal }: { storeId: string; proposal: V1AccountsProposal | { error: string } }) {
  const close = (
    <Link href="/money-accounts" className="inline-flex min-h-11 items-center px-2 text-sm underline underline-offset-2">
      Close
    </Link>
  );
  if ('error' in proposal) {
    return (
      <section className="space-y-2">
        <Banner tone="error">{proposal.error}</Banner>
        {close}
      </section>
    );
  }
  const { rows, targets } = proposal;
  return (
    <section className="space-y-4">
      <h2 className="text-sm font-semibold">Accounts in v1</h2>
      <p className="text-xs text-muted">Only ticked accounts are saved.</p>
      <form action={copyV1AccountsAction} className="space-y-4">
        <input type="hidden" name="storeId" value={storeId} />
        <Table card={{ title: 'v1 account', subtitle: 'Number', keys: ['v2 account'] }}>
          <thead>
            <tr>
              <Th className="w-20">Copy</Th>
              <Th>v1 account</Th>
              <Th>Number</Th>
              <Th>v2 account</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const choices = targets.filter((t) => t.isActive && (r.instrument === 'cash' ? t.instrument === 'cash' && t.custodian === r.custodian : t.instrument !== 'cash'));
              return (
                <tr key={r.key}>
                  <Td>
                    <input type="hidden" name="key" value={r.key} />
                    <Checkbox name={`take:${r.key}`} defaultChecked={r.isActive} label={<span className="sr-only">Copy {r.name}</span>} />
                  </Td>
                  <Td>
                    <span className="font-medium">{r.name}</span>
                    <span className="block text-xs text-muted">
                      {[r.holder, CUSTODIAN_LABEL[r.custodian], INSTRUMENT_LABEL[r.instrument], r.isActive ? null : 'Inactive in v1'].filter(Boolean).join(' · ')}
                    </span>
                  </Td>
                  <Td className="font-mono text-xs">{r.last4 ? `…${r.last4}` : '—'}</Td>
                  <Td>
                    {r.linkedTo ? (
                      <>
                        <input type="hidden" name={`to:${r.key}`} value={r.linkedTo} />
                        {targets.find((t) => t.id === r.linkedTo)?.name ?? 'Another account'}
                        <span className="block text-xs text-muted">Linked</span>
                      </>
                    ) : (
                      <Select name={`to:${r.key}`} defaultValue={r.suggested} aria-label={`v2 account for ${r.name}`} className="w-full">
                        {(r.instrument !== 'cash' || choices.length === 0) && <option value={NEW_ACCOUNT}>Make new</option>}
                        {choices.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
        <DialogActions>
          {close}
          <SubmitButton pendingLabel="Saving…">Save</SubmitButton>
        </DialogActions>
      </form>
    </section>
  );
}
