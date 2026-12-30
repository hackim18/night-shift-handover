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

export interface SampleDataset {
  hotel: HotelInfo;
  events: FrontDeskEvent[];
  proseText: string;
  defaultMorningDate: string;
}
