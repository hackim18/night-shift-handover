import type { HandoverItem, SourceEntry } from "../types";

interface SourcePanelProps {
  selectedItem: HandoverItem | null;
  selectedRef: string | null;
  sources: Record<string, SourceEntry>;
  onSelectRef: (refId: string) => void;
}

export function SourcePanel({
  selectedItem,
  selectedRef,
  sources,
  onSelectRef,
}: SourcePanelProps) {
  if (!selectedItem) {
    return (
      <aside className="source-panel">
        <div className="source-panel-header">
          <h2>Source Evidence</h2>
        </div>
        <p className="source-empty">
          Select any handover item or source chip to inspect the exact verbatim
          event description or relief-staff log excerpt behind it.
        </p>
      </aside>
    );
  }

  return (
    <aside className="source-panel">
      <div className="source-panel-header">
        <h2>Source Evidence ({selectedItem.refs.length})</h2>
        <p className="source-panel-caption">
          Verbatim input records — rendered safely as plain text
        </p>
      </div>

      <div className="source-list">
        {selectedItem.refs.map((refId) => {
          const src = sources[refId];
          const isFocused = selectedRef === refId;
          return (
            <article
              key={refId}
              className={`source-card${isFocused ? " is-focused" : ""}`}
              onClick={() => onSelectRef(refId)}
            >
              <div className="source-card-top">
                <code className="source-id">{refId}</code>
                {src?.kind && (
                  <span className={`source-kind kind-${src.kind}`}>
                    {src.kind === "event" ? "Structured Event" : "Prose Log"}
                  </span>
                )}
                {src?.status && (
                  <span className="source-meta-pill">status: {src.status}</span>
                )}
              </div>

              {(src?.timestamp || src?.room || src?.guest || src?.section) && (
                <div className="source-meta">
                  {src.timestamp && <span>Time: {src.timestamp}</span>}
                  {src.room && <span>Room: {src.room}</span>}
                  {src.guest && <span>Guest: {src.guest}</span>}
                  {src.section && <span>Section: {src.section}</span>}
                </div>
              )}

              {/* Rendered strictly as a React text node (never dangerouslySetInnerHTML) to prevent XSS */}
              <pre className="source-text">
                {src ? src.text : "Source entry not found."}
              </pre>
            </article>
          );
        })}
      </div>
    </aside>
  );
}
