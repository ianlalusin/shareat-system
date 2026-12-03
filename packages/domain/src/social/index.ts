/** T-654 S1 - the Messenger inbox. The webhook door, the drafter, the staff inbox and the settings are the only things the apps call; secrets are opened only inside this folder. */
export { listSocialChannels, canCopyAppSecrets, connectSocialChannel, editSocialChannel, setSocialChannelStatus, socialSecretsReady } from './channels';
export type { SocialChannelView } from './channels';
export { verifyWebhookHandshake, receiveWebhook } from './inbound';
export type { WebhookDeps, WebhookOutcome, HandshakeResult, DraftRequest } from './inbound';
export { draftReplyForConversation, DRAFT_FEATURE } from './drafter';
export type { SocialDraftOutcome } from './drafter';
export { listInbox, inboxPulse, getConversationView, sendReply, resolvePendingSend, setConversationDone, discardDraft, purgeOldMessages, windowState, WINDOW_CLOSED_SENTENCE, WINDOW_MS } from './inbox';
export type { InboxRow, ConversationView, SendDeps } from './inbox';
export { MAX_WEBHOOK_BYTES } from './meta';
export { recentWebhookDeliveries, describeWebhookDelivery, WEBHOOK_HEALTH_CAP } from './webhook-health';
export type { WebhookDelivery, WebhookOutcomeKind } from './webhook-health';
