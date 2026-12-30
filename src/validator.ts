import { z } from "zod";
import type { HandoverRequest } from "./types.js";

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const OFFSET_RE = /^([+-])(\d{2}):(\d{2})$/;
const ISO_TS_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

export function isRealCalendarDate(
  year: number,
  month: number,
  day: number,
): boolean {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day)
  ) {
    return false;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

export function isValidMorningDate(value: string): boolean {
  const match = DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return isRealCalendarDate(year, month, day);
}

export function parseOffsetMinutes(tz: string): number | null {
  if (tz === "Z") return 0;
  const match = OFFSET_RE.exec(tz);
  if (!match) return null;
  const sign = match[1] === "-" ? -1 : 1;
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  if (minutes > 59) return null;
  const total = sign * (hours * 60 + minutes);
  // Valid UTC offsets span -12:00 through +14:00
  if (total < -12 * 60 || total > 14 * 60) return null;
  return total;
}

export function isValidIanaTimezone(tz: string): boolean {
  if (!tz || tz.includes(" ") || /^[+-]?\d/.test(tz)) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function isValidTimezone(tz: string): boolean {
  return parseOffsetMinutes(tz) !== null || isValidIanaTimezone(tz);
}

export function isValidIsoTimestamp(value: string): boolean {
  const match = ISO_TS_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const tz = match[8];
  if (!tz) return false;

  if (!isRealCalendarDate(year, month, day)) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  if (parseOffsetMinutes(tz) === null) return false;
  return !Number.isNaN(Date.parse(value));
}

const hotelSchema = z
  .object({
    id: z.string().trim().min(1, "hotel.id must be a non-empty string"),
    name: z.string().trim().min(1, "hotel.name must be a non-empty string"),
    timezone: z
      .string()
      .trim()
      .refine(
        isValidTimezone,
        "hotel.timezone must be a valid UTC offset (e.g. +08:00, Z) or IANA timezone (e.g. Asia/Singapore)",
      ),
  })
  .passthrough();

const eventSchema = z
  .object({
    id: z.string().trim().min(1, "event.id must be a non-empty string"),
    timestamp: z
      .string()
      .refine(
        isValidIsoTimestamp,
        "event.timestamp must be a valid ISO-8601 timestamp with timezone offset and real calendar date",
      ),
    type: z.string().trim().min(1, "event.type must be a non-empty string"),
    room: z.string().nullable().optional(),
    guest: z.string().nullable().optional(),
    description: z.string(),
    status: z.string().trim().min(1, "event.status must be a non-empty string"),
  })
  .passthrough();

const handoverRequestSchema = z
  .object({
    hotel: hotelSchema,
    events: z.array(eventSchema),
    proseText: z.string(),
    morningDate: z
      .string()
      .refine(
        isValidMorningDate,
        "morningDate must be a valid calendar date in YYYY-MM-DD format",
      ),
  })
  .passthrough();

export type ValidationResult =
  | { ok: true; data: HandoverRequest }
  | { ok: false; details: string[] };

export function validateHandoverRequest(body: unknown): ValidationResult {
  const parsed = handoverRequestSchema.safeParse(body);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "body";
      return `${path}: ${issue.message}`;
    });
    return { ok: false, details };
  }
  return { ok: true, data: parsed.data as HandoverRequest };
}
