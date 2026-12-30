import { useCallback, useEffect, useState } from "react";
import { HandoverList } from "./components/HandoverList";
import { SourcePanel } from "./components/SourcePanel";
import type {
  HandoverResponse,
  HotelInfo,
  SampleDataset,
} from "./types";

const PRESET_DATES = ["2026-05-29", "2026-05-30"] as const;

export function App() {
  const [sample, setSample] = useState<SampleDataset | null>(null);
  const [morningDate, setMorningDate] = useState<string>("2026-05-30");
  const [hotel, setHotel] = useState<HotelInfo>({
    id: "lumen-sg",
    name: "Lumen Boutique Hotel",
    timezone: "+08:00",
  });
  const [eventsJson, setEventsJson] = useState<string>("[]");
  const [proseText, setProseText] = useState<string>("");
  const [showCustomEditor, setShowCustomEditor] = useState<boolean>(false);

  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [handover, setHandover] = useState<HandoverResponse | null>(null);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [selectedRef, setSelectedRef] = useState<string | null>(null);
  const [lastPayload, setLastPayload] = useState<{
    hotel: HotelInfo;
    events: unknown;
    proseText: string;
    morningDate: string;
  } | null>(null);

  const runHandover = useCallback(
    async (payload: {
      hotel: HotelInfo;
      events: unknown;
      proseText: string;
      morningDate: string;
    }) => {
      setLoading(true);
      setError(null);
      setLastPayload(payload);
      try {
        const res = await fetch("/handover", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = (await res.json().catch(() => null)) as
          | HandoverResponse
          | { error?: string; code?: string; details?: string[] }
          | null;

        if (!res.ok) {
          const errObj = data as {
            error?: string;
            code?: string;
            details?: string[];
          } | null;
          const detailText =
            errObj?.details && errObj.details.length > 0
              ? ` (${errObj.details.join("; ")})`
              : "";
          throw new Error(
            `${errObj?.error ?? `Request failed with HTTP ${res.status}`}${detailText}`,
          );
        }

        const result = data as HandoverResponse;
        setHandover(result);
        if (result.items.length > 0) {
          setSelectedIndex(0);
          setSelectedRef(result.items[0]?.refs[0] ?? null);
        } else {
          setSelectedIndex(null);
          setSelectedRef(null);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  // Initial load: fetch sample data once, then generate default 2026-05-30 handover via POST /handover
  useEffect(() => {
    let active = true;
    async function init() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch("/api/sample");
        if (!res.ok) {
          throw new Error(`Failed to load sample dataset (HTTP ${res.status})`);
        }
        const data = (await res.json()) as SampleDataset;
        if (!active) return;
        setSample(data);
        setHotel(data.hotel);
        setEventsJson(JSON.stringify(data.events, null, 2));
        setProseText(data.proseText);
        setMorningDate(data.defaultMorningDate);
        await runHandover({
          hotel: data.hotel,
          events: data.events,
          proseText: data.proseText,
          morningDate: data.defaultMorningDate,
        });
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [runHandover]);

  const handleGenerate = (overrideDate?: string) => {
    const targetDate = overrideDate ?? morningDate;
    let parsedEvents: unknown;
    try {
      parsedEvents = JSON.parse(eventsJson);
    } catch (err) {
      setError(
        `Invalid events JSON in editor: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }
    void runHandover({
      hotel,
      events: parsedEvents,
      proseText,
      morningDate: targetDate,
    });
  };

  const handlePresetDate = (date: string) => {
    setMorningDate(date);
    handleGenerate(date);
  };

  const handleLoadEmptyFeed = () => {
    setEventsJson("[]");
    setProseText("");
    void runHandover({
      hotel,
      events: [],
      proseText: "",
      morningDate,
    });
  };

  const handleResetSample = () => {
    if (!sample) return;
    setHotel(sample.hotel);
    setEventsJson(JSON.stringify(sample.events, null, 2));
    setProseText(sample.proseText);
    setMorningDate(sample.defaultMorningDate);
    void runHandover({
      hotel: sample.hotel,
      events: sample.events,
      proseText: sample.proseText,
      morningDate: sample.defaultMorningDate,
    });
  };

  const actCount =
    handover?.items.filter((i) => i.priority === "act").length ?? 0;
  const pendingCount =
    handover?.items.filter((i) => i.priority === "pending").length ?? 0;
  const fyiCount =
    handover?.items.filter((i) => i.priority === "fyi").length ?? 0;
  const warnCount = handover?.warnings.length ?? 0;

  const selectedItem =
    handover && selectedIndex !== null
      ? (handover.items[selectedIndex] ?? null)
      : null;

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="brand-block">
          <h1>Night-Shift Handover</h1>
          <p className="brand-meta">
            {hotel.name} · Shift cutoff <strong>07:00 ({hotel.timezone})</strong>
          </p>
        </div>

        <div className="controls-row">
          <div className="preset-group" role="group" aria-label="Preset mornings">
            {PRESET_DATES.map((d) => (
              <button
                key={d}
                type="button"
                className={`btn${morningDate === d ? " btn-primary" : ""}`}
                disabled={loading}
                onClick={() => handlePresetDate(d)}
              >
                {d}
              </button>
            ))}
          </div>

          <label className="date-picker-label">
            <span>Morning Date</span>
            <input
              type="date"
              value={morningDate}
              disabled={loading}
              onChange={(e) => setMorningDate(e.target.value)}
            />
          </label>

          <button
            type="button"
            className="btn btn-primary"
            disabled={loading}
            onClick={() => handleGenerate()}
          >
            {loading ? "Generating..." : "Generate"}
          </button>

          <button
            type="button"
            className="btn"
            disabled={loading}
            onClick={handleLoadEmptyFeed}
          >
            Empty Feed
          </button>

          <button
            type="button"
            className="btn"
            onClick={() => setShowCustomEditor((prev) => !prev)}
          >
            {showCustomEditor ? "Hide Custom Input" : "Custom Input"}
          </button>
        </div>
      </header>

      {showCustomEditor && (
        <section className="custom-editor">
          <div className="custom-editor-header">
            <h2>Custom Payload Input (Unseen Logs / XSS Verification)</h2>
            <button
              type="button"
              className="btn btn-small"
              disabled={!sample || loading}
              onClick={handleResetSample}
            >
              Reset to Sample Data
            </button>
          </div>
          <div className="editor-grid">
            <label>
              <span>Hotel Timezone (e.g. +08:00 or Asia/Singapore)</span>
              <input
                type="text"
                value={hotel.timezone}
                onChange={(e) =>
                  setHotel((prev) => ({ ...prev, timezone: e.target.value }))
                }
              />
            </label>
            <label>
              <span>Hotel Name</span>
              <input
                type="text"
                value={hotel.name}
                onChange={(e) =>
                  setHotel((prev) => ({ ...prev, name: e.target.value }))
                }
              />
            </label>
          </div>
          <div className="editor-grid">
            <label>
              <span>Structured Events (JSON array)</span>
              <textarea
                rows={8}
                value={eventsJson}
                onChange={(e) => setEventsJson(e.target.value)}
                spellCheck={false}
              />
            </label>
            <label>
              <span>Free-Text Night Log (proseText)</span>
              <textarea
                rows={8}
                value={proseText}
                onChange={(e) => setProseText(e.target.value)}
              />
            </label>
          </div>
        </section>
      )}

      {loading && (
        <div className="status-banner status-loading" role="status">
          Generating grounded 07:00 handover for <strong>{morningDate}</strong>
          ...
        </div>
      )}

      {error && (
        <div className="status-banner status-error" role="alert">
          <div>
            <strong>Handover failed:</strong> {error}
          </div>
          <button
            type="button"
            className="btn btn-danger"
            disabled={loading}
            onClick={() => {
              if (lastPayload) {
                void runHandover(lastPayload);
              } else {
                handleGenerate();
              }
            }}
          >
            Retry
          </button>
        </div>
      )}

      {handover && (
        <>
          <section className="summary-strip" aria-label="60-second summary">
            <span className="summary-date">
              Morning: <strong>{handover.morningDate}</strong>
            </span>
            <span className="summary-pill pill-act">{actCount} Act Now</span>
            <span className="summary-pill pill-pending">
              {pendingCount} Pending
            </span>
            <span className="summary-pill pill-fyi">{fyiCount} FYI</span>
            <span className="summary-pill pill-warn">
              {warnCount} Warning{warnCount === 1 ? "" : "s"}
            </span>
          </section>

          {handover.warnings.length > 0 && (
            <section className="warnings-banner" role="status">
              <strong>Warnings ({handover.warnings.length}):</strong>
              <ul>
                {handover.warnings.map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            </section>
          )}

          <main className="main-grid">
            <HandoverList
              items={handover.items}
              selectedIndex={selectedIndex}
              selectedRef={selectedRef}
              onSelectItem={(idx, refId) => {
                setSelectedIndex(idx);
                setSelectedRef(
                  refId ?? handover.items[idx]?.refs[0] ?? null,
                );
              }}
            />

            <SourcePanel
              selectedItem={selectedItem}
              selectedRef={selectedRef}
              sources={handover.sources}
              onSelectRef={(refId) => setSelectedRef(refId)}
            />
          </main>
        </>
      )}
    </div>
  );
}
