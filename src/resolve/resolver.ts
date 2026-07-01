// ---------------------------------------------------------------------------
// Name resolution for clients and therapists.
// Returns whether a name is uniquely resolvable, missing, or ambiguous.
// ---------------------------------------------------------------------------

import { store } from '../store/dataStore.js';
import type { Client, Therapist } from '../types.js';

export type ResolveStatus = 'ok' | 'not_found' | 'ambiguous';

export interface ResolveResult<T> {
  status: ResolveStatus;
  matches: T[];
}

const HONORIFICS = /^(mr|mrs|ms|miss|dr|therapist|dr\.)\.?\s+/i;

function normalize(name: string): string {
  return name
    .toLowerCase()
    .replace(HONORIFICS, '')
    .replace(/[^a-z\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

interface Named {
  firstName: string;
  lastName: string;
}

function matchPeople<T extends Named>(people: T[], rawName: string): ResolveResult<T> {
  const norm = normalize(rawName);
  if (!norm) return { status: 'not_found', matches: [] };
  const tokens = norm.split(' ');

  let matches: T[];
  if (tokens.length >= 2) {
    const first = tokens[0];
    const last = tokens[tokens.length - 1];
    // Prefer an exact first+last match.
    matches = people.filter(
      (p) => p.firstName.toLowerCase() === first && p.lastName.toLowerCase() === last,
    );
    if (matches.length === 0) {
      // Loosen: match on last name, else first name.
      matches = people.filter((p) => p.lastName.toLowerCase() === last);
      if (matches.length === 0) {
        matches = people.filter((p) => p.firstName.toLowerCase() === first);
      }
    }
  } else {
    const token = tokens[0];
    matches = people.filter(
      (p) => p.firstName.toLowerCase() === token || p.lastName.toLowerCase() === token,
    );
  }

  if (matches.length === 0) return { status: 'not_found', matches: [] };
  if (matches.length > 1) return { status: 'ambiguous', matches };
  return { status: 'ok', matches };
}

export function resolveClient(name: string): ResolveResult<Client> {
  return matchPeople(store.clients, name);
}

export function resolveTherapist(name: string): ResolveResult<Therapist> {
  return matchPeople(store.therapists, name);
}
