/**
 * FROZEN CONTRACTS — do not edit. Flag the human instead (SPEC §4).
 * Every workstream codes against these shapes.
 */
import type { Benefits, Service, Estimate } from './estimate';

/** One appointment needing financial clearance. The unit of work. */
export interface ClearanceCase {
  id: string;
  patientId: string;              // Medplum Patient resource id
  patientName: string;
  appointmentId: string;          // Medplum Appointment resource id
  appointmentDate: string;        // ISO
  serviceDescription: string;     // free text from the appointment, e.g. "colonoscopy"
  payerName: string;
  memberId: string;
  status: 'pending' | 'running' | 'cleared' | 'needs-review';
}

/** Emitted by the orchestrator; rendered in the activity column;
 *  persisted to FHIR as Provenance. One per meaningful agent action. */
export interface AgentStep {
  id: string;
  at: string;                     // ISO timestamp
  kind: 'read' | 'reason' | 'call' | 'validate' | 'error' | 'recover' | 'write' | 'speak';
  label: string;                  // one line, sentence case, present tense
  detail?: string;                // optional second line
  payload?: unknown;              // raw data behind a "view" toggle
  status: 'running' | 'done' | 'failed';
}

export interface ResolvedCodes {
  cptCode: string;
  cptDisplay: string;
  serviceTypeCode: string;        // X12 STC, drives which benefits come back
  validated: boolean;             // true only if $validate-code confirmed it
  validationSource: string;
}

export interface EligibilityResult {
  ok: boolean;
  attempts: EligibilityAttempt[]; // length > 1 means recovery happened
  benefits?: Benefits;            // parsed, only when ok
  raw: unknown;                   // the payer response, shown behind a toggle
}

export interface EligibilityAttempt {
  at: string;
  request: unknown;
  errorCode?: string;
  errorText?: string;
  diagnosis?: string;             // the agent's reading of what went wrong
  correction?: string;            // what it changed before retrying
}

/** What the voice agent is given. Never lets the model recompute a number. */
export interface VoiceBriefing {
  patientFirstName: string;
  serviceDescription: string;
  appointmentDate: string;
  patientResponsibility: number;
  lines: Estimate['lines'];
  explanation: string;            // from /api/explain
  anticipatedQuestions: { q: string; a: string }[];
}

export type { Benefits, Service, Estimate };
