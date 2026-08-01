import type { ClearanceCase } from '../../shared/types';

const STATUS: Record<ClearanceCase['status'], { glyph: string; word: string; tone: string }> = {
  pending: { glyph: '○', word: 'pending', tone: 'text-muted' },
  running: { glyph: '▸', word: 'running', tone: 'text-pine' },
  cleared: { glyph: '●', word: 'cleared', tone: 'text-pine' },
  'needs-review': { glyph: '!', word: 'needs review', tone: 'text-brick' },
};

function apptDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

export function Queue({
  cases,
  selectedId,
  busy,
  onSelect,
}: {
  cases: ClearanceCase[];
  selectedId: string | null;
  busy: boolean;
  onSelect: (c: ClearanceCase) => void;
}) {
  return (
    <section className="flex min-h-0 flex-col border-r border-rule">
      <div className="border-b border-rule px-4 py-2.5">
        <span className="col-label">Clearance queue</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {cases.map((c) => {
          const st = STATUS[c.status];
          const selected = c.id === selectedId;
          return (
            <button
              key={c.id}
              onClick={() => onSelect(c)}
              disabled={busy && !selected}
              className={`block w-full border-b border-l-2 border-b-rule px-4 py-3 text-left transition-colors duration-150 ${
                selected ? 'border-l-pine bg-surface' : 'border-l-transparent hover:bg-surface/60'
              } ${busy && !selected ? 'opacity-50' : ''}`}
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[13px] font-medium">{c.patientName}</span>
                <span className={`figures text-[11px] ${st.tone}`}>
                  {st.glyph} {st.word}
                </span>
              </div>
              <div className="mt-0.5 text-[12px] text-muted">{c.serviceDescription}</div>
              <div className="figures mt-1 text-[11px] text-muted">
                {apptDay(c.appointmentDate)} · {c.payerName}
              </div>
            </button>
          );
        })}
      </div>
      <div className="border-t border-rule px-4 py-2 text-[11px] text-muted">
        Select a case to run clearance
      </div>
    </section>
  );
}
