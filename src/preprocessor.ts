import type {
  HandoverRequest,
  NormalizedEvent,
  PreprocessedInput,
  ProseChunk,
  ShiftWindow,
  SourceEntry,
} from "./types.js";
import { isRealCalendarDate, parseOffsetMinutes } from "./validator.js";

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatDateYmd(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

export function addCalendarDays(ymd: string, deltaDays: number): string {
  const [yStr, mStr, dStr] = ymd.split("-");
  const dt = new Date(
    Date.UTC(Number(yStr), Number(mStr) - 1, Number(dStr) + deltaDays),
  );
  return formatDateYmd(
    dt.getUTCFullYear(),
    dt.getUTCMonth() + 1,
    dt.getUTCDate(),
  );
}

function getIanaParts(epochMs: number, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = fmt.formatToParts(new Date(epochMs));
  const map: Record<string, number> = {};
  for (const p of parts) {
    if (p.type !== "literal") {
      map[p.type] = Number(p.value);
    }
  }
  return {
    year: map.year ?? 0,
    month: map.month ?? 1,
    day: map.day ?? 1,
    hour: map.hour === 24 ? 0 : (map.hour ?? 0),
    minute: map.minute ?? 0,
    second: map.second ?? 0,
  };
}

export function wallClockToEpochMs(
  ymd: string,
  hour: number,
  minute: number,
  second: number,
  timezone: string,
): number {
  const [yStr, mStr, dStr] = ymd.split("-");
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);

  const offsetMin = parseOffsetMinutes(timezone);
  if (offsetMin !== null) {
    return (
      Date.UTC(year, month - 1, day, hour, minute, second) - offsetMin * 60_000
    );
  }

  // IANA timezone resolution via 2-step fixed-point convergence
  const targetUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  let guess = targetUtc;
  for (let i = 0; i < 3; i += 1) {
    const actual = getIanaParts(guess, timezone);
    const actualAsUtc = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
    );
    const diff = targetUtc - actualAsUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

function inferClosestYear(
  month: number,
  day: number,
  referenceYmd: string,
): number {
  const [refYStr, refMStr, refDStr] = referenceYmd.split("-");
  const refYear = Number(refYStr);
  const refMs = Date.UTC(refYear, Number(refMStr) - 1, Number(refDStr));

  let bestYear = refYear;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const candidateYear of [refYear - 1, refYear, refYear + 1]) {
    if (!isRealCalendarDate(candidateYear, month, day)) continue;
    const candidateMs = Date.UTC(candidateYear, month - 1, day);
    const diff = Math.abs(candidateMs - refMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestYear = candidateYear;
    }
  }
  return bestYear;
}

/**
 * Extracts the shift's morning end date from a prose section header, if present.
 * When a range appears (e.g. "Night of Wed 27 May -> morning Thu 28 May"),
 * uses the last date in the header as the morning date ending that shift.
 */
export function inferSectionMorningDate(
  header: string | null,
  referenceMorningDate: string,
): string | null {
  if (!header) return null;

  // 1. Explicit ISO dates (YYYY-MM-DD)
  const isoMatches = [...header.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)];
  if (isoMatches.length > 0) {
    const last = isoMatches[isoMatches.length - 1];
    if (last) {
      const y = Number(last[1]);
      const m = Number(last[2]);
      const d = Number(last[3]);
      if (isRealCalendarDate(y, m, d)) {
        return formatDateYmd(y, m, d);
      }
    }
  }

  // 2. Day Month [Year] or Month Day[,] [Year]
  const found: Array<{ index: number; ymd: string }> = [];

  const dayMonthRe =
    /\b(\d{1,2})\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+(\d{4}))?\b/gi;
  for (const m of header.matchAll(dayMonthRe)) {
    const day = Number(m[1]);
    const month = MONTH_MAP[(m[2] ?? "").toLowerCase()];
    if (!month) continue;
    const year = m[3]
      ? Number(m[3])
      : inferClosestYear(month, day, referenceMorningDate);
    if (isRealCalendarDate(year, month, day)) {
      found.push({ index: m.index ?? 0, ymd: formatDateYmd(year, month, day) });
    }
  }

  const monthDayRe =
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/gi;
  for (const m of header.matchAll(monthDayRe)) {
    const month = MONTH_MAP[(m[1] ?? "").toLowerCase()];
    const day = Number(m[2]);
    if (!month) continue;
    const year = m[3]
      ? Number(m[3])
      : inferClosestYear(month, day, referenceMorningDate);
    if (isRealCalendarDate(year, month, day)) {
      found.push({ index: m.index ?? 0, ymd: formatDateYmd(year, month, day) });
    }
  }

  if (found.length === 0) return null;
  found.sort((a, b) => a.index - b.index);
  return found[found.length - 1]?.ymd ?? null;
}

function classifyProseWindow(
  inferredMorningDate: string | null,
  requestedMorningDate: string,
): ShiftWindow | "EXCLUDED" {
  if (!inferredMorningDate) return "UNKNOWN";
  if (inferredMorningDate > requestedMorningDate) return "EXCLUDED";
  if (inferredMorningDate === requestedMorningDate) return "THIS_SHIFT";
  return "PRIOR_NIGHT";
}

const HEADING_RE = /^#{1,6}\s+(.+?)\s*$/;
const DIVIDER_RE = /^\s*[-*_]{3,}\s*$/;
const BULLET_START_RE = /^\s*(?:[-*•]|\d+[.)])\s+/;

export function chunkProseText(
  proseText: string,
  requestedMorningDate: string,
): { chunks: ProseChunk[]; excludedFutureCount: number } {
  const normalized = proseText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (normalized.trim() === "") {
    return { chunks: [], excludedFutureCount: 0 };
  }

  const lines = normalized.split("\n");
  let currentSectionHeader: string | null = null;
  let buffer: string[] = [];
  const rawBlocks: Array<{ text: string; sectionHeader: string | null }> = [];

  const flushBuffer = (): void => {
    const joined = buffer.join("\n").trim();
    buffer = [];
    if (joined.length > 0) {
      rawBlocks.push({ text: joined, sectionHeader: currentSectionHeader });
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "") {
      flushBuffer();
      continue;
    }
    if (DIVIDER_RE.test(trimmed)) {
      flushBuffer();
      continue;
    }
    const headingMatch = HEADING_RE.exec(trimmed);
    if (headingMatch) {
      flushBuffer();
      currentSectionHeader = headingMatch[1] ?? trimmed;
      continue;
    }
    if (BULLET_START_RE.test(line)) {
      flushBuffer();
      buffer.push(line);
      continue;
    }
    buffer.push(line);
  }
  flushBuffer();

  const chunks: ProseChunk[] = [];
  let excludedFutureCount = 0;
  let seq = 1;

  for (const block of rawBlocks) {
    const inferredMorningDate = inferSectionMorningDate(
      block.sectionHeader,
      requestedMorningDate,
    );
    const classification = classifyProseWindow(
      inferredMorningDate,
      requestedMorningDate,
    );
    if (classification === "EXCLUDED") {
      excludedFutureCount += 1;
      continue;
    }
    chunks.push({
      id: `prose-${seq}`,
      text: block.text,
      sectionHeader: block.sectionHeader,
      inferredMorningDate,
      window: classification,
    });
    seq += 1;
  }

  return { chunks, excludedFutureCount };
}

const POST_MIDNIGHT_RELATIVE_RE =
  /\b(tomorrow|tonight|yesterday)\b|明天|昨晚|今晚/i;

function getLocalHourFromTimestamp(
  timestamp: string,
  timestampMs: number,
  hotelTimezone: string,
): number {
  // Prefer the explicit hour in the event's own ISO-8601 timestamp if present
  const m = /T(\d{2}):\d{2}:\d{2}/.exec(timestamp);
  if (m) return Number(m[1]);
  const offsetMin = parseOffsetMinutes(hotelTimezone);
  if (offsetMin !== null) {
    return new Date(timestampMs + offsetMin * 60_000).getUTCHours();
  }
  return getIanaParts(timestampMs, hotelTimezone).hour;
}

export function preprocessHandoverInput(
  request: HandoverRequest,
): PreprocessedInput {
  const { hotel, events, proseText, morningDate } = request;
  const priorMorningDate = addCalendarDays(morningDate, -1);

  const shiftCutoffMs = wallClockToEpochMs(
    morningDate,
    7,
    0,
    0,
    hotel.timezone,
  );
  const shiftStartMs = wallClockToEpochMs(
    priorMorningDate,
    7,
    0,
    0,
    hotel.timezone,
  );

  // Deduplicate event IDs defensively so no source entry is silently overwritten
  const seenIds = new Map<string, number>();
  const indexed = events.map((event, index) => {
    const count = seenIds.get(event.id) ?? 0;
    seenIds.set(event.id, count + 1);
    const sourceId = count === 0 ? event.id : `${event.id}#${count + 1}`;
    return {
      event,
      sourceId,
      index,
      timestampMs: Date.parse(event.timestamp),
    };
  });

  // Sort chronologically by parsed epoch timestamp (never trust array order)
  indexed.sort((a, b) => a.timestampMs - b.timestampMs || a.index - b.index);

  const includedEvents: NormalizedEvent[] = [];
  let excludedFutureEventsCount = 0;
  const sourceMap = new Map<string, SourceEntry>();

  for (const entry of indexed) {
    if (entry.timestampMs > shiftCutoffMs) {
      excludedFutureEventsCount += 1;
      continue;
    }
    const window: "THIS_SHIFT" | "PRIOR_NIGHT" =
      entry.timestampMs > shiftStartMs ? "THIS_SHIFT" : "PRIOR_NIGHT";

    const localHour = getLocalHourFromTimestamp(
      entry.event.timestamp,
      entry.timestampMs,
      hotel.timezone,
    );
    const hasPostMidnightRelativeDate =
      localHour >= 0 &&
      localHour < 7 &&
      POST_MIDNIGHT_RELATIVE_RE.test(entry.event.description);

    includedEvents.push({
      event: entry.event,
      sourceId: entry.sourceId,
      timestampMs: entry.timestampMs,
      window,
      hasPostMidnightRelativeDate,
    });

    sourceMap.set(entry.sourceId, {
      text: entry.event.description,
      kind: "event",
      timestamp: entry.event.timestamp,
      room: entry.event.room ?? null,
      guest: entry.event.guest ?? null,
      status: entry.event.status,
    });
  }

  const { chunks: proseChunks, excludedFutureCount: excludedFutureProseCount } =
    chunkProseText(proseText, morningDate);

  for (const chunk of proseChunks) {
    sourceMap.set(chunk.id, {
      text: chunk.text,
      kind: "prose",
      section: chunk.sectionHeader ?? undefined,
    });
  }

  return {
    shiftStartIso: new Date(shiftStartMs).toISOString(),
    shiftCutoffIso: new Date(shiftCutoffMs).toISOString(),
    shiftStartMs,
    shiftCutoffMs,
    includedEvents,
    excludedFutureEventsCount,
    proseChunks,
    excludedFutureProseCount,
    sourceMap,
  };
}
