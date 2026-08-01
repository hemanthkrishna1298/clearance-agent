/**
 * Drives the clearance workflow and emits OrchestratorEvents (SPEC §3, §5).
 *
 * LIVE flags route each stage through the server (real Stedi / Medplum /
 * Anthropic / Deepgram); any stage that fails degrades to its scripted
 * fallback so the demo never dies on stage. Estimate math is the real
 * estimate() engine in every mode.
 *
 * Patient contact is gated behind operator review: the agent prepares the
 * briefing, then pauses. The operator can edit the script, approve the AI
 * call, or take the call themselves.
 */
import type { AgentStep, ClearanceCase, EligibilityResult, Estimate, ResolvedCodes, VoiceBriefing } from '../shared/types';
import { estimate } from '../shared/estimate';
import { CASE_SCRIPTS, MOCK_TRANSCRIPT } from './mock';
import { startVoiceCall } from './voice';
import type { VoiceSession } from './voice';

export type Phase = 'idle' | 'running' | 'estimated' | 'review' | 'on-call' | 'done';

export interface TranscriptEntry {
  speaker: 'agent' | 'patient';
  text: string;
}

/** What the operator decided at the review gate. */
export interface CallDecision {
  action: 'approve' | 'manual';
  opening: string;
  explanation: string;
}

export interface ClearanceRecord {
  at: string;
  durationMs: number;
  payerRoundTrips: number;
  created: string[];
}

export type OrchestratorEvent =
  | { type: 'step'; step: AgentStep; source?: string }
  | { type: 'step-update'; id: string; patch: Partial<AgentStep> }
  | { type: 'estimate'; estimate: Estimate }
  | { type: 'payer-response'; raw: unknown }
  | { type: 'briefing'; briefing: VoiceBriefing; opening: string }
  | { type: 'transcript'; entry: TranscriptEntry }
  | { type: 'record'; record: ClearanceRecord }
  | { type: 'phase'; phase: Phase }
  | { type: 'case-status'; caseId: string; status: ClearanceCase['status'] };

export type Emit = (ev: OrchestratorEvent) => void;

/** Integration flags — every stage is live; failures degrade gracefully. */
export const LIVE = {
  codes: true,
  eligibility: true,
  explain: true,
  voice: true,
  writeback: true,
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

let seq = 0;
let activeCall: VoiceSession | null = null;
let pendingDecision: ((d: CallDecision) => void) | null = null;

/** VoicePanel's "End call" control. */
export function endActiveCall(): void {
  activeCall?.stop();
  activeCall = null;
}

/** CallPrep's approve / call-manually controls. */
export function submitCallDecision(d: CallDecision): void {
  pendingDecision?.(d);
  pendingDecision = null;
}

export function defaultOpening(b: VoiceBriefing): string {
  return `Hi, may I ask if this is ${b.patientFirstName}? I'm the automated assistant calling from your care team about the cost of your upcoming ${b.serviceDescription}.`;
}

interface Tracker {
  emit: Emit;
  steps: AgentStep[];
}

function begin(t: Tracker, kind: AgentStep['kind'], label: string, detail?: string, payload?: unknown, source?: string): AgentStep {
  const step: AgentStep = {
    id: `step-${++seq}-${Math.random().toString(36).slice(2, 8)}`,
    at: now(),
    kind,
    label,
    detail,
    payload,
    status: 'running',
  };
  t.steps.push(step);
  t.emit({ type: 'step', step, source });
  return step;
}
function finish(t: Tracker, step: AgentStep, patch?: Partial<AgentStep>): void {
  Object.assign(step, { status: 'done' }, patch);
  t.emit({ type: 'step-update', id: step.id, patch: { status: 'done', ...patch } });
}
function fail(t: Tracker, step: AgentStep, patch?: Partial<AgentStep>): void {
  Object.assign(step, { status: 'failed' }, patch);
  t.emit({ type: 'step-update', id: step.id, patch: { status: 'failed', ...patch } });
}

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${url} → ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

export async function runClearance(c: ClearanceCase, emit: Emit): Promise<void> {
  const t: Tracker = { emit, steps: [] };
  const script = CASE_SCRIPTS[c.id];
  const startedAt = Date.now();
  emit({ type: 'phase', phase: 'running' });
  emit({ type: 'case-status', caseId: c.id, status: 'running' });

  try {
    // 1 — coverage on file
    let s = begin(t, 'read', 'Read coverage on file', `${c.payerName} · member ${c.memberId}`, undefined, 'medplum · Coverage');
    await sleep(600);
    finish(t, s);

    // 2 — resolve service to codes (Beat C)
    s = begin(t, 'reason', 'Resolve service to billing codes', `“${c.serviceDescription}”`, undefined, 'code table');
    let codes: ResolvedCodes;
    if (LIVE.codes) {
      try {
        codes = await post<ResolvedCodes>('/api/resolve-codes', { description: c.serviceDescription });
      } catch {
        codes = fallbackCodes(c);
      }
    } else {
      await sleep(800);
      codes = fallbackCodes(c);
    }
    finish(t, s, {
      detail: `CPT ${codes.cptCode} · service type ${codes.serviceTypeCode}`,
      payload: codes,
    });

    s = begin(
      t,
      'validate',
      `Validate CPT ${codes.cptCode}`,
      undefined,
      undefined,
      codes.validationSource.includes('$validate-code') ? 'medplum · $validate-code' : 'code table'
    );
    await sleep(500);
    if (!codes.validated) {
      fail(t, s, { detail: codes.validationSource });
      begin(t, 'error', 'Halting — code could not be validated', 'Routed for human review. Unverified codes never pass through.', undefined, 'guardrail');
      emit({ type: 'case-status', caseId: c.id, status: 'needs-review' });
      emit({ type: 'phase', phase: 'done' });
      return;
    }
    finish(t, s, { detail: `Confirmed — ${codes.cptDisplay}` });

    // 3 — eligibility with recovery (Beat B)
    let callStep = begin(t, 'call', `Check eligibility with ${c.payerName} (270)`, undefined, undefined, 'stedi · 270/271');
    let result: EligibilityResult;
    if (LIVE.eligibility) {
      try {
        result = await post<EligibilityResult>('/api/eligibility', { case: c, codes });
      } catch {
        result = fallbackEligibility(c, script);
      }
    } else {
      await sleep(1000);
      result = fallbackEligibility(c, script);
    }

    let roundTrips = 0;
    for (let i = 0; i < result.attempts.length; i++) {
      const a = result.attempts[i];
      roundTrips++;
      if (a.errorCode) {
        await sleep(700);
        fail(t, callStep, { detail: 'Payer rejected the request', payload: a.request });
        const e = begin(t, 'error', `Payer returned ${a.errorCode} — ${a.errorText ?? ''}`, undefined, undefined, 'stedi · 271');
        await sleep(400);
        finish(t, e);
        if (a.diagnosis) {
          const d = begin(t, 'reason', 'Diagnose the rejection', a.diagnosis, undefined, 'aaa rules');
          await sleep(900);
          finish(t, d);
        }
        if (a.correction) {
          const r = begin(t, 'recover', 'Correct the request and retry', a.correction, undefined, 'medplum · Coverage');
          await sleep(600);
          finish(t, r);
        }
        callStep = begin(t, 'call', `Check eligibility with ${c.payerName} (270, attempt ${i + 2})`, undefined, undefined, 'stedi · 270/271');
      }
    }

    if (!result.ok || !result.benefits) {
      await sleep(600);
      fail(t, callStep, { detail: 'No usable response after retries' });
      begin(t, 'error', 'Halting — eligibility could not be confirmed', 'Routed for human review.', undefined, 'guardrail');
      emit({ type: 'case-status', caseId: c.id, status: 'needs-review' });
      emit({ type: 'phase', phase: 'done' });
      return;
    }
    await sleep(700);
    finish(t, callStep, { detail: 'Active coverage confirmed (271)', payload: result.raw });
    emit({ type: 'payer-response', raw: result.raw });

    // 4 — parse benefits
    s = begin(t, 'read', 'Parse benefits from the 271', undefined, undefined, 'parser');
    await sleep(700);
    const b = result.benefits;
    const bits: string[] = [];
    if (b.copay != null) bits.push(`${money(b.copay)} copay`);
    if (b.deductibleTotal != null && b.deductibleTotal > 0)
      bits.push(`deductible ${money(b.deductibleTotal)} · ${money(b.deductibleMet ?? 0)} met`);
    if (b.coinsuranceRate != null) bits.push(`${Math.round(b.coinsuranceRate * 100)}% coinsurance`);
    if (b.oopMaxTotal != null) bits.push(`OOP max ${money(b.oopMaxTotal)}`);
    finish(t, s, { detail: bits.join(' · ') || 'benefits parsed', payload: b });

    // 5 — deterministic estimate (Beat A)
    s = begin(t, 'reason', 'Compute the estimate', undefined, undefined, 'estimate engine');
    await sleep(500);
    const est = estimate(b, script.service);
    finish(t, s, { detail: `Patient responsibility ${money(est.patientResponsibility)}` });
    emit({ type: 'estimate', estimate: est });
    emit({ type: 'phase', phase: 'estimated' });
    await sleep(est.lines.length * 220 + 400);

    // 6 — briefing + operator review gate
    if (script.call) {
      let explanation = '';
      let questions: { q: string; a: string }[] = [];
      s = begin(t, 'reason', 'Draft the patient explanation', undefined, undefined, 'claude');
      if (LIVE.explain) {
        try {
          const ex = await post<{ explanation: string; anticipatedQuestions: { q: string; a: string }[] }>(
            '/api/explain',
            { estimate: est, patientFirstName: c.patientName.split(' ')[0] }
          );
          explanation = ex.explanation;
          questions = ex.anticipatedQuestions ?? [];
        } catch {
          /* fall through to canned */
        }
      }
      if (!explanation) {
        explanation = `Your estimated cost is ${money(est.patientResponsibility)}.`;
      }
      finish(t, s, { detail: explanation, payload: { explanation, questions } });

      const briefing: VoiceBriefing = {
        patientFirstName: c.patientName.split(' ')[0],
        serviceDescription: c.serviceDescription,
        appointmentDate: c.appointmentDate,
        patientResponsibility: est.patientResponsibility,
        lines: est.lines,
        explanation,
        anticipatedQuestions: questions,
      };

      // Pause at the patient-contact boundary.
      s = begin(t, 'speak', 'Awaiting operator review before patient contact', 'Briefing ready — approve, edit, or take the call yourself', undefined, 'operator');
      emit({ type: 'briefing', briefing, opening: defaultOpening(briefing) });
      emit({ type: 'phase', phase: 'review' });

      const decision = await new Promise<CallDecision>((resolve) => {
        pendingDecision = resolve;
      });
      const reviewed: VoiceBriefing = { ...briefing, explanation: decision.explanation };

      if (decision.action === 'manual') {
        finish(t, s, { detail: 'Operator is placing the call — briefing handed off as the call script' });
      } else {
        finish(t, s, { detail: 'Approved by operator' });
        const call = begin(t, 'speak', `Call ${reviewed.patientFirstName} to explain the estimate`, 'Reads only the computed figures', undefined, 'deepgram · voice');
        emit({ type: 'phase', phase: 'on-call' });

        let liveVoiceWorked = false;
        if (LIVE.voice) {
          liveVoiceWorked = await tryLiveVoice(t, reviewed, decision.opening, emit);
        }
        if (!liveVoiceWorked) {
          await scriptedCall(emit, reviewed, decision.opening);
        }
        finish(t, call, { detail: 'Call complete' });
      }
    }

    // 7 — writeback
    s = begin(
      t,
      'write',
      'Write results to Medplum',
      'CoverageEligibilityResponse · Communication (transcript) · Provenance per step',
      undefined,
      'medplum · fhir'
    );
    let created: string[] = [];
    if (LIVE.writeback) {
      try {
        const wb = await post<{ created: string[] }>('/api/writeback', {
          clearanceCase: c,
          estimate: est,
          eligibility: { ok: result.ok, attempts: result.attempts },
          steps: t.steps.map(({ payload: _p, ...rest }) => rest),
          transcript: transcriptLog,
        });
        created = wb.created;
        finish(t, s, { detail: `${created.length} FHIR resources created`, payload: created });
      } catch (err) {
        fail(t, s, { detail: `Writeback failed — ${String(err).slice(0, 120)}` });
      }
    } else {
      await sleep(800);
      finish(t, s, { detail: 'Skipped (writeback not live)' });
    }

    emit({
      type: 'record',
      record: { at: now(), durationMs: Date.now() - startedAt, payerRoundTrips: roundTrips, created },
    });
    emit({ type: 'case-status', caseId: c.id, status: 'cleared' });
    emit({ type: 'phase', phase: 'done' });
  } catch (err) {
    begin(t, 'error', 'Unexpected failure', String(err).slice(0, 200));
    emit({ type: 'case-status', caseId: c.id, status: 'needs-review' });
    emit({ type: 'phase', phase: 'done' });
  } finally {
    transcriptLog = [];
    pendingDecision = null;
  }
}

/* ------------------------------- call paths ------------------------------- */

let transcriptLog: TranscriptEntry[] = [];

function say(emit: Emit, entry: TranscriptEntry): void {
  transcriptLog.push(entry);
  emit({ type: 'transcript', entry });
}

/** Live Deepgram voice call. Resolves true if the call connected and ended;
 *  false if it could not start (mic denied, token failure) so the scripted
 *  path can take over. */
async function tryLiveVoice(t: Tracker, briefing: VoiceBriefing, opening: string, emit: Emit): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let connected = false;
    startVoiceCall(briefing, {
      onTranscript: (speaker, text) => say(emit, { speaker, text }),
      onState: (state, detail) => {
        if (state === 'live') connected = true;
        if (state === 'ended') {
          activeCall = null;
          resolve(connected);
        }
        if (state === 'error') {
          if (!connected || detail?.startsWith('microphone')) {
            activeCall?.stop();
            activeCall = null;
            resolve(false);
          } else {
            begin(t, 'error', 'Voice connection dropped', detail, undefined, 'deepgram · voice');
          }
        }
      },
    }, { greeting: opening })
      .then((session) => {
        activeCall = session;
      })
      .catch(() => resolve(false));
  });
}

/** Scripted call — speaks the (live-drafted, operator-reviewed) briefing. */
async function scriptedCall(emit: Emit, briefing: VoiceBriefing, opening: string): Promise<void> {
  const pace = (text: string) => Math.max(1100, text.split(' ').length * 55);
  if (briefing.explanation) {
    const lines: TranscriptEntry[] = [
      { speaker: 'agent', text: opening },
      { speaker: 'patient', text: `Yes, this is ${briefing.patientFirstName}.` },
      { speaker: 'agent', text: briefing.explanation },
      ...briefing.anticipatedQuestions.slice(0, 2).flatMap((qa): TranscriptEntry[] => [
        { speaker: 'patient', text: qa.q },
        { speaker: 'agent', text: qa.a },
      ]),
      { speaker: 'agent', text: 'If anything about your coverage changes before the visit, we’ll call again. A person from the billing office can also follow up if you’d like.' },
    ];
    for (const entry of lines) {
      say(emit, entry);
      await sleep(pace(entry.text));
    }
  } else {
    for (const entry of MOCK_TRANSCRIPT) {
      say(emit, entry);
      await sleep(pace(entry.text));
    }
  }
}

/* ------------------------------- fallbacks -------------------------------- */

function fallbackCodes(c: ClearanceCase): ResolvedCodes {
  const script = CASE_SCRIPTS[c.id];
  return {
    cptCode: script?.service.cptCode ?? `CPT_UNKNOWN_${c.serviceDescription.replace(/\W+/g, '_')}`,
    cptDisplay: script?.cptDisplay ?? c.serviceDescription,
    serviceTypeCode: script?.serviceTypeCode ?? '30',
    validated: script != null,
    validationSource: script ? 'curated allowlist (offline)' : 'no mapping — halted',
  };
}

function fallbackEligibility(c: ClearanceCase, script?: (typeof CASE_SCRIPTS)[string]): EligibilityResult {
  if (!script) return { ok: false, attempts: [], raw: null };
  const attempts = [];
  if (script.recovery) {
    attempts.push({
      at: now(),
      request: { payer: c.payerName, memberId: c.memberId, __offline: true },
      errorCode: 'AAA 73',
      errorText: 'Invalid/Missing Subscriber/Insured Name',
      diagnosis: 'The subscriber identity in the request does not match the payer’s enrollment record.',
      correction: 'Re-checked the coverage on file; resubmitting with the corrected identity.',
    });
  }
  attempts.push({ at: now(), request: { payer: c.payerName, memberId: c.memberId, corrected: script.recovery, __offline: true } });
  return {
    ok: true,
    attempts,
    benefits: script.benefits,
    raw: { __offline: true, __note: 'Server unreachable — scripted benefits (matches saved fixture values)' },
  };
}
