/** HelpTip - T-448. Since T-767 S1 it is `SignalTip kind="help"`; the 9 callers do not change. */
import { SignalTip, type SignalTipProps } from './SignalTip';

export type HelpTipProps = Omit<SignalTipProps, 'kind'>;

export function HelpTip(props: HelpTipProps) {
  return <SignalTip kind="help" {...props} />;
}
