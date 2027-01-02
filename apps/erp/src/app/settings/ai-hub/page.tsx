import { getAiHubView, listKnowledge, type AiHubView, type AiModelView, type AiProviderView } from '@shareat/domain';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { AI_SETTINGS_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { storeListScope } from '../../../lib/store-scope';
import { withFlash } from '../../../lib/flash';
import { typedFor } from '../../../lib/keep-typing';
import { peso } from '../../../lib/format';
import { withOrgPrincipal } from '../../expenses/lib';
import { activateModelAction, checkModelsAction, removeKeyAction, saveSettingsAction, storeSwitchAction, testModelAction } from './actions';
import { FallbackOrder } from './FallbackOrder';
import { KeyEditor } from './KeyEditor';
import { KnowledgeSection } from './KnowledgeSection';
import { TestBadge } from './model-bits';
import { PriceEdit, PriceLine } from './PriceEditor';
import { AI_SETTINGS_EDIT } from './typed-forms';
import { Page } from '@/components/shell/Page';
import { EditableRecord } from '@/components/forms';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Badge, Banner, Card, Field, FlashBanner, FormGrid, Input, Switch, SwitchField, EmptyNote, SignalTip, DataTable } from '@/components/ui';

export const metadata = { title: 'AI hub — Shareat System' };
export const dynamic = 'force-dynamic';

const when = (d: Date): string => formatBusinessDateTime(d, { dateStyle: 'medium' });

/**
 * `/settings/ai-hub`. T-640 (docs/tasks/640-ai-hub.md), laid out again in T-642 (docs/tasks/642-ai-hub-screen-redesign.md). Super admin only (`manage_ai_hub`).
 *
 * Provider keys (typed here, stored encrypted, never shown back: only the last 4 characters), the fallback order of the models that are switched on, the models still to test or switch on (T-807: full width, each with its price),
 * the monthly cap and the daily limit, the AI switches, and what this month has cost. ⛔ This page never receives a key or its ciphertext: the read model has neither.
 */
export default async function AiHubPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; knowledge?: string; store?: string }> }) {
  const sp = await withFlash(searchParams);
  // T-771 S2: the Stores list follows the top bar (one store, or All stores). Spend, providers, caps and knowledge stay organisation-wide.
  const scope = await storeListScope('/settings/ai-hub', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeId } = scope;
  const view = await withOrgPrincipal(actor.orgId, (tx) => getAiHubView(tx, actor));
  // T-752: the Knowledge section; `?knowledge=<id>` (an id, never a text) opens one document in the form, `new` opens it empty
  const knowledge = await withOrgPrincipal(actor.orgId, (tx) => listKnowledge(tx, actor, { openId: sp.knowledge ?? null }));

  return (
    <Page
      density="table"
      className="space-y-8"
      title="AI hub"
      description="Where the company's AI providers are set up: their keys, which models may answer, in what order, and how much may be spent. Nothing here lets AI change a record."
    >
      <FlashBanner flash={sp} />
      {view.masterKey !== 'ok' && (
        <Banner tone="warning">
          <strong>The server has no usable encryption key for the AI hub yet</strong>, so provider keys cannot be saved or used. Ask whoever runs the server to set <code>AI_KEYS_MASTER_KEY</code> (the notes in <code>.env.example</code> say how), then reload this page.
        </Banner>
      )}

      {/* T-642: below lg one column in the order spend, fallback order, providers, caps, stores. From lg two columns: a sticky left column (spend, fallback order, caps) and providers and stores on the right.
          busiest-first: Usage first on both layouts (T-683). `contents` makes the two wrappers vanish below lg, so the `order-*` classes can reorder the sections inside one flex column. */}
      <div className="flex flex-col gap-8 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-start">
        <div className="contents lg:sticky lg:top-32 lg:-m-1 lg:flex lg:max-h-[calc(100dvh-6rem)] lg:min-w-0 lg:flex-col lg:gap-8 lg:overflow-y-auto lg:p-1">
          <div className="order-1 lg:order-none">
            <Usage view={view} />
          </div>
          <div className="order-2 lg:order-none">
            <Order view={view} sync={sp.ok ?? sp.error ?? ''} />
          </div>
          <section className="order-4 space-y-4 lg:order-none" aria-labelledby="limits-h">
            <h2 id="limits-h" className="text-lg font-semibold">
              Spending cap and limits
            </h2>
            <EditableRecord
              action={saveSettingsAction}
              label="AI limits"
              summary={[
                { label: 'AI features', value: view.settings.enabled ? 'On' : 'Off' },
                { label: 'Replace retired models', value: view.settings.autoReplace ? 'On' : 'Off' },
                { label: 'Monthly cap', value: peso(String(view.settings.monthlyCapPesos)) },
                { label: 'Questions per person per day', value: `${view.settings.dailyLimitPerPerson} (administrators have no limit)` },
                { label: 'Pesos per US dollar', value: view.settings.pesosPerUsd },
                { label: 'Warn administrators at', value: `${view.settings.warnAtPercent}% of the cap` },
              ]}
              hidden={{}}
              typed={typedFor(sp, AI_SETTINGS_EDIT, '', actor.personId)}
              rules={AI_SETTINGS_RULES}
            >
              <FormGrid className="text-sm">
                <div className="erp-form-field erp-fs-S min-w-0">
                  <SwitchField name="enabled" value="1" defaultOn={view.settings.enabled} label="AI features" />
                </div>
                <div className="erp-form-field erp-fs-S min-w-0">
                  <SwitchField name="autoReplace" value="1" defaultOn={view.settings.autoReplace} label="Replace retired models" />
                  <SignalTip kind="help" label="Replace retired models">When a provider retires a model, the newest one of the same kind takes its place, but only after it passes the Test and can call tools. Turn this off to choose yourself.</SignalTip>
                </div>
                <Field label="Monthly cap (pesos)" rule={AI_SETTINGS_RULES.monthlyCapPesos}>
                  <Input {...nativeAttrs(AI_SETTINGS_RULES.monthlyCapPesos)} defaultValue={String(view.settings.monthlyCapPesos)} className="w-full text-right" />
                </Field>
                <Field label="Questions per person per day" rule={AI_SETTINGS_RULES.dailyLimitPerPerson}>
                  <Input {...nativeAttrs(AI_SETTINGS_RULES.dailyLimitPerPerson)} defaultValue={String(view.settings.dailyLimitPerPerson)} className="w-full text-right" />
                </Field>
                <Field label="Pesos per US dollar" rule={AI_SETTINGS_RULES.pesosPerUsd}>
                  <Input {...nativeAttrs(AI_SETTINGS_RULES.pesosPerUsd)} inputMode="decimal" defaultValue={view.settings.pesosPerUsd} className="w-full text-right" />
                </Field>
                <Field label="Warn administrators at (% of the cap)" rule={AI_SETTINGS_RULES.warnAtPercent}>
                  <Input {...nativeAttrs(AI_SETTINGS_RULES.warnAtPercent)} defaultValue={String(view.settings.warnAtPercent)} className="w-full text-right" />
                </Field>
              </FormGrid>
            </EditableRecord>
            <SignalTip kind="help" label="Monthly cap">When the cap is reached every AI question is refused with a plain sentence until the 1st of next month (or until you raise it). The peso rate is what a call&apos;s cost is worked out at.</SignalTip>
          </section>
        </div>
        <div className="contents lg:flex lg:min-w-0 lg:flex-col lg:gap-8">
          <section className="order-3 space-y-4 lg:order-none" aria-labelledby="providers-h">
            <div className="flex items-center">
              <h2 id="providers-h" className="text-lg font-semibold">
              Providers and keys
            </h2>
              <SignalTip kind="help" label="Providers and keys">Paste a key from the provider. It is encrypted before it is saved and never shown again: only its last 4 characters. To change a key, press Edit and paste a new one.</SignalTip>
            </div>
            <div className="space-y-4">
              {view.providers.map((p) => (
                <ProviderCard key={`${p.provider}:${p.updatedAt?.getTime() ?? 0}`} p={p} />
              ))}
            </div>
          </section>

          <section className="order-5 space-y-4 lg:order-none" aria-labelledby="stores-h">
            <h2 id="stores-h" className="text-lg font-semibold">
              Stores
            </h2>
            <p className="text-sm text-muted">Switch AI features off for one store. A store with no choice made is on.</p>
            <ul className="divide-y divide-surface-border rounded-2xl border border-surface-border">
              {view.stores.filter((s) => (storeId ? s.storeId === storeId : scope.stores.some((h) => h.id === s.storeId))).map((s) => (
                <li key={s.storeId} className="flex flex-wrap items-center gap-4 p-4">
                  <span className="min-w-0 flex-1 font-medium">{s.name}</span>
                  <form action={storeSwitchAction}>
                    <input type="hidden" name="storeId" value={s.storeId} />
                    <input type="hidden" name="enabled" value={s.enabled ? '0' : '1'} />
                    <Switch on={s.enabled} label={`AI features at ${s.name}`} />
                  </form>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
      <NotInUse view={view} />
      <KnowledgeSection view={knowledge} opened={sp.knowledge ?? null} />
    </Page>
  );
}

function Usage({ view }: { view: AiHubView }) {
  const u = view.usage;
  const bar = Math.min(u.percent, 100);
  return (
    <section className="space-y-4" aria-labelledby="usage-h">
      <h2 id="usage-h" className="text-lg font-semibold">
        This month
      </h2>
      <Card className="space-y-4">
        <p className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <span className="text-2xl font-semibold tabular-nums">{peso(u.spentText)}</span>
          <span className="text-muted">
            of the {peso(u.capText)} cap ({u.percent}%)
          </span>
          {u.level === 'capped' ? <Badge tone="danger" label="Cap reached" /> : u.level === 'warn' ? <Badge tone="warning" label="Close to the cap" /> : <Badge tone="success" label="Within the cap" />}
        </p>
        <div role="progressbar" aria-label="Share of the monthly cap spent" aria-valuemin={0} aria-valuemax={100} aria-valuenow={bar} className="h-2 overflow-hidden rounded-full bg-canvas">
          <div className={`h-full rounded-full ${u.level === 'capped' ? 'bg-danger' : u.level === 'warn' ? 'bg-warning' : 'bg-success'}`} style={{ width: `${bar}%` }} />
        </div>
        {u.level === 'capped' && <Banner tone="error">The monthly cap is reached, so every AI question is being refused until the 1st of next month. Raise the cap below to open it again.</Banner>}
        {u.level === 'warn' && <Banner tone="warning">Spending has passed {view.settings.warnAtPercent}% of the monthly cap.</Banner>}
        {u.byFeature.length === 0 ? (
          <EmptyNote>Nothing has been spent on AI this month.</EmptyNote>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1">
            <UsageList title="By feature" lines={u.byFeature} />
            <UsageList title="By person" lines={u.byPerson} />
          </div>
        )}
      </Card>
    </section>
  );
}

function UsageList({ title, lines }: { title: string; lines: AiHubView['usage']['byFeature'] }) {
  return (
    <div>
      <h3 className="text-sm font-medium">{title}</h3>
      <ul className="mt-1 divide-y divide-surface-border text-sm">
        {lines.map((l) => (
          <li key={l.label} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2">
            <span className="min-w-0 break-words">{l.label}</span>
            <span className="tabular-nums text-muted">
              {l.calls} {l.calls === 1 ? 'call' : 'calls'} · {peso(l.costText)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ProviderCard({ p }: { p: AiProviderView }) {
  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-base font-medium">{p.label}</h3>
        {p.hasKey ? <Badge tone="success" label="Key saved" /> : <Badge tone="closed" label="No key yet" />}
      </div>
      {p.hasKey && p.updatedAt && (
        <p className="text-sm text-muted">
          Saved by {p.setByName} on {when(p.updatedAt)}.
        </p>
      )}
      <KeyEditor provider={p.provider} providerLabel={p.label} hasKey={p.hasKey} last4={p.last4} />
      {p.hasKey && (
        <details className="text-sm">
          <summary className="inline-flex min-h-11 cursor-pointer items-center text-muted">Remove this key</summary>
          <form action={removeKeyAction} className="mt-2 space-y-2">
            <input type="hidden" name="provider" value={p.provider} />
            <p>Removing the key also removes this provider&apos;s models from the order, and they will need a new test if you add the key again.</p>
            <SubmitButton variant="secondary" icon={null} pendingLabel="Removing…">
              Remove key
            </SubmitButton>
          </form>
        </details>
      )}
    </Card>
  );
}

function Order({ view, sync }: { view: AiHubView; sync: string }) {
  const byKey = new Map(view.models.map((m) => [`${m.provider}/${m.model}`, m]));
  const cards = view.order.flatMap((o) => {
    const m = byKey.get(`${o.provider}/${o.model}`);
    if (!m) return [];
    return [{
      provider: m.provider, model: m.model, label: m.label, providerLabel: m.providerLabel, test: m.test, toolCalling: m.toolCalling,
      centsPerMillionIn: m.centsPerMillionIn, centsPerMillionOut: m.centsPerMillionOut, priceNeeded: m.priceNeeded,
      replacedLine: replacedLine(m), retired: m.retired, whyNotReplaced: m.whyNotReplaced,
    }];
  });
  return (
    <section className="space-y-4" aria-labelledby="order-h">
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex items-center">
          <h2 id="order-h" className="text-lg font-semibold">
            Fallback order
          </h2>
          <SignalTip kind="help" label="Fallback order">Number 1 is tried first. If it times out, is rate-limited or is down, number 2 answers, and so on. The log shows which one did. Drag a card by its grip, or press Move earlier or Move later. A model can be switched on only after its Test passes (a tiny question with one tool); a failed test never switches off a model that already works.</SignalTip>
        </div>
        <form action={checkModelsAction} className="ml-auto flex flex-wrap items-center gap-4">
          <span className="text-sm text-muted">{view.lastCheckedAt ? `Last checked ${when(view.lastCheckedAt)}` : 'Last checked: never'}</span>
          <SubmitButton variant="secondary" icon={null} pendingLabel="Checking…">
            Check now
          </SubmitButton>
        </form>
      </div>
      <Card className="space-y-4">
        {cards.length === 0 ? (
          <EmptyNote>No model is switched on yet, so AI questions are refused. Test a model below, then switch it on.</EmptyNote>
        ) : (
          // the key changes with the saved order and with every flash, so a refused drag snaps back to what the server holds
          <FallbackOrder key={`${cards.map((c) => `${c.provider}/${c.model}`).join('|')}#${sync}`} cards={cards} />
        )}
      </Card>
    </section>
  );
}

const replacedLine = (m: AiModelView): string | null => (m.replaced ? `Replaced ${m.replaced.label} on ${when(m.replaced.on)}` : null);

/** The models that are off, newest first within a provider. A retired one is not listed. */
function NotInUse({ view }: { view: AiHubView }) {
  const providerPlace = new Map(view.providers.map((p, i) => [p.provider, i]));
  const idle = view.models
    .filter((m) => !m.active && m.hasKey && !m.retired)
    .sort((a, b) => providerPlace.get(a.provider)! - providerPlace.get(b.provider)! || (b.since?.getTime() ?? 0) - (a.since?.getTime() ?? 0) || a.label.localeCompare(b.label));
  const keyless = view.providers.filter((p) => !p.hasKey).map((p) => p.label);
  return (
    <section className="space-y-4" aria-labelledby="idle-h">
      <h2 id="idle-h" className="text-lg font-semibold">
        Not in use
      </h2>
      <DataTable
        label="Models not in use"
        noun="models"
        emptyWords="Every model that has a key is already in the order."
        rowKey={(m) => `${m.provider}/${m.model}`}
        rows={idle}
        columns={[
          {
            key: 'model',
            header: 'Model',
            searchText: (m) => `${m.label} ${m.providerLabel}`,
            cell: (m) => (
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  {m.label}
                  {m.isNew && <Badge tone="info" label="New" />}
                </p>
                <p className="text-sm text-muted">{m.providerLabel}</p>
                {replacedLine(m) && <p className="text-sm">{replacedLine(m)}</p>}
              </div>
            ),
          },
          { key: 'price', header: 'Price', sortValue: (m) => m.centsPerMillionIn, cell: (m) => <PriceLine m={m} /> },
          {
            key: 'test',
            header: 'Last test',
            cell: (m) => (
              <div className="space-y-2">
                <div className="whitespace-nowrap">
                  <TestBadge test={m.test} toolCalling={m.toolCalling} />
                </div>
                {m.testNote && (
                  <p className="text-sm">
                    {m.testNote}
                    {m.testedAt ? ` (${when(m.testedAt)})` : ''}
                  </p>
                )}
              </div>
            ),
          },
          {
            key: 'actions',
            header: 'Actions',
            phoneBare: true,
            cell: (m) => (
              <div className="flex flex-wrap items-center justify-end gap-2 xl:flex-nowrap">
                <PriceEdit m={m} />
                <form action={testModelAction}>
                  <input type="hidden" name="provider" value={m.provider} />
                  <input type="hidden" name="model" value={m.model} />
                  <SubmitButton variant="secondary" icon={null} pendingLabel="Testing…">
                    Test
                  </SubmitButton>
                </form>
                {m.canActivate && (
                  <form action={activateModelAction}>
                    <input type="hidden" name="provider" value={m.provider} />
                    <input type="hidden" name="model" value={m.model} />
                    <SubmitButton variant="secondary" icon={null} pendingLabel="Saving…">
                      Switch on
                    </SubmitButton>
                  </form>
                )}
              </div>
            ),
          },
        ]}
      />
      {view.olderHidden && <p className="text-sm text-muted">Older models are not shown.</p>}
      {keyless.length > 0 && <p className="text-sm text-muted">Models of a provider appear here once its key is saved: {keyless.join(', ')}.</p>}
    </section>
  );
}
