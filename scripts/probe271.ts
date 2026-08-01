/**
 * WS-B — probe every relevant Stedi test-mode scenario, save raw 271s to
 * /fixtures/ (the demo's insurance policy), and print a parsed Benefits
 * digest so we can pick the most demo-friendly payer per case (SPEC §5).
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { parse271 } from '../src/server/stedi';

const key = process.env.STEDI_API_KEY;
if (!key) throw new Error('no STEDI_API_KEY');

interface Scenario {
  name: string;
  payerId: string;
  subscriber: Record<string, string>;
  stc?: string[];
}

const SCENARIOS: Scenario[] = [
  { name: 'aetna', payerId: '60054', subscriber: { firstName: 'Jane', lastName: 'Doe', memberId: 'AETNA12345', dateOfBirth: '20040404' } },
  { name: 'cigna-1', payerId: '62308', subscriber: { firstName: 'James', lastName: 'Jones', memberId: '23456789100', dateOfBirth: '19910202' } },
  { name: 'cigna-2', payerId: '62308', subscriber: { firstName: 'Rolando', lastName: 'Arrojo', memberId: '5643296', dateOfBirth: '19710102' } },
  { name: 'cigna-3', payerId: '62308', subscriber: { firstName: 'Rod', lastName: 'Beck', memberId: 'R5TJR4HR4H', dateOfBirth: '19720203' } },
  { name: 'uhc', payerId: '87726', subscriber: { firstName: 'Jane', lastName: 'Doe', memberId: 'UHC123456', dateOfBirth: '19710101' } },
  { name: 'cms', payerId: 'CMS', subscriber: { firstName: 'Jane', lastName: 'Doe', memberId: 'CMS12345678', dateOfBirth: '19550505' } },
  { name: 'uhc-aaa73', payerId: '87726', subscriber: { firstName: 'John', lastName: 'Doe', memberId: 'UHCAAA73', dateOfBirth: '19900101' } },
  { name: 'stedi-agent', payerId: 'STEDI', subscriber: { firstName: 'Bernie', lastName: 'Prohas', memberId: '23051322' } },
];

async function main() {
  fs.mkdirSync(path.join(process.cwd(), 'fixtures'), { recursive: true });
  for (const s of SCENARIOS) {
    const body: Record<string, unknown> = {
      controlNumber: String(Date.now()).slice(-9),
      tradingPartnerServiceId: s.payerId,
      provider: { organizationName: 'Clearance Demo Practice', npi: '1999999984' },
      subscriber: s.subscriber,
    };
    if (s.stc || s.name !== 'stedi-agent') body.encounter = { serviceTypeCodes: s.stc ?? ['30'] };

    const r = await fetch('https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/eligibility/v3', {
      method: 'POST',
      headers: { Authorization: `Key ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const raw = (await r.json()) as Record<string, unknown>;
    fs.writeFileSync(path.join('fixtures', `271-${s.name}.json`), JSON.stringify(raw, null, 2));

    const errors = (raw.errors ?? []) as { code?: string; description?: string }[];
    if (errors.length > 0) {
      console.log(`${s.name.padEnd(12)} HTTP ${r.status}  ERRORS: ${errors.map((e) => `${e.code} ${e.description}`).join(' | ').slice(0, 120)}`);
      continue;
    }
    const b = parse271(raw, s.name);
    const info = (raw.benefitsInformation ?? []) as { code?: string }[];
    console.log(
      `${s.name.padEnd(12)} HTTP ${r.status}  status:${b.planStatus} copay:${b.copay ?? '-'} coins:${b.coinsuranceRate ?? '-'} ` +
        `ded:${b.deductibleTotal ?? '-'}/met:${b.deductibleMet ?? '-'} oop:${b.oopMaxTotal ?? '-'}/met:${b.oopMaxMet ?? '-'} ` +
        `codes:[${[...new Set(info.map((x) => x.code))].join(',')}]`
    );
  }
}

main().catch((e) => {
  console.error('FAILED:', e);
  process.exit(1);
});
