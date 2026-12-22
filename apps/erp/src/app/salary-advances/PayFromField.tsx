'use client';

/**
 * Salary advance "Pay from" picker matching the expense `<MoneyLines>` payment picker:
 * lists all eligible accounts with live balances, grouped into coverage bands (`Can cover ₱X` / `Short` / `Empty`),
 * shows other-branch accounts (for managers holding `transfer_funds`), and displays live `judgeDraw` overdraft feedback.
 *
 * Imports ONLY the DB-free `@shareat/domain/money-lines` subpath (never the package barrel) so Postgres never enters the browser bundle.
 */
import { useEffect, useMemo, useState } from 'react';
import { compare, money } from '@shareat/core/money';
import { SALARY_ADVANCE_RECORD_RULES, type NativeAttrs } from '@shareat/domain/field-rules';
import {
  availableOf,
  groupSourcesByCoverage,
  judgeDraw,
  labelOf,
  tryMoney,
  type SourceOption,
} from '@shareat/domain/money-lines';
import { Field, Select } from '@/components/ui';

const peso = (v: string | number) =>
  `₱${Number(v).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const optionText = (s: SourceOption, branch = ''): string =>
  `${labelOf(s)}${branch} · ${s.kind === 'float' ? 'float' : s.custodian}  ${peso(availableOf(s))}`;

export interface PayFromFieldProps {
  ownSources: readonly SourceOption[];
  otherStoreSources?: readonly SourceOption[];
  storeNames?: Record<string, string>;
  defaultAccountId?: string;
  initialAmount?: string;
  /** `nativeAttrs(SALARY_ADVANCE_RECORD_RULES.moneyAccountId)`, spread by the page inside its CheckedForm (the live-check guard wants the spread beside the form). */
  selectAttrs: NativeAttrs;
}

const NO_SOURCES: SourceOption[] = [];
const NO_NAMES: Record<string, string> = {};

export function PayFromField({
  ownSources,
  otherStoreSources = NO_SOURCES,
  storeNames = NO_NAMES,
  defaultAccountId = '',
  initialAmount = '',
  selectAttrs,
}: PayFromFieldProps) {
  const [selectedId, setSelectedId] = useState(defaultAccountId);
  const [rawAmount, setRawAmount] = useState(initialAmount);

  useEffect(() => {
    const form = document.querySelector<HTMLFormElement>('[data-record-advance]');
    const amountInput = form?.querySelector<HTMLInputElement>('input[name="amount"]');
    if (!amountInput) return;
    const sync = () => setRawAmount(amountInput.value.replaceAll(',', '').trim());
    sync();
    amountInput.addEventListener('input', sync);
    return () => amountInput.removeEventListener('input', sync);
  }, []);

  const needed = useMemo(() => tryMoney(rawAmount) ?? money('0'), [rawAmount]);
  const hasAmount = compare(needed, money('0')) > 0;

  const ownGroups = useMemo(() => groupSourcesByCoverage(ownSources, needed), [ownSources, needed]);
  const otherGroups = useMemo(() => groupSourcesByCoverage(otherStoreSources, needed), [otherStoreSources, needed]);

  const selectedSource = useMemo(() => {
    for (const s of ownSources) if (s.kind !== 'float' && s.id === selectedId) return s;
    for (const s of otherStoreSources) if (s.kind !== 'float' && s.id === selectedId) return s;
    return null;
  }, [ownSources, otherStoreSources, selectedId]);

  const verdict = useMemo(() => {
    if (!hasAmount || !selectedSource) return null;
    const v = judgeDraw(
      {
        name: selectedSource.name,
        custodian: selectedSource.custodian,
        overdraftLimit: selectedSource.overdraftLimit,
        floatTarget: selectedSource.floatTarget,
      },
      money(availableOf(selectedSource)),
      needed,
    );
    return v.message ? v : null;
  }, [hasAmount, needed, selectedSource]);

  return (
    <Field label="Pay from" width="name" rule={SALARY_ADVANCE_RECORD_RULES.moneyAccountId}>
      <Select
        {...selectAttrs}
        value={selectedId}
        onChange={(e) => setSelectedId(e.target.value)}
        className="w-full"
      >
        <option value="">— choose —</option>
        {ownGroups.map((group) => (
          <optgroup
            key={`own-${group.band}`}
            label={group.band === 'covers' && hasAmount ? `${group.label} ${peso(needed)}` : group.label}
          >
            {group.sources.map((s) => {
              if (s.kind === 'float') return null;
              return (
                <option key={s.id} value={s.id}>
                  {optionText(s)}
                </option>
              );
            })}
          </optgroup>
        ))}
        {otherGroups.map((group) => (
          <optgroup
            key={`other-${group.band}`}
            label={
              group.band === 'covers' && hasAmount
                ? `Another branch — ${group.label} ${peso(needed)}`
                : `Another branch — ${group.label}`
            }
          >
            {group.sources.map((s) => {
              if (s.kind === 'float') return null;
              const branch = storeNames[s.storeId] ? ` — ${storeNames[s.storeId]}` : '';
              return (
                <option key={s.id} value={s.id}>
                  {optionText(s, branch)}
                </option>
              );
            })}
          </optgroup>
        ))}
      </Select>
      {verdict ? (
        <p
          role={verdict.blocked ? 'alert' : 'status'}
          className={verdict.blocked ? 'mt-1 text-xs font-semibold text-danger' : 'mt-1 text-xs text-warning-ink'}
        >
          {verdict.message}
        </p>
      ) : null}
    </Field>
  );
}
