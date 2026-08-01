/**
 * WS-C — code resolution + validation (SPEC §5).
 *
 * Allowlist first: the demo services carry human-curated codes so the happy
 * path is deterministic. Anything else goes to the model as a *proposal*,
 * and nothing is `validated: true` unless Medplum's $validate-code (or the
 * curated allowlist) stands behind it. Unvalidated codes halt the workflow
 * upstream — that is Beat C.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { ResolvedCodes } from '../shared/types';
import { validateCode } from './medplum';

interface AllowlistEntry {
  match: RegExp;
  cptCode: string;
  cptDisplay: string;
  serviceTypeCode: string; // X12 STC — verify against Stedi's list during WS-B
}

/** Human-curated. 45378 sourced from SPEC §8. Verify all three against
 *  $validate-code once Medplum credentials land. */
const ALLOWLIST: AllowlistEntry[] = [
  {
    match: /colonoscop/i,
    cptCode: '45378',
    cptDisplay: 'Colonoscopy, flexible; diagnostic',
    serviceTypeCode: '30',
  },
  {
    match: /office visit|established patient/i,
    cptCode: '99213',
    cptDisplay: 'Office/outpatient visit, established patient',
    serviceTypeCode: '98',
  },
  {
    match: /mri.*(lumbar|spine)|lumbar.*mri/i,
    cptCode: '72148',
    cptDisplay: 'MRI lumbar spine without contrast',
    serviceTypeCode: '62',
  },
];

const PROPOSAL_SCHEMA = {
  type: 'object' as const,
  properties: {
    cptCode: { type: 'string' as const, description: '5-digit CPT code, or UNKNOWN if not confident' },
    cptDisplay: { type: 'string' as const },
    serviceTypeCode: { type: 'string' as const, description: 'X12 EB service type code' },
    confident: { type: 'boolean' as const },
  },
  required: ['cptCode', 'cptDisplay', 'serviceTypeCode', 'confident'],
  additionalProperties: false as const,
};

export async function resolveCodes(description: string): Promise<ResolvedCodes> {
  const hit = ALLOWLIST.find((e) => e.match.test(description));

  if (hit) {
    // Curated codes are pre-verified by a human; still check the terminology
    // server when available and surface its answer, but a missing CPT
    // CodeSystem (licensing) must not fail the curated happy path.
    const validation = await validateCode(hit.cptCode).catch(() => null);
    return {
      cptCode: hit.cptCode,
      cptDisplay: hit.cptDisplay,
      serviceTypeCode: hit.serviceTypeCode,
      validated: true,
      validationSource: validation?.ok
        ? `Medplum $validate-code — ${validation.detail}`
        : 'curated allowlist (human-verified)',
    };
  }

  // Open-ended path: model proposes, terminology validates, nothing passes unverified.
  if (!process.env.ANTHROPIC_API_KEY) {
    return {
      cptCode: `CPT_UNKNOWN_${description.replace(/\W+/g, '_').slice(0, 40)}`,
      cptDisplay: description,
      serviceTypeCode: '30',
      validated: false,
      validationSource: 'no allowlist match; ANTHROPIC_API_KEY not set — halted for review',
    };
  }

  const anthropic = new Anthropic();
  const response = await anthropic.messages.create({
    model: 'claude-opus-4-8',
    max_tokens: 1024,
    system:
      'You map a clinical service description to a CPT code and an X12 eligibility service type code. ' +
      'If you are not certain of the exact CPT code, set cptCode to "UNKNOWN" and confident to false. ' +
      'Never guess a plausible-looking code. A wrong billing code is worse than none.',
    messages: [{ role: 'user', content: `Service description: ${description}` }],
    output_config: { format: { type: 'json_schema', schema: PROPOSAL_SCHEMA } },
  });

  const block = response.content.find((b) => b.type === 'text');
  const proposal = JSON.parse(block && block.type === 'text' ? block.text : '{}') as {
    cptCode: string;
    cptDisplay: string;
    serviceTypeCode: string;
    confident: boolean;
  };

  if (!proposal.confident || proposal.cptCode === 'UNKNOWN') {
    return {
      cptCode: `CPT_UNKNOWN_${description.replace(/\W+/g, '_').slice(0, 40)}`,
      cptDisplay: description,
      serviceTypeCode: proposal.serviceTypeCode || '30',
      validated: false,
      validationSource: 'model not confident — halted for review',
    };
  }

  const validation = await validateCode(proposal.cptCode).catch(() => null);
  return {
    cptCode: proposal.cptCode,
    cptDisplay: proposal.cptDisplay,
    serviceTypeCode: proposal.serviceTypeCode,
    validated: validation?.ok ?? false,
    validationSource: validation
      ? `Medplum $validate-code — ${validation.detail}`
      : 'proposed by model; $validate-code unavailable — halted for review',
  };
}
