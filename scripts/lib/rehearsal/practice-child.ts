/** T-809 - the replay child of `cutover:rehearse practice`. Its environment is what `practiceChildEnv` built and nothing else: ⛔ it must never load `.env.local`. */
import { liveV1ErpDocLister } from '@shareat/domain';
import { reportChildFailure, runPracticeChild } from './practice-run';

runPracticeChild(liveV1ErpDocLister()).then(
  () => process.exit(0),
  (e: unknown) => {
    reportChildFailure(e);
    process.exit(1);
  },
);
