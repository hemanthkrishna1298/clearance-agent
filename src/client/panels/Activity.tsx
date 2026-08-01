import { useEffect, useRef } from 'react';
import type { AgentStep } from '../../shared/types';
import type { RunState } from '../App';
import { VoicePanel } from './VoicePanel';
import { CallPrep } from './CallPrep';

function marker(step: AgentStep): { glyph: string; tone: string } {
  if (step.status === 'failed') return { glyph: '✕', tone: 'text-brick' };
  if (step.status === 'running') return { glyph: '▸', tone: 'text-pine' };
  switch (step.kind) {
    case 'error':
      return { glyph: '✕', tone: 'text-brick' };
    case 'recover':
      return { glyph: '↻', tone: 'text-pine' };
    case 'validate':
      return { glyph: '✓', tone: 'text-pine' };
    case 'speak':
      return { glyph: '▸', tone: 'text-ink' };
    default:
      return { glyph: '·', tone: 'text-ink' };
  }
}

function ts(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-US', { hour12: false });
}

export function Activity({ run, patientName }: { run: RunState; patientName?: string }) {
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [run.steps, run.transcript.length]);

  return (
    <section className="flex min-h-0 flex-col border-r border-rule">
      <div className="border-b border-rule px-4 py-2.5">
        <span className="col-label">Agent activity</span>
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {run.steps.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            <p className="max-w-56 text-center text-[13px] leading-relaxed text-muted">
              Select a case to run clearance. Every agent action will be logged here.
            </p>
          </div>
        ) : (
          <ol className="ml-1 border-l border-rule">
            {run.steps.map((step) => {
              const m = marker(step);
              const failedTone = step.status === 'failed' || step.kind === 'error';
              return (
                <li key={step.id} className="animate-line-in relative py-1.5 pl-4">
                  <span className={`figures absolute -left-[4.5px] top-[9px] bg-paper text-[11px] leading-none ${m.tone}`}>
                    {m.glyph}
                  </span>
                  <div className="flex items-baseline gap-3">
                    <span className="figures shrink-0 text-[11px] text-muted">{ts(step.at)}</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className={`text-[13px] ${failedTone ? 'text-brick' : 'text-ink'}`}>
                          {step.label}
                          {step.status === 'running' && <span className="animate-blink text-pine">▍</span>}
                        </span>
                        {run.sources[step.id] && (
                          <span className="figures shrink-0 text-[10px] text-muted">{run.sources[step.id]}</span>
                        )}
                      </div>
                      {step.detail && <div className="mt-0.5 text-[12px] leading-snug text-muted">{step.detail}</div>}
                      {step.payload != null && (
                        <details className="mt-1">
                          <summary className="figures inline cursor-pointer list-none text-[11px] text-muted underline decoration-dotted underline-offset-2 hover:text-ink">
                            view
                          </summary>
                          <pre className="figures mt-1 max-h-44 overflow-auto border border-rule bg-surface p-2 text-[11px] leading-relaxed">
                            {JSON.stringify(step.payload, null, 2)}
                          </pre>
                        </details>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
      {run.phase === 'review' && run.briefing ? (
        <CallPrep briefing={run.briefing} opening={run.opening ?? ''} />
      ) : (
        (run.phase === 'on-call' || run.transcript.length > 0) && (
          <VoicePanel transcript={run.transcript} live={run.phase === 'on-call'} patientName={patientName} />
        )
      )}
    </section>
  );
}
