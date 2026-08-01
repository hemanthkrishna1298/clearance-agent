# Pre-visit financial clearance agent — build spec

**Event:** YC x Medplum Agentic Healthcare Hackathon, Aug 1 2026
**Team:** one human, N Claude Code agents
**Budget:** under 4 hours to submission

---

## 0. How to use this document

This is the handoff spec. Read all of it before writing code.

Three rules that override everything else in here:

1. **Verify API shapes against live docs before implementing.** This spec was written from documentation as of mid-2026 and describes *concepts* accurately, but exact field names, endpoints, and request shapes for Stedi, Deepgram, and Medplum may have moved. Where this doc says "read the docs first," that is not optional — fetch the current docs, then implement. Do not implement from memory of these APIs.
2. **Section 4 (shared contracts) is frozen after T+0:20.** Every workstream codes against those types. If you believe a contract must change, stop and flag it to the human rather than editing it unilaterally — a silent contract change breaks four parallel agents at once.
3. **Never fabricate a medical code.** Not ICD-10, not CPT, not a service type code. If you need one you don't have from a source in this repo, use a clearly marked placeholder (`CPT_UNKNOWN_<description>`) and flag it. A plausible wrong billing code is worse than a missing one.

---

## 1. Mission

Before a patient shows up for an appointment, tell them what it will actually cost them.

Today this is done — badly, and only sometimes — by a human on the phone. The patient usually finds out weeks later, on a bill. We check their insurance benefits in real time, compute their actual out-of-pocket responsibility, and have a voice agent call and explain it in plain language.

### The demo we are working backward from

Ninety seconds, one screen, no navigation:

1. A clearance queue shows upcoming appointments. One reads: **Priya S. — diagnostic colonoscopy, Thursday — clearance pending.**
2. Operator clicks it. The agent activity column starts streaming: reads coverage, resolves the service to billing codes, validates those codes, builds the eligibility request.
3. **The first eligibility check fails.** The agent reads the payer's error, diagnoses it, corrects the request, retries, succeeds.
4. The estimate assembles line by line on the right, like an itemized statement: allowed amount, applied to deductible, coinsurance, out-of-pocket cap check, then the total set large.
5. The voice agent calls. Audio plays in the room. It states the number in plain English. The patient asks why it's so much when she "only pays 20%." The agent explains she hasn't met her deductible.
6. Everything writes back to Medplum as FHIR. Operator opens the Medplum app in a second tab to show real resources.

**The line the human says out loud:** *she would have found this out six weeks from now, on a bill.*

### What we are optimizing for

In priority order:

1. **End-to-end cohesion.** It must feel like one product, not five integrations in a trenchcoat.
2. **Realness.** Real 271 data from Stedi. Real FHIR resources in Medplum. Real arithmetic. No mocked payer responses in the final demo path.
3. **The three hard beats** (§2).
4. Feature count. Last. Cut features to protect 1–3.

---

## 2. The three hard beats

These are what separate this from a wrapper. All three are in scope given agent parallelism.

**Beat A — deterministic estimate math.** The LLM extracts and classifies benefits from the 271, and explains the result afterward. Plain TypeScript does the arithmetic. This is non-negotiable and it is the product.

Why it matters, concretely: patient has a $1,500 deductible with $340 met, 20% coinsurance, and a $1,200 procedure. The naive answer — and the answer an LLM gives — is 20% of $1,200 = $240. The correct answer is $1,160 of deductible plus 20% of the remaining $40 = **$1,168**. A 5x error on a number someone budgets against.

**Beat B — eligibility failure recovery.** Real eligibility checks fail constantly on name mismatches, wrong member IDs, wrong payer IDs. Stedi's test environment ships a payer option that deliberately fails so you can build and demo recovery. The agent must read the error, diagnose it, correct the request, and retry — with each step visible in the UI.

**Beat C — code grounding.** The appointment says "colonoscopy." Eligibility and estimation need actual CPT and service-type codes. The model proposes; Medplum's `$validate-code` operation verifies against a ValueSet; unvalidated codes block the workflow rather than passing through. This is the failure mode Medplum's own AI guidance calls out by name.

---

## 3. Stack and repo layout

Vite + React + TypeScript on the front, one small Express server to hold secrets and talk to Medplum. No Next.js, no Bot/Subscription infrastructure.

**Explicitly out of scope:** Medplum Bots, FHIR Subscriptions, browser-side Medplum OAuth login, telephony (Twilio/PSTN), Docker, self-hosting, tests beyond the estimate engine.

Orchestration runs in one client-side function that calls server routes in sequence. Async FHIR infrastructure is invisible in a demo and expensive to debug.

```
/SPEC.md                      this doc
/CLAUDE.md                    agent rules — see §10
/fixtures/
  271-aetna.json              raw payer responses, saved early, committed
  271-cigna.json
  271-uhc.json
  271-cms.json
  271-failure.json            the deliberate-failure response
/src/shared/
  types.ts                    FROZEN CONTRACTS — see §4
  estimate.ts                 provided, already written and tested
/src/server/
  index.ts                    Express, 5 routes
  stedi.ts                    270/271 round trip + parse + recovery
  medplum.ts                  client-credentials client + writeback
  explain.ts                  Anthropic API: plain-language explanation
  codes.ts                    code resolution + $validate-code
/src/client/
  App.tsx                     the cockpit — one screen
  orchestrator.ts             drives the workflow, emits AgentStep[]
  panels/Queue.tsx
  panels/Activity.tsx
  panels/Statement.tsx
  panels/VoicePanel.tsx
  voice.ts                    Deepgram voice agent client
/scripts/
  seed.ts                     writes demo patients into Medplum
```

**Server routes:**

| Route | Purpose |
|---|---|
| `POST /api/resolve-codes` | description → CPT + service type codes, validated |
| `POST /api/eligibility` | 270 → 271, with retry-on-failure; returns raw + parsed |
| `POST /api/explain` | Estimate → plain-language script for the voice agent |
| `GET  /api/deepgram-token` | ephemeral token so the browser can open the voice socket |
| `POST /api/writeback` | persist results to Medplum as FHIR |

Keys live in `.env` server-side only: `STEDI_API_KEY`, `ANTHROPIC_API_KEY`, `DEEPGRAM_API_KEY`, `MEDPLUM_CLIENT_ID`, `MEDPLUM_CLIENT_SECRET`.

---

## 4. Shared contracts

**Freeze at T+0:20. Do not edit after that without flagging the human.**

`src/shared/estimate.ts` is already written and tested — it defines `Benefits`, `Service`, `EstimateLine`, and `Estimate`, and exports `estimate(benefits, service)`. Drop it in as-is. Run `npx tsx src/shared/estimate.ts` to confirm its tests pass before building anything on top of it.

`src/shared/types.ts` holds everything else:

```ts
import type { Benefits, Service, Estimate } from './estimate';

/** One appointment needing financial clearance. The unit of work. */
export interface ClearanceCase {
  id: string;
  patientId: string;              // Medplum Patient resource id
  patientName: string;
  appointmentId: string;          // Medplum Appointment resource id
  appointmentDate: string;        // ISO
  serviceDescription: string;     // free text from the appointment, e.g. "colonoscopy"
  payerName: string;
  memberId: string;
  status: 'pending' | 'running' | 'cleared' | 'needs-review';
}

/** Emitted by the orchestrator; rendered in the activity column;
 *  persisted to FHIR as Provenance. One per meaningful agent action. */
export interface AgentStep {
  id: string;
  at: string;                     // ISO timestamp
  kind: 'read' | 'reason' | 'call' | 'validate' | 'error' | 'recover' | 'write' | 'speak';
  label: string;                  // one line, sentence case, present tense
  detail?: string;                // optional second line
  payload?: unknown;              // raw data behind a "view" toggle
  status: 'running' | 'done' | 'failed';
}

export interface ResolvedCodes {
  cptCode: string;
  cptDisplay: string;
  serviceTypeCode: string;        // X12 STC, drives which benefits come back
  validated: boolean;             // true only if $validate-code confirmed it
  validationSource: string;
}

export interface EligibilityResult {
  ok: boolean;
  attempts: EligibilityAttempt[]; // length > 1 means recovery happened
  benefits?: Benefits;            // parsed, only when ok
  raw: unknown;                   // the payer response, shown behind a toggle
}

export interface EligibilityAttempt {
  at: string;
  request: unknown;
  errorCode?: string;
  errorText?: string;
  diagnosis?: string;             // the agent's reading of what went wrong
  correction?: string;            // what it changed before retrying
}

/** What the voice agent is given. Never lets the model recompute a number. */
export interface VoiceBriefing {
  patientFirstName: string;
  serviceDescription: string;
  appointmentDate: string;
  patientResponsibility: number;
  lines: Estimate['lines'];
  explanation: string;            // from /api/explain
  anticipatedQuestions: { q: string; a: string }[];
}

export type { Benefits, Service, Estimate };
```

**Why this shape:** `Estimate['lines']` does triple duty — it renders as the statement, it's what the voice agent explains, and it's the audit trail written to FHIR. `AgentStep[]` likewise renders as the activity log and persists as `Provenance`. One shape, multiple consumers. That is most of the cohesion.

---

## 5. Workstreams

Five streams. A through D are independent once §4 is frozen. E depends only on the types, so it starts immediately with mock data and swaps to real implementations as they land.

### WS-A — Medplum data layer
**Depends on:** nothing. Start immediately.

- Register a Medplum project. Create a ClientApplication for client-credentials auth. Server-side only — no browser login screen, we're not spending demo time on OAuth.
- `scripts/seed.ts` writes the demo cohort (§6) as real FHIR: `Patient`, `Coverage`, `Appointment`, `Organization` for the payer, `Practitioner`, and `ChargeItemDefinition` for pricing.
- Read path: server exposes the seeded cases as `ClearanceCase[]`.
- Write path: after clearance, persist `CoverageEligibilityResponse`, a `Communication` holding the call transcript, and one `Provenance` per `AgentStep`.

**Done when:** the seed script is idempotent, the Medplum web app shows the resources, and a round trip read→write works.

**Watch for:** conditional create keyed on `identifier` (`createResourceIfNoneExist`) rather than search-then-create, or reruns will duplicate everything. Cross-referencing resources need a `transaction` bundle with `urn:uuid` fullUrls, not `batch`.

### WS-B — Stedi eligibility + recovery
**Depends on:** nothing. Start immediately. **This is the critical path — start it first.**

**First task, before anything else:** confirm the account tier. Stedi sandbox accounts are test-mode only; some features need a production account with test mode toggled on. Eligibility works either way, but confirm rather than discover it at T+2:00. If there's a Stedi rep on site, ask.

**Second task:** run a mock eligibility check against each canned payer (Aetna, Cigna, UnitedHealthcare, CMS) and **save every raw response to `/fixtures/`, committed.** Then read them and pick the one with the most demo-friendly benefit structure — ideally an unmet deductible plus coinsurance, which produces the counterintuitive number. Everything downstream develops against these fixtures. Venue wifi will fail at some point today; the fixtures are the insurance policy.

Note: Stedi test mode does not support custom mock data or payer selection, so you get what the canned responses give you. Design the demo around the real numbers rather than wishing for different ones. If no canned payer returns an unmet deductible, fall back to the practice's stored plan data for those fields and label it clearly in the UI as such.

- Read Stedi's eligibility docs and the Medplum Stedi integration docs before implementing. Medplum models this as `CoverageEligibilityRequest` → `CoverageEligibilityResponse`; decide whether to go through Medplum's operation or call Stedi directly and write the FHIR resource yourself. **Direct is likely faster and gives you more control over the retry loop** — but read both first.
- Parse the response into `Benefits`. This is the fiddly part: locate active coverage, network status, copay, coinsurance rate, deductible total and met, out-of-pocket max total and met. Use an LLM call for extraction if hand-parsing is slow, but the output must be a validated `Benefits` object, not prose.
- **Beat B:** Stedi ships a payer option that deliberately fails an eligibility check so you can build recovery against it. Find it in the test-mode docs. Build the loop: catch the error, produce a `diagnosis`, apply a `correction`, retry. Cap at 2 retries. Every attempt lands in `EligibilityAttempt[]` so the UI can show the recovery happening.

**Done when:** `POST /api/eligibility` returns a real `EligibilityResult` with parsed `Benefits`, and the failure path demonstrably recovers.

### WS-C — Code resolution + explanation
**Depends on:** §4 types only.

- `resolveCodes(description)` → propose CPT and X12 service type code via the Anthropic API, then verify the CPT with Medplum's `$validate-code`. If validation fails or is unavailable, return `validated: false` and let the orchestrator halt with a `needs-review` status rather than proceeding on an unverified code. **Showing the system refuse to proceed is a better demo beat than showing it guess.**
- Seed a small allowlist of three or four services with their real codes so the happy path is deterministic. Beat C then demonstrates the guardrail rather than depending on open-ended generation.
- `POST /api/explain` takes an `Estimate` and returns the `explanation` string plus `anticipatedQuestions` for the voice briefing. Constrain the prompt hard: it explains numbers it is given, it never computes or restates a number that isn't in `lines`, it uses no jargon, it stays under 60 words for the opening.

**Done when:** a `VoiceBriefing` can be assembled end to end from an `Estimate`.

### WS-D — Voice
**Depends on:** §4 types only. Develop against a hardcoded `VoiceBriefing`.

- **Read Deepgram's current Voice Agent documentation before implementing.** The API has moved; do not build from memory.
- Browser-based, not telephony. Mic in, TTS out, over a WebSocket from the client. The server issues an ephemeral token via `GET /api/deepgram-token` — the Deepgram key never reaches the browser.
- Give the agent exactly one tool: `getEstimate(caseId)` returning the `VoiceBriefing`. The agent reads our number. It does not produce one.
- System prompt constraints: warm, brief, plain language. Never says a dollar figure not present in the briefing. If asked something it can't answer, offers to have a person follow up. Opens by confirming it's speaking to the right person.
- Stream the transcript into the UI as it happens, and append `AgentStep`s of kind `speak`.

**Done when:** you can hold a 30-second conversation and the transcript renders live.

**Fallback if this fights you:** TTS-only — the agent speaks the explanation and doesn't listen. Still Deepgram, still demos, roughly 15 minutes of work. Decide by T+2:40.

### WS-E — The cockpit UI
**Depends on:** §4 types only. Start immediately with mock data.

Build all five states with hardcoded data first, clicking through end to end. Then swap in real implementations one at a time. From the moment the fake path works you always have something demoable, and every swap is a strict upgrade.

See §11 for design direction and §12 for the state spec.

---

## 6. Demo cohort

Three patients. Seed all three; the queue looks alive rather than staged.

**Priya S. — the hero case.** Diagnostic colonoscopy Thursday. Deductible partially met, coinsurance plan. Produces the counterintuitive number. This is the case the operator clicks.

**Marcus O. — the fast case.** Standard office visit, copay-based plan. Clears in seconds to $30. Demonstrates the engine handling a completely different benefit structure — same code, wildly different answer. Run this one first in the demo as a warmup, or let it be visibly already-cleared in the queue.

**Dana R. — the recovery case.** Routed to the deliberately-failing payer. Shows Beat B. If the demo is running long, this one gets skipped; if it's running short, it's the encore.

**Pricing.** A 271 tells you the patient's *benefits*. It does **not** tell you the *allowed amount* — the negotiated rate for that procedure at that practice, which comes from the payer contract we don't have. Do not paper over this. Seed `ChargeItemDefinition` resources priced off the public CMS physician fee schedule, and surface a line in the UI naming that as the estimate basis. Judges who know healthcare will check whether we noticed. Noticing is worth more than hiding.

Include a short, accurate disclosure in the statement panel — that this is an estimate based on benefits as of today and the practice's standard rate, and actual cost may vary. It's five minutes and it's what a real product would have to say.

---

## 7. Design direction

The failure mode here is generic healthcare SaaS: rounded cards, insurance blue, drop shadows, a friendly sans. Everyone else will ship that. We are not going to.

**The subject's own world is the source.** This product lives in the vernacular of itemized statements, explanations of benefits, and ledgers. Tabular figures. Hairline rules. Right-aligned money. Institutional but not cold.

**Palette** — cool paper and ink, one structural accent, one alert. No blue.

```css
--paper:   #FBFBF9;   /* cool off-white, not cream */
--surface: #F2F2EF;   /* recessed panels */
--ink:     #14161A;   /* near-black, slightly cool */
--muted:   #6E6F73;   /* secondary text, timestamps */
--rule:    #DEDDD8;   /* hairlines — used constantly */
--pine:    #2F4B3F;   /* structural accent: headers, active states */
--brick:   #9B2C2C;   /* reserved for warnings only */
```

**Type** — one family, three roles. IBM Plex: institutional heritage, humane, and nobody's default.

- `IBM Plex Sans` 400/500/600 for interface text
- `IBM Plex Mono` for every number, timestamp, and code, with `font-variant-numeric: tabular-nums`
- Sentence case everywhere. No title case, no all-caps except a single 11px tracked label per column header.

**The signature element:** the estimate panel is built as an actual itemized statement. Hairline rules between lines, labels left, figures right-aligned in tabular mono, each line appearing as it's computed, and the final patient-responsibility figure set very large in mono with a rule above it. It should look like something you'd receive in the mail, not like a dashboard card.

Second-order: the activity column reads as a timestamped log — mono timestamps in `--muted`, sentence-case labels in `--ink`, a thin left rule connecting the steps. Derived from audit logs, which is exactly what it is.

**Restraint.** Those two treatments are where the boldness goes. Everything else stays quiet: no shadows, no gradients, no rounded corners above 4px, no icons except a single status glyph per queue row. Motion is limited to lines appearing in sequence as they compute — no page transitions, no hover flourishes.

**Copy.** Write from the patient's and operator's side. "Applied to deductible," not "Deductible accumulator delta." Buttons name what happens: "Run clearance," and the resulting state says "Cleared." Errors state what went wrong and what the system did about it — they don't apologize and they aren't vague.

---

## 8. UI spec

**One screen. Three columns. No navigation during the demo.**

```
┌──────────────┬─────────────────────────┬──────────────────────┐
│ CLEARANCE    │ AGENT ACTIVITY          │ ESTIMATE             │
│ QUEUE        │                         │                      │
│              │ 14:22:01 reads coverage │ Diagnostic colonos.  │
│ ▸ Priya S.   │ 14:22:02 resolves codes │ CPT 45378            │
│   Thu · pend │ 14:22:03 validates CPT  │ ─────────────────    │
│              │ 14:22:04 checks elig.   │ Allowed      1200.00 │
│   Marcus O.  │ 14:22:06 ✕ payer error  │ Deductible   1160.00 │
│   Fri · clrd │ 14:22:07 diagnoses…     │ Coinsurance     8.00 │
│              │ 14:22:08 retries        │ ═════════════════    │
│   Dana R.    │ 14:22:09 ✓ benefits     │ You pay      1168.00 │
│   Fri · pend │ 14:22:10 computes est.  │                      │
│              │ 14:22:11 calls patient  │ [view payer response]│
│              │  ▸ live transcript      │                      │
└──────────────┴─────────────────────────┴──────────────────────┘
```

**Five states**, all built with mock data in the first block of work:

1. **Idle** — queue populated, right two columns empty with a directive empty state ("Select a case to run clearance"), not a shrug.
2. **Running** — steps stream into the activity column. Never a spinner for more than two seconds without the text changing.
3. **Recovering** — a failed step renders in `--brick` with the error, immediately followed by the diagnosis and correction steps. This should read as the system working, not as breakage.
4. **Estimated** — statement lines appear in sequence, roughly 200ms apart, total last.
5. **On call** — voice panel active, transcript streaming, statement stays visible.

**The credibility toggle:** a "view payer response" control on the statement panel revealing the raw 271. Ten minutes of work, and it's the cheapest possible proof we didn't fake the data. Do not skip it.

---

## 9. External API notes

**Anthropic API.** Used in three places: benefits extraction from the 271 (if hand-parsing is too slow), code proposal, and the plain-language explanation. Every one of these has a validated, typed output — never free prose flowing into a number. Model choice and exact parameters: check current docs.

**Stedi.** Test mode, test API key with a `test` prefix. Mock eligibility is free and sends nothing to real payers. There's an MCP server offering payer search, eligibility construction, and error troubleshooting — if it's available on your account tier, wiring it into Claude Code will speed up WS-B considerably. Check whether your tier allows it before spending time on it.

**Deepgram.** $200 in free credits via the hackathon signup. Read the current Voice Agent docs before implementing.

**Medplum.** Hosted, free tier. Client credentials for server-side auth.

---

## 10. CLAUDE.md

Put this at the repo root before starting. It gets re-read every turn, so it survives compaction — which matters over a four-hour session.

```markdown
# Agent rules

## Documentation is the source of truth
Medplum docs are cloned at `medplum-link/packages/docs/docs/`. A `[slug]` maps to that
path + `.md`. Read the relevant doc once before building in an area. Prefer real Medplum
patterns over generic FHIR. If the conversation has been compacted and you can no longer
see a doc's text, re-read it before writing code.

For Stedi and Deepgram, fetch current docs from the web. Do not implement from memory —
these APIs have changed recently.

## Core
FHIR R4 only. Type everything with `@medplum/fhirtypes`. Reuse `@medplum/core` helpers.
Do not invent fields, search params, or operations.

## This project
- `src/shared/types.ts` is a frozen contract. Do not edit it. Flag to the human instead.
- `src/shared/estimate.ts` is written and tested. Do not modify its logic.
- Never let an LLM compute or restate a dollar figure. Models extract and explain;
  TypeScript calculates.

## Common Medplum mistakes
- Idempotent writes: conditional create keyed on `identifier`
  (`createResourceIfNoneExist`), never search-then-create.  [fhir-datastore/working-with-fhir]
- Bundles: entries that cross-reference need `type: transaction` + `urn:uuid` fullUrls,
  not batch.  [fhir-datastore/fhir-batch-requests]
- Files: `createMedia`/`createBinary`/`createAttachment` → `Binary/{id}` url, never
  base64 in `Attachment.data`.  [fhir-datastore/binary-data]
- Access: patient-compartment access comes from a resource's own compartment references,
  and does not propagate through links.  [access/access-policies]
- Codes: agents routinely hallucinate SNOMED/LOINC/ICD-10/CPT. Never invent one, never
  pull one off the open internet. Use a clearly marked placeholder and flag it.
  [terminology/common-terminologies]

Before finishing: re-check against the list above, then run `tsc`.
```

Clone the Medplum repo and symlink it — `ln -s /absolute/path/to/medplum medplum-link` — so agents read real source instead of guessing at FHIR.

---

## 11. Timeline and checkpoints

Times relative to start. Parallel where marked.

| When | Work |
|---|---|
| **T+0:00–0:20** | Repo scaffold, `CLAUDE.md`, Medplum repo cloned and symlinked. Drop in `estimate.ts`, confirm its tests pass. Write `types.ts`. **Freeze contracts.** |
| **T+0:20–0:45** | **Parallel.** WS-B: account tier confirmed, all four canned 271s saved to `/fixtures/`. WS-A: Medplum project + seed script. WS-E: five UI states with mock data. |
| **T+0:45–1:45** | **Parallel.** WS-B: parse to `Benefits`, build recovery loop. WS-C: code resolution + `$validate-code` + explain route. WS-D: voice agent against a hardcoded briefing. WS-E: statement panel and activity log to spec. |
| **T+1:45–2:30** | Integration. Swap mocks for real, one at a time, in order: Stedi → estimate → explain → voice → writeback. Demo must be runnable after every swap. |
| **T+2:30–3:00** | Beat B wired end to end and visible. FHIR writeback confirmed in the Medplum app. Raw-271 toggle. |
| **T+3:00–3:25** | Rehearse the demo out loud twice. Fix only what breaks during rehearsal. Freeze the code. |
| **T+3:25–4:00** | **Record the backup video. Write the submission.** Do not skip the video — a laptop that won't wake up at 6pm has ended better projects than this one. |

**Hard checkpoints.** At each, if the condition isn't met, take the cut:

- **T+1:00** — a real 271 is parsed into `Benefits`. If not: build against fixtures only and stop trying to make the live call work in the demo path.
- **T+2:40** — voice holds a conversation. If not: TTS-only.
- **T+3:00** — end-to-end runs without a manual step. If not: run on fixtures and narrate the gaps honestly.

**Pre-decided cuts, in the order they get taken:** Beat C guardrail UI → Dana R. recovery case → live voice conversation → live Stedi call. Decide by the checkpoint, not by feel. Negotiating with yourself at T+3:30 is how projects miss submission.

---

## 12. Definition of done

The build is done when a stranger can watch for ninety seconds and understand both what it does and why it's hard:

- [ ] `estimate.ts` tests pass
- [ ] Real 271 data from Stedi, saved as fixtures and visible behind the UI toggle
- [ ] Real FHIR resources in Medplum, viewable in the Medplum app
- [ ] Estimate math is deterministic and produces the counterintuitive number correctly
- [ ] A failed eligibility check visibly recovers
- [ ] Codes are validated, and unvalidated codes halt the workflow
- [ ] Voice agent speaks a number it was given, never one it computed
- [ ] `Provenance` written for every agent action
- [ ] Backup video recorded
- [ ] Submission form filled

---

## 13. Pitch notes

Three sentences to have ready:

- **What it does:** "Before your appointment, it checks your actual insurance benefits and calls you to tell you what you'll owe."
- **Why it's hard:** "The arithmetic is not 20% of the bill. We don't let a language model do arithmetic about someone's money — the model extracts and explains, TypeScript calculates."
- **Why it's real:** "That's a live payer response, those are real FHIR resources in Medplum, and this is the negotiated-rate gap that every cost estimator has — here's how we're handling it."
