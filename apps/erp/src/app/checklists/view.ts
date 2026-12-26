/** T-779 / WO-16 - how the day's checklists are ordered and worded. Presentation only: who may send and what is due come from the domain. */
import type { Tone } from '@/components/ui';
import { personName } from '@/lib/person-name';

export type Shift = 'opening' | 'mid' | 'closing';
export type ReportStatus = 'submitted' | 'sent_back' | 'accepted';

export const SHIFT_LABEL: Readonly<Record<Shift, string>> = { opening: 'Opening', mid: 'Mid', closing: 'Closing' };
const SHIFT_RANK: Readonly<Record<Shift, number>> = { opening: 0, mid: 1, closing: 2 };

export interface RowState {
  readonly label: 'Missing' | 'Sent back' | 'Sent' | 'Accepted';
  readonly tone: Tone;
  readonly rank: number;
}

const MISSING: RowState = { label: 'Missing', tone: 'danger', rank: 0 };
const STATE: Readonly<Record<ReportStatus, RowState>> = {
  sent_back: { label: 'Sent back', tone: 'warning', rank: 1 },
  submitted: { label: 'Sent', tone: 'info', rank: 2 },
  accepted: { label: 'Accepted', tone: 'success', rank: 3 },
};

export const stateOf = (status: ReportStatus | null): RowState => (status === null ? MISSING : STATE[status]);

export interface TemplateRef {
  readonly id: string;
  readonly shift: Shift;
  readonly name: string;
  readonly positionId: string | null;
  readonly sortOrder: number;
}

export interface DaySource {
  /** Template ids the domain says are due that day. */
  readonly due: readonly string[];
  readonly reports: ReadonlyArray<{ readonly report: { readonly templateId: string; readonly status: ReportStatus; readonly submittedBy: string; readonly submittedAt: Date } }>;
  readonly templates: readonly TemplateRef[];
  readonly positions: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly people: ReadonlyArray<{ readonly id: string; readonly displayName: string }>;
}

export interface DayRow {
  readonly templateId: string;
  readonly shift: Shift;
  readonly name: string;
  readonly position: string;
  readonly state: RowState;
  readonly by: string | null;
  readonly at: Date | null;
}

export function buildDayRows(source: DaySource): DayRow[] {
  const byTemplate = new Map(source.reports.map((r) => [r.report.templateId, r.report]));
  const ids = new Set([...source.due, ...byTemplate.keys()]);
  const positionName = new Map(source.positions.map((p) => [p.id, p.name]));
  return source.templates
    .filter((t) => ids.has(t.id))
    .map((t) => {
      const report = byTemplate.get(t.id);
      return {
        row: {
          templateId: t.id,
          shift: t.shift,
          name: t.name,
          position: t.positionId === null ? 'Anyone' : (positionName.get(t.positionId) ?? 'Unknown position'),
          state: stateOf(report?.status ?? null),
          by: report ? personName(source.people, report.submittedBy) : null,
          at: report?.submittedAt ?? null,
        },
        sortOrder: t.sortOrder,
      };
    })
    .sort(
      (a, b) =>
        a.row.state.rank - b.row.state.rank || SHIFT_RANK[a.row.shift] - SHIFT_RANK[b.row.shift] || a.sortOrder - b.sortOrder || a.row.name.localeCompare(b.row.name),
    )
    .map((x) => x.row);
}

/** Which controls the record page draws. The rights and the open day are the server's answers; the action is refused again when pressed. */
export function panelFor(input: { status: ReportStatus | null; canSend: boolean; canReview: boolean; dayOpen: boolean }): 'fill' | 'fix' | 'review' | 'read' {
  if (input.status === null) return input.canSend && input.dayOpen ? 'fill' : 'read';
  if (input.status === 'sent_back') return input.canSend ? 'fix' : 'read';
  if (input.status === 'submitted' && input.canReview) return 'review';
  return 'read';
}
