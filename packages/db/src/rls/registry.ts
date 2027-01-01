/**
 * RLS coverage registry — docs/tasks/120-row-level-security.md, ADR-008 §9–§10, bible row 112.
 *
 * Org isolation is enforced by PostgreSQL, not by remembering to write `WHERE org_id = …`.
 * That filter works until the ONE query that forgets, and that query will exist — written
 * months from now, by someone who did not know the rule, in a report or a script or a fix at
 * 11pm. Application discipline is not a control.
 *
 * A franchise with a separate owner is already live (Padre Garcia, ADR-008 §7), so the failure
 * mode is not a broken page: it is showing one business owner another business owner's books.
 *
 * **Every table declares its scoping here, and an unlisted table fails the build**
 * (`tests/unit/rls-registry.test.ts`). Same rule as the cutover classification: no default,
 * because a default is a decision made by whoever wrote it for data they have never seen.
 */

export type RlsScope =
  /** `org_id` on the table itself. */
  | 'org_column'
  /** No `org_id`; reachable only through a parent that has one. */
  | 'derived'
  /** The organizations table itself — scoped by its own `id`. */
  | 'self'
  /** RLS enabled with NO staff or customer policy. Only the system principal can read it. */
  | 'system_only'
  /**
   * T-398 S5 (A10) - `org_id` (the owner, who alone writes) AND a second organisation column (`counterpartyColumn`) that may only READ:
   * SELECT is `org_id = app_current_org() OR <counterpartyColumn> = app_current_org()`; INSERT / UPDATE name `org_id` only; no DELETE.
   * Closed list of five: the two inter-entity shipment tables (S5), the two franchise tables (T-398 S6: franchise_agreements, franchise_access_log, where the second
   * organisation is the FRANCHISOR who may read) and licence_agreements (T-693, where the second organisation is the LICENSEE who may read). It is the defined cross-organisation handoff, not an escape hatch.
   */
  | 'dual_org_counterparty';

export interface RlsEntry {
  readonly scope: RlsScope;
  /** Prose. A scoping decision without a reason cannot be reviewed by anyone but its author. */
  readonly reason: string;
  /** `derived` only — the SQL predicate linking this table to an org-bearing parent. */
  readonly via?: string;
  /** `dual_org_counterparty` only - the column naming the organisation that may READ the row (the buyer, or the franchisor), e.g. `buyer_org_id` / `franchisor_org_id`. */
  readonly counterpartyColumn?: string;
  /**
   * ⛔ **An ACCESS table keyed on a person — its policy MUST also prove the person belongs to
   * the org** (DEF-183), in BOTH `USING` and `WITH CHECK`, whether or not the table also
   * carries its own `org_id`:
   *
   * ```sql
   * EXISTS (SELECT 1 FROM persons p WHERE p.id = <table>.person_id AND p.org_id = app_current_org())
   * ```
   *
   * `org_id = app_current_org()` alone answers *"is this row LABELLED with my org?"* — a row
   * carrying MY org_id and ANOTHER org's person_id satisfies it perfectly, and its FK is
   * satisfied too because that person genuinely exists. `person_roles` shipped that way for
   * two weeks and a cross-org role write was allowed.
   *
   * Enforced by `packages/db/tests/integration/rls.test.ts` — *"every person-keyed access table
   * uses the via_person form"* — which reads the LIVE policy out of `pg_policies` rather than
   * trusting this flag. Tables in `schema/access.ts` are picked up automatically; this marker
   * is what extends the guard to a person-keyed access table defined elsewhere.
   */
  readonly personKeyedAccess?: true;
  /**
   * T-354 (DEF-487, R7) — this table's INSERT (or `FOR ALL`) policy's `WITH CHECK` must prove
   * the person NAMED IN THIS COLUMN belongs to `app_current_org()` (the same DEF-183 pattern as
   * `personKeyedAccess`, applied to a table that is not itself keyed by a person but carries an
   * actor reference anyway — `audit_log.actor_person_id`, which names who acted, not who the row
   * is "about"):
   *
   * ```sql
   * <actor_person_id> IS NULL OR EXISTS (SELECT 1 FROM persons p WHERE p.id = <actor_person_id> AND p.org_id = app_current_org())
   * ```
   *
   * A registry marker, not a column-name heuristic: 141 FK columns reference `persons` under
   * names other than `person_id` (measured), and auditing all of them is a separate task (R7). A
   * table opts in here when it has one. Enforced by `rls.test.ts`'s sibling block to the T-221
   * `personKeyedAccess` guard, which reads the LIVE policy out of `pg_policies`.
   */
  readonly actorPersonColumn?: string;
}

export const RLS_REGISTRY: Readonly<Record<string, RlsEntry>> = {
  organizations: {
    scope: 'self',
    reason: 'The tenancy boundary itself. A principal sees its own organization row and no other.',
  },
  stores: { scope: 'org_column', reason: 'Branches belong to one org. A franchise never sees another org’s stores.' },

  // ---- T-160: the room model ------------------------------------------------------------
  location_types: {
    scope: 'org_column',
    reason:
      'How an org names its kinds of space. A franchise defines its own and must never see ' +
      'another org’s.',
  },
  stock_usage_records: {
    scope: 'org_column',
    reason: 'A usage record belongs to a store, and a store to one org.',
  },
  stock_usage_lines: {
    scope: 'derived',
    reason: 'No org_id of its own — reached only through its record, like delivery_lines.',
    via: 'exists (select 1 from stock_usage_records r where r.id = record_id and r.org_id = app_current_org())',
  },

  // ---- T-175: thresholds and the order thread ---------------------------------------------
  store_item_thresholds: {
    scope: 'org_column',
    reason: 'A threshold belongs to a store, and a store to one org.',
  },
  trade_order_messages: {
    scope: 'org_column',
    reason:
      'A conversation between two stores of one org. ⚠️ It carries its own `org_id` rather than ' +
      'reaching through the order, because it is read on its own far more often than with one. ' +
      'UPDATE and DELETE REVOKEd from the app role (0170, T-356), so an attempt is a loud 42501.',
  },

  // ---- T-174: the transit shortfall ------------------------------------------------------
  trade_discrepancies: {
    scope: 'org_column',
    reason: 'A dispute between two stores of ONE org. It never spans one.',
  },

  // ---- T-171: the commissary catalogue --------------------------------------------------
  commissary_links: {
    scope: 'org_column',
    reason:
      'Both stores in a link belong to one org — that is what makes the transfer internal. A ' +
      'franchise’s supply arrangements are its own.',
  },
  commissary_item_offerings: {
    scope: 'org_column',
    reason: 'A commissary’s catalogue belongs to its store, and a store to one org.',
  },
  commissary_item_map: {
    scope: 'org_column',
    reason: 'A correspondence between two stores of the SAME org. It never spans one.',
  },

  count_sessions: {
    scope: 'org_column',
    reason: 'A count belongs to a store, and a store to one org.',
  },
  count_session_locations: {
    scope: 'derived',
    reason: 'Reached only through its session.',
    via: 'exists (select 1 from count_sessions s where s.id = session_id and s.org_id = app_current_org())',
  },
  count_lines: {
    scope: 'derived',
    reason: 'Reached only through its session.',
    via: 'exists (select 1 from count_sessions s where s.id = session_id and s.org_id = app_current_org())',
  },

  deliveries: {
    scope: 'org_column',
    reason: 'A delivery belongs to a store, and a store to one org.',
  },
  delivery_lines: {
    scope: 'derived',
    reason:
      'No org_id of its own — a line is only ever reached through its delivery, and duplicating ' +
      'the org onto it would be a second copy of the same fact to keep in step.',
    via: 'exists (select 1 from deliveries d where d.id = delivery_id and d.org_id = app_current_org())',
  },

  stock_layers: {
    scope: 'org_column',
    reason: 'A layer belongs to a store, and a store to one org. Cost is as tenant-private as money.',
  },
  stock_layer_consumptions: {
    scope: 'org_column',
    reason:
      'The subledger carries its own org rather than deriving it through the layer: it is joined ' +
      'from movements as often as from layers, so the policy belongs on the row being read.',
  },

  stock_movements: {
    scope: 'org_column',
    reason:
      'Every movement carries its org directly. ⚠️ org_column rather than derived through the ' +
      'location: this is the highest-volume table in the domain and every on-hand query filters ' +
      'it, so the policy belongs on the row being read, not behind a join. DELETE REVOKEd from the ' +
      'app role (0170, T-356), so an attempt is a loud 42501. UPDATE is kept: `onHandForUpdate` ' +
      'row-locks it, and FOR UPDATE needs UPDATE privilege.',
  },

  // ---- T-167: stock transfers ------------------------------------------------------------
  stock_putaway_counts: {
    scope: 'org_column',
    reason: 'T-785: one person’s count of waiting goods at one store, with what was recorded; org-scoped like the transfer it may make.',
  },
  stock_transfers: {
    scope: 'org_column',
    reason: 'A transfer belongs to a store, and a store to one org.',
  },
  stock_transfer_lines: {
    scope: 'derived',
    reason: 'No org_id of its own — reached only through its transfer, like delivery_lines.',
    via: 'exists (select 1 from stock_transfers t where t.id = transfer_id and t.org_id = app_current_org())',
  },
  stock_reservations: {
    scope: 'org_column',
    reason:
      'Every reservation carries its org directly, same reasoning as stock_movements: it is ' +
      'looked up by (item, location) as often as by transfer, so the policy belongs on the row ' +
      'being read rather than behind a join.',
  },

  // ---- T-170: supplier returns ------------------------------------------------------------
  supplier_returns: {
    scope: 'org_column',
    reason: 'A return belongs to a store, and a store to one org.',
  },
  supplier_return_lines: {
    scope: 'derived',
    reason: 'No org_id of its own — reached only through its return, like delivery_lines.',
    via: 'exists (select 1 from supplier_returns r where r.id = return_id and r.org_id = app_current_org())',
  },

  // ---- T-179: customer returns -------------------------------------------------------------
  customer_returns: {
    scope: 'org_column',
    reason: 'A return belongs to a store, and a store to one org.',
  },
  customer_return_lines: {
    scope: 'derived',
    reason: 'No org_id of its own — reached only through its return, like supplier_return_lines.',
    via: 'exists (select 1 from customer_returns r where r.id = return_id and r.org_id = app_current_org())',
  },

  stock_locations: {
    scope: 'org_column',
    reason:
      'A room belongs to a store, and a store to one org. ⚠️ org_column rather than derived ' +
      'THROUGH the store: every stock query filters by location, so carrying org_id here means ' +
      'the policy is checked on the table actually being read rather than through a join the ' +
      'planner might reorder.',
  },
  departments: {
    scope: 'org_column',
    reason: 'An org’s own attribution vocabulary. Never shared across a tenancy boundary.',
  },
  persons: { scope: 'org_column', reason: 'The staff roster is per-org. A franchise owner must not see Ian’s staff.' },
  accounts: {
    scope: 'org_column',
    reason:
      'The chart of accounts is seeded per org. Shared-versus-per-org is ADR-008 open 1; until that ' +
      'is decided, per-org scoping is the safe default — it can be widened later without a leak, ' +
      'whereas starting shared and narrowing means having already exposed it.',
  },
  fiscal_periods: { scope: 'org_column', reason: 'Each org closes its own books on its own calendar.' },
  journal_entries: { scope: 'org_column', reason: 'The books. The single most consequential table to scope correctly.' },

  journal_lines: {
    scope: 'derived',
    via: 'exists (select 1 from journal_entries e where e.id = journal_lines.entry_id and e.org_id = app_current_org())',
    reason:
      'Has NO org_id of its own — it is reachable only through its entry. Scoping it via the parent ' +
      'rather than denormalising an org_id keeps ONE source of truth for which org an entry belongs ' +
      'to; a copied column could drift from its parent, and a line whose org disagreed with its ' +
      'entry would be invisible or visible to the wrong tenant.',
  },
  // T-264 slice 3 — DEF-284, docs/plans/264-slice3-plan.md.
  period_overrides: {
    scope: 'org_column',
    reason:
      'Which admin overrode a closed period, for which entry, and why — as sensitive as the ledger ' +
      'entries it references; a franchise reading another org’s rows would learn which of its ' +
      'closed periods were later touched and the stated reason. Has its own org_id (not derived ' +
      'through entry_id) because an override record must remain readable even if a future change ' +
      'ever let journal_entries be scoped differently — the audit trail should not depend on the ' +
      'ledger table’s own scoping choice.',
  },
  person_identities: {
    scope: 'derived',
    personKeyedAccess: true,
    via: 'exists (select 1 from persons p where p.id = person_identities.person_id and p.org_id = app_current_org())',
    reason: 'Login identities hang off persons, which carries the org.',
  },

  // T-121 — the three access axes (docs/tasks/121-roles-and-access.md, bible row 114).
  person_roles: {
    scope: 'org_column',
    personKeyedAccess: true,
    reason:
      'Who holds what role is per-org data — a franchise owner must not see, let alone infer, ' +
      'Ian\'s own org role assignments. Carries org_id directly, so it is org_column — but it is ' +
      'ALSO person-keyed, and org_column alone was not enough: see personKeyedAccess above and ' +
      'migration 0129. ⚠️ This entry previously justified the org_id column with "a person can ' +
      'hold different roles in different orgs, e.g. Ian holding several franchises\' admin". ' +
      'That is NOT reachable in the running system and was corrected by T-221 (DEF-187): ' +
      'sessions carry no org of their own, findLiveByTokenHash selects orgId FROM persons, and ' +
      'there is no org switcher — so authorize() can only ever resolve a role under the ' +
      'person\'s OWN org. A row whose org_id differs from its person\'s org has no reader ' +
      'anywhere. If bible row 114\'s franchise-admin story is later built as one person holding ' +
      'roles across orgs, migration 0129 must be revisited with it.',
  },
  person_store_scope: {
    scope: 'derived',
    personKeyedAccess: true,
    via: 'exists (select 1 from persons p where p.id = person_store_scope.person_id and p.org_id = app_current_org())',
    reason:
      'No org_id of its own — "which stores can this person see" is reached only through the ' +
      'person it names, same reasoning as person_identities. A store list is exactly the kind ' +
      'of data a franchise owner must not read for another org\'s staff.',
  },
  person_grants: {
    scope: 'derived',
    personKeyedAccess: true,
    via: 'exists (select 1 from persons p where p.id = person_grants.person_id and p.org_id = app_current_org())',
    reason:
      'No org_id of its own — grants hang off the person they were given to. DEF-052\'s lesson ' +
      'generalised: a grant with no locatable enforcement is a checkbox, and a grant no other ' +
      'org can even query is one less place that checkbox could leak.',
  },

  audit_log: {
    scope: 'org_column',
    actorPersonColumn: 'actor_person_id',
    reason:
      'T-350 S3 / DEF-169 (migration 0167) added org_id, this table\'s first writer. Two policies, ' +
      'SELECT and INSERT — never FOR ALL: there is no UPDATE/DELETE policy, so under FORCE RLS the ' +
      'app role can never touch a written row, and a hand-added append-only trigger (0167) refuses ' +
      'UPDATE/DELETE unconditionally as a second, independent lock. The INSERT policy also checks ' +
      'actor_person_id belongs to the org (DEF-183 pattern, S3 amendment M6). UPDATE and DELETE are ' +
      'also REVOKEd from the app role (0168, T-354), so an attempt is a loud 42501, not a silent ' +
      '0-row success. T-402 (migration 0197) made it a PARTITIONED table (LIST retention_class, then RANGE ' +
      'recorded_at per Manila year): the policies and the app grants live on the PARENT only; every partition ' +
      'is REVOKEd from the app role, ENABLE + FORCE RLS with no policy, and carries the append-only trigger ' +
      'ENABLE ALWAYS (R6).',
  },
  audit_log_event_keys: {
    scope: 'org_column',
    reason:
      'T-402 R10 (migration 0197): offline-event idempotency keys, one per (org, key). SELECT, INSERT and ' +
      'DELETE policies only, each on org_id = app_current_org(); the app role has no UPDATE (a key is never ' +
      'rewritten). A key lives as long as its audit_log row.',
  },
  authz_denial_counts: {
    scope: 'org_column',
    reason:
      'T-402 R9 (migration 0197): hourly counters of aggregated authorisation denials. A policy per granted ' +
      'command (SELECT, INSERT, UPDATE, DELETE), each on org_id = app_current_org(). Not the log: not append-only.',
  },

  // T-122 — expenses: non-inventory spend (docs/tasks/122-expenses.md, bible rows 118-120).
  expense_categories: {
    scope: 'org_column',
    reason: 'The seeded category -> account crosswalk is per-org configuration, same reasoning as accounts.',
  },
  expenses: {
    scope: 'org_column',
    reason: 'A source document that posts into the ledger — org-scoped exactly like journal_entries, for the same reason: a franchise owner must never see another org’s spend.',
  },
  expense_payments: {
    scope: 'derived',
    via: 'exists (select 1 from expenses e where e.id = expense_payments.expense_id and e.org_id = app_current_org())',
    reason:
      'No org_id of its own — reachable only through the expense it belongs to, same pattern as ' +
      'journal_lines through journal_entries: one source of truth for which org a payment belongs ' +
      'to, so a copied column can never drift from its parent.',
  },

  // T-123 — sales day: the ERP's record of a day's selling (docs/tasks/123-sales-day.md).
  sales_channels: {
    scope: 'org_column',
    reason:
      'Per-store channel configuration. Org-scoped for the same reason as accounts: a franchise ' +
      'owner configures their own channels and must never see, let alone edit, those of another org.',
  },
  store_channel_settlement_configs: {
    scope: 'org_column',
    reason:
      'Per-store channel-settlement wiring (T-564): the store key, match labels, file hints and the wastage-email opt-in. ' +
      'Org-scoped because it is configuration that names a store to outside matching, so one org must never read the wiring of another.',
  },
  ai_provider_keys: {
    scope: 'org_column',
    reason: "T-640. An organisation's own encrypted AI provider keys. Org-scoped: one organisation must never read, let alone use, another's key (the ciphertext is also bound to its org and provider).",
  },
  ai_models: {
    scope: 'org_column',
    reason: "T-640. An organisation's tested and activated AI models and their order. Org-scoped.",
  },
  ai_settings: {
    scope: 'org_column',
    reason: "T-640. An organisation's AI switch, monthly cap, daily limit and peso rate. Org-scoped.",
  },
  ai_store_switches: {
    scope: 'org_column',
    reason: "T-640. Which of an organisation's stores have AI features switched off. Org-scoped.",
  },
  ai_calls: {
    scope: 'org_column',
    reason: "T-640. The log of an organisation's model calls: who asked, what it cost, the prompt hash. Org-scoped: another organisation reading it would learn who uses AI for what and how much it spends.",
  },
  person_capability_blocks: {
    scope: 'org_column',
    reason: "T-688. One person's blocked permissions: who an administrator took a permission away from, where, and why. Org-scoped: another organisation must never read or lift them.",
  },
  ai_knowledge: {
    scope: 'org_column',
    reason: "T-752. An organisation's private documents (manuals) that Ask ERP reads to its people by audience. Org-scoped: another organisation must never read, let alone be answered from, them.",
  },
  menu_sold_out: {
    scope: 'org_column',
    reason: "T-654 S2. An organisation's per-store, per-day sold-out marks on its menu. Org-scoped: one organisation must never read or set another's.",
  },
  social_channels: {
    scope: 'org_column',
    reason: "T-654. An organisation's connected Facebook pages and their encrypted secrets. Org-scoped: one organisation must never read, let alone use, another's page token (the webhook finds its organisation through the secret-free social_channel_directory() function).",
  },
  social_conversations: {
    scope: 'org_column',
    reason: "T-654. The customers talking to an organisation's pages. Org-scoped: customer identifiers must not cross organisations.",
  },
  social_messages: {
    scope: 'org_column',
    reason: "T-654. What customers wrote to an organisation's pages and what was replied. Org-scoped: customer text must not cross organisations.",
  },
  document_kinds: {
    scope: 'org_column',
    reason: "T-637: an organisation's own list of document kinds (Certificate of employment, Memo, ...). Org-scoped: one organisation's kinds are not another's.",
  },
  document_templates: {
    scope: 'org_column',
    reason:
      "HR document templates (T-584). Org-scoped: one organisation's standard wording is not another's.",
  },
  document_template_versions: {
    scope: 'org_column',
    reason:
      "Template versions (T-584). Org-scoped through their own org_id, also pinned by a same-org foreign key to the template.",
  },
  issued_documents: {
    scope: 'org_column',
    reason:
      "Issued HR documents (T-584): they name an employee and carry employment facts. Org-scoped; store scope is the domain's (issue_documents and view_documents are store capabilities).",
  },
  issued_document_versions: {
    scope: 'org_column',
    reason:
      "The text of every version of an issued HR document (T-584): personal employment data. Org-scoped, same-org foreign key to its document.",
  },
  issued_document_signatures: {
    scope: 'org_column',
    reason:
      "Which saved signature file was attached to which document version (T-584). A signature can be forged, so a foreign org must never read the row or learn the file id. Org-scoped, same-org keys to the version, the person and the file.",
  },
  statutory_discount_records: {
    scope: 'org_column',
    reason:
      'The statutory SC/PWD register names CUSTOMERS — holder name and government ID number — ' +
      'which makes it the most personally identifying table in the schema, not merely a ' +
      'commercially sensitive one. A franchise owner reading another orgâs register would be ' +
      'reading named individualsâ disability and age status, so org_column scoping is a privacy ' +
      'boundary here, not only a tenancy one.',
  },
  sales_days: {
    scope: 'org_column',
    reason:
      'A source document that posts into the ledger — org-scoped exactly like journal_entries ' +
      'and expenses. Daily takings are among the most sensitive figures a franchise has, and ' +
      'ADR-008 §5 limits the franchisor to sales-only visibility through a separate, explicit ' +
      'grant — never through this table being readable.',
  },
  sales_day_tenders: {
    scope: 'derived',
    via: 'exists (select 1 from sales_days sd where sd.id = sales_day_tenders.sales_day_id and sd.org_id = app_current_org())',
    reason:
      'No org_id of its own — reachable only through the sales day it belongs to, the same ' +
      'pattern as sales_day_channels beside it. One source of truth for which org a tender row ' +
      'belongs to, so a copied column cannot drift from its parent.',
  },
  sales_day_channels: {
    scope: 'derived',
    via: 'exists (select 1 from sales_days sd where sd.id = sales_day_channels.sales_day_id and sd.org_id = app_current_org())',
    reason:
      'No org_id of its own — reachable only through the sales day it belongs to, the same ' +
      'pattern as expense_payments through expenses and journal_lines through journal_entries. ' +
      'One source of truth for which org a channel row belongs to, so a copied column cannot ' +
      'drift from its parent.',
  },

  // T-138 — identity and sessions (docs/tasks/138-identity-and-sessions.md, bible §7.1).
  person_credentials: {
    scope: 'derived',
    via: 'exists (select 1 from persons p where p.id = person_credentials.person_id and p.org_id = app_current_org())',
    reason:
      'No org_id of its own — reachable only through the person it belongs to, the same pattern ' +
      'as expense_payments through expenses. ⚠️ And the org boundary matters more here than ' +
      'almost anywhere: a credential row readable across orgs would expose which staff exist in ' +
      'another franchise, before any question of the secrets themselves.',
  },
  sessions: {
    scope: 'derived',
    via: 'exists (select 1 from persons p where p.id = sessions.person_id and p.org_id = app_current_org())',
    reason:
      'Reachable through its person, same as person_credentials. ⭐ A session row is a live ' +
      'authentication fact — who is signed in, where, and until when — so cross-org visibility ' +
      'would leak the shape of another franchise’s operation even with the token hashed.',
  },

  // T-303/T-304 (docs/tasks/303-pin-attempt-lockout.md §THE DESIGN).
  pin_attempt_throttle: {
    scope: 'org_column',
    reason:
      'A throttle belongs to a store, to the organisation, or (T-416) to a person, and each is ' +
      'in one org — the same shape as a dozen existing entries. Written AFTER layer 1 resolves ' +
      'the terminal (T-304) or the signed-in actor (resolveActor), so org_id is always known ' +
      'and this is never a pre-authentication write (DEF-333).',
  },

  // T-395 (docs/tasks/395-pin-sign-in-throttle.md).
  sign_in_attempts: {
    scope: 'org_column',
    reason:
      'A sign-in attempt happens at a store terminal after layer 1, or (T-416) by a signed-in person typing an ' +
      'approval PIN, so its org is known; never a pre-auth write (DEF-333).',
  },

  // T-725 R0 (migration 0322).
  v1_replay_runs: {
    scope: 'org_column',
    reason: 'The command history of one organisation’s v1 to v2 replay (who ran or wiped what, and the counts). Org-scoped; only run_legacy_replay holders read it.',
  },
  v1_replay_links: {
    scope: 'org_column',
    reason: 'One org’s v1 records mapped to the v2 documents the replay made (or the reason it refused). Org-scoped; a link never points at another org’s row.',
  },
  v1_replay_settings: {
    scope: 'org_column',
    reason: 'One org’s replay actor, by person id. Org-scoped (org_id is the primary key); the person it names is checked same-org by a composite FK.',
  },
  // T-391 S1 (migration 0193).
  v1_master_links: {
    scope: 'org_column',
    reason: 'A link maps one org’s v1 records to its own v2 rows; another org must never see or write them.',
  },

  // T-124 — fixed assets (docs/tasks/124-fixed-assets-and-depreciation.md).
  prepaid_items: {
    scope: 'org_column',
    reason:
      'What an org has paid for in advance — its insurers, its landlords, its licence renewals. ' +
      'A franchise must never see another org’s contracts.',
  },
  cash_requests: {
    scope: 'org_column',
    reason:
      'Who is holding the business\u2019s cash, for what, and who approved it. Names staff and ' +
      'amounts \u2014 another org has no business reading either.',
  },
  owner_drawing_closes: {
    scope: 'org_column',
    reason:
      'What each owner withdrew in a month, and who signed it off. ⛔ Reveals both an owner’s ' +
      'personal cash flow and the store’s internal controls — neither is another org’s business.',
  },
  customers: {
    scope: 'org_column',
    reason:
      'Who an org sells to, on what terms, and at what price. ⛔ A franchise reading another’s ' +
      'customer list would learn its buyers — the most directly commercial data the system holds.',
  },
  price_lists: {
    scope: 'org_column',
    reason: 'What an org charges. ⛔ Reading a competitor’s price list is reading its margin.',
  },
  price_list_items: {
    scope: 'org_column',
    reason: 'The rates themselves. Same sensitivity as the list that holds them.',
  },
  liabilities: {
    scope: 'org_column',
    reason:
      'What an org owes, to whom, and when it falls due. ⛔ A franchise reading another’s ' +
      'obligations learns its commitments and its cash-flow pressure — the same commercial ' +
      'sensitivity as its borrowing.',
  },
  owners: {
    scope: 'org_column',
    reason:
      'Who owns a store, what percentage they hold, and what they are permitted to draw. ' +
      '⛔ One franchise reading another’s ownership split learns its cap table — among the most ' +
      'commercially sensitive facts the system holds, and the reason T-120 exists.',
  },
  loans: {
    scope: 'org_column',
    reason:
      "What an org owes and to whom. A franchise seeing another org\u2019s borrowing would learn " +
      'its leverage and its lenders \u2014 commercially sensitive well beyond ordinary privacy.',
  },
  stored_files: {
    scope: 'org_column',
    reason:
      "Which documents an org holds, and where they sit. ⭐ THE POINT OF T-141: the bucket "
      + "itself has no org isolation (DEF-070), so this row is where it comes from \u2014 a read "
      + 'is brokered only after `authorize()` has matched this org.',
  },
  remittances: {
    scope: 'org_column',
    reason: "What an org handed over, when, and who accepted it \u2014 its cash custody trail.",
  },
  remittance_lines: {
    scope: 'derived',
    via: 'exists (select 1 from remittances r where r.id = remittance_lines.remittance_id and r.org_id = app_current_org())',
    reason:
      'No org_id of its own — a line is reachable only through its handover. Scoped via the ' +
      'parent so the two can never disagree about which org they belong to.',
  },
  remittance_allocations: {
    scope: 'derived',
    via: 'exists (select 1 from remittances r where r.id = remittance_allocations.remittance_id and r.org_id = app_current_org())',
    reason: 'As remittance_lines — reachable only through its handover.',
  },
  remittance_variances: {
    scope: 'org_column',
    reason:
      "Money that did not arrive, and who is being asked for it. A franchise seeing another " +
      "org\u2019s open variances would learn who it suspects of a shortage.",
  },
  business_rule_values: {
    scope: 'org_column',
    reason: 'T-512. An org’s own business rules (settlement variance, loan tolerance, withholding and VAT rates); a franchise reading another org’s would learn how it checks platform money.',
  },
  pay_rates: {
    scope: 'org_column',
    reason: 'What a job pays. A franchise reading another org’s rates would learn its labour cost.',
  },
  statutory_employers: {
    scope: 'org_column',
    reason: 'T-193. An org’s own employer numbers and due days per agency; none is shared.',
  },
  statutory_payments: {
    scope: 'org_column',
    reason: 'T-193. What an org paid SSS / PhilHealth / Pag-IBIG / BIR, with the agency reference; another org reading it would learn the payroll size.',
  },
  statutory_payment_lines: {
    scope: 'org_column',
    reason: 'T-193. The per-store split of an agency payment; carries its own org_id, as its parent does.',
  },
  statutory_rates: {
    scope: 'org_column',
    reason: 'T-190. An org’s own confirmed statutory rates; each org (Padre Garcia included) confirms its own, so none is shared.',
  },
  withholding_brackets: {
    scope: 'org_column',
    reason: 'T-190. An org’s own withholding tables, confirmed per org (same reasoning as pay_rates).',
  },
  minimum_wages: {
    scope: 'org_column',
    reason: 'T-190. A store’s minimum daily wage, confirmed per org; another org reading it would learn nothing it should act on.',
  },
  pay_runs: {
    scope: 'org_column',
    reason: 'Which periods an org has paid, and from which account.',
  },
  payslips: {
    scope: 'org_column',
    reason:
      'What a named person earned, and what was recovered from them. ⚠️ The most personal row ' +
      'in the schema — org isolation here is not tidiness, it is the whole point.',
  },
  thirteenth_month_runs: {
    scope: 'org_column',
    reason: 'Which years an org has paid 13th-month for, and from which account.',
  },
  thirteenth_month_payouts: {
    scope: 'org_column',
    reason:
      'What a named person earned as their 13th-month pay. Same sensitivity as payslips — org ' +
      'isolation here is the whole point, not tidiness.',
  },
  separations: {
    scope: 'org_column',
    reason:
      'Why a named person left and what they were paid on the way out — arguably the single most ' +
      'sensitive HR row in the schema. Org isolation is the whole point, not tidiness.',
  },
  till_custody_shifts: {
    scope: 'org_column',
    reason:
      'Who held a store’s till, when, and what they counted. A franchise seeing another ' +
      'org’s shifts would learn which of its neighbours is short and who is being asked for it.',
  },
  till_count_lines: {
    scope: 'derived',
    via: 'exists (select 1 from till_custody_shifts s where s.id = till_count_lines.shift_id and s.org_id = app_current_org())',
    reason:
      'No org_id of its own — a count is reachable only through its shift. Scoped via the ' +
      'parent so the two can never disagree about which org they belong to, exactly as ' +
      'remittance_lines is.',
  },
  scheduler_runs: {
    scope: 'org_column',
    reason:
      "Whether an org’s books are being kept up to date, and what broke when they were not. " +
      'A franchise seeing another org’s failed runs would learn which of its neighbours is ' +
      'behind on its accounting.',
  },
  money_transfers: {
    scope: 'org_column',
    reason:
      'Every movement of an org’s money between its own accounts, with amounts and bank ' +
      'references. A franchise seeing another org’s transfers would learn its cash position, ' +
      'its float, and which of its wallets it actually uses.',
  },
  money_accounts: {
    scope: 'org_column',
    reason:
      'Where an org keeps its money, and who holds it. A franchise must never see another ' +
      "org's wallets — the account names alone would disclose which providers and banks it uses.",
  },
  asset_policy: {
    scope: 'org_column',
    reason:
      'Per-org policy — the capitalisation threshold is a decision one org makes, and a franchise ' +
      'setting its own must never see or alter another one.',
  },
  asset_category_lives: {
    scope: 'org_column',
    reason: 'As asset_policy — agreed useful lives are per-org configuration.',
  },
  fixed_assets: {
    scope: 'org_column',
    reason:
      'The asset register. Org-scoped like every other document table. ⚠️ Worth naming the reason ' +
      'beyond habit: a register lists what a business OWNS, so cross-org visibility would hand a ' +
      'franchisee an inventory of another franchisee’s equipment and what it cost them.',
  },
  // T-345 — the missed-month catch-up link, as fiscal_periods: which month an org books its own
  // scheduled charges for is its own business, and the row names the admin and the reason.
  missed_month_adjustments: {
    scope: 'org_column',
    reason:
      'As fiscal_periods — each org catches up its own missed months, on its own calendar. UPDATE ' +
      'and DELETE REVOKEd from the app role (0170, T-356), so an attempt is a loud 42501.',
  },

  // T-130 — suppliers, supplier invoices, AP payments (docs/tasks/130-accounts-payable.md).
  suppliers: {
    scope: 'org_column',
    reason:
      'Who an org buys from, on what terms. A franchise reading another org’s supplier list ' +
      'would learn its vendors and, from the AP balances behind each one, its purchasing volume.',
  },
  supplier_invoices: {
    scope: 'org_column',
    reason: 'A source document that posts into the ledger — org-scoped exactly like expenses and journal_entries.',
  },
  ap_payments: {
    scope: 'org_column',
    reason: 'What an org paid a supplier, when, and from which account — org-scoped like every other posting document.',
  },
  ap_payment_allocations: {
    scope: 'derived',
    via: 'exists (select 1 from ap_payments p where p.id = ap_payment_allocations.ap_payment_id and p.org_id = app_current_org())',
    reason:
      'No org_id of its own — reachable only through the payment it belongs to, same pattern as ' +
      'expense_payments through expenses.',
  },

  // T-145 — the item master and invoice lines.
  items: {
    scope: 'org_column',
    reason:
      'What an org buys, by name and unit. A franchise reading another org’s item list would ' +
      'learn its product range, and joined to invoice lines, what it pays for each.',
  },
  supplier_invoice_lines: {
    scope: 'derived',
    via: 'exists (select 1 from supplier_invoices si where si.id = supplier_invoice_lines.supplier_invoice_id and si.org_id = app_current_org())',
    reason:
      'No org_id of its own — reachable only through the invoice it belongs to, same pattern as ' +
      'expense_payments through expenses. ⛔ These rows ARE the price history, so a leak here is ' +
      'a leak of another org’s purchasing economics.',
  },

  store_item_sellability: {
    scope: 'org_column',
    reason:
      'Which of an org’s stores makes a thing versus buys it. Reveals where production happens, ' +
      'so it is org-scoped like the item master it qualifies.',
  },
  item_pricing: {
    scope: 'org_column',
    reason:
      'How an org marks up what it charges its own branches. Its markup IS its internal margin ' +
      'policy, so it is org-scoped like the item master it prices.',
  },
  item_requests: {
    scope: 'org_column',
    reason:
      'Pending and decided item requests, including the near-duplicate warnings shown to the ' +
      'approver. Org-scoped like the item master it governs.',
  },
  item_duplicate_dismissals: {
    scope: 'org_column',
    reason:
      'Which look-alike item pairs a super-admin said are different products (T-443). Org-scoped like the item master ' +
      'it qualifies; another org must never see, or undo, what this org decided.',
  },
  expense_subcategories: {
    scope: 'org_column',
    reason: 'An org\'s own sub-categories under its expense categories (T-502). Org-scoped like the categories they refine.',
  },
  item_aliases: {
    scope: 'org_column',
    reason:
      'Other names an org gives its items (T-502). Org-scoped like the item master it names; another org must never see, or ' +
      'remove, what this org calls its things.',
  },
  supplier_items: {
    scope: 'org_column',
    reason:
      'Which suppliers an org buys which items from. Joined to invoice lines it reveals ' +
      'purchasing volume and unit economics, so it is org-scoped like items and suppliers.',
  },

  trade_orders: {
    scope: 'org_column',
    reason:
      'What an org sells wholesale, to whom, at what price. A franchise reading another’s would ' +
      'learn its entire wholesale book — buyers, volumes and the rates it negotiated.',
  },
  inter_entity_shipments: {
    scope: 'dual_org_counterparty',
    counterpartyColumn: 'buyer_org_id',
    reason:
      'T-398 S5 (0218): the commissary writes the shipment note, the franchise it ships to may READ it and stamp "received" through one definer function. ' +
      'SELECT admits org_id or buyer_org_id; INSERT / UPDATE admit org_id only; no DELETE. The only table pair where one organisation reads another’s row.',
  },
  inter_entity_shipment_lines: {
    scope: 'dual_org_counterparty',
    counterpartyColumn: 'buyer_org_id',
    reason:
      'T-398 S5 (0218): the lines of an inter-entity shipment - name, unit, quantity, rate, line total and what the buyer counted. Carries org_id and buyer_org_id itself ' +
      '(QO-7), composite to its header, so the same SELECT rule holds without a derived predicate. No cost, layer or person name.',
  },
  // T-398 S6 (0220): the franchisor's view of a franchisee. org_id = the franchisee; the franchisor (franchisor_org_id) may only READ.
  franchise_agreements: {
    scope: 'dual_org_counterparty',
    counterpartyColumn: 'franchisor_org_id',
    reason:
      'T-398 S6 (0220): which organisation is whose franchisor, and from which date it may see sales. SELECT only for the app role (admits org_id or franchisor_org_id); ' +
      'written by the owner path (S7 onboarding), never by a definer or trigger of the app; a third organisation sees nothing.',
  },
  franchise_access_log: {
    scope: 'dual_org_counterparty',
    counterpartyColumn: 'franchisor_org_id',
    reason:
      'T-398 S6 (0220): every look the franchisor takes at the franchisee and every break-glass sign-in and PIN approval, written by the franchise_* definers, log_break_glass_approval ' +
      'and the sessions trigger. SELECT only for the app role (admits org_id or franchisor_org_id); append-only for every role (ENABLE ALWAYS triggers); a third organisation sees nothing.',
  },
  licence_agreements: {
    scope: 'dual_org_counterparty',
    counterpartyColumn: 'licensee_org_id',
    reason:
      'T-693 (0316): a licensee company pays the licensor a percentage of its gross sales. org_id = the licensor (who alone writes; the app role may only move billing_day and ended_on); ' +
      'licensee_org_id may READ its own agreement. Created by the owner path (the setup screen). A third organisation sees nothing.',
  },
  licence_rates: {
    scope: 'org_column',
    reason: 'T-693 (0316): the percentage a licensee pays, one row per change, licensor side only. Append-only by grant (SELECT + INSERT); the licensee never reads the rate history.',
  },
  licence_fee_invoices: {
    scope: 'org_column',
    reason: 'T-693 (0316): the licensor monthly fee drafts, in the licensor books only. The licensee has no policy here: what it owes is not its table.',
  },
  trade_order_lines: {
    scope: 'org_column',
    reason:
      'The captured rate per item per order. ⛔ This IS the negotiated price history, so a leak ' +
      'here hands a competitor the margin structure, not merely a total.',
  },

  cutover_steps: {
    scope: 'org_column',
    reason:
      'Who attested what during the conversion, and when. The accountability record for the one ' +
      'irreversible event in this system.',
  },
  opening_counts: {
    scope: 'org_column',
    reason:
      'Every item an org holds and what it is worth, per store. A complete inventory valuation ' +
      'is about as commercially sensitive as a single table gets.',
  },
  finding_acknowledgements: {
    scope: 'org_column',
    reason:
      'Which integrity problems an org has seen and accepted, and who accepted them. A record of ' +
      'known-bad books, which is exactly what a competitor or a franchisee should not read.',
  },
  finding_occurrences: {
    scope: 'org_column',
    reason:
      'T-214. When each integrity problem appeared and how long it went unfixed, per store. A ' +
      'longer, more damaging record than the acknowledgements beside it: acceptances show what ' +
      'was noticed, this shows what was ignored and for how many days.',
  },
  finding_views: {
    scope: 'org_column',
    reason:
      'T-214. Which named person opened the findings screen on which day. Individually ' +
      'attributable staff behaviour, and the raw material for "nobody has looked at this since".',
  },
  prerequisite_refusals: {
    scope: 'org_column',
    reason:
      'T-245. How often an org\'s staff hit an order-of-operations wall, and where. Operational ' +
      'detail about how a business actually uses the system, which a competitor or franchisee ' +
      'should not read any more than the findings it sits beside.',
  },
  channel_settlements: {
    scope: 'org_column',
    reason:
      'What Foodpanda and Grab actually paid an org, and every fee they deducted. Its commission ' +
      'rate is commercially sensitive and its variance column is an internal control signal.',
  },

  channel_settlement_loan_legs: {
    scope: 'org_column',
    reason:
      'T-511 S6a. Which loans a platform payout repaid and how much of each: the borrowing and repayment pattern of an org, ' +
      'read off the settlement it clears. Same sensitivity as the settlement above.',
  },

  // ---- T-178: order/channel wastage disposition ------------------------------------------
  order_wastages: {
    scope: 'org_column',
    reason:
      'Which orders were refunded or remade, and who was charged for them. Staff accountability ' +
      'data a competing franchise must never read.',
  },
  order_wastage_allocations: {
    scope: 'derived',
    reason: 'No org_id of its own — reached only through its wastage, same shape as trade_order_lines.',
    via: 'exists (select 1 from order_wastages w where w.id = wastage_id and w.org_id = app_current_org())',
  },
  recurring_expense_drafts: {
    scope: 'org_column',
    reason:
      'Which fixed bills an org has already drafted, when, and for how much — the same commercial ' +
      'facts its parent protects (rent, lease terms, supplier retainers), plus the cadence at ' +
      'which they are paid.',
  },
  recurring_expenses: {
    scope: 'org_column',
    reason:
      'Which fixed bills an org carries, at which stores, for how much — a franchise reading ' +
      'another’s would learn its rent, its lease terms and its supplier retainers.',
  },
  expense_budgets: {
    scope: 'org_column',
    reason:
      'What a store is allowed to spend, per category. A franchise reading another’s caps would ' +
      'learn its cost structure category by category — closer to a P&L than most P&L lines are.',
  },
  ar_charges: {
    scope: 'org_column',
    reason: 'What a customer owes this org. A franchise reading another’s would learn its wholesale book.',
  },
  ar_collections: {
    scope: 'org_column',
    reason: 'What was collected, when, into which account — org-scoped like every posting document.',
  },
  ar_write_offs: {
    scope: 'org_column',
    reason: 'Which debts an org gave up on. Commercially sensitive, and a fraud signal if readable across orgs.',
  },
  ar_collection_allocations: {
    scope: 'derived',
    via: 'exists (select 1 from ar_collections c where c.id = ar_collection_allocations.ar_collection_id and c.org_id = app_current_org())',
    reason: 'No org_id of its own — reachable through the collection it belongs to, same pattern as ap_payment_allocations.',
  },

  // ---- T-154: the staff master record (Phase 4, lane B) --------------------------------
  positions: {
    scope: 'org_column',
    reason:
      'The position taxonomy is per-org: the canonical six are seeded per org, and a store’s own ' +
      'extras belong to that org’s vocabulary. A franchise inventing a position must not widen ' +
      'anyone else’s.',
  },
  employments: {
    scope: 'org_column',
    reason:
      'Who works where, on what terms. Same stakes as persons and higher — an employment carries ' +
      'employment status and, from Phase 5, hangs the pay rate. A franchise owner seeing another ' +
      'org’s roster is the exact leak this registry exists to prevent.',
  },
  employment_positions: {
    scope: 'derived',
    via: 'exists (select 1 from employments e where e.id = employment_positions.employment_id and e.org_id = app_current_org())',
    reason:
      'Has no org_id of its own — reachable only through its employment, the same pattern as ' +
      'journal_lines through journal_entries. Denormalising an org_id here could drift from the ' +
      'parent, and a row whose org disagreed with its employment would be invisible or visible to ' +
      'the wrong tenant.',
  },

  // ---- T-289: position access defaults (the spine) --------------------------------------
  position_capability_defaults: {
    scope: 'org_column',
    reason:
      'Which capabilities a job carries by default is per-org configuration, org-scoped exactly ' +
      'like person_grants. ⚠️ personKeyedAccess is NOT set: this table is keyed on ' +
      '(position, store), not on a person — set_by/revoked_by are audit columns, not the ' +
      'subject. Asserting it here would make the RLS via-person integration check demand a ' +
      'person_id column this table does not have; org_column with the standard isolation ' +
      'policy is the right and sufficient answer.',
  },

  // ---- T-155: attendance policy (Phase 4, lane B) ---------------------------------------
  store_attendance_config: {
    scope: 'org_column',
    reason:
      'A store’s attendance and late policy, and from Phase 5 an input to what it pays. Per-org ' +
      'like the store it governs — a franchise setting its own grace minutes must not be visible ' +
      'to, or settable by, anyone else’s org.',
  },

  // ---- T-156: the punch (Phase 4, lane B) -----------------------------------------------
  attendance_punches: {
    scope: 'org_column',
    reason:
      'Who was physically at which terminal, when. Per-org like the employment it points at — and ' +
      'sensitive beyond the org boundary in its own right: a punch stream is a record of a named ' +
      'person’s movements, which is exactly the field-level concern bible §7 rule 10 raises about ' +
      'store membership implying too much. UPDATE and DELETE REVOKEd from the app role (0170, ' +
      'T-356), so an attempt is a loud 42501.',
  },

  // ---- T-436: leave and absence tracking (migration 0205) --------------------------------
  leave_types: {
    scope: 'org_column',
    reason:
      'The kinds of leave. org_id is NULL for the platform seed every org reads and non-null for a kind an org added; ' +
      'the policies read both and WRITE only the org’s own. Not personal data, but an org must not edit another’s kinds.',
  },
  leave_caps: {
    scope: 'org_column',
    reason: 'Monthly and yearly leave limits per kind, store and position: an org’s own staffing policy.',
  },
  leave_requests: {
    scope: 'org_column',
    reason:
      'Who asked for or was recorded absent, when, and why. The note is a reason or a medical note (bible row 353): personal ' +
      'data that must never cross an org boundary, and is further narrowed inside the org by the domain loader.',
  },
  leave_request_days: {
    scope: 'org_column',
    reason: 'One row per leave date: names a person and a date they were absent. Per-org like its request.',
  },
  leave_commutations: {
    scope: 'org_column',
    reason: 'What a person is owed in cash for unused leave: compensation data, scoped like payslips.',
  },

  // ---- T-157: the adjudicated day (Phase 4, lane B) -------------------------------------
  attendance_days: {
    scope: 'org_column',
    reason:
      'What a person’s day paid, before a rate is applied. Per-org, and the row Phase 5 multiplies ' +
      'by a pay rate — so it is the closest thing in this phase to compensation data and is scoped ' +
      'accordingly.',
  },

  // ---- T-158: manager adjustments (Phase 4, lane B) -------------------------------------
  attendance_adjustments: {
    scope: 'org_column',
    reason:
      'Who decided what about whose day. Per-org, and it is the audit trail every self-dealing ' +
      'control in this phase rests on — a decision readable or writable across an org boundary ' +
      'would make attribution meaningless. DELETE REVOKEd from the app role (0170, T-356), so an ' +
      'attempt is a loud 42501; UPDATE stays because `markSuperseded` legitimately uses it.',
  },

  // ---- T-159: device identity (Phase 4, lane B) -----------------------------------------
  clock_terminals: {
    scope: 'org_column',
    reason:
      'A provisioned terminal is the ONLY principal allowed to read that store’s biometric mirror ' +
      '(bible §5.3). Leaking the roster of terminals across an org boundary would tell another ' +
      'tenant exactly which device identities to target.',
  },

  // ---- T-181: the Lane A outbox (Phase 4, lane B) ---------------------------------------
  mirror_outbox: {
    scope: 'org_column',
    reason:
      'Publish intents for one org’s roster, config and day feed. It names which entities changed ' +
      'and when, which is a shape of activity data in its own right — and the relay runs as the ' +
      'system principal, so org scoping costs it nothing.',
  },

  // ---- T-185: attendance credentials (Phase 4, lane B) ----------------------------------
  attendance_credentials: {
    scope: 'org_column',
    reason:
      'A card id or a fingerprint template against one employment. Per-org and emphatically so: ' +
      'this is the most sensitive table in the phase — a row here is what lets somebody be ' +
      'clocked in and paid, and a template is biometric data about a named person.',
  },

  // ---- T-659 S1: face clock-in (migration 0299) -------------------------------------------
  attendance_face_notices: {
    scope: 'org_column',
    reason: 'The privacy notice text an org shows staff before a face is enrolled. Per-org: each business words its own notice.',
  },
  attendance_face_consents: {
    scope: 'org_column',
    reason: 'Who acknowledged the face notice and when. Per-org personal data about a named staffer.',
  },
  attendance_face_templates: {
    scope: 'org_column',
    reason: 'A face embedding against one person: biometric data about a named person, and server-only (bible s5.3). Per-org, emphatically.',
  },
  attendance_punch_faces: {
    scope: 'org_column',
    reason: 'One face punch: the selfie reference, the embedding, the score and the verdict. Biometric and attendance data about a named person; per-org.',
  },

  attendance_face_nonces: {
    scope: 'org_column',
    reason: 'The single-use ledger of face challenge nonces (T-659 S4): per-org, a digest and a time, server-only.',
  },

  // ---- T-182: the Lane B quarantine (Phase 4, lane B) -----------------------------------
  inbox_quarantine: {
    scope: 'org_column',
    reason:
      'Events that failed to become punches, held with their raw bodies. Per-org: the raw event ' +
      'names a person, a device and a time, and a stuck punch is still attendance data.',
  },

  etl_runs: { scope: 'system_only', reason: 'ETL machinery. Never reachable by a tenant or a customer — only the migrator, crons and the audit.' },
  etl_source_documents: {
    scope: 'system_only',
    reason:
      'Holds captured v1 production documents including real PII. No tenant has any business reading ' +
      'it; the system principal alone can, which is what the audit and the ETL run as. UPDATE and ' +
      'DELETE REVOKEd from the app role (0170, T-356), so an attempt is a loud 42501.',
  },
  etl_quarantine: { scope: 'system_only', reason: 'As etl_source_documents — ETL machinery.' },
  etl_reconciliation: { scope: 'system_only', reason: 'As etl_source_documents — ETL machinery.' },

  // ---- T-176: production — slab -> slice, recipe -> batch --------------------------------
  production_recipes: {
    scope: 'org_column',
    reason: 'A recipe belongs to an org, org-wide master data, same class as items itself.',
  },
  production_recipe_stores: {
    scope: 'org_column',
    reason: 'T-650 S2: carries its own org_id (same-org composite FKs to the recipe and the store); the stores a product recipe may be made at.',
  },
  production_recipe_lines: {
    scope: 'derived',
    reason: 'No org_id of its own — reached only through its recipe, like supplier_return_lines.',
    via: 'exists (select 1 from production_recipes r where r.id = recipe_id and r.org_id = app_current_org())',
  },
  production_records: {
    scope: 'org_column',
    reason: 'A production record belongs to a store, and a store to one org.',
  },
  production_record_lines: {
    scope: 'derived',
    reason: 'No org_id of its own — reached only through its record, like production_recipe_lines.',
    via: 'exists (select 1 from production_records r where r.id = record_id and r.org_id = app_current_org())',
  },

  // ---- T-177: POS item mapping and the daily usage pull -----------------------------------
  pos_item_maps: {
    scope: 'org_column',
    reason: 'A mapping decision belongs to a store, and a store to one org.',
  },
  pos_map_requests: {
    scope: 'org_column',
    reason: 'As pos_item_maps — a store-scoped decision, org-wide isolation.',
  },
  pos_usage_pulls: {
    scope: 'org_column',
    reason: 'A pull belongs to a store, and a store to one org.',
  },
  pos_usage_pull_lines: {
    scope: 'derived',
    reason: 'No org_id of its own — reached only through its pull, like production_record_lines.',
    via: 'exists (select 1 from pos_usage_pulls p where p.id = pull_id and p.org_id = app_current_org())',
  },

  // ---- T-386: item codes (migration 0189) -----------------------------------------------------
  item_code_counters: {
    scope: 'org_column',
    reason: 'The highest item-code number issued per 4-character stem, per org. Org-scoped like the item master it numbers.',
  },

  // ---- T-375: the POS v1 day feed (migration 0183) --------------------------------------------
  pos_v1_store_links: {
    scope: 'org_column',
    reason: 'Which store is which POS store is an org’s own configuration; a franchisee must not see another’s POS ids.',
  },
  v1_erp_channel_links: {
    scope: 'org_column',
    reason: 'Which v1 ERP channel is which v2 platform channel of an org’s own store (T-707); one franchisee must not see another’s mapping.',
  },
  pos_terminal_links: {
    scope: 'org_column',
    reason: 'Which POS v2 tablet is which terminal person at an org’s own store; one franchisee must not see another’s tablets.',
  },
  pos_tablet_pairings: {
    scope: 'org_column',
    reason: 'Which browser is an org’s own paired POS tablet at its own store; one franchisee must not see or revoke another’s tablets.',
  },
  tablet_link_requests: {
    scope: 'org_column',
    reason: 'T-766 S1: a one-time request to link a tablet at an org own store, and the manager decision on it; one franchisee must not see or approve another tablet link. The claim and the poll run on the auth door (the org is not known yet) by keyed hash.',
  },
  lobby_stores: {
    scope: 'org_column',
    reason: 'Which of an org’s own stores run the customer lobby and their switches; one franchisee must not see or flip another’s lobby (T-455).',
  },
  lobby_entries: {
    scope: 'org_column',
    reason: 'A diner party waiting at an org’s own store, with a hashed device and a first name; one franchisee must not see another’s queue (T-455).',
  },
  lobby_entry_lines: {
    scope: 'org_column',
    reason: 'The pre-order a waiting party chose at an org’s own store; carries its own org_id like its entry (T-455).',
  },
  lobby_entry_line_options: {
    scope: 'org_column',
    reason: 'The flavours chosen on a pre-order line at an org’s own store; carries its own org_id like its line (T-455).',
  },
  lobby_birthday_requests: {
    scope: 'org_column',
    reason: 'A birthday-song request from a waiting party at an org’s own store; carries its own org_id like its entry (T-455).',
  },
  lobby_discount_claims: {
    scope: 'org_column',
    reason: 'A senior/PWD claim, with the holder’s name and ID number while pending; one franchisee must never read another’s claims (T-455, rows 353 and 357).',
  },
  pos_v1_day_feeds: {
    scope: 'org_column',
    reason: 'The stored POS response for one store-day: sales figures and sold items, org-scoped like sales_days.',
  },
  tenders: {
    scope: 'org_column',
    reason: 'The tender master names an org’s own wallets and how its POS spells them.',
  },
  pos_bridge_receipts: {
    scope: 'org_column',
    reason: 'An org’s own copied POS receipts (T-472); one franchisee must not read another’s sales.',
  },
  pos_bridge_receipt_lines: {
    scope: 'org_column',
    reason: 'Lines of an org’s own copied POS receipts; carries its own org_id, composite FK to its receipt (T-472).',
  },
  pos_bridge_receipt_tenders: {
    scope: 'org_column',
    reason: 'Payments of an org’s own copied POS receipts; carries its own org_id, composite FKs to its receipt and tender (T-472).',
  },
  pos_bridge_day_checks: {
    scope: 'org_column',
    reason: 'An org’s own per-store-day receipt-vs-feed check (T-472).',
  },
  sales_day_pos_corrections: {
    scope: 'org_column',
    reason: 'A correcting posting for an org’s own sales day; org-scoped like the journal entry it names.',
  },
  sales_day_platform_corrections: {
    scope: 'org_column',
    reason: 'T-511 S6b. The correcting entry that moves one org’s platform day to the platform file figure; org-scoped like the journal entry and sales day it names.',
  },
  channel_period_charges: {
    scope: 'org_column',
    reason: 'T-511 S6c. A platform fee or charge booked with no sales day: what a delivery platform charged one org and when; org-scoped like the journal entry and channel it names.',
  },
  channel_settlement_charge_links: {
    scope: 'org_column',
    reason: 'T-511 S6c. Which booked platform charges a payout netted: part of the settlement it clears, same sensitivity as channel_settlements.',
  },

  // ---- T-392 S3: the dual-run comparator (migration 0195) -------------------------------------
  dual_run_reports: {
    scope: 'org_column',
    reason: 'One store-week comparison of v1 against v2 books: an org’s own evidence, never another franchisee’s.',
  },
  dual_run_lines: {
    scope: 'org_column',
    reason:
      'A report’s lines. Carries org_id, copied from its report by the repo; the composite (org_id, report_id) FK keeps it equal.',
  },
  dual_run_dispositions: {
    scope: 'org_column',
    reason: 'What a person asserted about one delta (V1_DEFECT or V2_DEFECT with a DEF ref); org-scoped like its report.',
  },

  // ---- T-401 S1: the ERP menu and catalog master (migration 0196) -----------------------------
  menu_categories: {
    scope: 'org_column',
    reason: 'T-401 R10: an org’s own menu master data; Padre Garcia has its own menu in its own org, never a shared one.',
  },
  menu_items: {
    scope: 'org_column',
    reason: 'T-401 R10: an org’s own menu master data; Padre Garcia has its own menu in its own org, never a shared one.',
  },
  menu_item_variants: {
    scope: 'org_column',
    reason: 'T-401 R10: an org’s own menu master data; Padre Garcia has its own menu in its own org, never a shared one.',
  },
  menu_option_groups: {
    scope: 'org_column',
    reason: 'T-401 R10: an org’s own menu master data; Padre Garcia has its own menu in its own org, never a shared one.',
  },
  menu_option_values: {
    scope: 'org_column',
    reason: 'T-401 R10: an org’s own menu master data; Padre Garcia has its own menu in its own org, never a shared one.',
  },
  menu_option_group_links: {
    scope: 'org_column',
    reason: 'T-401 R10: an org’s own menu master data; Padre Garcia has its own menu in its own org, never a shared one.',
  },
  menu_option_link_values: {
    scope: 'org_column',
    reason: 'T-653: carries its own org_id (same-org composite FKs to the link and the value); the flavours a package or refill allows.',
  },
  menu_package_refills: {
    scope: 'org_column',
    reason: 'T-401 R10: an org’s own menu master data; Padre Garcia has its own menu in its own org, never a shared one.',
  },
  menu_depletion_rules: {
    scope: 'org_column',
    reason: 'T-401 R10: an org’s own menu master data; Padre Garcia has its own menu in its own org, never a shared one.',
  },
  menu_offers: {
    scope: 'org_column',
    reason: 'T-401 R10: an org’s own menu master data; Padre Garcia has its own menu in its own org, never a shared one.',
  },
  menu_variant_pricing_rules: {
    scope: 'org_column',
    reason: 'Per-store menu cost-based pricing rules: org-scoped menu master data isolated by org_id.',
  },
  menu_option_offers: {
    scope: 'org_column',
    reason: 'T-401 R10: an org’s own menu master data; Padre Garcia has its own menu in its own org, never a shared one.',
  },
  menu_item_requests: {
    scope: 'org_column',
    reason: 'An item request: a store manager asking for a menu item; org-scoped like the menu.',
  },
  menu_pos_v1_links: {
    scope: 'org_column',
    reason: 'A store’s v1 POS item key linked to a menu variant; org-scoped, the store belongs to one org.',
  },
  menu_usage_source_switches: {
    scope: 'org_column',
    reason: 'Which stock-usage source a store reads; the store belongs to one org.',
  },

  // ---- T-511 S2a: the Grab / Foodpanda settlement upload staging tables (migration 0228) ------------------------------------
  settlement_uploads: {
    scope: 'org_column',
    reason: 'One row per uploaded Grab or Foodpanda statement (T-511): what an org sells on each platform and who uploaded it. Org-scoped; another org must never see it.',
  },
  settlement_day_lines: {
    scope: 'org_column',
    reason: 'What a platform statement said about one channel and day, and the review decision (T-511): commission, fees, loan deductions. Commercially sensitive; org-scoped.',
  },
  settlement_loan_lines: {
    scope: 'org_column',
    reason: 'The loan deduction and disbursal lines of a staged day, and which loan each was allocated to (T-511). Org-scoped like the loans they point at.',
  },
  settlement_loan_statements: {
    scope: 'org_column',
    reason: 'T-705: an admin statement that part of one store’s loan payment was docked from another store’s payout, with the entries it posted. Org-scoped like the loans it points at.',
  },
  daily_reviews: {
    scope: 'org_column',
    reason: 'T-717: the nightly digest of what one organisation’s stores recorded on a day. Org-scoped; the page filters the hits again to the viewer’s own stores.',
  },
  v1_drift: {
    scope: 'org_column',
    reason: 'T-735: one org’s open findings about v1 records that changed after the replay copied them. Org-scoped; the store and the dismissing person are checked same-org by composite FKs.',
  },
  settlement_other_lines: {
    scope: 'org_column',
    reason: 'Adjustments, charges and compensation read from a statement (T-511). Org-scoped like the statement they came from.',
  },
  kitchen_stations: {
    scope: 'org_column',
    reason: 'T-508 R1: a store’s kitchen stations; the store belongs to one org, the policy is the org backstop and the repo filters by store.',
  },
  staff_deduction_agreements: {
    scope: 'org_column',
    reason: 'T-519: a named employee own signed agreement to repay a charge from pay, with their explanation. HR data like payslips; org isolation is the point.',
  },
  staff_deduction_recoveries: {
    scope: 'org_column',
    reason: 'T-519: how much of a payroll entry 1230 recovery each agreement covered. Org-scoped like the payslips it mirrors.',
  },
  salary_advances: {
    scope: 'org_column',
    reason: 'T-678: cash handed to a named employee against their pay. HR and money data like payslips; org isolation is the point, the repo filters by store and person.',
  },
  salary_advance_policies: {
    scope: 'org_column',
    reason: 'T-678: a store’s salary-advance limits; org-scoped, the repo filters by store.',
  },
  payroll_advance_deductions: {
    scope: 'org_column',
    reason: 'T-678: the amount a manager typed to take from one person on one pay run; org-scoped like the payslips it sits beside.',
  },
  kitchen_routes: {
    scope: 'org_column',
    reason: 'T-508 R1/R2: which station cooks which menu item at a store; org-scoped like the menu it points at.',
  },
  menu_dayparts: {
    scope: 'org_column',
    reason: 'T-510 R1: a store’s dayparts; the store belongs to one org, the policy is the org backstop and the repo filters by store. Org-scoped like the menu offers that point at them.',
  },
  menu_daypart_versions: {
    scope: 'org_column',
    reason: 'T-565: the dated window history of a store’s dayparts; same org-column policy as menu_dayparts, the repo filters by store.',
  },
  pos_stores: {
    scope: 'org_column',
    reason: 'T-523 R1: the per-store POS switch (off | test | live) and polling counter; the store belongs to one org, the policy is the org backstop and the repo filters by store.',
  },
  pos_stands: {
    scope: 'org_column',
    reason: 'T-523 R2: a store’s fixed stand set; org-scoped, repo filters by store.',
  },
  pos_terminals: {
    scope: 'org_column',
    reason: 'T-523 R3: a store’s receipt-number identity (terminal); org-scoped, repo filters by store.',
  },
  table_sessions: {
    scope: 'org_column',
    reason: 'T-523 R4: a seated party or take-out order at an org’s own store; one franchisee must not see another’s floor.',
  },
  pos_approval_requests: {
    scope: 'org_column',
    reason: 'T-742: a cashier request, and a manager decision, on an org own refund or deposit; org-scoped. No diner or lobby grant.',
  },
  pos_change_requests: {
    scope: 'org_column',
    reason: "T-681 S3: a server's request to change an org's own table (guest count or package) and the cashier's decision; org-scoped through the session's store.",
  },
  menu_item_photos: {
    scope: 'org_column',
    reason: 'T-722: an org’s own menu item photos; org-scoped. The public diner role reads item_id and updated_at only, through the same org policy; the file itself is never in its reach.',
  },
  diner_join_codes: {
    scope: 'org_column',
    reason: 'T-721: the live table code of an org’s own dine-in session and its re-issue history; org-scoped, and the public diner role reads it only through the same org policy.',
  },
  diner_participants: {
    scope: 'org_column',
    reason: 'T-721: the phones (device and address hashes only) that joined an org’s own table; org-scoped like the session they joined.',
  },
  voucher_batches: {
    scope: 'org_column',
    reason: 'T-729: the issue runs of an org’s own vouchers (item, stores, expiry); org-scoped. Only manage_vouchers holders read it through the Vouchers page.',
  },
  vouchers: {
    scope: 'org_column',
    reason: 'T-729: the codes of an org’s own vouchers and where each was used; org-scoped. A cashier redeems one by its code under record_sale; the code itself is the authority.',
  },
  voucher_batch_items: {
    scope: 'org_column',
    reason: 'T-801: the free items of an org’s own voucher batches; org-scoped like the batch.',
  },
  voucher_terms_templates: {
    scope: 'org_column',
    reason: 'T-801: an org’s own voucher terms texts; org-scoped. Only manage_vouchers holders read or write them.',
  },
  loyalty_members: {
    scope: 'org_column',
    reason: 'T-734: the loyalty members of an org (profile, consent, status); org-scoped. Staff read them through /loyalty/members under view_loyalty_members; the diner role (S3) reads only its own row.',
  },
  loyalty_member_logins: {
    scope: 'org_column',
    reason: 'T-734: a member\'s sign-in secret (a scrypt hash, or one v1 bcrypt hash until first sign-in); org-scoped, and no staff screen ever selects the hash.',
  },
  loyalty_login_attempts: {
    scope: 'org_column',
    reason: 'T-734: failed member sign-in counters keyed by an HMAC of the phone or the address (never the phone); org-scoped.',
  },
  loyalty_rewards: {
    scope: 'org_column',
    reason: 'T-734: the reward catalogue of an org (points cost, fixed or percent off, limits); org-scoped. Edited only under manage_loyalty.',
  },
  loyalty_reward_stores: {
    scope: 'org_column',
    reason: 'T-734: which of an org\'s stores offer a reward (no rows = every store; offered false = opt-out); org-scoped.',
  },
  loyalty_store_switches: {
    scope: 'org_column',
    reason: 'T-734: the per-store loyalty on/off of an org; org-scoped. No row = off.',
  },
  loyalty_redemptions: {
    scope: 'org_column',
    reason: 'T-734: the held and applied reward codes of an org\'s members and the table session each belongs to; org-scoped. The code text is the member\'s secret at the till and is never logged.',
  },
  loyalty_ledger: {
    scope: 'org_column',
    reason: 'T-734: the append-only points ledger of an org\'s members; org-scoped. A balance is the SUM of a member\'s rows.',
  },
  loyalty_session_links: {
    scope: 'org_column',
    reason: 'T-734: which member\'s card is linked to which table session of an org; org-scoped.',
  },
  diner_order_requests: {
    scope: 'org_column',
    reason: 'T-723: the add-on and refill requests of an org’s own diners; org-scoped, and the public diner role is further held to its own participant by two restrictive policies.',
  },
  diner_service_requests: {
    scope: 'org_column',
    reason: 'T-733: the Call staff and Add griller requests of an org’s own diners; org-scoped, and the public diner role is further held to its own table (read) and its own participant (insert) by two restrictive policies.',
  },
  diner_banners: {
    scope: 'org_column',
    reason: 'T-727: the promo banners of an org’s own stores; org-scoped. The public diner role has no grant on it: banners reach a phone only through a server function that returns signed links.',
  },
  reason_options: {
    scope: 'org_column',
    reason: 'T-741: an org own reason lists. No diner or lobby grant: a diner sees a claim reject label only as stored on the claim.',
  },
  diner_feedback: {
    scope: 'org_column',
    reason: 'T-731: what a diner said about an org’s own table visit (stars, a note, an optional name; never the device hash); org-scoped. The public diner role may insert for a live participant of the named table only, and read back its own stars.',
  },
  table_session_lines: {
    scope: 'org_column',
    reason: 'T-523 R5: what an org’s own table session ordered, with kitchen state; org-scoped through the session’s store.',
  },
  pos_sales_receipts: {
    scope: 'org_column',
    reason: 'T-523 R6: an org’s own sales receipts; org isolation is the point.',
  },
  pos_sales_receipt_lines: {
    scope: 'org_column',
    reason: 'T-523 R7: the frozen lines of an org’s own sales receipt; carries its own org_id (no store_id), the store follows from the parent.',
  },
  pos_sales_receipt_payments: {
    scope: 'org_column',
    reason: 'T-523 R8: the tender lines of an org’s own sales receipt; carries its own org_id.',
  },
  pos_day_closes: {
    scope: 'org_column',
    reason: 'T-523 R9: an org’s own Z readings; org isolation is the point.',
  },
  pos_day_close_tenders: {
    scope: 'org_column',
    reason: 'T-523 R9: the tender totals of an org’s own Z; carries its own org_id.',
  },
  pos_events: {
    scope: 'org_column',
    reason: 'T-523 R10: the event inbox of an org’s own tablets; payloads may carry a senior/PWD holder’s name and ID, so org isolation is load-bearing.',
  },
  pos_discount_presets: {
    scope: 'org_column',
    reason: 'T-523 R13: a store’s named discounts (master data); the store belongs to one org, the policy is the org backstop and the repo filters by store.',
  },
  table_session_line_discounts: {
    scope: 'org_column',
    reason: 'T-523 R13: a discount on one line of an org’s own table session; org-scoped through the session’s store.',
  },
  pos_sales_receipt_line_discounts: {
    scope: 'org_column',
    reason: 'T-523 R13: a discount on a frozen line of an org’s own sales receipt; carries its own org_id, never the holder’s name or ID.',
  },
  pos_charge_presets: {
    scope: 'org_column',
    reason: 'T-627: a store’s named charges (master data); the store belongs to one org, the policy is the org backstop and the repo filters by store.',
  },
  table_session_charges: {
    scope: 'org_column',
    reason: 'T-627: a charge on an org’s own open table session; carries its own org_id and store_id, the repo filters by both.',
  },
  pos_sales_receipt_charges: {
    scope: 'org_column',
    reason: 'T-627: a charge frozen on an org’s own sales receipt; carries its own org_id.',
  },
  slicer_pay_rates: {
    scope: 'org_column',
    reason: 'T-635. An org’s own per-kg slicer rates; a franchise reading another org’s would learn its labour cost (same reasoning as pay_rates).',
  },
  payment_options: {
    scope: 'org_column',
    reason: 'T-629: an org’s own master list of payment options (org-level, no store); org isolation is the point.',
  },
  charge_options: {
    scope: 'org_column',
    reason: 'T-634: an org’s own master list of charges (org-level, no store); org isolation is the point.',
  },
  pos_reservations: {
    scope: 'org_column',
    reason: 'T-628: an org’s own table reservation at its own store (a customer name and phone); org isolation is the point, and the repo filters by store.',
  },
  pos_reservation_deposits: {
    scope: 'org_column',
    reason: 'T-628: the money events of an org’s own reservation; carries its own org_id and store_id, the repo filters by both.',
  },
  pos_payment_conversions: {
    scope: 'org_column',
    reason: 'T-534 S1: an org’s own Convert (GCash cash-in / cash-out) records at its own store; org isolation is the point.',
  },
  pos_tender_corrections: {
    scope: 'org_column',
    reason: 'T-534 S1: an org’s own wrong-payment-method corrections on its own sales receipts.',
  },
  pos_refunds: {
    scope: 'org_column',
    reason: 'T-534 S1: an org’s own refunds of its own sales receipts; org isolation is the point.',
  },
  pos_refund_lines: {
    scope: 'org_column',
    reason: 'T-534 S1: the lines of an org’s own refund; carries its own org_id (no store_id), the store follows from the parent refund.',
  },
  pos_refund_payments: {
    scope: 'org_column',
    reason: 'T-534 S1: the money-back lines of an org’s own refund; carries its own org_id.',
  },
  site_orders: {
    scope: 'org_column',
    reason:
      'T-778 WO-1 (migration 0360): an org’s online shop orders carry personal customer contact and delivery data. Org-scoped for staff (`shareat_app`); narrow NOLOGIN `shareat_site` role is further held by RESTRICTIVE SELECT (matching `app.site_token_hash` or `app.site_phone`, unset = 0 rows) and RESTRICTIVE INSERT (`placed`/`awaiting_payment` only); `shareat_diner` and anonymous principals have no grant.',
  },
  site_order_events: {
    scope: 'org_column',
    reason:
      'T-778 WO-1 (migration 0360): append-only status history of an org’s online shop orders. Org-scoped for staff (`shareat_app`, SELECT/INSERT only); `shareat_site` has INSERT only; `shareat_diner` and anonymous principals have no grant.',
  },
  checklist_templates: {
    scope: 'org_column',
    reason: 'T-779 WO-15 (migration 0361): an org’s per-store shift checklist templates. Org-scoped with ENABLE + FORCE RLS.',
  },
  checklist_template_items: {
    scope: 'org_column',
    reason: 'T-779 WO-15 (migration 0361): items of an org’s shift checklist templates. Carries org_id + store_id with composite same-store FK to checklist_templates.',
  },
  checklist_reports: {
    scope: 'org_column',
    reason: 'T-779 WO-15 (migration 0361): daily shift checklist reports per store and template. Org-scoped with ENABLE + FORCE RLS.',
  },
  checklist_report_items: {
    scope: 'org_column',
    reason: 'T-779 WO-15 (migration 0361): per-item answers and photo links of a checklist report. Carries org_id + store_id with composite same-store FK to checklist_reports.',
  },
  site_store_settings: {
    scope: 'org_column',
    reason:
      'T-778 WO-3 (migration 0362): per-store online ordering settings. Org-scoped for staff (`shareat_app`); `shareat_site` has SELECT without `updated_by` gated by a RESTRICTIVE one-store policy (`app.site_store`), and reads public store summaries through the `security_barrier` view `site_live_stores` (never exposing wallet fields). `wallet_qr_file_id` (0367) is an id the site role may read to learn a QR exists; it has no grant on stored_files, so never the path.',
  },
};

export function rlsScopeOf(table: string): RlsEntry | undefined {
  return RLS_REGISTRY[table];
}

export function tablesWithScope(scope: RlsScope): string[] {
  return Object.entries(RLS_REGISTRY)
    .filter(([, e]) => e.scope === scope)
    .map(([t]) => t)
    .sort();
}

/** The database role the application connects as. NOT a superuser — superusers bypass RLS. */
export const APP_ROLE = 'shareat_app';
