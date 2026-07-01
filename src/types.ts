// ---------------------------------------------------------------------------
// Shared domain types for the Lavni Scheduling Assistant.
// ---------------------------------------------------------------------------

export type Source = 'ringcentral' | 'twilio' | 'therapist_chat' | 'portal' | 'admin';

export interface Client {
  clientId: string;
  firstName: string;
  lastName: string;
  assignedTherapistId: string;
  timezone: string;
  phone?: string;
}

export interface WorkingHours {
  // day key (mon..sun) -> [startHH:MM, endHH:MM]. Missing day = not working.
  [day: string]: [string, string];
}

export interface Therapist {
  therapistId: string;
  firstName: string;
  lastName: string;
  timezone: string;
  workingHours: WorkingHours;
}

export type AppointmentStatus = 'scheduled' | 'cancelled' | 'completed';

export interface Appointment {
  appointmentId: string;
  clientId: string;
  therapistId: string;
  start: string; // naive local ET wall clock, ISO-ish "YYYY-MM-DDTHH:mm:ss"
  durationMinutes: number;
  status: AppointmentStatus;
  source: Source;
}

export interface BlockedSlot {
  blockId: string;
  therapistId: string;
  start: string;
  durationMinutes: number;
  reason: string;
}

export interface ConversationMessage {
  from: string;
  at: string;
  text: string;
}

export interface Conversation {
  conversationId: string;
  source: Source;
  type: string;
  date: string; // YYYY-MM-DD
  participants: string[];
  messages: ConversationMessage[];
}

// --- NLU output -------------------------------------------------------------

export type Intent =
  | 'schedule'
  | 'reschedule'
  | 'confirm'
  | 'cancel'
  | 'needs_review'
  | 'none';

export type Command = 'schedule' | 'scan' | 'approval_response' | 'help';

export interface ExtractedDetails {
  clientName?: string;
  therapistName?: string;
  /** Raw natural-language time phrase, e.g. "next Tuesday at 2 PM". */
  whenPhrase?: string;
  /** Resolved naive local start, if parseable. */
  startLocal?: string;
  intent: Intent;
  /** 0..1 rough confidence in the extraction. */
  confidence: number;
  /** How the extraction was produced. */
  engine: 'rules' | 'llm';
}

// --- Decision / gate model --------------------------------------------------

export type GateStatus = 'pass' | 'fail' | 'skipped';

export interface Gate {
  key: string;
  label: string;
  status: GateStatus;
  detail: string;
}

export type Decision = 'scheduled' | 'needs_approval' | 'no_action';

export interface SlackMessage {
  channel: string;
  kind: 'notification' | 'approval_request';
  title: string;
  fields: { label: string; value: string }[];
  snippet?: string;
  suggestedAlternatives?: string[];
  approvalId?: string;
}

export interface AgentResult {
  command: Command;
  decision: Decision;
  headline: string;
  explanation: string[];
  gates?: Gate[];
  extracted?: ExtractedDetails;
  appointment?: Appointment;
  slack?: SlackMessage[];
  scanFindings?: ScanFinding[];
  approvalId?: string;
}

export interface ScanFinding {
  conversationId: string;
  source: Source;
  clientName?: string;
  therapistName?: string;
  intent: Intent;
  whenPhrase?: string;
  snippet: string;
  recommendedAction: string;
  needsApproval: boolean;
}

// --- Pending approvals ------------------------------------------------------

export interface PendingApproval {
  approvalId: string;
  createdAt: string;
  reason: string;
  clientId?: string;
  therapistId?: string;
  requestedStartLocal?: string;
  durationMinutes: number;
  source: Source;
  snippet?: string;
  suggestedAlternatives: string[]; // naive local ISO strings
  intent: Intent;
}

// --- Audit ------------------------------------------------------------------

export interface AuditEntry {
  id: string;
  at: string;
  actor: string;
  action: string;
  detail: string;
  refId?: string;
}
