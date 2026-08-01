/**
 * Demo cohort — aligned with REAL Stedi test-mode payer data (fixtures in
 * /fixtures/, discovered 2026-08-01):
 *
 *   Priya  → Aetna  (AETNA12345):  $500 deductible, $0 met, 20% coinsurance
 *            → colonoscopy $1,200 = $500 + 20%×$700 = $640 (naive answer: $240)
 *   Marcus → Cigna  (5643296):     $20 copay, $0 deductible → clears to $20
 *   Dana   → UHC    (UHCAAA73):    member ID on file draws a real AAA 73;
 *            corrected to UHC123456 → active coverage (recovery beat)
 *
 * The estimate math is NEVER mocked: these benefits feed the real estimate()
 * engine. In live mode the same numbers arrive parsed from real 271s.
 *
 * CPT allowlist (SPEC WS-C): 45378 from SPEC §8; 99213 / 72148 curated —
 * verify with $validate-code when the terminology server has CPT.
 */
import type { Benefits, ClearanceCase, Service } from '../shared/types';

export const MOCK_CASES: ClearanceCase[] = [
  {
    id: 'case-priya',
    patientId: 'mock-patient-priya',
    patientName: 'Priya S.',
    appointmentId: 'mock-appt-priya',
    appointmentDate: '2026-08-06T09:30:00-07:00',
    serviceDescription: 'diagnostic colonoscopy',
    payerName: 'Aetna',
    memberId: 'AETNA12345',
    status: 'pending',
  },
  {
    id: 'case-marcus',
    patientId: 'mock-patient-marcus',
    patientName: 'Marcus O.',
    appointmentId: 'mock-appt-marcus',
    appointmentDate: '2026-08-07T14:00:00-07:00',
    serviceDescription: 'office visit, established patient',
    payerName: 'Cigna',
    memberId: '5643296',
    status: 'pending',
  },
  {
    id: 'case-dana',
    patientId: 'mock-patient-dana',
    patientName: 'Dana R.',
    appointmentId: 'mock-appt-dana',
    appointmentDate: '2026-08-07T11:15:00-07:00',
    serviceDescription: 'MRI, lumbar spine',
    payerName: 'UnitedHealthcare',
    memberId: 'UHCAAA73',
    status: 'pending',
  },
];

export interface CaseScript {
  benefits: Benefits;
  service: Service;
  serviceTypeCode: string;
  cptDisplay: string;
  /** Scripted failure→recovery beat (used only when the server is unreachable;
   *  live mode gets the real AAA 73 from the payer). */
  recovery: boolean;
  /** Place the explanation call after the estimate. */
  call: boolean;
}

export const CASE_SCRIPTS: Record<string, CaseScript> = {
  'case-priya': {
    benefits: {
      payerName: 'Aetna',
      planStatus: 'active',
      networkStatus: 'in-network',
      coinsuranceRate: 0.2,
      deductibleTotal: 500,
      deductibleMet: 0,
      oopMaxTotal: 7000,
      oopMaxMet: 0,
      source: '271',
    },
    service: {
      description: 'Diagnostic colonoscopy',
      cptCode: '45378',
      allowedAmount: 1200,
      allowedBasis: 'Practice standard rate — CMS physician fee schedule basis',
    },
    serviceTypeCode: '30',
    cptDisplay: 'Colonoscopy, flexible; diagnostic',
    recovery: false,
    call: true,
  },
  'case-marcus': {
    benefits: {
      payerName: 'Cigna',
      planStatus: 'active',
      networkStatus: 'in-network',
      copay: 10,
      deductibleTotal: 0,
      deductibleMet: 0,
      source: '271',
    },
    service: {
      description: 'Office visit, established patient',
      cptCode: '99213',
      allowedAmount: 175,
      allowedBasis: 'Practice standard rate — CMS physician fee schedule basis',
    },
    serviceTypeCode: '98',
    cptDisplay: 'Office/outpatient visit, established patient',
    recovery: false,
    call: false,
  },
  'case-dana': {
    benefits: {
      payerName: 'UnitedHealthcare',
      planStatus: 'active',
      networkStatus: 'in-network',
      copay: 15,
      deductibleTotal: 0,
      deductibleMet: 0,
      oopMaxTotal: 1500,
      oopMaxMet: 650,
      source: '271',
    },
    service: {
      description: 'MRI, lumbar spine, without contrast',
      cptCode: '72148',
      allowedAmount: 650,
      allowedBasis: 'Practice standard rate — CMS physician fee schedule basis',
    },
    serviceTypeCode: '62',
    cptDisplay: 'MRI lumbar spine w/o contrast',
    recovery: true,
    call: false,
  },
};

/** Offline-fallback transcript for Priya, numbers matched to the real Aetna
 *  fixture ($640). Live mode speaks the Claude-drafted explanation instead. */
export const MOCK_TRANSCRIPT: { speaker: 'agent' | 'patient'; text: string }[] = [
  { speaker: 'agent', text: 'Hi, is this Priya? I’m the automated assistant calling from your gastroenterology practice about your colonoscopy this Thursday.' },
  { speaker: 'patient', text: 'Yes, this is Priya.' },
  { speaker: 'agent', text: 'Great. We checked your Aetna benefits today. Your estimated cost for Thursday is $640. I can walk you through how that breaks down.' },
  { speaker: 'patient', text: 'Why is it that much? I thought I only pay 20 percent.' },
  { speaker: 'agent', text: 'You’re right that your plan pays 80 percent — but that starts after your deductible. You haven’t met any of your $500 deductible this year, so $500 of this procedure goes to the deductible first. Then 20 percent of the remaining $700 is $140. Together that’s $640.' },
  { speaker: 'patient', text: 'Okay… that makes sense. Thank you for telling me before the visit.' },
  { speaker: 'agent', text: 'Of course. If anything about your coverage changes before Thursday, we’ll call again. A person from the billing office can also follow up if you’d like.' },
];
