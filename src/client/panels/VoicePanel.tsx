import { useEffect, useRef } from 'react';
import { endActiveCall } from '../orchestrator';
import type { TranscriptEntry } from '../orchestrator';

export function VoicePanel({
  transcript,
  live,
  patientName,
}: {
  transcript: TranscriptEntry[];
  live: boolean;
  patientName?: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [transcript.length]);

  return (
    <div className="max-h-72 shrink-0 border-t border-rule bg-surface/50">
      <div className="flex items-center justify-between border-b border-rule px-4 py-2">
        <span className="col-label">Call</span>
        <span className="flex items-center gap-3">
          <span className={`figures text-[11px] ${live ? 'text-pine' : 'text-muted'}`}>
            {live ? `● live — ${patientName ?? 'patient'}` : 'call ended'}
          </span>
          {live && (
            <button
              onClick={endActiveCall}
              className="border border-rule bg-paper px-2 py-0.5 text-[11px] text-ink transition-colors hover:border-brick hover:text-brick"
            >
              End call
            </button>
          )}
        </span>
      </div>
      <div ref={scroller} className="max-h-56 overflow-y-auto px-4 py-2">
        {transcript.map((t, i) => (
          <div key={i} className="animate-line-in py-1">
            <span className={`figures text-[11px] ${t.speaker === 'agent' ? 'text-pine' : 'text-muted'}`}>
              {t.speaker === 'agent' ? 'agent' : 'patient'}
            </span>
            <p className="mt-0.5 text-[13px] leading-snug">{t.text}</p>
          </div>
        ))}
        {live && transcript.length === 0 && <p className="py-2 text-[12px] text-muted">Dialing…</p>}
      </div>
    </div>
  );
}
