import { ActionIcon, type ActionIconName } from '@/components/ui/action-icons';

const STATES = {
  waiting: { name: 'Waiting', icon: 'clock', tone: 'text-signal-waiting' },
  'not-done': { name: 'Not done', icon: 'clock', tone: 'text-signal-waiting' },
  done: { name: 'Done', icon: 'check', tone: 'text-success' },
  'sent-back': { name: 'Sent back', icon: 'close', tone: 'text-danger' },
} as const satisfies Record<string, { name: string; icon: ActionIconName; tone: string }>;

export function StateTile({ state }: { readonly state: keyof typeof STATES }) {
  const { name, icon, tone } = STATES[state];
  return (
    <span role="img" aria-label={name} className={`flex h-16 w-16 shrink-0 items-center justify-center rounded-[10px] border border-field-border bg-surface ${tone}`}>
      <ActionIcon name={icon} size={32} />
    </span>
  );
}
