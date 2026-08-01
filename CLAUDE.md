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
  Run its tests with `npm run test:estimate`.
- Never let an LLM compute or restate a dollar figure. Models extract and explain;
  TypeScript calculates.
- Keys live in `.env`, server-side only. Client code never sees a secret.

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
  pull one off the open internet. Use a clearly marked placeholder
  (`CPT_UNKNOWN_<description>`) and flag it.  [terminology/common-terminologies]

## Stedi facts confirmed 2026-08-01
- Test mode: mock eligibility against Aetna, Cigna, UnitedHealthcare, CMS. Sandbox
  accounts are test-mode only — that is sufficient for this project.
- The deliberate-failure payer is "Stedi Agent": fails with AAA error 73
  (Invalid/Missing Subscriber/Insured Name). Used for the recovery demo.
- Test mode does not support custom mock data. Design around the canned numbers.
- MCP server requires a production account — out of scope.

Before finishing: re-check against the list above, then run `npm run typecheck`.
