/**
 * WS-A — seed the demo cohort into Medplum as real FHIR (SPEC §5, §6).
 *
 * Idempotent: every entry is a conditional create keyed on identifier
 * (If-None-Exist), so reruns never duplicate. Cross-references use a
 * transaction bundle with urn:uuid fullUrls.
 *
 * Run: npm run seed   (requires MEDPLUM_CLIENT_ID / MEDPLUM_CLIENT_SECRET in .env)
 */
import 'dotenv/config';
import type {
  Appointment,
  Bundle,
  BundleEntry,
  ChargeItemDefinition,
  Coverage,
  Organization,
  Patient,
  Practitioner,
} from '@medplum/fhirtypes';
import { getMedplum, ID_SYSTEM } from '../src/server/medplum';

const URN = {
  practitioner: 'urn:uuid:11111111-0000-4000-8000-000000000001',
  aetna: 'urn:uuid:11111111-0000-4000-8000-000000000002',
  cigna: 'urn:uuid:11111111-0000-4000-8000-000000000003',
  stedi: 'urn:uuid:11111111-0000-4000-8000-000000000004',
  priya: 'urn:uuid:11111111-0000-4000-8000-000000000005',
  marcus: 'urn:uuid:11111111-0000-4000-8000-000000000006',
  dana: 'urn:uuid:11111111-0000-4000-8000-000000000007',
};

function entry(fullUrl: string, resource: BundleEntry['resource'], idValue: string): BundleEntry {
  // Conditional update (PUT keyed on identifier): idempotent like
  // If-None-Exist, but reruns also apply field changes.
  return {
    fullUrl,
    resource,
    request: { method: 'PUT', url: `${resource!.resourceType}?identifier=${ID_SYSTEM}|${idValue}` },
  };
}

function org(name: string, idValue: string): Organization {
  return { resourceType: 'Organization', identifier: [{ system: ID_SYSTEM, value: idValue }], name };
}

function patient(idValue: string, given: string, family: string, birthDate: string): Patient {
  return {
    resourceType: 'Patient',
    identifier: [{ system: ID_SYSTEM, value: idValue }],
    name: [{ given: [given], family }],
    birthDate,
  };
}

function coverage(idValue: string, patientUrn: string, payerUrn: string, payerName: string, memberId: string, planName: string): Coverage {
  return {
    resourceType: 'Coverage',
    identifier: [{ system: ID_SYSTEM, value: idValue }],
    status: 'active',
    beneficiary: { reference: patientUrn },
    subscriberId: memberId,
    payor: [{ reference: payerUrn, display: payerName }],
    class: [
      {
        type: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/coverage-class', code: 'plan' }] },
        value: planName,
        name: planName,
      },
    ],
  };
}

function appointment(idValue: string, patientUrn: string, description: string, startIso: string): Appointment {
  return {
    resourceType: 'Appointment',
    identifier: [{ system: ID_SYSTEM, value: idValue }],
    status: 'booked',
    description,
    start: startIso,
    end: new Date(new Date(startIso).getTime() + 45 * 60 * 1000).toISOString(),
    participant: [
      { actor: { reference: patientUrn }, status: 'accepted' },
      { actor: { reference: URN.practitioner }, status: 'accepted' },
    ],
  };
}

/** Pricing basis (SPEC §6): a 271 never carries the negotiated allowed
 *  amount. These are practice standard rates seeded off the public CMS
 *  physician fee schedule ballpark, and the UI labels them as such. */
function chargeItemDef(idValue: string, cptCode: string, display: string, priceUsd: number): ChargeItemDefinition {
  return {
    resourceType: 'ChargeItemDefinition',
    identifier: [{ system: ID_SYSTEM, value: idValue }],
    status: 'active',
    url: `https://clearance.demo/ChargeItemDefinition/${idValue}`,
    code: { coding: [{ system: 'http://www.ama-assn.org/go/cpt', code: cptCode, display }], text: display },
    propertyGroup: [
      {
        priceComponent: [{ type: 'base', amount: { value: priceUsd, currency: 'USD' } }],
      },
    ],
  };
}

async function main() {
  const medplum = await getMedplum();

  const practitioner: Practitioner = {
    resourceType: 'Practitioner',
    identifier: [{ system: ID_SYSTEM, value: 'practitioner-osei' }],
    name: [{ prefix: ['Dr.'], given: ['Amara'], family: 'Osei' }],
  };

  const bundle: Bundle = {
    resourceType: 'Bundle',
    type: 'transaction',
    entry: [
      entry(URN.practitioner, practitioner, 'practitioner-osei'),
      entry(URN.aetna, org('Aetna', 'payer-aetna'), 'payer-aetna'),
      entry(URN.cigna, org('Cigna', 'payer-cigna'), 'payer-cigna'),
      entry(URN.stedi, org('UnitedHealthcare', 'payer-uhc'), 'payer-uhc'),

      entry(URN.priya, patient('patient-priya', 'Priya', 'Sharma', '1986-03-12'), 'patient-priya'),
      entry(URN.marcus, patient('patient-marcus', 'Marcus', 'Okafor', '1991-09-02'), 'patient-marcus'),
      entry(URN.dana, patient('patient-dana', 'Dana', 'Reyes', '1979-11-27'), 'patient-dana'),

      // Member IDs are Stedi test-mode canned identities (see src/server/stedi.ts).
      // Dana's on-file member ID is UHC's canned AAA-73 rejection — the
      // recovery demo is seeded into the data itself.
      entry(
        'urn:uuid:11111111-0000-4000-8000-000000000008',
        coverage('coverage-priya', URN.priya, URN.aetna, 'Aetna', 'AETNA12345', 'Aetna Open Access PPO'),
        'coverage-priya'
      ),
      entry(
        'urn:uuid:11111111-0000-4000-8000-000000000009',
        coverage('coverage-marcus', URN.marcus, URN.cigna, 'Cigna', '5643296', 'Cigna Copay Plan'),
        'coverage-marcus'
      ),
      entry(
        'urn:uuid:11111111-0000-4000-8000-00000000000a',
        coverage('coverage-dana', URN.dana, URN.stedi, 'UnitedHealthcare', 'UHCAAA73', 'UnitedHealthcare Choice Plus'),
        'coverage-dana'
      ),

      entry(
        'urn:uuid:11111111-0000-4000-8000-00000000000b',
        appointment('case-priya', URN.priya, 'diagnostic colonoscopy', '2026-08-06T09:30:00-07:00'),
        'case-priya'
      ),
      entry(
        'urn:uuid:11111111-0000-4000-8000-00000000000c',
        appointment('case-marcus', URN.marcus, 'office visit, established patient', '2026-08-07T14:00:00-07:00'),
        'case-marcus'
      ),
      entry(
        'urn:uuid:11111111-0000-4000-8000-00000000000d',
        appointment('case-dana', URN.dana, 'MRI, lumbar spine', '2026-08-07T11:15:00-07:00'),
        'case-dana'
      ),

      entry(
        'urn:uuid:11111111-0000-4000-8000-00000000000e',
        chargeItemDef('price-45378', '45378', 'Colonoscopy, flexible; diagnostic', 1200),
        'price-45378'
      ),
      entry(
        'urn:uuid:11111111-0000-4000-8000-00000000000f',
        chargeItemDef('price-99213', '99213', 'Office/outpatient visit, established patient', 175),
        'price-99213'
      ),
      entry(
        'urn:uuid:11111111-0000-4000-8000-000000000010',
        chargeItemDef('price-72148', '72148', 'MRI lumbar spine without contrast', 650),
        'price-72148'
      ),
    ],
  };

  const result = await medplum.executeBatch(bundle);
  for (const e of result.entry ?? []) {
    console.log(`${e.response?.status ?? '?'}  ${e.response?.location ?? ''}`);
  }
  console.log('\nSeed complete. Open the Medplum app to verify resources.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
