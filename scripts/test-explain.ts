/** One-off integration test: real Priya estimate → /api/explain → /api/writeback. */
import 'dotenv/config';
import { estimate } from '../src/shared/estimate';
import type { Benefits, Service } from '../src/shared/estimate';

const benefits: Benefits = {
  payerName: 'Aetna',
  planStatus: 'active',
  networkStatus: 'in-network',
  coinsuranceRate: 0.2,
  deductibleTotal: 500,
  deductibleMet: 0,
  oopMaxTotal: 7000,
  oopMaxMet: 0,
  source: '271',
};
const service: Service = {
  description: 'Diagnostic colonoscopy',
  cptCode: '45378',
  allowedAmount: 1200,
  allowedBasis: 'Practice standard rate — CMS physician fee schedule basis',
};

async function main() {
  const est = estimate(benefits, service);
  console.log('estimate total:', est.patientResponsibility);

  const ex = await fetch('http://localhost:8787/api/explain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ estimate: est, patientFirstName: 'Priya' }),
  });
  const explain = await ex.json();
  console.log('\n--- explain (HTTP', ex.status, ') ---');
  console.log('explanation:', explain.explanation);
  for (const qa of explain.anticipatedQuestions ?? []) console.log(`Q: ${qa.q}\nA: ${qa.a}`);

  const patientId = process.argv[2];
  if (!patientId) {
    console.log('\n(no patientId arg — skipping writeback test)');
    return;
  }
  const wb = await fetch('http://localhost:8787/api/writeback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clearanceCase: {
        id: 'case-priya',
        patientId,
        patientName: 'Priya S.',
        appointmentId: 'x',
        appointmentDate: '2026-08-06T09:30:00-07:00',
        serviceDescription: 'diagnostic colonoscopy',
        payerName: 'Aetna',
        memberId: 'AETNA12345',
        status: 'cleared',
      },
      estimate: est,
      eligibility: { ok: true, attempts: [] },
      steps: [
        { id: 's1', at: new Date().toISOString(), kind: 'call', label: 'Checks eligibility with Aetna (270)', status: 'done' },
        { id: 's2', at: new Date().toISOString(), kind: 'reason', label: 'Computes the estimate', detail: 'Patient responsibility $640.00', status: 'done' },
      ],
      transcript: [
        { speaker: 'agent', text: 'Test writeback transcript line.' },
      ],
    }),
  });
  console.log('\n--- writeback (HTTP', wb.status, ') ---');
  console.log(JSON.stringify(await wb.json(), null, 2).slice(0, 800));
}

main().catch((e) => {
  console.error('FAILED:', e);
  process.exit(1);
});
