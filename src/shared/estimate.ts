/**
 * Deterministic estimate engine. FROZEN CONTRACT — do not modify logic.
 *
 * The LLM never touches these numbers. A model extracts `Benefits` from a 271
 * and explains the finished `Estimate`; everything in between is this file.
 * All arithmetic is integer cents.
 *
 * Test suite: `npm run test:estimate` (or `npx tsx src/shared/estimate.ts`).
 * This module must stay browser-safe: no Node imports at top level.
 */

/** Patient benefits for one service category, parsed from a 271 (or, when the
 *  271 omits a field, from the practice's stored plan data — see `source`). */
export interface Benefits {
  payerName: string;
  planStatus: 'active' | 'inactive' | 'unknown';
  networkStatus: 'in-network' | 'out-of-network' | 'unknown';
  /** Flat copay in dollars. When present and > 0, the copay path is used. */
  copay?: number;
  /** Fraction, e.g. 0.2 for 20%. */
  coinsuranceRate?: number;
  deductibleTotal?: number;
  deductibleMet?: number;
  oopMaxTotal?: number;
  oopMaxMet?: number;
  /** Where these numbers came from — surfaced in the UI, never hidden. */
  source: '271' | 'practice-records' | 'mixed';
  notes?: string[];
}

export interface Service {
  description: string;
  cptCode: string;
  /** The practice's standard rate for this CPT, in dollars. A 271 never
   *  carries the negotiated allowed amount; this is our estimate basis. */
  allowedAmount: number;
  /** Human-readable basis, e.g. "CMS physician fee schedule, 2026". */
  allowedBasis: string;
}

export interface EstimateLine {
  key: string;
  label: string;
  /** Dollars, 2dp. Negative for reductions (out-of-pocket cap). */
  amount: number;
  kind: 'charge' | 'deductible' | 'coinsurance' | 'copay' | 'cap' | 'total';
  note?: string;
}

export interface Estimate {
  service: Service;
  benefits: Benefits;
  lines: EstimateLine[];
  patientResponsibility: number;
  disclosure: string;
}

export const DISCLOSURE =
  'This is an estimate based on your benefits as of today and the practice’s ' +
  'standard rate, not a negotiated payer rate. Your actual cost may vary.';

const toCents = (dollars: number): number => Math.round(dollars * 100);
const toDollars = (cents: number): number => cents / 100;
const fmt = (cents: number): string =>
  (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function estimate(benefits: Benefits, service: Service): Estimate {
  const allowedC = toCents(service.allowedAmount);
  const lines: EstimateLine[] = [];

  lines.push({
    key: 'allowed',
    label: 'Allowed amount',
    amount: toDollars(allowedC),
    kind: 'charge',
    note: service.allowedBasis,
  });

  let patientC = 0;

  if (benefits.copay != null && benefits.copay > 0) {
    // Copay path: flat fee, never more than the allowed amount.
    const copayC = Math.min(toCents(benefits.copay), allowedC);
    patientC = copayC;
    lines.push({ key: 'copay', label: 'Copay', amount: toDollars(copayC), kind: 'copay' });
  } else {
    // Deductible first, then coinsurance on the remainder.
    const dedTotalC = toCents(benefits.deductibleTotal ?? 0);
    const dedMetC = Math.min(toCents(benefits.deductibleMet ?? 0), dedTotalC);
    const dedRemainingC = Math.max(0, dedTotalC - dedMetC);
    const toDeductibleC = Math.min(allowedC, dedRemainingC);

    if (toDeductibleC > 0) {
      lines.push({
        key: 'deductible',
        label: 'Applied to deductible',
        amount: toDollars(toDeductibleC),
        kind: 'deductible',
        note: `$${fmt(dedRemainingC)} of $${fmt(dedTotalC)} deductible remaining before this visit`,
      });
    }

    const remainderC = allowedC - toDeductibleC;
    const rate = benefits.coinsuranceRate ?? 0;
    const coinsC = Math.round(remainderC * rate);
    if (rate > 0 && remainderC > 0) {
      lines.push({
        key: 'coinsurance',
        label: `Coinsurance (${Math.round(rate * 100)}% of $${fmt(remainderC)})`,
        amount: toDollars(coinsC),
        kind: 'coinsurance',
      });
    }
    patientC = toDeductibleC + coinsC;
  }

  if (benefits.oopMaxTotal != null) {
    const oopRemainingC = Math.max(0, toCents(benefits.oopMaxTotal) - toCents(benefits.oopMaxMet ?? 0));
    if (patientC > oopRemainingC) {
      const reductionC = patientC - oopRemainingC;
      lines.push({
        key: 'oop-cap',
        label: 'Out-of-pocket maximum reached',
        amount: -toDollars(reductionC),
        kind: 'cap',
        note: `Capped at the $${fmt(oopRemainingC)} remaining on your out-of-pocket maximum`,
      });
      patientC = oopRemainingC;
    }
  }

  lines.push({ key: 'total', label: 'You pay', amount: toDollars(patientC), kind: 'total' });

  return {
    service,
    benefits,
    lines,
    patientResponsibility: toDollars(patientC),
    disclosure: DISCLOSURE,
  };
}

/* ------------------------------- test suite ------------------------------- */
/* Runs only when this file is executed directly under Node (tsx). The guard
   must not crash in the browser, so no Node imports and no bare `process`. */

declare const process: { argv?: string[]; exit(code: number): never } | undefined;

const isMain =
  typeof process !== 'undefined' &&
  !!process?.argv?.[1] &&
  process.argv[1].replace(/\\/g, '/').endsWith('src/shared/estimate.ts');

if (isMain) {
  const base: Benefits = {
    payerName: 'Test Payer',
    planStatus: 'active',
    networkStatus: 'in-network',
    source: '271',
  };
  const svc = (allowedAmount: number): Service => ({
    description: 'test service',
    cptCode: '00000',
    allowedAmount,
    allowedBasis: 'test basis',
  });
  const line = (e: Estimate, key: string) => e.lines.find((l) => l.key === key);

  let failed = 0;
  const t = (name: string, actual: number | undefined, expected: number) => {
    const ok = actual !== undefined && Math.abs(actual - expected) < 0.005;
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}  →  ${actual} (expected ${expected})`);
  };

  // Hero case (Priya): $1,500 deductible with $340 met, 20% coinsurance, $1,200 procedure.
  // Naive LLM answer is $240. Correct: $1,160 deductible + 20% of $40 = $1,168.
  const hero = estimate(
    { ...base, coinsuranceRate: 0.2, deductibleTotal: 1500, deductibleMet: 340, oopMaxTotal: 6000, oopMaxMet: 340 },
    svc(1200)
  );
  t('hero: total', hero.patientResponsibility, 1168);
  t('hero: deductible line', line(hero, 'deductible')?.amount, 1160);
  t('hero: coinsurance line', line(hero, 'coinsurance')?.amount, 8);

  // Copay plan (Marcus): $30 copay office visit.
  t('copay: total', estimate({ ...base, copay: 30 }, svc(175)).patientResponsibility, 30);

  // Copay larger than the allowed amount is capped at the allowed amount.
  t('copay: capped at allowed', estimate({ ...base, copay: 50 }, svc(20)).patientResponsibility, 20);

  // Deductible fully met → pure coinsurance (this is the naive answer's world).
  t(
    'met deductible: total',
    estimate({ ...base, coinsuranceRate: 0.2, deductibleTotal: 1500, deductibleMet: 1500 }, svc(1200)).patientResponsibility,
    240
  );

  // Allowed amount below remaining deductible → patient owes all of it.
  t(
    'below deductible: total',
    estimate({ ...base, coinsuranceRate: 0.2, deductibleTotal: 1500, deductibleMet: 0 }, svc(800)).patientResponsibility,
    800
  );

  // Out-of-pocket cap: would owe $240 but only $50 remains on the OOP max.
  const capped = estimate(
    { ...base, coinsuranceRate: 0.2, deductibleTotal: 1500, deductibleMet: 1500, oopMaxTotal: 5000, oopMaxMet: 4950 },
    svc(1200)
  );
  t('oop cap: total', capped.patientResponsibility, 50);
  t('oop cap: reduction line', line(capped, 'oop-cap')?.amount, -190);

  // Rounding: 20% of $333.33 = $66.666 → $66.67.
  t(
    'rounding: half-cent up',
    estimate({ ...base, coinsuranceRate: 0.2, deductibleTotal: 0, deductibleMet: 0 }, svc(333.33)).patientResponsibility,
    66.67
  );

  // No cost-sharing info at all → plan pays everything it allows.
  t('no cost sharing: total', estimate({ ...base }, svc(500)).patientResponsibility, 0);

  console.log(failed === 0 ? '\nAll estimate tests passed.' : `\n${failed} test(s) FAILED.`);
  if (failed > 0) process!.exit(1);
}
