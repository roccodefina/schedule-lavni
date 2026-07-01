// ---------------------------------------------------------------------------
// Scheduling checks: working hours, blocked slots, therapist/client conflicts,
// duplicate detection, and free-slot suggestions.
// ---------------------------------------------------------------------------

import { store } from './store/dataStore.js';
import {
  addMinutes, dayKey, hhmmToMinutes, overlaps, timeHHMM, toEpoch,
} from './config.js';
import type { Appointment, BlockedSlot, Therapist } from './types.js';

export function withinWorkingHours(therapist: Therapist, startLocal: string, dur: number): boolean {
  const key = dayKey(startLocal);
  const hours = therapist.workingHours[key];
  if (!hours) return false;
  const startMin = hhmmToMinutes(timeHHMM(startLocal));
  const endMin = hhmmToMinutes(timeHHMM(addMinutes(startLocal, dur)));
  return startMin >= hhmmToMinutes(hours[0]) && endMin <= hhmmToMinutes(hours[1]);
}

export function blockedConflict(therapistId: string, startLocal: string, dur: number): BlockedSlot | undefined {
  return store.blockedSlots.find(
    (b) => b.therapistId === therapistId && overlaps(startLocal, dur, b.start, b.durationMinutes),
  );
}

export function therapistConflict(therapistId: string, startLocal: string, dur: number): Appointment | undefined {
  return store.listAppointments().find(
    (a) => a.therapistId === therapistId && overlaps(startLocal, dur, a.start, a.durationMinutes),
  );
}

export function clientConflict(clientId: string, startLocal: string, dur: number): Appointment | undefined {
  return store.listAppointments().find(
    (a) => a.clientId === clientId && overlaps(startLocal, dur, a.start, a.durationMinutes),
  );
}

/**
 * A duplicate is an existing active appointment for the same client + therapist
 * starting at the same time — i.e. the client is confirming something that
 * already exists rather than requesting a new slot.
 */
export function findDuplicate(clientId: string, therapistId: string, startLocal: string): Appointment | undefined {
  return store.listAppointments().find(
    (a) => a.clientId === clientId && a.therapistId === therapistId && a.start === startLocal,
  );
}

/** Free 60-min slots for a therapist, ranked by closeness to the requested time. */
export function suggestAlternatives(
  therapistId: string,
  aroundLocal: string,
  dur: number,
  count = 3,
): string[] {
  const therapist = store.getTherapist(therapistId);
  if (!therapist) return [];

  const target = toEpoch(aroundLocal);
  const found: { start: string; dist: number }[] = [];

  // Search the requested day and the following 5 days.
  const dayStart = aroundLocal.slice(0, 10);
  for (let dOffset = 0; dOffset <= 5 && found.length < count * 4; dOffset++) {
    const dayIso = addMinutes(`${dayStart}T00:00:00`, dOffset * 24 * 60);
    const key = dayKey(dayIso);
    const hours = therapist.workingHours[key];
    if (!hours) continue;
    const openMin = hhmmToMinutes(hours[0]);
    const closeMin = hhmmToMinutes(hours[1]);
    const dateOnly = dayIso.slice(0, 10);

    for (let m = openMin; m + dur <= closeMin; m += 60) {
      const hh = String(Math.floor(m / 60)).padStart(2, '0');
      const mm = String(m % 60).padStart(2, '0');
      const slot = `${dateOnly}T${hh}:${mm}:00`;
      if (slot === aroundLocal) continue; // skip the requested (unavailable) slot
      if (blockedConflict(therapistId, slot, dur)) continue;
      if (therapistConflict(therapistId, slot, dur)) continue;
      found.push({ start: slot, dist: Math.abs(toEpoch(slot) - target) });
    }
  }

  return found
    .sort((a, b) => a.dist - b.dist)
    .slice(0, count)
    .map((f) => f.start);
}
