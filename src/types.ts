export interface HotelInfo {
  id: string;
  name: string;
  timezone: string;
  [key: string]: unknown;
}

export interface FrontDeskEvent {
  id: string;
  timestamp: string;
  type: string;
  room?: string | null;
  guest?: string | null;
  description: string;
  status: string;
  [key: string]: unknown;
}

export interface HandoverRequest {
  hotel: HotelInfo;
  events: FrontDeskEvent[];
  proseText: string;
  morningDate: string;
}

export type Priority = "act" | "pending" | "fyi";

export type ItemState =
  | "still_open"
  | "newly_resolved"
  | "new_tonight"
  | "resolved_earlier";

export interface HandoverItem {
  text: string;
  priority: Priority;
  state: ItemState;
  refs: string[];
}

export interface SourceEntry {
  text: string;
  kind?: "event" | "prose";
  timestamp?: string;
  room?: string | null;
  guest?: string | null;
  status?: string;
  section?: string;
}

export interface HandoverResponse {
  morningDate: string;
  items: HandoverItem[];
  sources: Record<string, SourceEntry>;
  warnings: string[];
}

export type ShiftWindow = "THIS_SHIFT" | "PRIOR_NIGHT" | "UNKNOWN";

export interface NormalizedEvent {
  event: FrontDeskEvent;
  sourceId: string;
  timestampMs: number;
  window: "THIS_SHIFT" | "PRIOR_NIGHT";
  hasPostMidnightRelativeDate: boolean;
}

export interface ProseChunk {
  id: string;
  text: string;
  sectionHeader: string | null;
  inferredMorningDate: string | null;
  window: ShiftWindow;
}

export interface PreprocessedInput {
  shiftStartIso: string;
  shiftCutoffIso: string;
  shiftStartMs: number;
  shiftCutoffMs: number;
  includedEvents: NormalizedEvent[];
  excludedFutureEventsCount: number;
  proseChunks: ProseChunk[];
  excludedFutureProseCount: number;
  sourceMap: Map<string, SourceEntry>;
}

export interface LlmHandoverDraft {
  items: HandoverItem[];
  warnings: string[];
}

export interface LlmGenerateResult {
  draft: LlmHandoverDraft;
  model: string;
  latencyMs: number;
  retryCount: number;
  fallbackModelUsed: boolean;
}
