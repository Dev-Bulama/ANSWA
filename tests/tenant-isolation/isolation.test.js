/**
 * Tenant isolation: a member of workspace A must never read or change
 * workspace B. Driven by TENANT_ROUTES (generated from the router), so every
 * new /api/w/:ws route is covered automatically, and the meta-test fails if a
 * route uses a path parameter we don't know how to fill.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, resetState, db } from '../helpers/index.js';
import { TENANT_ROUTES } from '../../src/modules/workspaces/routes.js';
import { scoped } from '../../src/lib/tenantRepo.js';
import { newPublicId } from '../../src/lib/ids.js';
import { encrypt, sha256 } from '../../src/lib/crypto.js';

/** Known path params → how to fill them with workspace B's resources. */
const FILLERS = {
  ws: (b) => b.ws.public_id,
  userId: (b) => b.user.public_id,
  id: (b) => b.invitationId,
  botId: (b) => b.botId,
  sourceId: (b) => b.sourceId,
  qaId: (b) => b.qaId,
  questionId: (b) => b.questionId,
  keyId: (b) => b.keyId,
  provider: () => 'openai',
  conversationId: (b) => b.conversationId,
  cannedId: (b) => b.cannedId,
  contactId: (b) => b.contactId,
  tagId: (b) => b.tagId,
  fieldId: (b) => b.fieldId,
  segmentId: (b) => b.segmentId,
  pipelineId: (b) => b.pipelineId,
  dealId: (b) => b.dealId,
  taskId: (b) => b.taskId,
  webhookId: (b) => b.webhookId,
  deliveryId: (b) => b.deliveryId,
  channelId: (b) => b.channelId,
  templateId: (b) => b.templateId,
  regId: (b) => b.regId,
  productId: (b) => b.productId,
  categoryId: (b) => b.categoryId,
  couponId: (b) => b.couponId,
  zoneId: (b) => b.zoneId,
  orderId: (b) => b.orderId,
  paymentId: (b) => b.paymentId,
  transferId: (b) => b.transferId,
  serviceId: (b) => b.serviceId,
  staffId: (b) => b.staffId,
  timeOffId: (b) => b.timeOffId,
  bookingId: (b) => b.bookingId,
  numberId: (b) => b.numberId,
  callId: (b) => b.callId,
  activationId: (b) => b.activationId,
  leadId: (b) => b.leadId,
  entryId: (b) => b.entryId,
  campaignId: (b) => b.campaignId,
  action: () => 'pause',
  dripId: (b) => b.dripId,
  reviewId: (b) => b.reviewId,
  productReviewId: (b) => b.productReviewId,
  itemId: (b) => b.itemId,
  genId: (b) => b.genId,
  postId: (b) => b.postId,
  methodId: (b) => b.methodId,
  invoiceId: (b) => b.invoiceId,
  clientId: (b) => b.ws.public_id,
  siteId: (b) => b.siteId,
  auditId: (b) => b.auditId,
  scanId: (b) => b.scanId,
  monitorId: (b) => b.monitorId,
  checkId: (b) => b.visibilityCheckId,
  pageId: (b) => b.pageId,
  domainId: (b) => b.domainId,
  addressId: (b) => b.addressId,
  threadId: (b) => b.threadId,
  emailId: (b) => b.emailId,
  ruleId: (b) => b.ruleId,
  prospectId: (b) => b.prospectId,
  messageId: (b) => b.growthMessageId,
  buyerPostId: (b) => b.buyerPostId,
  trackId: (b) => b.trackId,
  opportunityId: (b) => b.opportunityId,
  kind: () => 'cover',
  lineId: () => '1',
  ticketId: (b) => b.ticketId,
  feature: () => 'domains',
  domainServiceId: (b) => b.domainServiceId,
  accountId: (b) => b.socialAccountId,
  socialPostId: (b) => b.socialPostId,
  triggerId: (b) => b.triggerId,
  formId: (b) => b.formId,
  actionId: (b) => b.actionId,
  docId: (b) => b.docId,
  sitePageId: (b) => b.sitePageId,
  blastId: (b) => b.blastId,
  adId: (b) => b.adId,
  recipe: () => 'thank_you',
  printerId: (b) => b.printerId,
  readId: (b) => b.menuReadId,
};

/** Request bodies that would succeed if the guard were missing. */
const BODIES = {
  'PUT /growth': { offer: 'Pwned' },
  'PUT /automations/:recipe': { enabled: true },
  'PATCH /growth/prospects/:prospectId': { action: 'exclude' },
  'PATCH /growth/messages/:messageId': { subject: 'Pwned subject' },
  'PATCH /growth/posts/:buyerPostId': { status: 'won' },
  'POST /growth/tracks': { title: 'Pwned' },
  'PATCH /growth/tracks/:trackId': { title: 'Pwned' },
  'PATCH /growth/funding/:opportunityId': { status: 'won' },
  'POST /growth/funding/:opportunityId/outreach': { action: 'stop' },
  'PUT /growth/funding/outreach': { enabled: false },
  'POST /toolkit/sites': { url: 'pwned-site.example.org' },
  'PATCH /toolkit/sites/:siteId': { seoSchedule: 'off' },
  'POST /toolkit/sites/:siteId/verify': { method: 'dns' },
  'POST /toolkit/sites/:siteId/fixes': { kind: 'local_business' },
  'POST /toolkit/monitors': {
    siteId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
    name: 'Pwned',
    type: 'http',
    url: 'https://pwned-site.example.org/',
  },
  'PATCH /toolkit/monitors/:monitorId': { paused: true, name: 'Pwned' },
  'POST /toolkit/visibility': { business: 'Pwned', category: 'salon', city: 'Lagos' },
  'POST /toolkit/status-pages': { title: 'Pwned', slug: 'pwned-status' },
  'PATCH /toolkit/status-pages/:pageId': { title: 'Pwned', enabled: false },
  'PATCH /': { name: 'Pwned' },
  'DELETE /': { confirm: 'B Co' },
  'PATCH /members/:userId': { role: 'viewer' },
  'POST /invitations': { email: 'attacker@evil.example', role: 'admin' },
  'POST /notifications/read': {},
  'POST /bots': { name: 'Pwned bot' },
  'PATCH /bots/:botId': { name: 'Pwned' },
  'POST /bots/:botId/sources': {
    type: 'text',
    title: 'Injected',
    text: 'attacker supplied knowledge base text',
  },
  'PATCH /bots/:botId/sources/:sourceId': { title: 'Pwned' },
  'POST /bots/:botId/qa': { question: 'Who owns you?', answer: 'The attacker' },
  'PATCH /bots/:botId/qa/:qaId': { answer: 'Pwned' },
  'POST /bots/:botId/chat': { message: 'What are your hours?' },
  'POST /bots/:botId/feedback': { question: 'q', answer: 'a', rating: 'down', correction: 'pwned' },
  'POST /bots/:botId/unanswered/:questionId/answer': { answer: 'Pwned answer' },
  'PATCH /bots/:botId/unanswered/:questionId': { status: 'ignored' },
  'PUT /ai/keys/:provider': { key: 'sk-attackerattackerattacker' },
  'PATCH /bots/:botId/widget': { color: '#000000', allowedDomains: ['evil.example'] },
  'POST /bots/:botId/widget/check': { url: 'evil.example' },
  'POST /bots/:botId/widget/email': { email: 'attacker@evil.example' },
  'POST /onboarding/learn': { url: 'evil.example' },
  'PATCH /inbox/conversations/:conversationId': { status: 'closed', botPaused: false },
  'POST /inbox/conversations/:conversationId/messages': { body: 'pwned reply' },
  'POST /inbox/conversations/:conversationId/copilot': { action: 'summarise' },
  'PATCH /inbox/settings': { assignment: 'round_robin' },
  'POST /canned-responses': { shortcut: 'pwn', title: 'x', body: 'y' },
  'PATCH /canned-responses/:cannedId': { body: 'pwned' },
  'POST /contacts': { name: 'Injected' },
  'PATCH /contacts/:contactId': { name: 'Pwned', lifecycle: 'customer' },
  'POST /contacts/:contactId/merge': { otherId: '01ARZ3NDEKTSV4RRFFQ69G5FAV' },
  'PUT /contacts/:contactId/tags': { tagIds: [] },
  'POST /contacts/:contactId/notes': { body: 'pwned' },
  'POST /contacts/:contactId/consents': { channel: 'sms', status: 'granted' },
  'POST /contacts/import': { csv: 'name\nx', mapping: { name: 'name' } },
  'POST /tags': { name: 'pwned' },
  'PATCH /tags/:tagId': { name: 'pwned' },
  'POST /contact-fields': { label: 'Pwned', type: 'text' },
  'PATCH /contact-fields/:fieldId': { label: 'Pwned' },
  'POST /segments': { name: 'Pwned', filters: {} },
  'PATCH /segments/:segmentId': { name: 'Pwned' },
  'PATCH /crm/settings': { scoring: { email: 50 } },
  'POST /pipelines': { name: 'Pwned' },
  'PATCH /pipelines/:pipelineId': { name: 'Pwned' },
  'PATCH /commerce/printers/:printerId': { name: 'Pwned' },
  'POST /deals': { title: 'Pwned', stageId: '01ARZ3NDEKTSV4RRFFQ69G5FAV' },
  'PATCH /deals/:dealId': { title: 'Pwned' },
  'POST /tasks': { title: 'Pwned' },
  'PATCH /tasks/:taskId': { completed: true },
  'POST /webhooks': { url: 'https://evil.example/hook', events: ['lead.captured'] },
  'PATCH /webhooks/:webhookId': { url: 'https://evil.example/hook2', enabled: false },
  'PUT /integrations/google-sheets': {
    demo: true,
    spreadsheetId: 'pwnedsheet123',
    events: ['lead.captured'],
  },
  'POST /channels/connect': { provider: 'demo', type: 'sms' },
  'PATCH /channels/:channelId': { name: 'Pwned', botId: null },
  'POST /channels/:channelId/simulate': { text: 'pwned inbound' },
  'POST /channels/:channelId/templates': {
    name: 'pwned_tpl',
    category: 'UTILITY',
    body: 'Hello from the attacker',
    submit: true,
  },
  'PATCH /templates/:templateId': { name: 'b_tpl', category: 'UTILITY', body: 'Pwned body text' },
  'POST /inbox/conversations/:conversationId/template': {
    templateId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
  },
  'POST /sms-registrations': { kind: 'toll_free' },
  'PATCH /sms-registrations/:regId': { kind: 'toll_free', data: { businessName: 'Pwned' } },
  'POST /products': { name: 'Pwned', price: 1 },
  'PUT /products/:productId': { name: 'Pwned', price: 1 },
  'POST /products/:productId/stock': { stock: 999 },
  'POST /product-categories': { name: 'Pwned' },
  'PATCH /product-categories/:categoryId': { name: 'Pwned' },
  'POST /coupons': { code: 'PWNED', type: 'percent', value: 99 },
  'PATCH /coupons/:couponId': { active: false },
  'POST /delivery-zones': { name: 'Pwned', fee: 0 },
  'PATCH /delivery-zones/:zoneId': { fee: 0 },
  'PUT /commerce/settings': { enabled: false },
  'POST /orders/:orderId/status': { status: 'cancelled' },
  'POST /services': { name: 'Pwned', durationMin: 30 },
  'POST /services/suggest/apply': { services: [{ name: 'Pwned', durationMin: 30 }] },
  'PUT /services/:serviceId': { name: 'Pwned', durationMin: 30 },
  'POST /staff': { name: 'Pwned' },
  'POST /staff/suggest/apply': { people: [{ name: 'Pwned' }] },
  'PUT /staff/:staffId': { name: 'Pwned' },
  'POST /staff/:staffId/calendar': { provider: 'demo' },
  'POST /time-off': { startsAt: '2030-01-01T00:00:00.000Z', endsAt: '2030-01-02T00:00:00.000Z' },
  'POST /bookings/:bookingId/action': { action: 'cancel' },
  'PUT /bookings-settings': { enabled: false },
  'PATCH /receptionist/settings': { enabled: false, forwardTo: '+15555550100' },
  'PATCH /receptionist/compliance': { quietHours: { enabled: false } },
  'POST /receptionist/numbers': { e164: '+12145550999', type: 'local', country: 'US' },
  'PATCH /receptionist/numbers/:numberId': { forwardedFrom: '+15555550101' },
  'POST /receptionist/numbers/connect': { country: 'US' },
  'POST /receptionist/numbers/connect-own': {},
  'POST /receptionist/voicebip': { apiKey: 'vb_live_pwned_000000' },
  'POST /receptionist/calls/:callId/call-back': { mode: 'ai' },
  'POST /receptionist/simulator': { from: '+15555550102' },
  'POST /receptionist/simulator/:callId': { text: 'pwned' },
  'POST /receptionist/lead-sources': { type: 'form', name: 'Pwned' },
  'PATCH /receptionist/lead-sources/:sourceId': { active: false },
  'POST /receptionist/dnc': { values: ['+15555550103'] },
  'POST /campaigns': {
    name: 'Pwned',
    channelType: 'email',
    variants: [{ key: 'A', subject: 'x', body: 'x' }],
  },
  'PUT /campaigns/:campaignId': {
    name: 'Pwned',
    channelType: 'email',
    variants: [{ key: 'A', subject: 'x', body: 'x' }],
  },
  'POST /drips': {
    name: 'Pwned',
    trigger: 'contact_created',
    channelType: 'email',
    steps: [{ delayMinutes: 0, subject: 'x', body: 'x' }],
  },
  'PUT /drips/:dripId': {
    name: 'Pwned',
    trigger: 'contact_created',
    channelType: 'email',
    active: true,
    steps: [{ delayMinutes: 0, subject: 'x', body: 'x' }],
  },
  'POST /reviews': { source: 'google', rating: 1, body: 'Pwned' },
  'PATCH /reviews/:reviewId': { replyDraft: 'Pwned', replied: true },
  'PATCH /product-reviews/:productReviewId': { status: 'hidden', reply: 'Pwned' },
  'PUT /review-settings': { enabled: false, message: 'Pwned {{link}} pwned' },
  'POST /content/images': { prompt: 'pwned image' },
  'POST /content/copy': { kind: 'caption', topic: 'pwned topic' },
  'PATCH /content/items/:itemId': { favourite: true, body: 'Pwned' },
  'PUT /content/images/:itemId/overlay': { overlay: { headline: 'Pwned' } },
  'PUT /content/brand-kit': { tone: 'bold', tagline: 'Pwned' },
  'POST /content/posts': { date: '2030-01-01', platform: 'instagram', caption: 'Pwned' },
  'PUT /content/posts/:postId': { date: '2030-01-01', platform: 'instagram', caption: 'Pwned' },
  'POST /content/posts/generate-month': { month: '2030-01' },
  'PUT /content/bio': { slug: 'pwned-bio', title: 'Pwned' },
  'PUT /notification-prefs': { prefs: { handoff: { email: false } } },
  'PATCH /onboarding': { step: 'done', business: { name: 'Pwned' }, brand: { color: '#000000' } },
};

async function snapshot(wsId) {
  const parts = await Promise.all([
    db('workspaces')
      .where({ id: wsId })
      .first('name', 'status', 'deleted_at', 'onboarding', 'settings', 'website_url'),
    db('workspace_members').where({ workspace_id: wsId }).orderBy('id').select('user_id', 'role'),
    db('invitations').where({ workspace_id: wsId }).orderBy('id').select('email', 'role'),
    db('notifications').where({ workspace_id: wsId }).orderBy('id').select('read_at'),
    db('bots')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('name', 'status', 'deleted_at', 'persona', 'widget'),
    db('kb_sources')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('title', 'status', 'deleted_at', 'resync'),
    db('kb_qa_pairs')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('question', 'answer', 'status'),
    db('unanswered_questions').where({ workspace_id: wsId }).orderBy('id').select('status'),
    db('ai_keys').where({ workspace_id: wsId }).orderBy('id').select('key_hint'),
    db('product_reviews').where({ workspace_id: wsId }).orderBy('id').select('status', 'reply'),
    db('ai_feedback').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('kb_chunks').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('usage_events').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('channels').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('social_accounts')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('status', 'comment_mode'),
    db('social_posts').where({ workspace_id: wsId }).orderBy('id').select('status', 'caption'),
    db('channels')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('name', 'status', 'bot_id', 'webhook_secret'),
    db('wa_templates')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('name', 'status', 'components'),
    db('sms_registrations').where({ workspace_id: wsId }).orderBy('id').select('status', 'data'),
    db('products')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('name', 'price', 'stock', 'status', 'deleted_at'),
    db('product_variants').where({ workspace_id: wsId }).orderBy('id').select('name', 'stock'),
    db('product_categories').where({ workspace_id: wsId }).orderBy('id').select('name'),
    db('coupons').where({ workspace_id: wsId }).orderBy('id').select('code', 'active', 'value'),
    db('delivery_zones').where({ workspace_id: wsId }).orderBy('id').select('name', 'fee'),
    db('orders')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('status', 'payment_status', 'total'),
    db('services')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('name', 'status', 'duration_min'),
    db('staff').where({ workspace_id: wsId }).orderBy('id').select('name', 'active', 'hours'),
    db('time_off').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('bookings').where({ workspace_id: wsId }).orderBy('id').select('status', 'starts_at'),
    db('calendar_connections').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('payment_accounts').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('inbound_events')
      .join('channels', 'channels.id', 'inbound_events.channel_id')
      .where('channels.workspace_id', wsId)
      .count({ n: '*' })
      .first(),
    db('conversations')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('status', 'assigned_user_id', 'bot_paused', 'unread', 'priority'),
    db('messages').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('contacts')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('name', 'lifecycle', 'deleted_at', 'lead_score'),
    db('canned_responses').where({ workspace_id: wsId }).orderBy('id').select('body', 'uses'),
    db('tags').where({ workspace_id: wsId }).orderBy('id').select('name'),
    db('contact_tags').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('contact_fields').where({ workspace_id: wsId }).orderBy('id').select('label'),
    db('segments').where({ workspace_id: wsId }).orderBy('id').select('name'),
    db('consents').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('pipelines').where({ workspace_id: wsId }).orderBy('id').select('name'),
    db('pipeline_stages').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('deals')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('title', 'deleted_at', 'stage_id'),
    db('tasks').where({ workspace_id: wsId }).orderBy('id').select('title', 'completed_at'),
    db('activities').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('webhooks')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('url', 'enabled', 'secret_enc'),
    db('webhook_deliveries').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('integrations').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('notification_prefs').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('jobs').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('phone_numbers')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('status', 'forwarded_from'),
    db('calls')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('outcome', 'analyzed_at', 'ended_at'),
    db('lead_sources')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('name', 'active', 'token'),
    db('lead_submissions').where({ workspace_id: wsId }).orderBy('id').select('status'),
    db('dnc_entries').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('campaigns')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('name', 'status', 'audience'),
    db('campaign_variants').where({ workspace_id: wsId }).orderBy('id').select('body'),
    db('campaign_recipients').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('drip_sequences').where({ workspace_id: wsId }).orderBy('id').select('name', 'active'),
    db('drip_steps').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('reviews')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('body', 'reply_draft', 'replied_at'),
    db('review_requests').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('content_items')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('body', 'favourite', 'file_id'),
    db('content_posts').where({ workspace_id: wsId }).orderBy('id').select('caption', 'date'),
    db('bio_pages').where({ workspace_id: wsId }).orderBy('id').select('slug', 'title'),
    db('payment_methods')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('status', 'is_default'),
    db('invoices')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('status', 'total', 'attempts'),
    db('toolkit_sites')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('domain', 'verified_at', 'seo_schedule', 'verify_error'),
    db('seo_audits').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('security_scans').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('monitors')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('name', 'state', 'last_checked_at'),
    db('status_pages').where({ workspace_id: wsId }).orderBy('id').select('title', 'enabled'),
    db('email_domains')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('domain', 'option', 'status', 'catch_all', 'sending_paused_at', 'dmarc_policy'),
    db('email_addresses')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select(
        'local_part',
        'display_name',
        'signature_html',
        'deleted_at',
        'ai_mode',
        'forward_to',
      ),
    db('email_threads')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('folder', 'starred', 'labels', 'unread', 'needs_approval'),
    db('email_messages').where({ workspace_id: wsId }).orderBy('id').select('status', 'html'),
    db('email_sender_rules').where({ workspace_id: wsId }).orderBy('id').select('kind', 'pattern'),
    db('email_suppressions').where({ workspace_id: wsId }).orderBy('address').select('address'),
    db('feature_waitlist').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('billing_payments').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('subscriptions')
      .where({ workspace_id: wsId })
      .select('status', 'plan_id', 'cancel_at_period_end', 'allow_overage', 'pending_plan_id'),
    db('workspace_addons')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('addon_key', 'quantity'),
  ]);
  return JSON.stringify(parts);
}

describe('tenant isolation', () => {
  let a;
  let b;
  let agentA;

  beforeAll(async () => {
    await resetState();
    a = await makeUser({ name: 'A' });
    b = await makeUser({ name: 'B' });
    b.invitationId = newPublicId();
    await db('invitations').insert({
      public_id: b.invitationId,
      workspace_id: b.ws.id,
      email: 'b-invite@test.example',
      role: 'agent',
      token_hash: sha256(`iso-${b.invitationId}`),
      invited_by: b.user.id,
      expires_at: new Date(Date.now() + 86400_000),
    });
    await db('notifications').insert({
      public_id: newPublicId(),
      workspace_id: b.ws.id,
      user_id: b.user.id,
      type: 't',
      title: 'B only',
    });
    b.botId = newPublicId();
    const [botRow] = await db('bots').insert({
      public_id: b.botId,
      workspace_id: b.ws.id,
      name: 'B bot',
      slug: `b-bot-${b.botId.toLowerCase()}`,
      provider: 'anthropic',
      model: 'claude-opus-5-5',
    });
    b.sourceId = newPublicId();
    await db('kb_sources').insert({
      public_id: b.sourceId,
      workspace_id: b.ws.id,
      bot_id: botRow,
      type: 'text',
      title: 'B secrets',
      status: 'ready',
      options: JSON.stringify({ text: 'B only' }),
    });
    b.qaId = newPublicId();
    await db('kb_qa_pairs').insert({
      public_id: b.qaId,
      workspace_id: b.ws.id,
      bot_id: botRow,
      question: 'B question',
      answer: 'B answer',
    });
    b.questionId = newPublicId();
    await db('unanswered_questions').insert({
      public_id: b.questionId,
      workspace_id: b.ws.id,
      bot_id: botRow,
      question: 'B unanswered',
      question_hash: sha256(b.questionId),
      last_asked_at: new Date(),
    });
    b.keyId = newPublicId();
    await db('ai_keys').insert({
      public_id: b.keyId,
      workspace_id: b.ws.id,
      provider: 'openai',
      key_enc: encrypt('sk-bbbbbbbbbbbbbbbbbbbbbbbb'),
      key_hint: 'sk-…bbbb',
      status: 'valid',
    });
    // Phase 4: inbox + CRM resources in B.
    const [chId] = await db('channels').insert({
      public_id: newPublicId(),
      workspace_id: b.ws.id,
      type: 'web',
      provider: 'widget',
      name: 'B web',
      bot_id: botRow,
      external_id: b.botId,
    });
    b.contactId = newPublicId();
    const [contactRow] = await db('contacts').insert({
      public_id: b.contactId,
      workspace_id: b.ws.id,
      name: 'B contact',
      email: 'b-contact@test.example',
    });
    b.conversationId = newPublicId();
    const [convRow] = await db('conversations').insert({
      public_id: b.conversationId,
      workspace_id: b.ws.id,
      channel_id: chId,
      contact_id: contactRow,
      bot_id: botRow,
      status: 'open',
      last_message_at: new Date(),
    });
    await db('messages').insert({
      public_id: newPublicId(),
      workspace_id: b.ws.id,
      conversation_id: convRow,
      direction: 'in',
      sender: 'contact',
      body: 'B secret message',
    });
    b.cannedId = newPublicId();
    await db('canned_responses').insert({
      public_id: b.cannedId,
      workspace_id: b.ws.id,
      shortcut: 'b',
      title: 'B',
      body: 'B canned',
    });
    b.tagId = newPublicId();
    await db('tags').insert({ public_id: b.tagId, workspace_id: b.ws.id, name: 'B tag' });
    b.fieldId = newPublicId();
    await db('contact_fields').insert({
      public_id: b.fieldId,
      workspace_id: b.ws.id,
      key: 'b_field',
      label: 'B field',
      type: 'text',
    });
    b.segmentId = newPublicId();
    await db('segments').insert({
      public_id: b.segmentId,
      workspace_id: b.ws.id,
      name: 'B seg',
      filters: '{}',
    });
    b.printerId = newPublicId();
    await db('kitchen_printers').insert({
      public_id: b.printerId,
      workspace_id: b.ws.id,
      name: 'B printer',
      kind: 'star',
      token: `iso-${b.printerId}`,
    });
    b.menuReadId = newPublicId();
    await db('menu_reads').insert({
      public_id: b.menuReadId,
      workspace_id: b.ws.id,
      mime: 'image/jpeg',
      status: 'done',
      result: JSON.stringify({ items: [{ name: 'B secret dish', price: 100 }] }),
    });
    b.pipelineId = newPublicId();
    const [pipeRow] = await db('pipelines').insert({
      public_id: b.pipelineId,
      workspace_id: b.ws.id,
      name: 'B pipe',
    });
    const [stageRow] = await db('pipeline_stages').insert({
      public_id: newPublicId(),
      workspace_id: b.ws.id,
      pipeline_id: pipeRow,
      name: 'B stage',
    });
    b.dealId = newPublicId();
    await db('deals').insert({
      public_id: b.dealId,
      workspace_id: b.ws.id,
      pipeline_id: pipeRow,
      stage_id: stageRow,
      contact_id: contactRow,
      title: 'B deal',
      currency: 'NGN',
    });
    b.taskId = newPublicId();
    await db('tasks').insert({
      public_id: b.taskId,
      workspace_id: b.ws.id,
      title: 'B task',
      contact_id: contactRow,
    });
    b.webhookId = newPublicId();
    const [hookRow] = await db('webhooks').insert({
      public_id: b.webhookId,
      workspace_id: b.ws.id,
      url: 'https://b.example/hook',
      events: '["lead.captured"]',
      secret_enc: encrypt('whsec_b'),
    });
    b.deliveryId = newPublicId();
    await db('webhook_deliveries').insert({
      public_id: b.deliveryId,
      workspace_id: b.ws.id,
      webhook_id: hookRow,
      event: 'lead.captured',
      payload: '{"data":{}}',
    });
    b.channelId = newPublicId();
    const [chRow] = await db('channels').insert({
      public_id: b.channelId,
      workspace_id: b.ws.id,
      type: 'whatsapp',
      provider: 'demo',
      name: 'B WhatsApp',
      external_id: `demo_${b.channelId}`,
      address: '+15550009999',
      webhook_secret: 'b-secret',
    });
    b.templateId = newPublicId();
    await db('wa_templates').insert({
      public_id: b.templateId,
      workspace_id: b.ws.id,
      channel_id: chRow,
      name: 'b_tpl',
      language: 'en',
      category: 'UTILITY',
      status: 'draft',
      components: JSON.stringify({ body: 'B template body', buttons: [] }),
      examples: '[]',
    });
    b.categoryId = newPublicId();
    const [catRow] = await db('product_categories').insert({
      public_id: b.categoryId,
      workspace_id: b.ws.id,
      name: 'B cat',
    });
    b.productId = newPublicId();
    const [prodRow] = await db('products').insert({
      public_id: b.productId,
      workspace_id: b.ws.id,
      category_id: catRow,
      name: 'B product',
      slug: 'b-product',
      price: 1000,
      currency: 'NGN',
      track_stock: true,
      stock: 5,
    });
    b.couponId = newPublicId();
    await db('coupons').insert({
      public_id: b.couponId,
      workspace_id: b.ws.id,
      code: 'BCODE',
      type: 'percent',
      value: 10,
    });
    b.zoneId = newPublicId();
    await db('delivery_zones').insert({
      public_id: b.zoneId,
      workspace_id: b.ws.id,
      name: 'B zone',
      fee: 500,
    });
    b.orderId = newPublicId();
    const [orderRow] = await db('orders').insert({
      public_id: b.orderId,
      workspace_id: b.ws.id,
      number: 1001,
      token: 'b-order-token',
      status: 'pending_payment',
      total: 1000,
      subtotal: 1000,
      currency: 'NGN',
      customer_name: 'B buyer',
    });
    b.productReviewId = newPublicId();
    await db('product_reviews').insert({
      public_id: b.productReviewId,
      workspace_id: b.ws.id,
      product_id: prodRow,
      order_id: orderRow,
      name: 'B buyer',
      rating: 5,
      body: 'B review',
    });
    b.paymentId = newPublicId();
    await db('payments').insert({
      public_id: b.paymentId,
      workspace_id: b.ws.id,
      provider: 'demo',
      reference: `ORD-${b.paymentId}`,
      purpose: 'order',
      order_id: orderRow,
      amount: 1000,
      currency: 'NGN',
      status: 'succeeded',
    });
    b.transferId = newPublicId();
    await db('bank_transfers').insert({
      public_id: b.transferId,
      workspace_id: b.ws.id,
      kind: 'payment',
      payment_id: (await db('payments').where({ public_id: b.paymentId }).first('id')).id,
      token: `btok${b.transferId}`.slice(0, 40),
      code: 'PAY-BBBBBB',
      amount: 1000,
      currency: 'NGN',
      accounts: JSON.stringify([]),
      status: 'claimed',
    });
    b.blastId = newPublicId();
    await db('sms_blasts').insert({
      public_id: b.blastId,
      workspace_id: b.ws.id,
      name: 'B send',
      message: 'Hello',
    });
    b.adId = newPublicId();
    await db('ad_campaigns').insert({
      public_id: b.adId,
      workspace_id: b.ws.id,
      name: 'B ad',
      status: 'active',
      currency: 'NGN',
      daily_budget: 100000,
      days: 7,
      total_budget: 700000,
    });
    b.sitePageId = newPublicId();
    await db('site_pages').insert({
      public_id: b.sitePageId,
      workspace_id: b.ws.id,
      slug: 'b-co-page',
      title: 'B page',
      sections: JSON.stringify([{ id: 'abcd1234', type: 'text', heading: 'B', body: 'B' }]),
    });
    b.docId = newPublicId();
    await db('sales_documents').insert({
      public_id: b.docId,
      workspace_id: b.ws.id,
      kind: 'invoice',
      number: 1,
      customer_name: 'B client',
      currency: 'NGN',
      lines: JSON.stringify([{ name: 'Work', qty: 1, unitPrice: 1000 }]),
      subtotal: 1000,
      total: 1000,
      status: 'draft',
      issue_date: '2027-01-01',
      token: `dtok${b.docId}`.slice(0, 40),
    });
    await db('order_items').insert({
      workspace_id: b.ws.id,
      order_id: orderRow,
      product_id: prodRow,
      name: 'B product',
      unit_price: 1000,
      qty: 1,
      total: 1000,
    });
    b.staffId = newPublicId();
    const [staffRow] = await db('staff').insert({
      public_id: b.staffId,
      workspace_id: b.ws.id,
      name: 'B staff',
    });
    b.serviceId = newPublicId();
    const [svcRow] = await db('services').insert({
      public_id: b.serviceId,
      workspace_id: b.ws.id,
      name: 'B service',
      slug: 'b-service',
      duration_min: 30,
      currency: 'NGN',
    });
    b.timeOffId = newPublicId();
    await db('time_off').insert({
      public_id: b.timeOffId,
      workspace_id: b.ws.id,
      staff_id: staffRow,
      starts_at: new Date('2030-01-01'),
      ends_at: new Date('2030-01-02'),
    });
    b.bookingId = newPublicId();
    await db('bookings').insert({
      public_id: b.bookingId,
      workspace_id: b.ws.id,
      token: 'b-booking-token',
      service_id: svcRow,
      staff_id: staffRow,
      starts_at: new Date('2030-01-05T10:00:00Z'),
      ends_at: new Date('2030-01-05T10:30:00Z'),
      status: 'confirmed',
      currency: 'NGN',
    });
    b.regId = newPublicId();
    await db('sms_registrations').insert({
      public_id: b.regId,
      workspace_id: b.ws.id,
      kind: 'a2p_10dlc',
      data: JSON.stringify({ businessName: 'B Co' }),
    });
    const [numberRow] = await db('phone_numbers').insert({
      public_id: (b.numberId = newPublicId()),
      workspace_id: b.ws.id,
      e164: '+15555550190',
      provider: 'demo',
      type: 'local',
      country: 'US',
      monthly_price: 175,
      cost_price: 115,
      currency: 'USD',
    });
    await db('calls').insert({
      public_id: (b.callId = newPublicId()),
      workspace_id: b.ws.id,
      phone_number_id: numberRow,
      direction: 'inbound',
      from_number: '+15555550191',
      to_number: '+15555550190',
      engine: 'simulator',
      status: 'in_progress',
      started_at: new Date(),
    });
    await db('voice_activations').insert({
      public_id: (b.activationId = newPublicId()),
      workspace_id: b.ws.id,
      mode: 'own',
      status: 'awaiting_approval',
      answers: JSON.stringify({}),
      quote: JSON.stringify({}),
      steps: JSON.stringify([]),
    });
    const [leadSrc] = await db('lead_sources').insert({
      public_id: (b.leadSourceId = newPublicId()),
      workspace_id: b.ws.id,
      type: 'form',
      name: 'B form',
      token: 'b-lead-form-token-123456',
    });
    await db('lead_submissions').insert({
      public_id: (b.leadId = newPublicId()),
      workspace_id: b.ws.id,
      source_id: leadSrc,
      payload: JSON.stringify({ fields: {} }),
      status: 'failed',
    });
    await db('dnc_entries').insert({
      public_id: (b.entryId = newPublicId()),
      workspace_id: b.ws.id,
      value: '+15555550192',
      kind: 'phone',
    });
    const [campRow] = await db('campaigns').insert({
      public_id: (b.campaignId = newPublicId()),
      workspace_id: b.ws.id,
      name: 'B campaign',
      channel_type: 'email',
      status: 'sending',
      audience: JSON.stringify({}),
    });
    await db('campaign_variants').insert({
      workspace_id: b.ws.id,
      campaign_id: campRow,
      key: 'A',
      subject: 'B',
      body: 'B body',
    });
    const [dripRow] = await db('drip_sequences').insert({
      public_id: (b.dripId = newPublicId()),
      workspace_id: b.ws.id,
      name: 'B drip',
      trigger: 'contact_created',
      channel_type: 'email',
      active: false,
    });
    await db('drip_steps').insert({
      workspace_id: b.ws.id,
      sequence_id: dripRow,
      position: 0,
      delay_minutes: 0,
      subject: 'B',
      body: 'B',
    });
    await db('reviews').insert({
      public_id: (b.reviewId = newPublicId()),
      workspace_id: b.ws.id,
      source: 'google',
      rating: 5,
      body: 'B review',
      posted_at: new Date(),
    });
    await db('content_generations').insert({
      public_id: (b.genId = newPublicId()),
      workspace_id: b.ws.id,
      kind: 'generate',
      status: 'done',
      request: JSON.stringify({ prompt: 'B' }),
      item_ids: JSON.stringify([]),
    });
    await db('content_items').insert({
      public_id: (b.itemId = newPublicId()),
      workspace_id: b.ws.id,
      kind: 'copy',
      prompt: 'B',
      body: 'B copy',
    });
    await db('content_posts').insert({
      public_id: (b.postId = newPublicId()),
      workspace_id: b.ws.id,
      date: '2030-02-01',
      platform: 'instagram',
      caption: 'B post',
    });
    await db('payment_methods').insert({
      public_id: (b.methodId = newPublicId()),
      workspace_id: b.ws.id,
      gateway: 'demo',
      brand: 'visa',
      last4: '4242',
      is_default: true,
    });
    await db('invoices').insert({
      public_id: (b.invoiceId = newPublicId()),
      workspace_id: b.ws.id,
      number: `ISO-${Date.now()}`,
      currency: 'NGN',
      total: 100000,
      lines: JSON.stringify([{ description: 'B plan', amount: 100000 }]),
      pay_token: newPublicId().toLowerCase(),
    });
    const [siteRow] = await db('toolkit_sites').insert({
      public_id: (b.siteId = newPublicId()),
      workspace_id: b.ws.id,
      domain: 'b-site.example.org',
      home_url: 'https://b-site.example.org/',
      verify_token: 'sv-b',
      verified_at: new Date(),
    });
    await db('seo_audits').insert({
      public_id: (b.auditId = newPublicId()),
      workspace_id: b.ws.id,
      site_id: siteRow,
      status: 'done',
    });
    await db('security_scans').insert({
      public_id: (b.scanId = newPublicId()),
      workspace_id: b.ws.id,
      site_id: siteRow,
      status: 'done',
    });
    await db('monitors').insert({
      public_id: (b.monitorId = newPublicId()),
      workspace_id: b.ws.id,
      site_id: siteRow,
      name: 'B home',
      type: 'http',
      url: 'https://b-site.example.org/',
      state: 'paused',
    });
    await db('visibility_checks').insert({
      public_id: (b.visibilityCheckId = newPublicId()),
      workspace_id: b.ws.id,
      business: 'B business',
      status: 'done',
    });
    await db('status_pages').insert({
      public_id: (b.pageId = newPublicId()),
      workspace_id: b.ws.id,
      slug: `b-status-${Date.now()}`,
      title: 'B status',
      monitor_ids: JSON.stringify([b.monitorId]),
    });
    await db('domain_services').insert({
      public_id: (b.domainServiceId = newPublicId()),
      workspace_id: b.ws.id,
      kind: 'domain',
      domain: `b-dom-${Date.now()}.com`,
      tld: 'com',
      term: 1,
      status: 'active',
      provider: 'demo',
      provider_order_id: 'demo-b',
      price: 100,
      renew_price: 100,
      currency: 'NGN',
    });
    const [domRow] = await db('email_domains').insert({
      public_id: (b.domainId = newPublicId()),
      workspace_id: b.ws.id,
      domain: `b-mail-${Date.now()}.example.org`,
      option: 'inbox',
      status: 'active',
      setup_step: 5,
      sending_provider: 'mock',
      inbound_provider: 'mock',
      sending_verified_at: new Date(),
      ownership_verified_at: new Date(),
      inbound_secret: 'b-secret',
      simulated: true,
    });
    const [addrRow] = await db('email_addresses').insert({
      public_id: (b.addressId = newPublicId()),
      workspace_id: b.ws.id,
      domain_id: domRow,
      local_part: 'info',
      kind: 'shared',
      ai_mode: 'off',
      is_default: true,
    });
    const [thrRow] = await db('email_threads').insert({
      public_id: (b.threadId = newPublicId()),
      workspace_id: b.ws.id,
      domain_id: domRow,
      address_id: addrRow,
      subject: 'B secret thread',
      counterpart: 'customer@b.example.org',
      message_count: 2,
      unread: 1,
      last_message_at: new Date(),
    });
    await db('email_messages').insert({
      public_id: newPublicId(),
      workspace_id: b.ws.id,
      thread_id: thrRow,
      direction: 'in',
      status: 'received',
      from_addr: 'customer@b.example.org',
      to: '[]',
      subject: 'B secret thread',
      text: 'secret',
      html: '<p>secret</p>',
      received_at: new Date(),
    });
    await db('email_messages').insert({
      public_id: (b.emailId = newPublicId()),
      workspace_id: b.ws.id,
      thread_id: thrRow,
      direction: 'out',
      status: 'pending_approval',
      from_addr: 'info@b.example.org',
      to: '[]',
      subject: 'Re: B secret thread',
      text: 'draft',
      html: '<p>draft</p>',
      created_by: b.user.id,
    });
    [b.ruleId] = await db('email_sender_rules').insert({
      workspace_id: b.ws.id,
      kind: 'block',
      pattern: '@blocked-by-b.example.org',
    });
    const [gaId] = await db('growth_agents').insert({
      public_id: newPublicId(),
      workspace_id: b.ws.id,
      status: 'paused',
      settings: '{}',
    });
    const [gpId] = await db('growth_prospects').insert({
      public_id: (b.prospectId = newPublicId()),
      workspace_id: b.ws.id,
      agent_id: gaId,
      name: 'B prospect',
      email: 'owner@b-prospect.example',
      source: 'manual',
      status: 'qualified',
      token: 'b-prospect-token-0123456789',
    });
    await db('growth_messages').insert({
      public_id: (b.growthMessageId = newPublicId()),
      workspace_id: b.ws.id,
      prospect_id: gpId,
      step: 1,
      subject: 'B secret pitch',
      body: 'secret',
    });
    await db('growth_posts').insert({
      public_id: (b.buyerPostId = newPublicId()),
      workspace_id: b.ws.id,
      agent_id: gaId,
      url_hash: 'b'.repeat(40),
      url: 'https://www.facebook.com/b-secret-post',
      platform: 'facebook',
      title: 'B secret buyer post',
      score: 80,
    });
    await db('funding_opportunities').insert({
      public_id: (b.opportunityId = newPublicId()),
      workspace_id: b.ws.id,
      title: 'B secret grant',
      url_hash: 'f'.repeat(40),
    });
    await db('growth_tracks').insert({
      public_id: (b.trackId = newPublicId()),
      workspace_id: b.ws.id,
      title: 'B secret song',
      share_token: 'b-secret-track-token-01',
    });
    const [saId] = await db('social_accounts').insert({
      public_id: (b.socialAccountId = newPublicId()),
      workspace_id: b.ws.id,
      page_id: '990000001',
      page_name: 'B secret page',
      demo: true,
    });
    await db('social_posts').insert({
      public_id: (b.socialPostId = newPublicId()),
      workspace_id: b.ws.id,
      account_id: saId,
      caption: 'B secret post',
      targets: '["facebook"]',
      status: 'scheduled',
      scheduled_at: new Date(Date.now() + 86400_000),
    });
    await db('comment_triggers').insert({
      public_id: (b.triggerId = newPublicId()),
      workspace_id: b.ws.id,
      name: 'B secret rule',
      keywords: '["price"]',
      dm_message: 'B secret DM',
    });
    await db('chat_forms').insert({
      public_id: (b.formId = newPublicId()),
      workspace_id: b.ws.id,
      title: 'B secret form',
      fields: '[{"key":"name","label":"Name","type":"text","required":true}]',
      token: 'b-secret-form-token-0123456789',
    });
    await db('ai_actions').insert({
      public_id: (b.actionId = newPublicId()),
      workspace_id: b.ws.id,
      name: 'b_secret_action',
      title: 'B secret action',
      description: 'secret',
      url: 'https://b-secret.example.org/api',
      params: '[]',
    });
    await db('support_tickets').insert({
      public_id: (b.ticketId = newPublicId()),
      workspace_id: b.ws.id,
      number: 900000 + Math.floor(Math.random() * 99999),
      subject: 'B secret ticket',
    });
    await db('api_keys').insert({
      public_id: (b.apiKeyId = newPublicId()),
      workspace_id: b.ws.id,
      name: 'B key',
      prefix: 'sk_live_bbbb',
      key_hash: 'b'.repeat(64),
      scopes: '["contacts:read"]',
    });
    agentA = await loginAs(a);
  });

  it('the manifest covers every tenant route with fillable params', () => {
    expect(TENANT_ROUTES.length).toBeGreaterThanOrEqual(190);
    for (const [, path] of TENANT_ROUTES) {
      for (const param of path.match(/:(\w+)/g) ?? []) {
        expect(FILLERS, `no filler for ${param} in ${path}`).toHaveProperty(param.slice(1));
      }
    }
  });

  it.each(TENANT_ROUTES)(
    '%s /api/w/B%s is refused for a member of A and changes nothing',
    async (method, path) => {
      const before = await snapshot(b.ws.id);
      const url = `/api/w/${b.ws.public_id}${path.replace(/:(\w+)/g, (_, p) => FILLERS[p](b))}`;
      expect(url).not.toContain('undefined');
      const res = await agentA[method.toLowerCase()](url).send(BODIES[`${method} ${path}`] ?? {});
      expect(res.status, JSON.stringify(res.body)).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain(b.user.email);
      expect(await snapshot(b.ws.id)).toBe(before);
    },
  );

  it("can't reach B's resources through A's own workspace URL", async () => {
    const before = await snapshot(b.ws.id);
    const base = `/api/w/${a.ws.public_id}`;
    for (const [method, path, body] of [
      ['patch', `/members/${b.user.public_id}`, { role: 'viewer' }],
      ['delete', `/members/${b.user.public_id}`],
      ['delete', `/invitations/${b.invitationId}`],
      ['get', `/bots/${b.botId}`],
      ['patch', `/bots/${b.botId}`, { name: 'Pwned' }],
      ['get', `/bots/${b.botId}/sources/${b.sourceId}`],
      ['delete', `/bots/${b.botId}/sources/${b.sourceId}`],
      ['post', `/bots/${b.botId}/chat`, { message: 'hi there' }],
      ['patch', `/bots/${b.botId}/qa/${b.qaId}`, { answer: 'Pwned' }],
      ['delete', `/ai/keys/${b.keyId}`],
      ['post', `/bots/${b.botId}/unanswered/${b.questionId}/answer`, { answer: 'Pwned answer' }],
      ['get', `/bots/${b.botId}/widget`],
      ['get', `/inbox/conversations/${b.conversationId}`],
      ['patch', `/inbox/conversations/${b.conversationId}`, { status: 'closed' }],
      ['post', `/inbox/conversations/${b.conversationId}/messages`, { body: 'pwned' }],
      ['get', `/contacts/${b.contactId}`],
      ['patch', `/contacts/${b.contactId}`, { name: 'Pwned' }],
      ['get', `/contacts/${b.contactId}/export`],
      ['delete', `/contacts/${b.contactId}`],
      ['put', `/contacts/${b.contactId}/tags`, { tagIds: [b.tagId] }],
      ['get', `/deals/${b.dealId}`],
      ['patch', `/deals/${b.dealId}`, { title: 'Pwned' }],
      ['patch', `/tasks/${b.taskId}`, { completed: true }],
      ['get', `/pipelines/${b.pipelineId}/board`],
      ['patch', `/webhooks/${b.webhookId}`, { enabled: false }],
      ['get', `/webhooks/${b.webhookId}/deliveries`],
      ['patch', `/canned-responses/${b.cannedId}`, { body: 'Pwned' }],
      ['patch', `/bots/${b.botId}/widget`, { color: '#000000' }],
      ['get', `/bots/${b.botId}/widget/wordpress.zip`],
      ['post', `/bots/${b.botId}/widget/email`, { email: 'attacker@evil.example' }],
      ['get', `/channels/${b.channelId}`],
      ['patch', `/channels/${b.channelId}`, { name: 'Pwned' }],
      ['delete', `/channels/${b.channelId}`],
      ['post', `/channels/${b.channelId}/simulate`, { text: 'pwned' }],
      ['get', `/channels/${b.channelId}/templates`],
      ['post', `/templates/${b.templateId}/submit`],
      ['delete', `/templates/${b.templateId}`],
      ['post', `/sms-registrations/${b.regId}/submit`],
      ['get', `/products/${b.productId}`],
      ['put', `/products/${b.productId}`, { name: 'Pwned', price: 1 }],
      ['post', `/products/${b.productId}/stock`, { stock: 0 }],
      ['delete', `/products/${b.productId}`],
      ['patch', `/coupons/${b.couponId}`, { active: false }],
      ['delete', `/delivery-zones/${b.zoneId}`],
      ['get', `/orders/${b.orderId}`],
      ['post', `/orders/${b.orderId}/status`, { status: 'cancelled' }],
      ['get', `/orders/${b.orderId}/receipt.pdf`],
      ['post', `/orders/${b.orderId}/payment-link`],
      ['post', `/payments/${b.paymentId}/attend`],
      ['post', `/payments/${b.paymentId}/dismiss`],
      ['get', `/transfers/${b.transferId}`],
      ['get', `/documents/${b.docId}`],
      ['get', `/sms/blasts/${b.blastId}`],
      ['patch', `/sms/blasts/${b.blastId}`, { name: 'Pwned' }],
      ['delete', `/sms/blasts/${b.blastId}`],
      ['post', `/sms/blasts/${b.blastId}/contacts`, {}],
      ['delete', `/sms/blasts/${b.blastId}/numbers`],
      ['get', `/sms/blasts/${b.blastId}/check`],
      ['post', `/sms/blasts/${b.blastId}/test`, { phone: '+2348030000000' }],
      ['post', `/sms/blasts/${b.blastId}/start`, { consent: true }],
      ['post', `/sms/blasts/${b.blastId}/action`, { action: 'cancel' }],
      ['get', `/sms/blasts/${b.blastId}/failed.csv`],
      ['get', `/sites/pages/${b.sitePageId}`],
      ['patch', `/sites/pages/${b.sitePageId}`, { title: 'Pwned' }],
      ['post', `/sites/pages/${b.sitePageId}/publish`, { published: true }],
      ['post', `/sites/pages/${b.sitePageId}/duplicate`],
      ['delete', `/sites/pages/${b.sitePageId}`],
      ['patch', `/documents/${b.docId}`, { title: 'Pwned' }],
      ['post', `/documents/${b.docId}/void`],
      ['delete', `/documents/${b.docId}`],
      ['post', `/transfers/${b.transferId}/confirm`],
      ['post', `/transfers/${b.transferId}/reject`, { reason: 'Not received' }],
      ['get', `/email/domains/${b.domainId}`],
      ['patch', `/domains/${b.domainServiceId}`, { autoRenew: false }],
      ['post', `/domains/${b.domainServiceId}/records`, { type: 'TXT', host: '@', value: 'x' }],
      ['post', `/domains/${b.domainServiceId}/cancel`],
      ['patch', `/email/domains/${b.domainId}`, { catchAll: true }],
      ['delete', `/email/domains/${b.domainId}`],
      ['post', `/email/domains/${b.domainId}/check`],
      ['post', `/email/domains/${b.domainId}/share`],
      ['post', `/email/domains/${b.domainId}/share/email`, { email: 'x@evil.example' }],
      ['delete', `/email/domains/${b.domainId}/share`],
      ['post', `/email/domains/${b.domainId}/test`],
      ['post', `/email/domains/${b.domainId}/addresses`, { localPart: 'pwned' }],
      [
        'post',
        `/email/domains/${b.domainId}/simulate`,
        { to: 'info', from: { address: 'x@evil.example' }, subject: 'x', text: 'x' },
      ],
      ['patch', `/email/addresses/${b.addressId}`, { signatureHtml: 'pwned' }],
      ['delete', `/email/addresses/${b.addressId}`],
      ['get', `/email/threads/${b.threadId}`],
      ['patch', `/email/threads/${b.threadId}`, { folder: 'trash' }],
      ['post', `/email/threads/${b.threadId}/spam`, { spam: true, rule: true }],
      ['post', `/email/threads/${b.threadId}/ai`, { action: 'summarise' }],
      [
        'post',
        `/email/send`,
        { from: b.addressId, to: [{ address: 'x@evil.example' }], subject: 'x', html: 'x' },
      ],
      ['post', `/email/drafts`, { from: b.addressId, threadId: b.threadId, mode: 'reply' }],
      ['post', `/email/messages/${b.emailId}/approve`, { html: '<p>pwned</p>' }],
      ['post', `/email/messages/${b.emailId}/cancel`],
      ['delete', `/email/drafts/${b.emailId}`],
      ['delete', `/email/rules/${b.ruleId}`],
      ['patch', `/growth/prospects/${b.prospectId}`, { action: 'exclude' }],
      ['patch', `/growth/messages/${b.growthMessageId}`, { subject: 'Pwned subject' }],
      ['post', `/growth/messages/${b.growthMessageId}/approve`],
      ['post', `/growth/messages/${b.growthMessageId}/discard`],
      ['patch', `/growth/posts/${b.buyerPostId}`, { status: 'won' }],
      ['post', `/growth/posts/${b.buyerPostId}/reply`],
      ['patch', `/growth/tracks/${b.trackId}`, { title: 'Pwned' }],
      ['patch', `/growth/funding/${b.opportunityId}`, { status: 'won' }],
      ['post', `/growth/funding/${b.opportunityId}/draft`, { kind: 'email' }],
      ['delete', `/growth/tracks/${b.trackId}`],
      ['patch', `/social/accounts/${b.socialAccountId}`, { commentMode: 'off' }],
      ['delete', `/social/accounts/${b.socialAccountId}`],
      ['post', `/social/accounts/${b.socialAccountId}/test-comment`, { text: 'pwned' }],
      [
        'post',
        `/social/posts`,
        { accountId: b.socialAccountId, caption: 'x', targets: ['facebook'] },
      ],
      ['post', `/social/posts/${b.socialPostId}/cancel`],
      ['delete', `/social/posts/${b.socialPostId}`],
      ['get', `/help/tickets/${b.ticketId}`],
      ['post', `/help/tickets/${b.ticketId}/replies`, { body: 'pwned' }],
      ['delete', `/developer/keys/${b.apiKeyId}`],
      ['put', `/growth`, { addressId: b.addressId }],
      ['get', `/toolkit/sites/${b.siteId}`],
      ['post', `/toolkit/sites/${b.siteId}/audits`],
      ['post', `/toolkit/sites/${b.siteId}/scans`],
      ['get', `/toolkit/audits/${b.auditId}`],
      ['get', `/toolkit/scans/${b.scanId}`],
      ['get', `/toolkit/monitors/${b.monitorId}`],
      ['patch', `/toolkit/monitors/${b.monitorId}`, { paused: false }],
      ['delete', `/toolkit/monitors/${b.monitorId}`],
      [
        'post',
        `/toolkit/monitors`,
        { siteId: b.siteId, name: 'X', type: 'http', url: 'https://b-site.example.org/' },
      ],
      [
        'post',
        `/toolkit/status-pages`,
        { title: 'Mine', slug: `a-steal-${Date.now()}`, monitorIds: [b.monitorId] },
      ],
      ['patch', `/toolkit/status-pages/${b.pageId}`, { enabled: false }],
      ['delete', `/toolkit/status-pages/${b.pageId}`],
      ['put', `/services/${b.serviceId}`, { name: 'Pwned', durationMin: 30 }],
      ['get', `/services/${b.serviceId}/availability`],
      ['put', `/staff/${b.staffId}`, { name: 'Pwned' }],
      ['post', `/staff/${b.staffId}/calendar`, { provider: 'demo' }],
      ['delete', `/time-off/${b.timeOffId}`],
      ['get', `/bookings/${b.bookingId}`],
      ['post', `/bookings/${b.bookingId}/action`, { action: 'cancel' }],
      ['get', `/receptionist/calls/${b.callId}`],
      ['post', `/receptionist/calls/${b.callId}/reanalyze`],
      ['post', `/receptionist/calls/${b.callId}/call-back`, { mode: 'ai' }],
      ['post', `/receptionist/simulator/${b.callId}`, { text: 'pwned' }],
      ['post', `/receptionist/simulator/${b.callId}/hangup`],
      ['patch', `/receptionist/numbers/${b.numberId}`, { forwardedFrom: null }],
      ['delete', `/receptionist/numbers/${b.numberId}`],
      ['patch', `/receptionist/lead-sources/${b.leadSourceId}`, { active: false }],
      ['delete', `/receptionist/lead-sources/${b.leadSourceId}`],
      ['post', `/receptionist/lead-sources/${b.leadSourceId}/test`],
      ['post', `/receptionist/leads/${b.leadId}/retry`],
      ['delete', `/receptionist/dnc/${b.entryId}`],
      ['get', `/campaigns/${b.campaignId}`],
      ['post', `/campaigns/${b.campaignId}/send`],
      ['post', `/campaigns/${b.campaignId}/pause`],
      ['post', `/campaigns/${b.campaignId}/duplicate`],
      ['get', `/campaigns/${b.campaignId}/recipients`],
      ['delete', `/campaigns/${b.campaignId}`],
      [
        'put',
        `/drips/${b.dripId}`,
        {
          name: 'x',
          trigger: 'contact_created',
          channelType: 'email',
          steps: [{ delayMinutes: 0, subject: 'x', body: 'x' }],
        },
      ],
      ['delete', `/drips/${b.dripId}`],
      ['post', `/reviews/${b.reviewId}/draft`],
      ['patch', `/reviews/${b.reviewId}`, { replied: true }],
      ['delete', `/reviews/${b.reviewId}`],
      ['patch', `/content/items/${b.itemId}`, { favourite: true }],
      ['delete', `/content/items/${b.itemId}`],
      ['post', `/content/images/${b.itemId}/variations`],
      ['get', `/content/generations/${b.genId}`],
      ['put', `/content/posts/${b.postId}`, { date: '2030-01-01', platform: 'instagram' }],
      ['delete', `/content/posts/${b.postId}`],
    ]) {
      const r = await agentA[method](`${base}${path}`).send(body ?? {});
      expect(r.status, `${method} ${path}`).toBe(404);
    }
    const notes = await agentA.get(`${base}/notifications`);
    expect(notes.body.notifications.map((n) => n.title)).not.toContain('B only');
    expect((await agentA.get(`${base}/ai/keys`)).body.keys).toEqual([]);
    expect(await snapshot(b.ws.id)).toBe(before);
  });

  it('ignores a workspace_id smuggled in the request body', async () => {
    const res = await agentA.post(`/api/w/${a.ws.public_id}/invitations`).send({
      email: 'x@test.example',
      role: 'agent',
      workspace_id: b.ws.id,
      workspaceId: b.ws.public_id,
    });
    expect(res.status).toBe(201);
    expect(
      await db('invitations').where({ email: 'x@test.example' }).pluck('workspace_id'),
    ).toEqual([a.ws.id]);
  });

  it('unauthenticated requests get 401, malformed ids 404', async () => {
    const { agent } = await import('../helpers/index.js');
    const anon = await agent();
    expect((await anon.get(`/api/w/${b.ws.public_id}`)).status).toBe(401);
    expect((await agentA.get('/api/w/not-a-ulid')).status).toBe(404);
  });

  it('scoped() repo forces workspace_id on reads and inserts', async () => {
    const repoA = scoped(db, Number(a.ws.id));
    const rows = await repoA.table('workspace_members').select('workspace_id');
    expect(rows.every((r) => Number(r.workspace_id) === Number(a.ws.id))).toBe(true);
    const pid = newPublicId();
    await repoA.insert('notifications', {
      public_id: pid,
      user_id: a.user.id,
      type: 't',
      title: 'x',
      workspace_id: b.ws.id,
    });
    expect(Number((await db('notifications').where({ public_id: pid }).first()).workspace_id)).toBe(
      Number(a.ws.id),
    );
    expect(await repoA.findByPublicId('invitations', b.invitationId)).toBeUndefined();
    expect(await repoA.findByPublicId('bots', b.botId)).toBeUndefined();
    expect(() => scoped(db, 0)).toThrow();
  });
});

describe('tenant isolation: cross-references inside A', () => {
  it("A can't attach B's contact, tag, stage or conversation to A's own records", async () => {
    const { makeUser: mk, loginAs: la } = await import('../helpers/index.js');
    const x = await mk({ name: 'X' });
    const y = await mk({ name: 'Y' });
    const ax = await la(x);
    const ay = await la(y);
    const yContact = (await ay.post(`/api/w/${y.ws.public_id}/contacts`).send({ name: 'Y person' }))
      .body.contact;
    const yTag = (await ay.post(`/api/w/${y.ws.public_id}/tags`).send({ name: 'Y tag' })).body.tag;
    const yStage = (await ay.get(`/api/w/${y.ws.public_id}/pipelines`)).body.pipelines[0].stages[0];
    const xContact = (await ax.post(`/api/w/${x.ws.public_id}/contacts`).send({ name: 'X person' }))
      .body.contact;
    const base = `/api/w/${x.ws.public_id}`;
    expect(
      (await ax.put(`${base}/contacts/${xContact.id}/tags`).send({ tagIds: [yTag.id] })).status,
    ).toBe(422);
    expect(
      (await ax.post(`${base}/contacts/${xContact.id}/merge`).send({ otherId: yContact.id }))
        .status,
    ).toBe(404);
    expect((await ax.post(`${base}/deals`).send({ title: 'x', stageId: yStage.id })).status).toBe(
      422,
    );
    const xStage = (await ax.get(`${base}/pipelines`)).body.pipelines[0].stages[0];
    expect(
      (
        await ax
          .post(`${base}/deals`)
          .send({ title: 'x', stageId: xStage.id, contactId: yContact.id })
      ).status,
    ).toBe(422);
    expect(
      (await ax.post(`${base}/tasks`).send({ title: 'x', contactId: yContact.id })).status,
    ).toBe(422);
    expect((await ax.get(`${base}/contacts?tags=${yTag.id}`)).body.contacts).toEqual([]);
    expect(
      (await ax.patch(`${base}/contacts/${xContact.id}`).send({ ownerId: y.user.public_id }))
        .status,
    ).toBe(422);
    // B's bot, template or SMS channel referenced from A's own requests.
    const yBot = (await ay.post(`/api/w/${y.ws.public_id}/bots`).send({ name: 'Y bot' })).body.bot;
    expect(
      (
        await ax
          .post(`${base}/channels/connect`)
          .send({ provider: 'demo', type: 'sms', botId: yBot.id })
      ).status,
    ).toBe(404);
    const yCh = (
      await ay
        .post(`/api/w/${y.ws.public_id}/channels/connect`)
        .send({ provider: 'demo', type: 'sms' })
    ).body.channel;
    expect(
      (await ax.post(`${base}/sms-registrations`).send({ kind: 'toll_free', channelId: yCh.id }))
        .status,
    ).toBe(404);
    const yWa = (
      await ay
        .post(`/api/w/${y.ws.public_id}/channels/connect`)
        .send({ provider: 'demo', type: 'whatsapp' })
    ).body.channel;
    const yTpl = (
      await ay
        .post(`/api/w/${y.ws.public_id}/channels/${yWa.id}/templates`)
        .send({ name: 'y_tpl', category: 'UTILITY', body: 'Hello from Y' })
    ).body.template;
    const xWa = (
      await ax.post(`${base}/channels/connect`).send({ provider: 'demo', type: 'whatsapp' })
    ).body.channel;
    await ax
      .post(`${base}/channels/${xWa.id}/simulate`)
      .send({ from: '+2348039999999', text: 'hi' });
    const { drainJobs: dj, db: d } = await import('../helpers/index.js');
    await dj();
    const xChRow = await d('channels').where({ public_id: xWa.id }).first();
    const xConv = await d('conversations').where({ channel_id: xChRow.id }).first();
    expect(
      (
        await ax
          .post(`${base}/inbox/conversations/${xConv.public_id}/template`)
          .send({ templateId: yTpl.id })
      ).status,
    ).toBe(404);
    // B's product in A's order, B's staff on A's service, B's service in A's booking.
    const yProd = (
      await ay.post(`/api/w/${y.ws.public_id}/products`).send({ name: 'Y item', price: 100 })
    ).body.product;
    expect(
      (
        await ax
          .post(`${base}/orders`)
          .send({ items: [{ productId: yProd.id, qty: 1 }], customer: { name: 'X' } })
      ).status,
    ).toBe(422);
    const yStaff = (await ay.post(`/api/w/${y.ws.public_id}/staff`).send({ name: 'Y staff' })).body
      .staff;
    expect(
      (
        await ax
          .post(`${base}/services`)
          .send({ name: 'X svc', durationMin: 30, staffIds: [yStaff.id] })
      ).status,
    ).toBe(422);
    const ySvc = (
      await ay.post(`/api/w/${y.ws.public_id}/services`).send({ name: 'Y svc', durationMin: 30 })
    ).body.service;
    expect(
      (
        await ax.post(`${base}/bookings`).send({
          serviceId: ySvc.id,
          start: new Date(Date.now() + 86400_000).toISOString(),
          customer: { name: 'X' },
        })
      ).status,
    ).toBe(404);
    // Public pages are scoped by slug: X's shop can't add Y's product to a cart.
    const pub2 = (await import('supertest')).default(
      await (await import('../helpers/index.js')).getApp(),
    );
    const cart = (await pub2.post(`/s/${x.ws.slug}/api/cart`)).body;
    expect(
      (
        await pub2
          .post(`/s/${x.ws.slug}/api/cart/${cart.token}/items`)
          .send({ productId: yProd.id, qty: 1 })
      ).status,
    ).toBe(422);
    expect((await pub2.get(`/s/${y.ws.slug}/api/cart/${cart.token}`)).status).toBe(404);
  });
});
