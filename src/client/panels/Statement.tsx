import { useEffect, useState } from 'react';
import type { EstimateLine } from '../../shared/estimate';
import type { RunState } from '../App';

function money(n: number): string {
  const sign = n < 0 ? '−' : '';
  return `${sign}${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** The benefits the calculation rests on — an EOB states its basis. */
function planBasis(est: NonNullable<RunState['estimate']>): string {
  const b = est.benefits;
  const parts: string[] = [];
  if (b.deductibleTotal != null && b.deductibleTotal > 0)
    parts.push(`deductible $${money(b.deductibleTotal)} · $${money(b.deductibleMet ?? 0)} met`);
  if (b.coinsuranceRate != null) parts.push(`then ${Math.round(b.coinsuranceRate * 100)}% coinsurance`);
  if (b.copay != null) parts.push(`$${money(b.copay)} copay`);
  if (b.oopMaxTotal != null) parts.push(`OOP max $${money(b.oopMaxTotal)}`);
  return parts.join(' · ');
}

function Line({ line }: { line: EstimateLine }) {
  return (
    <div className="animate-line-in flex items-baseline justify-between gap-4 border-b border-rule py-2.5">
      <div className="min-w-0">
        <div className={`text-[13px] ${line.kind === 'cap' ? 'text-pine' : 'text-ink'}`}>{line.label}</div>
        {line.note && <div className="mt-0.5 text-[11px] leading-snug text-muted">{line.note}</div>}
      </div>
      <span className="figures shrink-0 text-[13px]">{money(line.amount)}</span>
    </div>
  );
}

export function Statement({ run }: { run: RunState }) {
  const est = run.estimate;
  const [shown, setShown] = useState(0);

  useEffect(() => {
    setShown(0);
    if (!est) return;
    const iv = setInterval(() => {
      setShown((s) => {
        if (s >= est.lines.length) {
          clearInterval(iv);
          return s;
        }
        return s + 1;
      });
    }, 220);
    return () => clearInterval(iv);
  }, [est]);

  const body = est?.lines.filter((l) => l.kind !== 'total') ?? [];
  const total = est?.lines.find((l) => l.kind === 'total');
  const bodyShown = Math.min(shown, body.length);
  const totalShown = est != null && shown >= est.lines.length;

  return (
    <section className="flex min-h-0 flex-col">
      <div className="border-b border-rule px-4 py-2.5">
        <span className="col-label">Estimate</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {!est ? (
          <div className="flex h-full items-center justify-center">
            <p className="max-w-56 text-center text-[13px] leading-relaxed text-muted">
              The estimate assembles here, line by line, as clearance runs.
            </p>
          </div>
        ) : (
          <div>
            <div className="pb-3">
              <h2 className="text-[15px] font-medium tracking-[-0.01em]">{est.service.description}</h2>
              <div className="figures mt-1 text-[11px] text-muted">
                CPT {est.service.cptCode} · {est.benefits.payerName} ·{' '}
                {est.benefits.networkStatus === 'in-network' ? 'in network' : est.benefits.networkStatus}
              </div>
              <div className="figures mt-1 text-[11px] text-muted">{planBasis(est)}</div>
            </div>

            <div className="border-t border-rule">
              {body.slice(0, bodyShown).map((line) => (
                <Line key={line.key} line={line} />
              ))}
            </div>

            {totalShown && total && (
              <div className="animate-line-in mt-3 border-t-[3px] border-double border-ink pt-3">
                <div className="flex items-baseline justify-between gap-4">
                  <span className="text-[13px] font-medium">{total.label}</span>
                  <span className="figures text-[30px] font-medium leading-none tracking-[-0.01em]">
                    ${money(total.amount)}
                  </span>
                </div>
              </div>
            )}

            {totalShown && (
              <>
                <p className="mt-4 text-[11px] leading-snug text-muted">{est.disclosure}</p>
                {est.benefits.source !== '271' && (
                  <p className="mt-1 text-[11px] leading-snug text-brick">
                    Some benefit figures come from the practice’s stored plan data, not today’s payer response.
                  </p>
                )}
                {run.payerRaw != null && (
                  <details className="mt-3">
                    <summary className="figures inline cursor-pointer list-none text-[11px] text-muted underline decoration-dotted underline-offset-2 hover:text-ink">
                      view payer response
                    </summary>
                    <pre className="figures mt-2 max-h-64 overflow-auto border border-rule bg-surface p-2 text-[11px] leading-relaxed">
                      {JSON.stringify(run.payerRaw, null, 2)}
                    </pre>
                  </details>
                )}
                {run.record && (
                  <div className="mt-4 border-t border-rule pt-3">
                    <span className="col-label">Clearance record</span>
                    <div className="figures mt-1.5 text-[11px] leading-relaxed text-muted">
                      Cleared{' '}
                      {new Date(run.record.at).toLocaleTimeString('en-US', { hour12: false })} ·{' '}
                      {Math.round(run.record.durationMs / 1000)}s · {run.record.payerRoundTrips} payer round-trip
                      {run.record.payerRoundTrips === 1 ? '' : 's'} · {run.record.created.length} FHIR resources
                    </div>
                    {run.record.created.find((r) => r.startsWith('CoverageEligibilityResponse/')) && (
                      <a
                        href={`https://app.medplum.com/${run.record.created.find((r) => r.startsWith('CoverageEligibilityResponse/'))}`}
                        target="_blank"
                        rel="noreferrer"
                        className="figures mt-1 inline-block text-[11px] text-pine underline decoration-dotted underline-offset-2 hover:text-ink"
                      >
                        open in Medplum ↗
                      </a>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
