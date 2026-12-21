/**
 * T-752 field rules for Settings > AI hub > Knowledge. `saveKnowledgeDraft` checks the same limits again (after `authorize`) and owns the sentences.
 * ⛔ No sentence here ever repeats what was typed: the body is a private document.
 */
import { defineFieldRules } from './check';

/** The audience is a three-choice list judged by the domain (`everyone`, `manager`, `owner`). */
export const KNOWLEDGE_RULES = defineFieldRules('aiHub.saveKnowledge', {
  title: { label: 'The title', kind: 'text', min: 1, max: 120, plainText: true, requires: 'Type a title of 1 to 120 characters.' },
  body: {
    label: 'The text',
    kind: 'text',
    min: 1,
    max: 100000,
    plainText: true,
    requires: 'Paste the text of the document: 1 to 100,000 characters.',
  },
});

/** Retiring a document needs a reason (it is kept in the audit log, never the text). */
export const KNOWLEDGE_RETIRE_RULES = defineFieldRules('aiHub.retireKnowledge', {
  reason: { label: 'The reason', kind: 'text', min: 3, max: 300, plainText: true, requires: 'Say why this document is being retired, in 3 to 300 characters.' },
});
