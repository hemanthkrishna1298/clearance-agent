/**
 * WS-A — Medplum client-credentials client, read path, writeback, and
 * $validate-code (SPEC §5). Server-side only; no browser OAuth.
 *
 * Cross-referencing writes use a transaction bundle with urn:uuid fullUrls
 * (CLAUDE.md: never batch for cross-references). Idempotency via
 * If-None-Exist on identifier.
 */
import { MedplumClient } from '@medplum/core';
import type {
  Bundle,
  BundleEntry,
  Communication,
  CoverageEligibilityRequest,
  CoverageEligibilityResponse,
  Organization,
  Provenance,
} from '@medplum/fhirtypes';
import type { AgentStep, ClearanceCase, EligibilityResult, Estimate } from '../shared/types';

export const ID_SYSTEM = 'https://clearance.demo/id';

let client: MedplumClient | null = null;

export async function getMedplum(): Promise<MedplumClient> {
  const clientId = process.env.MEDPLUM_CLIENT_ID;
  const clientSecret = process.env.MEDPLUM_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new Error('MEDPLUM_CLIENT_ID / MEDPLUM_CLIENT_SECRET not set');
  if (!client) {
    client = new MedplumClient({
      baseUrl: process.env.MEDPLUM_BASE_URL ?? 'https://api.medplum.com/',
      clientId,
      clientSecret,
    });
    await client.startClientLogin(clientId, clientSecret);
  }
  return client;
}

/** Beat C — verify a proposed CPT code against the terminology server.
 *  Returns null-ish failure via throw; caller decides how to degrade. */
export async function validateCode(cptCode: string): Promise<{ ok: boolean; detail: string }> {
  const medplum = await getMedplum();
  // CPT system URL per HL7 terminology. If the hosted server lacks a CPT
  // CodeSystem (licensing), this throws and the caller falls back with
  // validated=false — which is the designed guardrail behavior.
  const result = (await medplum.post(medplum.fhirUrl('CodeSystem', '$validate-code'), {
    resourceType: 'Parameters',
    parameter: [
      { name: 'url', valueUri: 'http://www.ama-assn.org/go/cpt' },
      { name: 'code', valueCode: cptCode },
    ],
  })) as { parameter?: { name?: string; valueBoolean?: boolean; valueString?: string }[] };

  const ok = result.parameter?.find((p) => p.name === 'result')?.valueBoolean ?? false;
  const display = result.parameter?.find((p) => p.name === 'display')?.valueString;
  return { ok, detail: ok ? `confirmed${display ? ` — ${display}` : ''}` : 'code not found in CodeSystem' };
}

/** Read path: seeded demo cohort → ClearanceCase[]. */
export async function listCases(): Promise<ClearanceCase[]> {
  const medplum = await getMedplum();
  const appointments = await medplum.searchResources('Appointment', {
    identifier: `${ID_SYSTEM}|`,
    _count: '20',
  });

  const cases: ClearanceCase[] = [];
  for (const appt of appointments) {
    const patientRef = appt.participant?.find((p) => p.actor?.reference?.startsWith('Patient/'))?.actor;
    if (!patientRef?.reference) continue;
    const patient = await medplum.readReference({ reference: patientRef.reference });
    if (patient.resourceType !== 'Patient') continue;
    const coverage = await medplum.searchOne('Coverage', { beneficiary: patientRef.reference });
    cases.push({
      id: appt.identifier?.find((i) => i.system === ID_SYSTEM)?.value ?? appt.id ?? '',
      patientId: patient.id ?? '',
      patientName: `${patient.name?.[0]?.given?.[0] ?? ''} ${(patient.name?.[0]?.family ?? '').charAt(0)}.`.trim(),
      appointmentId: appt.id ?? '',
      appointmentDate: appt.start ?? '',
      serviceDescription: appt.description ?? '',
      payerName: coverage?.payor?.[0]?.display ?? 'Unknown payer',
      memberId: coverage?.subscriberId ?? '',
      status: 'pending',
    });
  }
  return cases;
}

export interface WritebackPayload {
  clearanceCase: ClearanceCase;
  estimate: Estimate;
  eligibility?: EligibilityResult;
  steps: AgentStep[];
  transcript?: { speaker: string; text: string }[];
}

/** Persist clearance results as FHIR: CoverageEligibilityRequest/Response,
 *  Communication (call transcript), and one Provenance per AgentStep. */
export async function writeback(payload: WritebackPayload): Promise<{ created: string[] }> {
  const medplum = await getMedplum();
  const { clearanceCase: c, estimate, steps, transcript } = payload;

  // Never write a dangling patient reference: if the client sent an offline
  // fallback id (mock-*), resolve the real seeded Patient by identifier.
  let patientId = c.patientId;
  if (!patientId || patientId.startsWith('mock-')) {
    const slug = c.id.replace(/^case-/, 'patient-');
    const patient = await medplum.searchOne('Patient', { identifier: `${ID_SYSTEM}|${slug}` });
    if (!patient?.id) throw new Error(`cannot resolve a real Patient for case ${c.id}`);
    patientId = patient.id;
  }
  const patientRef = { reference: `Patient/${patientId}` };
  const now = new Date().toISOString();

  const payerUrn = 'urn:uuid:aaaaaaaa-0000-4000-8000-000000000001';
  const cerqUrn = 'urn:uuid:aaaaaaaa-0000-4000-8000-000000000002';
  const cerUrn = 'urn:uuid:aaaaaaaa-0000-4000-8000-000000000003';

  const payer: Organization = {
    resourceType: 'Organization',
    identifier: [{ system: ID_SYSTEM, value: `payer-${c.payerName.replace(/\W+/g, '-').toLowerCase()}` }],
    name: c.payerName,
  };

  const request: CoverageEligibilityRequest = {
    resourceType: 'CoverageEligibilityRequest',
    status: 'active',
    purpose: ['benefits'],
    patient: patientRef,
    created: now,
    insurer: { reference: payerUrn },
  };

  const response: CoverageEligibilityResponse = {
    resourceType: 'CoverageEligibilityResponse',
    status: 'active',
    purpose: ['benefits'],
    patient: patientRef,
    created: now,
    request: { reference: cerqUrn },
    outcome: 'complete',
    insurer: { reference: payerUrn },
    disposition: `Estimated patient responsibility $${estimate.patientResponsibility.toFixed(2)} for ${estimate.service.description} (CPT ${estimate.service.cptCode})`,
  };

  const entries: BundleEntry[] = [
    { fullUrl: payerUrn, resource: payer, request: { method: 'POST', url: 'Organization', ifNoneExist: `identifier=${ID_SYSTEM}|${payer.identifier?.[0]?.value}` } },
    { fullUrl: cerqUrn, resource: request, request: { method: 'POST', url: 'CoverageEligibilityRequest' } },
    { fullUrl: cerUrn, resource: response, request: { method: 'POST', url: 'CoverageEligibilityResponse' } },
  ];

  if (transcript && transcript.length > 0) {
    const communication: Communication = {
      resourceType: 'Communication',
      status: 'completed',
      subject: patientRef,
      sent: now,
      topic: { text: `Pre-visit cost estimate call — ${estimate.service.description}` },
      payload: transcript.map((t) => ({ contentString: `${t.speaker}: ${t.text}` })),
    };
    entries.push({
      fullUrl: 'urn:uuid:aaaaaaaa-0000-4000-8000-000000000004',
      resource: communication,
      request: { method: 'POST', url: 'Communication' },
    });
  }

  for (const step of steps) {
    const provenance: Provenance = {
      resourceType: 'Provenance',
      target: [{ reference: cerUrn }],
      occurredDateTime: step.at,
      recorded: now,
      activity: { text: `${step.kind}: ${step.label}${step.detail ? ` — ${step.detail}` : ''}` },
      agent: [{ who: { display: 'Pre-visit financial clearance agent' } }],
    };
    entries.push({ resource: provenance, request: { method: 'POST', url: 'Provenance' } });
  }

  const bundle: Bundle = { resourceType: 'Bundle', type: 'transaction', entry: entries };
  const result = await medplum.executeBatch(bundle);

  const created =
    result.entry
      ?.map((e) => e.response?.location ?? '')
      .filter(Boolean) ?? [];
  return { created };
}
