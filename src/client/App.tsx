import { useCallback, useEffect, useReducer } from 'react';
import type { AgentStep, ClearanceCase, Estimate, VoiceBriefing } from '../shared/types';
import { MOCK_CASES } from './mock';
import { runClearance } from './orchestrator';
import type { ClearanceRecord, OrchestratorEvent, Phase, TranscriptEntry } from './orchestrator';
import { Queue } from './panels/Queue';
import { Activity } from './panels/Activity';
import { Statement } from './panels/Statement';

export interface RunState {
  steps: AgentStep[];
  /** Source system per step id — rendered as the log's provenance column. */
  sources: Record<string, string>;
  estimate?: Estimate;
  payerRaw?: unknown;
  briefing?: VoiceBriefing;
  opening?: string;
  record?: ClearanceRecord;
  transcript: TranscriptEntry[];
  phase: Phase;
}

interface State {
  cases: ClearanceCase[];
  selectedId: string | null;
  run: RunState;
}

type Action = OrchestratorEvent | { type: 'select'; id: string } | { type: 'cases'; cases: ClearanceCase[] };

const EMPTY_RUN: RunState = { steps: [], sources: {}, transcript: [], phase: 'idle' };

function reducer(state: State, a: Action): State {
  switch (a.type) {
    case 'select':
      return { ...state, selectedId: a.id, run: EMPTY_RUN };
    case 'cases':
      return { ...state, cases: a.cases };
    case 'step':
      return {
        ...state,
        run: {
          ...state.run,
          steps: [...state.run.steps, a.step],
          sources: a.source ? { ...state.run.sources, [a.step.id]: a.source } : state.run.sources,
        },
      };
    case 'step-update':
      return {
        ...state,
        run: { ...state.run, steps: state.run.steps.map((s) => (s.id === a.id ? { ...s, ...a.patch } : s)) },
      };
    case 'estimate':
      return { ...state, run: { ...state.run, estimate: a.estimate } };
    case 'payer-response':
      return { ...state, run: { ...state.run, payerRaw: a.raw } };
    case 'briefing':
      return { ...state, run: { ...state.run, briefing: a.briefing, opening: a.opening } };
    case 'record':
      return { ...state, run: { ...state.run, record: a.record } };
    case 'transcript':
      return { ...state, run: { ...state.run, transcript: [...state.run.transcript, a.entry] } };
    case 'phase':
      return { ...state, run: { ...state.run, phase: a.phase } };
    case 'case-status':
      return { ...state, cases: state.cases.map((c) => (c.id === a.caseId ? { ...c, status: a.status } : c)) };
    default:
      return state;
  }
}

export default function App() {
  const [state, dispatch] = useReducer(reducer, {
    cases: MOCK_CASES,
    selectedId: null,
    run: EMPTY_RUN,
  });

  const busy = state.run.phase !== 'idle' && state.run.phase !== 'done';

  // Swap in the real seeded cohort (real Medplum patient ids for writeback);
  // the hardcoded cases remain the offline fallback.
  useEffect(() => {
    fetch('/api/cases')
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((cases: ClearanceCase[]) => {
        if (Array.isArray(cases) && cases.length > 0) dispatch({ type: 'cases', cases });
      })
      .catch(() => {
        /* offline — keep mock cases */
      });
  }, []);

  const onSelect = useCallback(
    (c: ClearanceCase) => {
      if (busy) return;
      dispatch({ type: 'select', id: c.id });
      void runClearance(c, dispatch);
    },
    [busy]
  );

  const selected = state.cases.find((c) => c.id === state.selectedId);

  return (
    <div className="flex h-screen flex-col">
      <header className="flex h-11 shrink-0 items-center justify-between border-b border-rule px-4">
        <div className="flex items-baseline gap-3">
          <span className="text-[14px] font-semibold tracking-[-0.01em]">Clearance</span>
          <span className="text-[12px] text-muted">Pre-visit financial clearance</span>
        </div>
        <span className="figures text-[11px] text-muted">
          {new Date().toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
        </span>
      </header>
      <div className="grid min-h-0 flex-1 grid-cols-[280px_minmax(0,1fr)_420px]">
        <Queue cases={state.cases} selectedId={state.selectedId} busy={busy} onSelect={onSelect} />
        <Activity run={state.run} patientName={selected?.patientName} />
        <Statement run={state.run} />
      </div>
    </div>
  );
}
