import type { BusinessRuleChange, BusinessRuleItem } from '@shareat/domain';
import { requirePageAccess } from '../../../lib/page-access';
import { withFlash } from '../../../lib/flash';
import { typedFor } from '../../../lib/keep-typing';
import { setBusinessRuleAction } from './actions';
import { FLAG_OPTIONS, fromWords, inputValue, lowersStockWords, madeOn, rulesView, sharedDayWinners, showDay, showValue } from './lib';
import { BUSINESS_RULE_EDIT, ruleRecordId } from './typed-forms';
import { NAV_LINK } from '@/components/action-link';
import { Page } from '@/components/shell/Page';
import { MoreLine } from './MoreLine';
import { EditableRecord } from '@/components/forms';
import { Badge, Field, FlashBanner, FormGrid, Input, Select, Tabs, Textarea } from '@/components/ui';
import { SETTINGS_BUSINESS_RULE_RULES, nativeAttrs } from '@shareat/domain/field-rules';

export const metadata = { title: 'Business rules — Shareat System' };
export const dynamic = 'force-dynamic';

/** How many past rows show before the rest fold under "earlier changes". */
const HISTORY_SHOWN = 3;

const HOUR_BOX = { type: 'number', inputMode: 'numeric', step: 1, min: 0, max: 23 } as const;
const MINUTES_BOX = { type: 'number', inputMode: 'numeric', step: 1, min: 1, max: 600 } as const;

const NEW_VALUE_LABEL: Record<BusinessRuleItem['unit'], string> = { money: 'New value (pesos)', percent: 'New value (percent)', hour: 'New value (hour, 0–23)', minutes: 'New value (minutes)', hours: 'New value (hours)', days: 'New value (days)', flag: 'New setting', times: 'New value (times)', count: 'New value (number)' };

/**
 * `/settings/business-rules`. T-512 (T-511 S5c).
 *
 * The figures the system checks money against, each changed from a date the admin chooses. A change never rewrites the past: days before
 * the date keep the old value, and every change keeps who made it and why. Admin only (`manage_business_rules`).
 */
export default async function BusinessRulesPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; tab?: string }> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/settings/business-rules');
  if (refusal) return refusal;
  const view = await rulesView(actor);

  const keys = view.groups.map((g) => g.key);
  const tab = keys.find((k) => k === sp.tab) ?? keys[0] ?? 'settlement';
  const group = view.groups.find((g) => g.key === tab) ?? view.groups[0];
  const tabItems = view.groups.map((g) => ({ key: g.key, label: g.heading, count: g.items.length, attention: g.items.filter((i) => i.scheduled.length > 0).length }));

  return (
    <Page
      density="table"
      className="space-y-4"
      title="Business rules"
      crumb={<><a href="/settings" className={NAV_LINK}>Settings</a> / Business rules</>}
      description="The figures the system checks money against. A new value starts on a day you choose; days before keep the old value."
    >
      <FlashBanner flash={sp} />

      <Tabs basePath="/settings/business-rules" items={tabItems} current={tab} label="Business rule groups" attentionWords="scheduled" />

      {group && (
        <section aria-label={group.heading} data-rules-tab={group.key} className="rounded-[20px] border border-surface-border bg-surface">
          <div className="hidden grid-cols-[minmax(0,1fr)_10rem_10rem] gap-x-4 rounded-t-[20px] bg-canvas px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted md:grid">
            <span>{group.heading}</span>
            <span className="text-right">In force today</span>
            <span />
          </div>
          <div className="divide-y divide-surface-border">
            {group.items.map((item) => (
              <article key={item.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-3 py-2 md:min-h-[52px] md:grid-cols-[minmax(0,1fr)_10rem_10rem]">
                <h3 className="min-w-0 truncate text-base font-medium">{item.label}</h3>
                <p className="text-right">
                  <span className="sr-only">In force today</span>
                  <span className="text-lg font-semibold tabular-nums">{showValue(item.unit, item.current)}</span>
                  {item.scheduled.length > 0 && (
                    <span data-scheduled-badge className="ml-2 align-middle"><Badge tone="info" label={`Changes on ${showDay(item.scheduled.map((c) => c.effectiveFrom).sort()[0]!)}`} /></span>
                  )}
                </p>
                <div className="col-span-2 flex justify-end md:col-span-1">
                  <EditableRecord
                    action={setBusinessRuleAction}
                    label={item.label}
                    hidden={{ key: item.key }}
                    editText="Change from a date"
                    rules={SETTINGS_BUSINESS_RULE_RULES}
                    typed={typedFor(sp, BUSINESS_RULE_EDIT, ruleRecordId(item.key), actor.personId)}
                  >
                    <FormGrid>
                      <Field label={NEW_VALUE_LABEL[item.unit]} rule={SETTINGS_BUSINESS_RULE_RULES.value}>
                        {/* An hour or a count of minutes is a whole-number box (step 1; 0 to 23, 1 to 600, or the days range): the field rule's pattern alone would let 4.5 through; the writer refuses a fraction too. */}
                        {item.unit === 'flag' ? (
                          // An on/off rule is a two-choice list that posts "1" or "0" (T-575); the writer refuses anything else.
                          <Select {...nativeAttrs(SETTINGS_BUSINESS_RULE_RULES.value)} defaultValue={inputValue('flag', item.current)}>
                            {FLAG_OPTIONS.map((o) => (
                              <option key={o.value} value={o.value}>
                                {o.label}
                              </option>
                            ))}
                          </Select>
                        ) : (
                          <Input {...nativeAttrs(SETTINGS_BUSINESS_RULE_RULES.value)} {...(item.unit === 'hour' ? HOUR_BOX : item.unit === 'minutes' ? MINUTES_BOX : item.unit === 'days' || item.unit === 'hours' || item.unit === 'count' ? { type: 'number', inputMode: 'numeric', step: 1, min: Number(item.min), max: Number(item.max) } as const : { inputMode: 'decimal' as const })} defaultValue={inputValue(item.unit, item.current)} className="w-full text-right" />
                        )}
                      </Field>
                      <Field label="Starts on" rule={SETTINGS_BUSINESS_RULE_RULES.effectiveFrom}>
                        <Input {...nativeAttrs(SETTINGS_BUSINESS_RULE_RULES.effectiveFrom)} type="date" min={view.today} defaultValue={view.tomorrow} className="w-full" />
                      </Field>
                      <Field label="Why is it changing?" span="full" rule={SETTINGS_BUSINESS_RULE_RULES.reason}>
                        <Textarea {...nativeAttrs(SETTINGS_BUSINESS_RULE_RULES.reason)} rows={3} className="w-full" />
                      </Field>
                    </FormGrid>
                  </EditableRecord>
                </div>
                {item.key === 'stock.lower_at_each_sale' && (
                  <p data-lowers-stock-at className="col-span-2 text-sm font-medium md:col-span-3">
                    {lowersStockWords(view.lowersStockFlagOn, view.lowersStockAt)}
                  </p>
                )}
                <div className="col-span-2 md:col-span-3">
                  <MoreLine text={item.help}>
                    <Scheduled item={item} winners={sharedDayWinners(item)} />
                    <History item={item} today={view.today} winners={sharedDayWinners(item)} />
                  </MoreLine>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
    </Page>
  );
}

function ChangeRow({ item, change, wins }: { item: BusinessRuleItem; change: BusinessRuleChange; wins: boolean }) {
  return (
    <li className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm">
      <span className="font-medium tabular-nums">{showValue(item.unit, change.value)}</span>
      <span>{fromWords(change)}</span>
      {wins ? <Badge tone="info" label="In force from that day" /> : null}
      <span className="basis-full min-w-0 break-words text-neutral-600 dark:text-neutral-400">
        {change.reason}
        {change.setByName ? ` · ${change.setByName}, ${madeOn(change)}` : null}
      </span>
    </li>
  );
}

/** Changes that start after today. Hidden when there are none. */
function Scheduled({ item, winners }: { item: BusinessRuleItem; winners: ReadonlySet<string> }) {
  if (item.scheduled.length === 0) return null;
  return (
    <div>
      <h4 className="text-sm font-medium">Scheduled changes</h4>
      <ul className="mt-1 space-y-1.5">
        {item.scheduled.map((c) => (
          <ChangeRow key={c.id} item={item} change={c} wins={winners.has(c.id)} />
        ))}
      </ul>
    </div>
  );
}

/** Rows already in force or past, newest first; the oldest fold under a line so a long history does not push the next rule down. */
function History({ item, today, winners }: { item: BusinessRuleItem; today: string; winners: ReadonlySet<string> }) {
  const past = item.history.filter((c) => c.effectiveFrom.localeCompare(today) <= 0);
  if (past.length === 0) return null;
  const shown = past.slice(0, HISTORY_SHOWN);
  const older = past.slice(HISTORY_SHOWN);
  return (
    <div>
      <h4 className="text-sm font-medium">History</h4>
      <ul className="mt-1 space-y-1.5">
        {shown.map((c) => (
          <ChangeRow key={c.id} item={item} change={c} wins={winners.has(c.id)} />
        ))}
      </ul>
      {older.length > 0 && (
        <details className="mt-1.5">
          <summary className="inline-flex min-h-8 cursor-pointer items-center text-sm text-neutral-600 dark:text-neutral-400">Show {older.length} earlier {older.length === 1 ? 'change' : 'changes'}</summary>
          <ul className="mt-1.5 space-y-1.5">
            {older.map((c) => (
              <ChangeRow key={c.id} item={item} change={c} wins={winners.has(c.id)} />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
