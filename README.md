# Clearance — pre-visit financial clearance agent

Before a patient walks in, an agent checks their **real insurance benefits**, computes what they'll **actually owe**, and **calls them** to explain it in plain language. Without it, patients find out six weeks later — on a bill.

Built in one day at the **YC × Medplum Agentic Healthcare Hackathon** (Aug 1, 2026), pair-programmed with Claude Code.

## The three hard parts

1. **Deterministic money math.** A plan that says "20% coinsurance" does *not* mean the patient pays 20%. With a $500 unmet deductible, a $1,200 colonoscopy costs $640 — not the $240 a naive tool (or an LLM doing arithmetic) reports. Models extract and explain; unit-tested TypeScript calculates (`src/shared/estimate.ts`). **No model ever computes a dollar figure.**
2. **Eligibility failure recovery.** Real payer checks fail constantly. One demo case draws a genuine AAA-73 rejection from UnitedHealthcare (Stedi test mode); the agent diagnoses the identity mismatch, corrects from the coverage on file, retries, and clears the patient — live.
3. **Code grounding.** Free-text services are mapped to CPT codes and validated via Medplum's `$validate-code`. Unverified codes halt the workflow instead of passing through.

Plus a product boundary we think matters: the agent is autonomous **until patient contact** — then a human reviews the drafted call, edits it, approves the AI call, or dials themselves. Every action is written back to Medplum as FHIR `Provenance`; the activity log *is* the audit trail.

## Stack

| Layer | Tech |
|---|---|
| Benefits data | [Stedi](https://www.stedi.com) real-time eligibility (X12 270/271, test mode) |
| System of record | [Medplum](https://www.medplum.com) — FHIR R4, `$validate-code`, transaction-bundle writeback |
| Money math | Deterministic TypeScript estimate engine (deductible → coinsurance → OOP cap) |
| Language | Claude Opus 4.8 — benefits explanation + anticipated Q&A, structured outputs |
| Voice | [Deepgram](https://deepgram.com) Voice Agent — Flux STT, Aura-2 TTS, Claude Sonnet 5 brain, one tool: `getEstimate()` |
| UI | Vite + React, one-screen cockpit (queue · attributed activity log · itemized statement) |

Architecture diagram: run the app and open [`/explainer.html`](public/explainer.html).

## Run it

```sh
npm install
cp .env.example .env       # fill in: STEDI_API_KEY, ANTHROPIC_API_KEY, DEEPGRAM_API_KEY,
                           #          MEDPLUM_CLIENT_ID, MEDPLUM_CLIENT_SECRET
npm run seed               # idempotent — writes the demo cohort to Medplum as FHIR
npm run dev                # client on :5173, API on :8787
npm run test:estimate      # the estimate engine's test suite
```

Every integration degrades gracefully: missing keys or a dead network fall back to committed real-payer fixtures (`/fixtures`) with identical shapes, so the demo survives venue wifi.

**Honesty notes:** Stedi test mode returns canned payer data for fixed test identities — the demo cohort is mapped onto those (see `TEST_SUBSCRIBERS` in `src/server/stedi.ts`). And a 271 never carries negotiated rates, so estimates are based on the practice's standard rate — the UI discloses that basis rather than hiding it.
