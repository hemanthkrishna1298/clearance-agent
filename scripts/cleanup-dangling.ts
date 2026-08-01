/** Delete clearance records that reference offline-fallback patient ids
 *  (Patient/mock-patient-*) — written before the server-side guard existed. */
import 'dotenv/config';
import { getMedplum } from '../src/server/medplum';

const BAD = ['mock-patient-priya', 'mock-patient-marcus', 'mock-patient-dana'];

async function main() {
  const medplum = await getMedplum();
  let deleted = 0;
  const badCerIds: string[] = [];

  for (const bad of BAD) {
    const ref = `Patient/${bad}`;
    for (const type of ['CoverageEligibilityResponse', 'CoverageEligibilityRequest'] as const) {
      const hits = await medplum.searchResources(type, { patient: ref, _count: '100' });
      for (const r of hits) {
        if (type === 'CoverageEligibilityResponse' && r.id) badCerIds.push(r.id);
        await medplum.deleteResource(type, r.id!);
        deleted++;
        console.log(`deleted ${type}/${r.id}`);
      }
    }
    const comms = await medplum.searchResources('Communication', { subject: ref, _count: '100' });
    for (const r of comms) {
      await medplum.deleteResource('Communication', r.id!);
      deleted++;
      console.log(`deleted Communication/${r.id}`);
    }
  }

  for (const cerId of badCerIds) {
    const provs = await medplum.searchResources('Provenance', { target: `CoverageEligibilityResponse/${cerId}`, _count: '100' });
    for (const p of provs) {
      await medplum.deleteResource('Provenance', p.id!);
      deleted++;
    }
    console.log(`deleted provenance for CER/${cerId}`);
  }

  console.log(`\ncleanup done — ${deleted} resources deleted`);
}

main().catch((e) => {
  console.error('FAILED:', e);
  process.exit(1);
});
