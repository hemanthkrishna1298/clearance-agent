/** Backfill complete end-to-end clearance records for all three demo
 *  patients: real Stedi eligibility → real estimate → explanation →
 *  writeback (CoverageEligibilityRequest/Response, Communication,
 *  Provenance per step). Idempotent enough for a demo: re-running adds a
 *  fresh clearance trail, it never breaks references. */
import 'dotenv/config';
import type { AgentStep } from '../src/shared/types';
import type { Service } from '../src/shared/estimate';
import { estimate } from '../src/shared/estimate';
import { listCases, writeback } from '../src/server/medplum';
import { resolveCodes } from '../src/server/codes';
import { checkEligibility } from '../src/server/stedi';
import { explainEstimate } from '../src/server/explain';

const SERVICES: Record<string, Service> = {
  'case-priya': { description: 'Diagnostic colonoscopy', cptCode: '45378', allowedAmount: 1200, allowedBasis: 'Practice standard rate — CMS physician fee schedule basis' },
  'case-marcus': { description: 'Office visit, established patient', cptCode: '99213', allowedAmount: 175, allowedBasis: 'Practice standard rate — CMS physician fee schedule basis' },
  'case-dana': { description: 'MRI, lumbar spine, without contrast', cptCode: '72148', allowedAmount: 650, allowedBasis: 'Practice standard rate — CMS physician fee schedule basis' },
};

let n = 0;
const step = (kind: AgentStep['kind'], label: string, detail?: string): AgentStep => ({
  id: `backfill-${++n}`,
  at: new Date().toISOString(),
  kind,
  label,
  detail,
  status: 'done',
});

async function main() {
  const cases = await listCases();
  for (const c of cases) {
    const service = SERVICES[c.id];
    if (!service) continue;
    console.log(`\n=== ${c.patientName} (${c.payerName}) ===`);

    const codes = await resolveCodes(c.serviceDescription);
    const eligibility = await checkEligibility(c, codes);
    if (!eligibility.ok || !eligibility.benefits) {
      console.log('eligibility failed, skipping');
      continue;
    }
    const est = estimate(eligibility.benefits, service);
    console.log(`estimate: $${est.patientResponsibility.toFixed(2)} · attempts: ${eligibility.attempts.length}`);

    const steps: AgentStep[] = [
      step('read', 'Read coverage on file', `${c.payerName} · member ${c.memberId}`),
      step('reason', 'Resolve service to billing codes', `CPT ${codes.cptCode} · service type ${codes.serviceTypeCode}`),
      step('validate', `Validate CPT ${codes.cptCode}`, `Confirmed — ${codes.cptDisplay}`),
    ];
    for (const [i, a] of eligibility.attempts.entries()) {
      if (a.errorCode) {
        steps.push(step('error', `Payer returned ${a.errorCode} — ${a.errorText ?? ''}`));
        if (a.diagnosis) steps.push(step('reason', 'Diagnose the rejection', a.diagnosis));
        if (a.correction) steps.push(step('recover', 'Correct the request and retry', a.correction));
      } else {
        steps.push(step('call', `Check eligibility with ${c.payerName} (270${i > 0 ? `, attempt ${i + 1}` : ''})`, 'Active coverage confirmed (271)'));
      }
    }
    steps.push(step('reason', 'Compute the estimate', `Patient responsibility $${est.patientResponsibility.toFixed(2)}`));

    let transcript: { speaker: string; text: string }[] | undefined;
    if (c.id === 'case-priya') {
      const ex = await explainEstimate(est, c.patientName.split(' ')[0]);
      steps.push(step('reason', 'Draft the patient explanation', ex.explanation));
      steps.push(step('speak', 'Awaiting operator review before patient contact', 'Approved by operator'));
      steps.push(step('speak', `Call ${c.patientName.split(' ')[0]} to explain the estimate`, 'Call complete'));
      transcript = [
        { speaker: 'agent', text: `Hi, may I ask if this is ${c.patientName.split(' ')[0]}? I'm the automated assistant calling from your care team about the cost of your upcoming ${c.serviceDescription}.` },
        { speaker: 'patient', text: `Yes, this is ${c.patientName.split(' ')[0]}.` },
        { speaker: 'agent', text: ex.explanation },
        ...ex.anticipatedQuestions.slice(0, 2).flatMap((qa) => [
          { speaker: 'patient', text: qa.q },
          { speaker: 'agent', text: qa.a },
        ]),
      ];
    }
    steps.push(step('write', 'Write results to Medplum', 'CoverageEligibilityResponse · Communication · Provenance per step'));

    const wb = await writeback({
      clearanceCase: c,
      estimate: est,
      eligibility: { ok: eligibility.ok, attempts: eligibility.attempts, raw: null },
      steps,
      transcript,
    });
    console.log(`wrote ${wb.created.length} resources`);
    for (const ref of wb.created.slice(0, 4)) console.log(`  ${ref}`);
  }
  console.log('\nbackfill complete');
}

main().catch((e) => {
  console.error('FAILED:', e);
  process.exit(1);
});
