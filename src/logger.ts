export interface StructuredLogEntry {
  level: "info" | "warn" | "error";
  requestId: string;
  hotelId: string;
  morningDate: string;
  httpStatus: number;
  durationMs: number;
  why: string;
  eventCount?: number;
  includedEvents?: number;
  excludedFutureEvents?: number;
  proseChars?: number;
  proseChunks?: number;
  model?: string;
  llmLatencyMs?: number;
  retryCount?: number;
  fallbackModelUsed?: boolean;
  droppedUngroundedCount?: number;
  injectedMissingCount?: number;
  errorCode?: string;
}

export function logStructured(entry: StructuredLogEntry): void {
  const payload = {
    timestamp: new Date().toISOString(),
    ...entry,
  };
  const line = JSON.stringify(payload);
  if (entry.level === "error") {
    console.error(line);
  } else if (entry.level === "warn") {
    console.warn(line);
  } else {
    console.log(line);
  }
}
