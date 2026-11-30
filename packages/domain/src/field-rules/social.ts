/**
 * T-654 S1 field rules for the Messenger inbox. The domain checks the same limits again (after `authorize`) and owns the sentences.
 * ⛔ No sentence here ever repeats what was typed: a token or a secret must never be echoed back (the pattern rules' messages name the shape, not the value).
 */
import { defineFieldRules } from './check';

/** Connect a Facebook page: the page id (digits), a name for the screen, and the three secrets (write-only). The store is a hidden list judged by the domain. */
export const SOCIAL_CHANNEL_RULES = defineFieldRules('social.connectChannel', {
  pageId: {
    label: 'The page id',
    kind: 'pattern',
    pattern: '^[0-9]{5,30}$',
    patternSays: 'digits only, 5 to 30 of them',
    requires: 'Enter the Facebook page id: digits only, 5 to 30 of them.',
  },
  pageName: { label: 'The page name', kind: 'text', min: 1, max: 120, plainText: true, requires: 'Give the page a name of 1 to 120 characters, for example "Shareat Lipa".' },
  pageToken: {
    label: 'The page token',
    kind: 'pattern',
    pattern: '^\\S{20,600}$',
    patternSays: 'the whole token from Meta, with no spaces (20 to 600 characters)',
    requires: 'Paste the whole page token from Meta, with no spaces in it (20 to 600 characters).',
  },
  appSecret: {
    label: 'The app secret',
    kind: 'pattern',
    pattern: '^\\S{8,200}$',
    patternSays: 'the whole app secret from Meta, with no spaces (8 to 200 characters)',
    requires: 'Paste the whole app secret from Meta, with no spaces in it (8 to 200 characters).',
  },
  verifyToken: {
    label: 'The verify token',
    kind: 'pattern',
    pattern: '^[A-Za-z0-9._-]{8,100}$',
    patternSays: 'letters, digits, dot, dash and underscore, 8 to 100 of them',
    requires: 'Use only letters, numbers, dot (.), dash (-) or underscore (_), 8 to 100 characters. No spaces and no symbols like @ ! #. Paste the same one into Meta.',
  },
});

/** T-665 S0: a further page of an org that already has a working one: only the page's own three facts. The app secret and verify token belong to the Meta app and are copied server-side. */
export const SOCIAL_CHANNEL_COPY_RULES = defineFieldRules('social.connectChannelCopy', {
  pageId: SOCIAL_CHANNEL_RULES.pageId,
  pageName: SOCIAL_CHANNEL_RULES.pageName,
  pageToken: SOCIAL_CHANNEL_RULES.pageToken,
});

/** Replace secrets on a connected page: each is optional (left blank = unchanged), but one that is typed must have the same shape as when connecting. */
export const SOCIAL_CHANNEL_EDIT_RULES = defineFieldRules('social.editChannel', {
  pageName: { label: 'The page name', kind: 'text', min: 1, max: 120, plainText: true, requires: 'Give the page a name of 1 to 120 characters, for example "Shareat Lipa".' },
  pageToken: {
    label: 'The page token',
    optional: true,
    kind: 'pattern',
    pattern: '^\\S{20,600}$',
    patternSays: 'the whole token from Meta, with no spaces (20 to 600 characters)',
    requires: 'Paste the whole page token from Meta, with no spaces in it (20 to 600 characters).',
  },
  appSecret: {
    label: 'The app secret',
    optional: true,
    kind: 'pattern',
    pattern: '^\\S{8,200}$',
    patternSays: 'the whole app secret from Meta, with no spaces (8 to 200 characters)',
    requires: 'Paste the whole app secret from Meta, with no spaces in it (8 to 200 characters).',
  },
  verifyToken: {
    label: 'The verify token',
    optional: true,
    kind: 'pattern',
    pattern: '^[A-Za-z0-9._-]{8,100}$',
    patternSays: 'letters, digits, dot, dash and underscore, 8 to 100 of them',
    requires: 'Use only letters, numbers, dot (.), dash (-) or underscore (_), 8 to 100 characters. No spaces and no symbols like @ ! #. Paste the same one into Meta.',
  },
});

/** The reply box: what staff send to the customer. 1 to 2000 characters (Messenger's own limit). Line breaks are fine. */
export const SOCIAL_REPLY_RULES = defineFieldRules('social.sendReply', {
  body: { label: 'The reply', kind: 'text', min: 1, max: 2000, plainText: true, requires: 'Type a reply of 1 to 2000 characters.' },
});
