// ---------------------------------------------------------------------------
// In-memory data store. Loads mock JSON at startup. Appointments, audit log
// and pending approvals are mutable for the life of the process (reset on
// restart) — this stands in for a real database / calendar service.
// ---------------------------------------------------------------------------

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type {
  Appointment, BlockedSlot, Client, Conversation, Therapist,
  AuditEntry, PendingApproval,
} from '../types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA = join(__dirname, '..', '..', 'data');

function load<T>(rel: string): T {
  return JSON.parse(readFileSync(join(DATA, rel), 'utf8')) as T;
}

const clients: Client[] = load('clients.json');
const therapists: Therapist[] = load('therapists.json');
const appointments: Appointment[] = load('appointments.json');
const blockedSlots: BlockedSlot[] = load('blockedSlots.json');

const conversations: Conversation[] = [
  ...load<Conversation[]>('conversations/ringcentral.json'),
  ...load<Conversation[]>('conversations/twilio.json'),
  ...load<Conversation[]>('conversations/therapistChat.json'),
];

const auditLog: AuditEntry[] = [];
const pendingApprovals = new Map<string, PendingApproval>();

let apptSeq = 1030; // next appt id -> appt_1030, ...
let auditSeq = 1;
let approvalSeq = 1;

export const store = {
  clients,
  therapists,
  blockedSlots,
  conversations,

  listAppointments(): Appointment[] {
    return appointments.filter((a) => a.status !== 'cancelled');
  },
  allAppointments(): Appointment[] {
    return appointments;
  },
  getClient(id: string): Client | undefined {
    return clients.find((c) => c.clientId === id);
  },
  getTherapist(id: string): Therapist | undefined {
    return therapists.find((t) => t.therapistId === id);
  },

  addAppointment(a: Omit<Appointment, 'appointmentId'>): Appointment {
    const appt: Appointment = { ...a, appointmentId: `appt_${apptSeq++}` };
    appointments.push(appt);
    return appt;
  },

  audit(entry: Omit<AuditEntry, 'id' | 'at'>): AuditEntry {
    const e: AuditEntry = { ...entry, id: `audit_${auditSeq++}`, at: new Date().toISOString() };
    auditLog.push(e);
    return e;
  },
  getAudit(): AuditEntry[] {
    return auditLog;
  },

  addApproval(a: Omit<PendingApproval, 'approvalId' | 'createdAt'>): PendingApproval {
    const approval: PendingApproval = {
      ...a,
      approvalId: `appr_${approvalSeq++}`,
      createdAt: new Date().toISOString(),
    };
    pendingApprovals.set(approval.approvalId, approval);
    return approval;
  },
  getApproval(id: string): PendingApproval | undefined {
    return pendingApprovals.get(id);
  },
  listApprovals(): PendingApproval[] {
    return [...pendingApprovals.values()];
  },
  resolveApproval(id: string): void {
    pendingApprovals.delete(id);
  },

  clientDisplayName(id: string): string {
    const c = this.getClient(id);
    return c ? `${c.firstName} ${c.lastName}` : id;
  },
  therapistDisplayName(id: string): string {
    const t = this.getTherapist(id);
    return t ? `${t.firstName} ${t.lastName}` : id;
  },
};
