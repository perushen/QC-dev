// Shapes returned by the API (app/web/api.py). The server decides what a user may see; these
// types only describe it.

export type Role = "rm" | "admin";
export type Tone = "formal" | "friendly" | "concise";
export type Urgency = "high" | "medium" | "low";
export type DraftStatus = "PENDING_REVIEW" | "APPROVED" | "REJECTED";
export type DraftKind = "EMAIL_FOLLOWUP" | "TASK_REMINDER";

export interface Prefs {
  theme: "system" | "light" | "dark";
  default_snooze_hours: number;
  default_tone: Tone;
  density: "comfortable" | "compact";
  shortcuts: boolean;
}

export interface SessionInfo {
  expires_at: number; // server epoch seconds
  server_time: number;
  warn_seconds: number;
}

export interface Me {
  username: string;
  name: string;
  role: Role;
  csrf: string;
  session: SessionInfo;
  as_of: string;
  clock_pinned: boolean;
  assistant: { provider: string; model_calls: boolean };
  /** True when briefs are written by a model (server started with --llm) rather than the built-in rules. */
  brief_model_calls: boolean;
  prefs: Prefs;
  snooze_choices_hours: number[];
}

export interface Cite {
  id: string;
  label: string;
}

export interface Claim {
  text: string;
  citations: Cite[];
}

export interface Flag {
  level: "high" | "medium" | "info";
  text: string;
}

export interface Deal {
  id: string;
  name: string;
  stage: string;
  amount_usd: number | null;
  last_decision?: string | null;
  decision_date?: string | null;
}

export interface AccountCard {
  id: string;
  name: string;
  type: string;
  summary: string;
  owner: string;
  owner_is_me: boolean;
  deals: Deal[];
  next_meeting: string | null;
  meeting_agenda: string | null;
  last_inbound: string | null;
  days_since_inbound: number | null;
  open_actions: number;
  overdue_actions: number;
  pending_drafts: number;
  has_brief: boolean;
  flags: Flag[];
}

export interface Contact {
  id: string;
  name: string;
  role: string;
  email: string;
  is_decision_maker: boolean;
}

export interface ActionItem {
  id: string;
  account_id: string;
  account_name: string;
  description: string;
  owner: string;
  owner_is_me: boolean;
  due: string;
  status: string;
  overdue: boolean;
  days_overdue: number;
}

export interface DocumentInfo {
  id: string;
  kind: string;
  title: string;
  modified: string;
  shared_at: string | null;
  excerpt: string;
  external_views: number;
}

export interface MarketNote {
  id: string;
  source: string;
  title: string;
  published: string;
  excerpt: string;
}

export type TimelineKind =
  | "inbound" | "outbound" | "internal" | "document" | "view" | "decision" | "market" | "action" | "meeting";

export interface TimelineEvent {
  at: string;
  kind: TimelineKind;
  title: string;
  detail: string;
  citations: Cite[];
  future: boolean;
}

export interface DraftVersion {
  version: number;
  subject: string;
  body: string;
  author: string;
  source: string; // generated | manual | assistant:<tone> | restore:v<N>
  created_at: string;
}

export interface Draft {
  id: string;
  kind: DraftKind;
  account_id: string;
  account_name: string;
  trigger_key: string;
  trigger_type: string;
  to: string;
  subject: string;
  body: string;
  citations: Cite[];
  rationale: string;
  status: DraftStatus;
  created_at: string;
  updated_at: string;
  reviewer: string | null;
  edited: boolean;
  version: number;
  versions?: DraftVersion[];
  released?: boolean;
}

export interface RecAction {
  kind: "open_account" | "open_draft" | "open_brief" | "generate_brief";
  label: string;
  target: string;
}

export interface Recommendation {
  key: string;
  account_id: string;
  account_name: string;
  type: string;
  title: string;
  explanation: string;
  urgency: Urgency;
  score: number;
  urgency_reason: string;
  evidence: Cite[];
  actions: RecAction[];
  state: "active" | "dismissed" | "snoozed";
  snoozed_until: string | null;
  state_note?: string;
}

export interface Meeting {
  account_id: string;
  account_name: string;
  at: string;
  hours_until: number;
  agenda: string | null;
  attendees: string[];
  has_brief: boolean;
  brief_generated_at: string | null;
}

export interface StaleRelationship {
  account_id: string;
  account_name: string;
  last_inbound: string | null;
  days_since_inbound: number | null;
  last_outbound: string | null;
  days_since_outbound: number | null;
}

export interface Dashboard {
  as_of: string;
  user: { username: string; name: string; role: Role };
  counts: {
    accounts: number; meetings: number; overdue_actions: number; pending_drafts: number;
    stale_relationships: number; recommendations: number;
  };
  priorities: Recommendation[];
  meetings: Meeting[];
  overdue_actions: ActionItem[];
  pending_drafts: Draft[];
  stale_relationships: StaleRelationship[];
  recommendations: Recommendation[];
}

export interface AccountDetail extends AccountCard {
  contacts: Contact[];
  notes: string[];
  action_items: ActionItem[];
  documents: DocumentInfo[];
  market_notes: MarketNote[];
  timeline: TimelineEvent[];
  drafts: Draft[];
  recommendations: Recommendation[];
}

export interface BriefSummary {
  account_id: string;
  account_name: string;
  has_brief: boolean;
  generated_at: string | null;
  claims: number;
  open_gaps: number;
  next_meeting: string | null;
}

export interface Brief {
  account_id: string;
  account_name: string;
  generated_at: string;
  run_id: string;
  sections: { key: string; title: string; claims: Claim[] }[];
  open_gaps: string[];
  sources: Cite[];
  next_meeting: string | null;
}

export interface Artifact {
  id: string;
  kind: string;
  account_id: string;
  account_name: string;
  title: string;
  detail: string;
  date: string | null;
  meta: string;
}

export interface SearchHit {
  kind: "account" | "contact" | "deal" | "document" | "task" | "draft";
  title: string;
  subtitle: string;
  target: string;
}

export interface Tasks {
  action_items: ActionItem[];
  reminders: Draft[];
}

export interface Analytics {
  as_of: string;
  scope: string;
  accounts: number;
  drafts: {
    total: number;
    by_status: Record<DraftStatus, number>;
    by_kind: Record<DraftKind, number>;
    decided: number;
    approved: number;
    edited_before_approval: number;
    edit_rate: number | null;
  };
  triggers: Record<string, number>;
  recommendations: { by_urgency: Record<Urgency, number>; by_state: Record<string, number> };
  briefs: { with_brief: number; accounts: number; open_gaps: number; per_account: BriefSummary[] };
  relationships: { account_id: string; account_name: string; days_since_inbound: number | null }[];
  stale_after_days: number;
  my_review_activity: { approved: number; rejected: number; edited: number };
}

export interface SettingsData {
  prefs: Prefs;
  choices: { theme: string[]; default_tone: Tone[]; density: string[]; default_snooze_hours: number[] };
  assistant: { provider: string; model_calls: boolean; model: string | null };
  hidden_recommendations: Recommendation[];
  policy: { min_password_length: number; session_minutes: number; timezone: string };
}

export interface AdminUser {
  username: string;
  name: string;
  role: Role;
}

export interface AuditEvent {
  ts: string;
  event: string;
  run_id?: string | null;
  [field: string]: unknown;
}

export interface AuditPage {
  total: number;
  chain_valid: boolean;
  events: AuditEvent[];
}

// ---------------------------------------------------------------- assistant
export interface ReasoningStep {
  text: string;
  citations: Cite[];
}

export interface DiffPart {
  op: "equal" | "delete" | "insert";
  text: string;
}

export type ConfirmAction = "approve_draft" | "reject_draft" | "release_draft" | "generate_brief";

export type Block =
  | { type: "notice"; level: "info" | "warning"; text: string }
  | { type: "account_card"; account: AccountCard }
  | { type: "account_list"; title: string; accounts: AccountCard[] }
  | { type: "claims"; title: string; claims: Claim[]; gaps: string[] }
  | { type: "timeline"; account_id: string; account_name: string; events: TimelineEvent[]; total: number }
  | { type: "priority_list"; title: string; items: Recommendation[] }
  | { type: "recommendation"; rec: Recommendation; reasoning: ReasoningStep[] }
  | { type: "draft_list"; title: string; drafts: Draft[] }
  | { type: "draft_editor"; draft_id: string; draft: Draft }
  | {
      type: "draft_proposal"; proposal_id: string; draft_id: string; account_name: string; to: string; label: string;
      base_version: number; before: { subject: string; body: string }; after: { subject: string; body: string };
      diff: DiffPart[]; subject_changed: boolean; warnings: string[];
      status: "pending" | "applied" | "discarded" | "stale"; provider: string;
    }
  | {
      type: "confirmation"; action: ConfirmAction; draft_id?: string; account_id?: string; title: string;
      detail: string; confirm_label: string;
    }
  | { type: "task_list"; title: string; items: ActionItem[] }
  | { type: "meeting_list"; meetings: Meeting[] }
  | { type: "relationship_list"; items: StaleRelationship[] }
  | { type: "gaps"; account_name: string; items: string[] }
  | { type: "actions"; items: RecAction[] };

export interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  created_at: string;
  text: string;
  blocks?: Block[];
  suggestions?: string[];
  meta?: { intent: string; provider: string; model_called: boolean; accounts: string[] };
}

export interface AssistantContext {
  route?: string;
  account_id?: string;
  draft_id?: string;
  rec_key?: string;
}
