/**
 * WS-C — plain-language explanation (SPEC §5).
 *
 * The model explains numbers it is GIVEN. It never computes one. The prompt
 * hands it the exact figures from Estimate.lines; the schema forces structured
 * output; and the fallback (no API key) assembles the explanation from the
 * same figures in plain TypeScript.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { Estimate } from '../shared/types';

export interface ExplainResult {
  explanation: string;
  anticipatedQuestions: { q: string; a: string }[];
}

const EXPLAIN_SCHEMA = {
  type: 'object' as const,
  properties: {
    explanation: {
      type: 'string' as const,
      description: 'Under 60 words. Plain language. Uses only the dollar figures provided.',
    },
    anticipatedQuestions: {
      type: 'array' as const,
      items: {
        type: 'object' as const,
        properties: {
          q: { type: 'string' as const },
          a: { type: 'string' as const },
        },
        required: ['q', 'a'],
        additionalProperties: false as const,
      },
    },
  },
  required: ['explanation', 'anticipatedQuestions'],
  additionalProperties: false as const,
};

const money = (n: number) =>
  `$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Deterministic fallback — same figures, template words. */
function cannedExplanation(estimate: Estimate): ExplainResult {
  const ded = estimate.lines.find((l) => l.kind === 'deductible');
  const coins = estimate.lines.find((l) => l.kind === 'coinsurance');
  const copay = estimate.lines.find((l) => l.kind === 'copay');
  const total = money(estimate.patientResponsibility);

  let explanation: string;
  if (copay) {
    explanation = `For this visit your plan charges a flat copay, so your estimated cost is ${total}.`;
  } else if (ded) {
    explanation =
      `You haven't met your deductible yet, so ${money(ded.amount)} of this goes toward it first.` +
      (coins ? ` After that, your share of the rest is ${money(coins.amount)}.` : '') +
      ` Altogether, your estimated cost is ${total}.`;
  } else {
    explanation = `Based on your benefits today, your estimated cost is ${total}.`;
  }

  return {
    explanation,
    anticipatedQuestions: [
      ded
        ? {
            q: 'Why is it so much? I thought I only pay a percentage.',
            a: `Your plan's percentage kicks in after the deductible. ${money(ded.amount)} of this procedure goes to your deductible first${coins ? `, then your percentage share of the rest is ${money(coins.amount)}` : ''}. That's how we get ${total}.`,
          }
        : {
            q: 'Is this the final amount?',
            a: `This is an estimate based on your benefits today and the practice's standard rate. The final amount may vary.`,
          },
      {
        q: 'Can I talk to a person about this?',
        a: 'Of course — someone from the billing office can call you back to walk through it.',
      },
    ],
  };
}

export async function explainEstimate(estimate: Estimate, patientFirstName?: string): Promise<ExplainResult> {
  if (!process.env.ANTHROPIC_API_KEY) return cannedExplanation(estimate);

  const anthropic = new Anthropic();
  const lines = estimate.lines
    .map((l) => `${l.label}: ${l.amount < 0 ? '−' : ''}${money(l.amount)}${l.note ? ` (${l.note})` : ''}`)
    .join('\n');

  const response = await anthropic.messages.create({
    model: 'claude-opus-4-8',
    max_tokens: 2048,
    system:
      'You write the script a voice agent uses to explain a medical cost estimate to a patient before their visit. ' +
      'Hard rules: use ONLY dollar figures that appear verbatim in the provided lines — never compute, round, or restate a number differently. ' +
      'No insurance jargon (say "the amount you pay before insurance starts covering" instead of "deductible accumulator", etc. — "deductible" itself is fine). ' +
      'Warm, plain, brief. The explanation must be under 60 words. ' +
      'anticipatedQuestions: 2-4 questions the patient is likely to ask, with answers following the same rules.',
    messages: [
      {
        role: 'user',
        content:
          `Patient first name: ${patientFirstName ?? 'the patient'}\n` +
          `Service: ${estimate.service.description}\n` +
          `Estimate lines:\n${lines}\n` +
          `Total patient responsibility: ${money(estimate.patientResponsibility)}\n` +
          `Benefits context: deductible total ${estimate.benefits.deductibleTotal ?? 'n/a'}, met ${estimate.benefits.deductibleMet ?? 'n/a'}, ` +
          `coinsurance ${estimate.benefits.coinsuranceRate != null ? Math.round(estimate.benefits.coinsuranceRate * 100) + '%' : 'n/a'}, ` +
          `copay ${estimate.benefits.copay ?? 'n/a'}`,
      },
    ],
    output_config: { format: { type: 'json_schema', schema: EXPLAIN_SCHEMA } },
  });

  const block = response.content.find((b) => b.type === 'text');
  return JSON.parse(block && block.type === 'text' ? block.text : '{}') as ExplainResult;
}
