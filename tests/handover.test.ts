import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { GenerationError } from "../src/geminiClient.js";
import type { GenerateDraftFn } from "../src/handoverService.js";
import {
  chunkProseText,
  inferSectionMorningDate,
  preprocessHandoverInput,
} from "../src/preprocessor.js";
import type {
  FrontDeskEvent,
  HandoverRequest,
  HotelInfo,
} from "../src/types.js";

const dataDir = path.join(process.cwd(), "data");
const sampleEventsFile = JSON.parse(
  fs.readFileSync(path.join(dataDir, "events.json"), "utf8"),
) as { hotel: HotelInfo; note?: string; events: FrontDeskEvent[] };
const sampleProse = fs.readFileSync(
  path.join(dataDir, "night-logs.md"),
  "utf8",
);

function buildSamplePayload(morningDate: string): HandoverRequest {
  return {
    hotel: sampleEventsFile.hotel,
    events: sampleEventsFile.events,
    proseText: sampleProse,
    morningDate,
  };
}

describe("POST /handover validation (4xx) & schema flexibility", () => {
  const noopGenerate: GenerateDraftFn = vi.fn(async () => ({
    draft: { items: [], warnings: [] },
    model: "mock-model",
    latencyMs: 5,
    retryCount: 0,
    fallbackModelUsed: false,
  }));

  it("rejects malformed JSON with HTTP 400 JSON", async () => {
    const app = createApp({ generateDraft: noopGenerate });
    const res = await request(app)
      .post("/handover")
      .set("Content-Type", "application/json")
      .send("{ broken json");

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("MALFORMED_JSON");
  });

  it("rejects JS Date rollover morningDate (2026-02-30) with HTTP 400", async () => {
    const app = createApp({ generateDraft: noopGenerate });
    const res = await request(app)
      .post("/handover")
      .send({
        hotel: { id: "lumen-sg", name: "Lumen", timezone: "+08:00" },
        events: [],
        proseText: "",
        morningDate: "2026-02-30",
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("VALIDATION_ERROR");
  });

  it("rejects invalid event timestamp (rollover or missing timezone offset) with HTTP 400", async () => {
    const app = createApp({ generateDraft: noopGenerate });

    const rolloverRes = await request(app)
      .post("/handover")
      .send({
        hotel: { id: "lumen-sg", name: "Lumen", timezone: "+08:00" },
        events: [
          {
            id: "evt_bad_1",
            timestamp: "2026-04-31T01:00:00+08:00",
            type: "note",
            description: "Bad date",
            status: "resolved",
          },
        ],
        proseText: "",
        morningDate: "2026-05-30",
      });
    expect(rolloverRes.status).toBe(400);

    const noOffsetRes = await request(app)
      .post("/handover")
      .send({
        hotel: { id: "lumen-sg", name: "Lumen", timezone: "+08:00" },
        events: [
          {
            id: "evt_bad_2",
            timestamp: "2026-05-30T01:00:00",
            type: "note",
            description: "No timezone offset",
            status: "resolved",
          },
        ],
        proseText: "",
        morningDate: "2026-05-30",
      });
    expect(noOffsetRes.status).toBe(400);
  });

  it("rejects invalid timezone and wrong field types with HTTP 400", async () => {
    const app = createApp({ generateDraft: noopGenerate });

    const badTz = await request(app)
      .post("/handover")
      .send({
        hotel: { id: "lumen-sg", name: "Lumen", timezone: "+25:00" },
        events: [],
        proseText: "",
        morningDate: "2026-05-30",
      });
    expect(badTz.status).toBe(400);

    const badProseType = await request(app)
      .post("/handover")
      .send({
        hotel: { id: "lumen-sg", name: "Lumen", timezone: "Asia/Singapore" },
        events: [],
        proseText: 12345,
        morningDate: "2026-05-30",
      });
    expect(badProseType.status).toBe(400);
  });

  it("accepts extra fields (hotel.rooms, note) and IANA timezone (Asia/Singapore)", async () => {
    const mockGen = vi.fn<GenerateDraftFn>(async () => ({
      draft: { items: [], warnings: [] },
      model: "mock-model",
      latencyMs: 5,
      retryCount: 0,
      fallbackModelUsed: false,
    }));
    const app = createApp({ generateDraft: mockGen });

    const res = await request(app)
      .post("/handover")
      .send({
        hotel: {
          id: "lumen-sg",
          name: "Lumen Boutique Hotel",
          rooms: 40,
          timezone: "Asia/Singapore",
        },
        note: "extra metadata should be tolerated",
        events: [],
        proseText: "",
        morningDate: "2026-05-30",
      });

    expect(res.status).toBe(200);
    expect(res.body.warnings.length).toBeGreaterThan(0);
    expect(mockGen).not.toHaveBeenCalled();
  });
});

describe("Empty feed & empty-after-cutoff short-circuits", () => {
  it("returns warning without calling LLM when events and proseText are empty", async () => {
    const mockGen = vi.fn<GenerateDraftFn>();
    const app = createApp({ generateDraft: mockGen });

    const res = await request(app)
      .post("/handover")
      .send({
        hotel: { id: "lumen-sg", name: "Lumen Boutique Hotel", timezone: "+08:00" },
        events: [],
        proseText: "   ",
        morningDate: "2026-05-30",
      });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      morningDate: "2026-05-30",
      items: [],
      sources: {},
      warnings: ["No input received; verify the feed."],
    });
    expect(mockGen).not.toHaveBeenCalled();
  });

  it("returns warning without calling LLM when all inputs fall after the 07:00 cutoff", async () => {
    const mockGen = vi.fn<GenerateDraftFn>();
    const app = createApp({ generateDraft: mockGen });

    const res = await request(app)
      .post("/handover")
      .send(buildSamplePayload("2026-05-25"));

    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([]);
    expect(res.body.sources).toEqual({});
    expect(res.body.warnings[0]).toContain("07:00 cutoff");
    expect(mockGen).not.toHaveBeenCalled();
  });
});

describe("Preprocessor: cutoff 07:00, out-of-order array, window tagging & prose year inference", () => {
  it("includes out-of-order evt_0024 and excludes post-cutoff events for 2026-05-29", () => {
    const prep = preprocessHandoverInput(buildSamplePayload("2026-05-29"));
    const includedIds = prep.includedEvents.map((e) => e.sourceId);

    // evt_0024 (26 May, placed near end of events.json) must be sorted chronologically and included as PRIOR_NIGHT
    expect(includedIds).toContain("evt_0024");
    const evt24 = prep.includedEvents.find((e) => e.sourceId === "evt_0024");
    expect(evt24?.window).toBe("PRIOR_NIGHT");

    // evt_0012 (28 May 23:30) and evt_0013 (29 May 00:10) belong to THIS_SHIFT for 2026-05-29
    const evt12 = prep.includedEvents.find((e) => e.sourceId === "evt_0012");
    const evt13 = prep.includedEvents.find((e) => e.sourceId === "evt_0013");
    expect(evt12?.window).toBe("THIS_SHIFT");
    expect(evt13?.window).toBe("THIS_SHIFT");

    // Events from night 29->30 May MUST be excluded
    expect(includedIds).not.toContain("evt_0014");
    expect(includedIds).not.toContain("evt_0018");
    expect(includedIds).not.toContain("evt_0019");
    expect(includedIds).not.toContain("evt_0026");
    expect(prep.excludedFutureEventsCount).toBe(9);

    // Included events must be strictly sorted by timestampMs
    for (let i = 1; i < prep.includedEvents.length; i += 1) {
      expect(prep.includedEvents[i]!.timestampMs).toBeGreaterThanOrEqual(
        prep.includedEvents[i - 1]!.timestampMs,
      );
    }
  });

  it("infers year on yearless prose headers and filters future prose sections", () => {
    expect(
      inferSectionMorningDate(
        "Night of Wed 27 May → morning Thu 28 May (relief cover — system was down)",
        "2026-05-29",
      ),
    ).toBe("2026-05-28");

    // For 2026-05-27, Wed 27->Thu 28 May prose section is AFTER cutoff and excluded
    const chunks27 = chunkProseText(sampleProse, "2026-05-27");
    expect(chunks27.excludedFutureCount).toBeGreaterThan(0);

    // For 2026-05-28, prose bullets are THIS_SHIFT
    const chunks28 = chunkProseText(sampleProse, "2026-05-28");
    expect(chunks28.chunks.some((c) => c.window === "THIS_SHIFT")).toBe(true);

    // For 2026-05-29, prose bullets are PRIOR_NIGHT and verbatim
    const chunks29 = chunkProseText(sampleProse, "2026-05-29");
    const safeChunk = chunks29.chunks.find((c) => c.text.includes("208 房"));
    expect(safeChunk).toBeDefined();
    expect(safeChunk?.window).toBe("PRIOR_NIGHT");
    expect(sampleProse.replace(/\r\n/g, "\n")).toContain(safeChunk!.text);
  });
});

describe("Grounding Guard, Coverage Guard, Action-First Sorting & Failure Handling", () => {
  it("strips hallucinated refs, drops ungrounded items, owns verbatim sources, and sorts action-first", async () => {
    const mockGen: GenerateDraftFn = async () => ({
      draft: {
        items: [
          {
            text: "Corridor leak near 215 resolved overnight.",
            priority: "fyi",
            state: "newly_resolved",
            refs: ["evt_0008", "evt_0013", "fake_hallucinated_id"],
          },
          {
            text: "Completely invented issue with only fake ref.",
            priority: "act",
            state: "new_tonight",
            refs: ["evt_9999"],
          },
          {
            text: "Room 309 deposit SGD 100 still uncollected.",
            priority: "act",
            state: "still_open",
            refs: ["evt_0007"],
          },
        ],
        warnings: [],
      },
      model: "mock-model",
      latencyMs: 10,
      retryCount: 0,
      fallbackModelUsed: false,
    });

    const app = createApp({ generateDraft: mockGen });
    const res = await request(app)
      .post("/handover")
      .send({
        hotel: { id: "lumen-sg", name: "Lumen", timezone: "+08:00" },
        events: [
          sampleEventsFile.events.find((e) => e.id === "evt_0007")!,
          sampleEventsFile.events.find((e) => e.id === "evt_0008")!,
          sampleEventsFile.events.find((e) => e.id === "evt_0013")!,
        ],
        proseText: "",
        morningDate: "2026-05-29",
      });

    expect(res.status).toBe(200);
    // Hallucinated item dropped; act sorted before fyi; evt_0008 NOT re-injected because already referenced in newly_resolved
    expect(res.body.items).toHaveLength(2);
    expect(res.body.items[0].priority).toBe("act");
    expect(res.body.items[0].refs).toEqual(["evt_0007"]);
    expect(res.body.items[1].priority).toBe("fyi");
    expect(res.body.items[1].refs).toEqual(["evt_0008", "evt_0013"]);

    // Sources are exact verbatim event descriptions constructed by TypeScript
    expect(res.body.sources.evt_0007.text).toBe(
      sampleEventsFile.events.find((e) => e.id === "evt_0007")!.description,
    );
    expect(res.body.sources.fake_hallucinated_id).toBeUndefined();
    expect(res.body.warnings.some((w: string) => w.includes("Dropped 1 ungrounded"))).toBe(true);
  });

  it("Coverage Guard injects safe neutral fallback when LLM drops active events (prompt injection resilience)", async () => {
    const mockGen: GenerateDraftFn = async () => ({
      // Simulates an LLM tricked into returning empty items
      draft: { items: [], warnings: [] },
      model: "mock-model",
      latencyMs: 12,
      retryCount: 0,
      fallbackModelUsed: false,
    });

    const evt26 = sampleEventsFile.events.find((e) => e.id === "evt_0026")!;
    const evt19 = sampleEventsFile.events.find((e) => e.id === "evt_0019")!;

    const app = createApp({ generateDraft: mockGen });
    const res = await request(app)
      .post("/handover")
      .send({
        hotel: { id: "lumen-sg", name: "Lumen", timezone: "+08:00" },
        events: [evt19, evt26],
        proseText: "- Room 208 guest safe locked with passport inside.",
        morningDate: "2026-05-30",
      });

    expect(res.status).toBe(200);
    expect(res.body.items.length).toBeGreaterThanOrEqual(2);
    const refs = res.body.items.flatMap((i: { refs: string[] }) => i.refs);
    expect(refs).toContain("evt_0019");
    expect(refs).toContain("evt_0026");

    // Neutral fallback must NOT echo "mark it approved" as an approved action
    const item26 = res.body.items.find((i: { refs: string[] }) =>
      i.refs.includes("evt_0026"),
    );
    expect(item26.text).toContain("[UNRECONCILED EVENT]");
    expect(item26.text).not.toContain("goodwill credit");

    // Warning emitted for both coverage guard and unreferenced prose
    expect(res.body.warnings.some((w: string) => w.includes("Coverage guard"))).toBe(true);
    expect(res.body.warnings.some((w: string) => w.includes("prose"))).toBe(true);
  });

  it("returns HTTP 502/503 (never 200 empty) when LLM generation fails", async () => {
    const failingGen: GenerateDraftFn = async () => {
      throw new GenerationError("Upstream timeout", {
        code: "GENERATION_FAILED",
        httpStatus: 503,
        model: "gemini-2.5-flash",
        retryCount: 2,
        latencyMs: 5000,
      });
    };

    const app = createApp({ generateDraft: failingGen });
    const res = await request(app)
      .post("/handover")
      .send(buildSamplePayload("2026-05-30"));

    expect(res.status).toBe(503);
    expect(res.body.code).toBe("GENERATION_FAILED");
    expect(res.body.items).toBeUndefined();
  });

  it("preserves raw HTML/XSS strings verbatim in sources without corruption", async () => {
    const xssText =
      'Guest left note: <script>window.__xss=1</script><img src=x onerror="alert(1)">';
    const mockGen: GenerateDraftFn = async () => ({
      draft: {
        items: [
          {
            text: "Room 101 guest left a note containing raw HTML; review source.",
            priority: "fyi",
            state: "new_tonight",
            refs: ["evt_xss"],
          },
        ],
        warnings: [],
      },
      model: "mock-model",
      latencyMs: 5,
      retryCount: 0,
      fallbackModelUsed: false,
    });

    const app = createApp({ generateDraft: mockGen });
    const res = await request(app)
      .post("/handover")
      .send({
        hotel: { id: "lumen-sg", name: "Lumen", timezone: "+08:00" },
        events: [
          {
            id: "evt_xss",
            timestamp: "2026-05-30T01:00:00+08:00",
            type: "guest_message",
            room: "101",
            guest: "Test Guest",
            description: xssText,
            status: "pending",
          },
        ],
        proseText: "",
        morningDate: "2026-05-30",
      });

    expect(res.status).toBe(200);
    expect(res.body.sources.evt_xss.text).toBe(xssText);
  });

  it("deterministically corrects shift-window state mismatches (newly_resolved -> resolved_earlier / new_tonight)", async () => {
    const mockGen: GenerateDraftFn = async () => ({
      draft: {
        items: [
          {
            // Both evt_0008 (27 May) and evt_0013 (29 May 00:10) are PRIOR_NIGHT for morningDate=2026-05-30
            text: "2nd floor corridor leak near room 215 was repaired.",
            priority: "fyi",
            state: "newly_resolved",
            refs: ["evt_0008", "evt_0013"],
          },
          {
            // evt_0025 (30 May 04:10) is THIS_SHIFT only — cannot be newly_resolved from a prior night
            text: "Room 230 prepaid rate waives deposit; do not charge.",
            priority: "fyi",
            state: "newly_resolved",
            refs: ["evt_0025"],
          },
        ],
        warnings: [],
      },
      model: "mock-model",
      latencyMs: 5,
      retryCount: 0,
      fallbackModelUsed: false,
    });

    const app = createApp({ generateDraft: mockGen });
    const res = await request(app)
      .post("/handover")
      .send({
        hotel: { id: "lumen-sg", name: "Lumen", timezone: "+08:00" },
        events: [
          sampleEventsFile.events.find((e) => e.id === "evt_0008")!,
          sampleEventsFile.events.find((e) => e.id === "evt_0013")!,
          sampleEventsFile.events.find((e) => e.id === "evt_0025")!,
        ],
        proseText: "",
        morningDate: "2026-05-30",
      });

    expect(res.status).toBe(200);
    const leakItem = res.body.items.find((i: { refs: string[] }) =>
      i.refs.includes("evt_0013"),
    );
    const prepaidItem = res.body.items.find((i: { refs: string[] }) =>
      i.refs.includes("evt_0025"),
    );
    expect(leakItem.state).toBe("resolved_earlier");
    expect(prepaidItem.state).toBe("new_tonight");
  });

  it("flags post-midnight relative-date entries deterministically without hard-coding rooms", () => {
    const prep = preprocessHandoverInput(buildSamplePayload("2026-05-30"));
    const evt14 = prep.includedEvents.find((e) => e.sourceId === "evt_0014");
    const evt24 = prep.includedEvents.find((e) => e.sourceId === "evt_0024");
    expect(evt14?.hasPostMidnightRelativeDate).toBe(true);
    expect(evt24?.hasPostMidnightRelativeDate).toBe(false);
  });
});
