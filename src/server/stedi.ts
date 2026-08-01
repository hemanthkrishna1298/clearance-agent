/**
 * WS-B — Stedi 270/271 round trip + parse + recovery (SPEC §5).
 *
 * Live path verified against stedi.com docs + real test-mode responses
 * 2026-08-01. Test mode requires EXACT canned subscriber values (saved in
 * TEST_SUBSCRIBERS below, discovered from the eligibility mock-requests doc);
 * fixtures of every real 271 live in /fixtures/.
 *
 * Recovery (Beat B): Dana's coverage on file carries member ID UHCAAA73 —
 * UnitedHealthcare's canned AAA 73 rejection. The agent diagnoses the name
 * mismatch, re-checks the coverage on file, and retries with the corrected
 * identity (UHC123456), which returns real active-coverage benefits.
 *
 * Falls back to fixture/generated mocks when STEDI_API_KEY is missing or the
 * live call fails (venue wifi insurance).
 */
import fs from 'node:fs';
import path from 'node:path';
import type {
  Benefits,
  ClearanceCase,
  EligibilityAttempt,
  EligibilityResult,
  ResolvedCodes,
} from '../shared/types';

/** Deterministic diagnosis table for common AAA rejection codes.
 *  Rule-based, not model-based — the error semantics are fixed by X12. */
const AAA_TABLE: Record<string, { text: string; diagnosis: string; correction: string }> = {
  '42': {
    text: 'Unable to Respond at Current Time',
    diagnosis: 'The payer’s system is temporarily unavailable or throttling requests.',
    correction: 'Retry the identical request after a short delay.',
  },
  '72': {
    text: 'Invalid/Missing Subscriber/Insured ID',
    diagnosis: 'The member ID in the request does not match a member at this payer.',
    correction: 'Re-check the member ID against the coverage on file and resubmit.',
  },
  '73': {
    text: 'Invalid/Missing Subscriber/Insured Name',
    diagnosis: 'The subscriber identity in the request does not match the payer’s enrollment record.',
    correction: 'Re-check the coverage on file and resubmit with the identity exactly as enrolled.',
  },
  '75': {
    text: 'Subscriber/Insured Not Found',
    diagnosis: 'The payer found no member matching this ID and name combination.',
    correction: 'Verify member ID and date of birth against the coverage on file, then resubmit.',
  },
};

const STEDI_BASE = process.env.STEDI_BASE_URL ?? 'https://healthcare.us.stedi.com/2024-04-01';

interface TestSubscriber {
  payerId: string;
  firstName: string;
  lastName: string;
  memberId: string;
  dateOfBirth?: string;
}

/** Stedi test-mode canned subscribers (exact values required). Keyed by the
 *  member ID stored on the Coverage we seeded. */
const TEST_SUBSCRIBERS: Record<string, TestSubscriber> = {
  // Priya — Aetna active coverage: $500 deductible unmet, 20% coinsurance (STC 48/50)
  AETNA12345: { payerId: '60054', firstName: 'Jane', lastName: 'Doe', memberId: 'AETNA12345', dateOfBirth: '20040404' },
  // Marcus — Cigna copay plan: $20 copay, $0 deductible
  '5643296': { payerId: '62308', firstName: 'Rolando', lastName: 'Arrojo', memberId: '5643296', dateOfBirth: '19710102' },
  // Dana, as on file — UHC canned AAA 73 rejection
  UHCAAA73: { payerId: '87726', firstName: 'John', lastName: 'Doe', memberId: 'UHCAAA73', dateOfBirth: '19900101' },
  // Dana, corrected — UHC active coverage
  UHC123456: { payerId: '87726', firstName: 'Jane', lastName: 'Doe', memberId: 'UHC123456', dateOfBirth: '19710101' },
};

/** The correction the agent applies after a rejection, keyed by the member ID
 *  that failed. Mirrors "re-check the coverage on file" — in production this
 *  would be a Coverage lookup; in test mode it maps to the canned identity. */
const CORRECTED_SUBSCRIBER: Record<string, string> = {
  UHCAAA73: 'UHC123456',
};

/** Preferred X12 service type codes per service, used to select the most
 *  relevant benefit segments from the 271. */
export function preferredStcs(serviceDescription: string): string[] {
  const d = serviceDescription.toLowerCase();
  if (/colonoscop|endoscop|surger/.test(d)) return ['50', '48', '2']; // outpatient hospital, inpatient, surgical
  if (/office|visit/.test(d)) return ['98']; // professional office visit
  if (/mri|imaging|x-ray|ct/.test(d)) return ['62', '4']; // MRI/CAT, diagnostic x-ray
  return [];
}

function fixturePath(payerName: string): string {
  const k = payerName.toLowerCase();
  const slug = k.includes('aetna')
    ? 'aetna'
    : k.includes('cigna')
      ? 'cigna-2'
      : k.includes('united') || k.includes('uhc')
        ? 'uhc'
        : k.includes('cms') || k.includes('medicare')
          ? 'cms'
          : 'stedi-agent';
  return path.join(process.cwd(), 'fixtures', `271-${slug}.json`);
}

export async function checkEligibility(c: ClearanceCase, codes: ResolvedCodes): Promise<EligibilityResult> {
  if (process.env.STEDI_API_KEY) {
    try {
      return await liveEligibility(c, codes);
    } catch (err) {
      console.warn('[stedi] live eligibility failed, serving fixture-backed mock:', err);
    }
  }
  return mockEligibility(c, codes);
}

/* ------------------------------ 271 parsing ------------------------------- */

interface BenefitSegment {
  code?: string;
  name?: string;
  benefitAmount?: string | number;
  benefitPercent?: string | number;
  timeQualifierCode?: string;
  timeQualifier?: string;
  coverageLevelCode?: string;
  inPlanNetworkIndicatorCode?: string;
  serviceTypeCodes?: string[];
}

interface Stedi271 {
  planStatus?: { statusCode?: string; status?: string }[] | { statusCode?: string; status?: string };
  benefitsInformation?: BenefitSegment[];
  errors?: { code?: string; description?: string; followupAction?: string }[];
}

const num = (v: string | number | undefined): number | undefined =>
  v == null || v === '' ? undefined : Number(v);

/** Parse a Stedi JSON 271 into Benefits. Deterministic — no model involved.
 *  Time qualifiers: 23 Calendar Year / 25 Contract = plan total; 24 Year to
 *  Date = met; 29 Remaining = total − met. Coverage levels IND and EMP are
 *  accepted (FAM excluded); in-network segments preferred. */
export function parse271(raw: Stedi271, payerName: string, stcs: string[] = []): Benefits {
  const notes: string[] = [];
  const info = raw.benefitsInformation ?? [];

  const usable = (b: BenefitSegment) =>
    (b.inPlanNetworkIndicatorCode == null || b.inPlanNetworkIndicatorCode === 'Y' || b.inPlanNetworkIndicatorCode === 'W') &&
    (b.coverageLevelCode == null || b.coverageLevelCode === 'IND' || b.coverageLevelCode === 'EMP');

  const matchesStc = (b: BenefitSegment) =>
    b.serviceTypeCodes == null || b.serviceTypeCodes.some((s) => stcs.includes(s));

  /** Pick segments of a code, preferring service-specific ones, then generic. */
  const pick = (code: string, timeQualifiers?: string[]) => {
    const all = info.filter(
      (b) =>
        b.code === code &&
        usable(b) &&
        (timeQualifiers == null || (b.timeQualifierCode != null && timeQualifiers.includes(b.timeQualifierCode)))
    );
    if (stcs.length > 0) {
      const specific = all.filter(matchesStc);
      if (specific.length > 0) return specific;
    }
    return all;
  };

  const dedTotal = num(pick('C', ['23', '25'])[0]?.benefitAmount) ?? num(pick('C')[0]?.benefitAmount);
  const dedYtd = num(pick('C', ['24'])[0]?.benefitAmount);
  const dedRemaining = num(pick('C', ['29'])[0]?.benefitAmount);
  const oopTotal = num(pick('G', ['23', '25'])[0]?.benefitAmount) ?? num(pick('G')[0]?.benefitAmount);
  const oopYtd = num(pick('G', ['24'])[0]?.benefitAmount);
  const oopRemaining = num(pick('G', ['29'])[0]?.benefitAmount);

  // For coinsurance/copay, a service-specific segment beats the generic one.
  const coinsSegs = pick('A').filter((b) => num(b.benefitPercent) != null);
  const coins = num(coinsSegs.find((b) => num(b.benefitPercent)! > 0)?.benefitPercent) ?? num(coinsSegs[0]?.benefitPercent);
  const copay = num(pick('B')[0]?.benefitAmount);

  const statusArr = Array.isArray(raw.planStatus) ? raw.planStatus : raw.planStatus ? [raw.planStatus] : [];
  const active =
    statusArr.some((s) => s.statusCode === '1' || /active/i.test(s.status ?? '')) ||
    info.some((b) => b.code === '1');

  const met = (total?: number, ytd?: number, remaining?: number) => {
    if (ytd != null) return ytd;
    if (total != null && remaining != null) return Math.max(0, total - remaining);
    return undefined;
  };

  if (dedTotal == null) notes.push('271 did not return a deductible for this service type');
  if (coins == null && copay == null) notes.push('271 did not return coinsurance or copay for this service type');

  return {
    payerName,
    planStatus: active ? 'active' : statusArr.length > 0 ? 'inactive' : 'unknown',
    networkStatus: info.some((b) => b.inPlanNetworkIndicatorCode === 'Y') ? 'in-network' : 'unknown',
    // Copay plans: only treat as copay path when there is no meaningful coinsurance.
    copay: copay != null && (coins == null || coins === 0) ? copay : undefined,
    coinsuranceRate: coins != null && coins > 1 ? coins / 100 : coins === 0 ? undefined : coins,
    deductibleTotal: dedTotal,
    deductibleMet: met(dedTotal, dedYtd, dedRemaining),
    oopMaxTotal: oopTotal,
    oopMaxMet: met(oopTotal, oopYtd, oopRemaining),
    source: '271',
    notes: notes.length > 0 ? notes : undefined,
  };
}

/* ------------------------------ live (270/271) ---------------------------- */

async function post270(subscriber: TestSubscriber, stc: string, dateOfService: string) {
  const body = {
    controlNumber: String(Date.now()).slice(-9),
    tradingPartnerServiceId: subscriber.payerId,
    provider: { organizationName: 'Clearance Demo Practice', npi: '1999999984' },
    subscriber: {
      firstName: subscriber.firstName,
      lastName: subscriber.lastName,
      memberId: subscriber.memberId,
      ...(subscriber.dateOfBirth ? { dateOfBirth: subscriber.dateOfBirth } : {}),
    },
    encounter: { serviceTypeCodes: [stc], dateOfService },
  };
  const res = await fetch(`${STEDI_BASE}/change/medicalnetwork/eligibility/v3`, {
    method: 'POST',
    headers: { Authorization: `Key ${process.env.STEDI_API_KEY!}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const raw = (await res.json()) as Stedi271 & Record<string, unknown>;
  return { body, raw, status: res.status };
}

async function liveEligibility(c: ClearanceCase, codes: ResolvedCodes): Promise<EligibilityResult> {
  const attempts: EligibilityAttempt[] = [];
  let subscriber = TEST_SUBSCRIBERS[c.memberId];
  if (!subscriber) throw new Error(`no test-mode subscriber mapping for member ${c.memberId}`);

  // Test mode only supports STC 30 in mock requests; service-specific benefits
  // are selected from the returned segments instead.
  const dateOfService = c.appointmentDate.slice(0, 10).replace(/-/g, '');

  for (let attempt = 0; attempt < 3; attempt++) {
    const { body, raw, status } = await post270(subscriber, '30', dateOfService);

    try {
      fs.mkdirSync(path.join(process.cwd(), 'fixtures'), { recursive: true });
      fs.writeFileSync(fixturePath(c.payerName), JSON.stringify(raw, null, 2));
    } catch {
      /* fixture save is best-effort */
    }

    const aaa = raw.errors?.find((e) => e.code != null);
    if (status >= 400 || aaa) {
      const code = aaa?.code ?? String(status);
      const known = AAA_TABLE[code];
      const corrected = CORRECTED_SUBSCRIBER[subscriber.memberId];
      attempts.push({
        at: new Date().toISOString(),
        request: body,
        errorCode: aaa ? `AAA ${code}` : `HTTP ${status}`,
        errorText: aaa?.description ?? known?.text ?? JSON.stringify(raw).slice(0, 200),
        diagnosis: known?.diagnosis ?? aaa?.followupAction ?? 'Unrecognized payer rejection.',
        correction: corrected
          ? `${known?.correction ?? 'Correct the request.'} Coverage lookup matched member ${corrected}.`
          : known?.correction,
      });
      if (!corrected || attempt >= 2) return { ok: false, attempts, raw };
      subscriber = TEST_SUBSCRIBERS[corrected];
      continue;
    }

    attempts.push({ at: new Date().toISOString(), request: body });
    return { ok: true, attempts, benefits: parse271(raw, c.payerName, preferredStcs(c.serviceDescription)), raw };
  }
  return { ok: false, attempts, raw: null };
}

/* --------------------------------- mock ----------------------------------- */
/* Mirrors the real test-mode data so mock and live demos tell the same story. */

function mockBenefits(c: ClearanceCase): Benefits {
  const k = c.payerName.toLowerCase();
  if (k.includes('cigna')) {
    return {
      payerName: c.payerName,
      planStatus: 'active',
      networkStatus: 'in-network',
      copay: 20,
      deductibleTotal: 0,
      deductibleMet: 0,
      source: '271',
    };
  }
  if (k.includes('united') || k.includes('uhc')) {
    return {
      payerName: c.payerName,
      planStatus: 'active',
      networkStatus: 'in-network',
      copay: 15,
      deductibleTotal: 0,
      deductibleMet: 0,
      oopMaxTotal: 1500,
      oopMaxMet: 650,
      source: '271',
    };
  }
  return {
    payerName: c.payerName,
    planStatus: 'active',
    networkStatus: 'in-network',
    coinsuranceRate: 0.2,
    deductibleTotal: 500,
    deductibleMet: 0,
    oopMaxTotal: 7000,
    oopMaxMet: 0,
    source: '271',
  };
}

function mockEligibility(c: ClearanceCase, codes: ResolvedCodes): EligibilityResult {
  const attempts: EligibilityAttempt[] = [];
  const failsFirst = c.memberId in CORRECTED_SUBSCRIBER;
  const request = {
    payer: c.payerName,
    memberId: c.memberId,
    subscriberName: c.patientName,
    serviceTypeCode: codes.serviceTypeCode,
    transactionSet: '270',
    __mock: true,
  };

  if (failsFirst) {
    const aaa = AAA_TABLE['73'];
    attempts.push({
      at: new Date().toISOString(),
      request,
      errorCode: 'AAA 73',
      errorText: aaa.text,
      diagnosis: aaa.diagnosis,
      correction: `${aaa.correction} Coverage lookup matched member ${CORRECTED_SUBSCRIBER[c.memberId]}.`,
    });
  }
  attempts.push({ at: new Date().toISOString(), request: { ...request, corrected: failsFirst } });

  const benefits = mockBenefits(c);

  let raw: unknown;
  const fp = fixturePath(c.payerName);
  if (fs.existsSync(fp)) {
    raw = JSON.parse(fs.readFileSync(fp, 'utf-8'));
    // A saved fixture is the better source of truth than the hardcoded mock.
    const parsed = parse271(raw as Stedi271, c.payerName, preferredStcs(c.serviceDescription));
    return { ok: true, attempts, benefits: parsed, raw };
  }
  raw = {
    __mock: true,
    __note: 'Placeholder — no saved fixture found for this payer',
    transactionSetId: '271',
    payer: { name: benefits.payerName },
    subscriber: { memberId: c.memberId, name: c.patientName },
  };
  return { ok: true, attempts, benefits, raw };
}
