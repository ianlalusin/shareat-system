import { CountUp } from '@/components/feedback/CountUp';

/**
 * T-387 S5. The editorial hero: one big sales figure (counts up once, final text in SSR), the change
 * against the previous equal-length range, and one plain sentence under it.
 */
export function HeroNumber({
  kicker,
  value,
  text,
  delta,
  lede,
}: {
  kicker: string;
  value: number;
  text: string;
  delta: { pct: string | null; abs: string; up: boolean; same: boolean; against: string } | null;
  lede?: string;
}) {
  return (
    <div className="dash-rise flex [container-type:inline-size] min-w-0 flex-col gap-4">
      <p className="m-0 text-xs font-bold uppercase tracking-[0.14em] text-muted">{kicker}</p>
      <div className="break-words font-display text-[clamp(28px,9cqi,64px)] font-extrabold leading-tight tracking-tight tabular-nums">
        <span className="erp-peso align-top">₱</span>
        <CountUp value={value} text={text} />
      </div>
      {delta?.same ? (
        <div className="text-base text-muted">Same as last period</div>
      ) : delta ? (
        <div className="flex flex-wrap items-center gap-3">
          {delta.pct !== null ? (
            <span
              className={
                delta.up
                  ? 'inline-flex h-8 items-center gap-1.5 rounded-full bg-success px-3 text-sm font-bold tabular-nums text-canvas'
                  : 'inline-flex h-8 items-center gap-1.5 rounded-full border border-danger px-3 text-sm font-bold tabular-nums text-danger'
              }
            >
              <span aria-hidden="true">{delta.up ? '▲' : '▼'}</span>
              {delta.pct}
            </span>
          ) : null}
          <span className="text-base text-muted">
            <span className="erp-peso">₱</span>{delta.abs} {delta.up ? 'more' : 'less'} than {delta.against}
          </span>
        </div>
      ) : null}
      {lede ? <p className="m-0 max-w-[30ch] text-xl leading-snug">{lede}</p> : null}
    </div>
  );
}
