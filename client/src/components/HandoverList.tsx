import type { HandoverItem, ItemState, Priority } from "../types";

interface HandoverListProps {
  items: HandoverItem[];
  selectedIndex: number | null;
  selectedRef: string | null;
  onSelectItem: (index: number, refId?: string) => void;
}

const PRIORITY_GROUPS: Array<{
  key: Priority;
  title: string;
  subtitle: string;
}> = [
  {
    key: "act",
    title: "Act Now",
    subtitle: "Immediate 07:00 manager action required",
  },
  {
    key: "pending",
    title: "Pending Follow-Up",
    subtitle: "Needs confirmation, verification, or monitoring",
  },
  {
    key: "fyi",
    title: "FYI & Resolved",
    subtitle: "Context, preventive notes, and closed threads",
  },
];

const STATE_LABELS: Record<ItemState, string> = {
  still_open: "Still Open",
  new_tonight: "New Tonight",
  newly_resolved: "Newly Resolved",
  resolved_earlier: "Resolved Earlier",
};

export function HandoverList({
  items,
  selectedIndex,
  selectedRef,
  onSelectItem,
}: HandoverListProps) {
  if (items.length === 0) {
    return (
      <div className="empty-state">
        No handover items returned for this morning cutoff. Check the warnings
        above or inspect the input payload.
      </div>
    );
  }

  return (
    <div className="handover-groups">
      {PRIORITY_GROUPS.map((group) => {
        const indexed = items
          .map((item, idx) => ({ item, idx }))
          .filter((entry) => entry.item.priority === group.key);

        if (indexed.length === 0) return null;

        return (
          <section
            key={group.key}
            className={`priority-section priority-${group.key}`}
          >
            <header className="section-header">
              <h2>
                {group.title}{" "}
                <span className="section-count">{indexed.length}</span>
              </h2>
              <p className="section-subtitle">{group.subtitle}</p>
            </header>

            <ul className="item-list">
              {indexed.map(({ item, idx }) => {
                const isSelected = selectedIndex === idx;
                const isMuted = item.state === "resolved_earlier";
                return (
                  <li
                    key={`${idx}-${item.refs.join(",")}`}
                    className={`handover-card priority-${item.priority}${isSelected ? " is-selected" : ""}${isMuted ? " is-muted" : ""}`}
                    onClick={() => onSelectItem(idx, item.refs[0])}
                  >
                    <div className="card-meta">
                      <span className={`badge priority-badge-${item.priority}`}>
                        {item.priority.toUpperCase()}
                      </span>
                      <span className={`badge state-badge-${item.state}`}>
                        {STATE_LABELS[item.state]}
                      </span>
                    </div>

                    <p className="card-text">{item.text}</p>

                    <div className="card-refs">
                      <span className="refs-label">Sources:</span>
                      {item.refs.map((refId) => (
                        <button
                          key={refId}
                          type="button"
                          className={`ref-chip${isSelected && selectedRef === refId ? " is-active" : ""}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectItem(idx, refId);
                          }}
                        >
                          {refId}
                        </button>
                      ))}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
