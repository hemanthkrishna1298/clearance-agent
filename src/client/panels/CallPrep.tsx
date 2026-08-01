import { useState } from 'react';
import type { VoiceBriefing } from '../../shared/types';
import { submitCallDecision } from '../orchestrator';

/** The operator review gate at the patient-contact boundary. The agent's
 *  prepared briefing is editable; the operator approves the AI call or takes
 *  the call themselves with the briefing as their script. */
export function CallPrep({ briefing, opening }: { briefing: VoiceBriefing; opening: string }) {
  const [openingText, setOpeningText] = useState(opening);
  const [explanation, setExplanation] = useState(briefing.explanation);

  return (
    <div className="max-h-[46%] shrink-0 overflow-y-auto border-t border-rule bg-surface/50">
      <div className="flex items-center justify-between border-b border-rule px-4 py-2">
        <span className="col-label">Call preparation</span>
        <span className="figures text-[11px] text-muted">review before contact</span>
      </div>
      <div className="px-4 py-3">
        <label className="figures text-[11px] text-muted">opening</label>
        <input
          value={openingText}
          onChange={(e) => setOpeningText(e.target.value)}
          className="mt-1 w-full border border-rule bg-paper px-2 py-1.5 text-[13px] leading-snug"
        />
        <label className="figures mt-3 block text-[11px] text-muted">cost explanation</label>
        <textarea
          value={explanation}
          onChange={(e) => setExplanation(e.target.value)}
          rows={3}
          className="mt-1 w-full resize-y border border-rule bg-paper px-2 py-1.5 text-[13px] leading-snug"
        />

        {briefing.anticipatedQuestions.length > 0 && (
          <div className="mt-3">
            <span className="figures text-[11px] text-muted">anticipated questions</span>
            <div className="mt-1 border-t border-rule">
              {briefing.anticipatedQuestions.map((qa, i) => (
                <div key={i} className="border-b border-rule py-1.5">
                  <div className="text-[12px] font-medium">{qa.q}</div>
                  <div className="mt-0.5 text-[12px] leading-snug text-muted">{qa.a}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="mt-3 flex items-center gap-2 pb-1">
          <button
            onClick={() => submitCallDecision({ action: 'approve', opening: openingText, explanation })}
            className="bg-pine px-3 py-1.5 text-[12px] font-medium text-paper transition-colors hover:bg-ink"
          >
            Approve call
          </button>
          <button
            onClick={() => submitCallDecision({ action: 'manual', opening: openingText, explanation })}
            className="border border-rule bg-paper px-3 py-1.5 text-[12px] text-ink transition-colors hover:border-ink"
          >
            Call manually
          </button>
          <span className="figures ml-auto text-[11px] text-muted">
            reads only computed figures
          </span>
        </div>
      </div>
    </div>
  );
}
