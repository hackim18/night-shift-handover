import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { GenerationError } from "./geminiClient.js";
import {
  generateHandover,
  type GenerateDraftFn,
} from "./handoverService.js";
import { logStructured } from "./logger.js";
import { validateHandoverRequest } from "./validator.js";

export interface AppDependencies {
  generateDraft?: GenerateDraftFn;
  dataDir?: string;
  clientDistDir?: string;
}

function extractRawContext(body: unknown): {
  hotelId: string;
  morningDate: string;
  eventCount?: number;
  proseChars?: number;
} {
  if (typeof body !== "object" || body === null) {
    return { hotelId: "unknown", morningDate: "unknown" };
  }
  const rec = body as Record<string, unknown>;
  const hotel =
    typeof rec.hotel === "object" && rec.hotel !== null
      ? (rec.hotel as Record<string, unknown>)
      : null;
  const hotelId =
    hotel && typeof hotel.id === "string" && hotel.id.trim()
      ? hotel.id.trim()
      : "unknown";
  const morningDate =
    typeof rec.morningDate === "string" && rec.morningDate.trim()
      ? rec.morningDate.trim()
      : "unknown";
  const eventCount = Array.isArray(rec.events) ? rec.events.length : undefined;
  const proseChars =
    typeof rec.proseText === "string" ? rec.proseText.length : undefined;
  return { hotelId, morningDate, eventCount, proseChars };
}

export function createApp(deps: AppDependencies = {}): express.Express {
  const app = express();
  const dataDir = deps.dataDir ?? path.join(process.cwd(), "data");
  const clientDistDir =
    deps.clientDistDir ?? path.join(process.cwd(), "client", "dist");

  app.use(express.json({ limit: "2mb" }));

  // Malformed JSON handler -> HTTP 400 JSON (never HTML default error page)
  app.use(
    (
      err: unknown,
      req: Request,
      res: Response,
      next: NextFunction,
    ): void => {
      if (
        err instanceof SyntaxError &&
        "body" in err &&
        (err as SyntaxError & { status?: number }).status === 400
      ) {
        const requestId = crypto.randomUUID();
        logStructured({
          level: "warn",
          requestId,
          hotelId: "unknown",
          morningDate: "unknown",
          httpStatus: 400,
          durationMs: 0,
          errorCode: "MALFORMED_JSON",
          why: `Malformed JSON body on ${req.method} ${req.path}: ${err.message}`,
        });
        res.status(400).json({
          error: "Malformed JSON payload.",
          code: "MALFORMED_JSON",
        });
        return;
      }
      next(err);
    },
  );

  app.get("/health", (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  // Helper endpoint used ONLY by the browser view to preload the sample dataset
  app.get("/api/sample", (_req: Request, res: Response) => {
    try {
      const eventsPath = path.join(dataDir, "events.json");
      const prosePath = path.join(dataDir, "night-logs.md");
      const eventsRaw = JSON.parse(fs.readFileSync(eventsPath, "utf8")) as {
        hotel: unknown;
        events: unknown[];
      };
      const proseText = fs.readFileSync(prosePath, "utf8");
      res.json({
        hotel: eventsRaw.hotel,
        events: eventsRaw.events,
        proseText,
        defaultMorningDate: "2026-05-30",
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({
        error: "Failed to load sample dataset.",
        code: "SAMPLE_LOAD_FAILED",
        details: msg,
      });
    }
  });

  app.post("/handover", async (req: Request, res: Response) => {
    const requestId = crypto.randomUUID();
    const startedAt = Date.now();
    const rawCtx = extractRawContext(req.body);

    const validation = validateHandoverRequest(req.body);
    if (!validation.ok) {
      logStructured({
        level: "warn",
        requestId,
        hotelId: rawCtx.hotelId,
        morningDate: rawCtx.morningDate,
        eventCount: rawCtx.eventCount,
        proseChars: rawCtx.proseChars,
        httpStatus: 400,
        durationMs: Date.now() - startedAt,
        errorCode: "VALIDATION_ERROR",
        why: validation.details.join("; "),
      });
      res.status(400).json({
        error: "Invalid handover request payload.",
        code: "VALIDATION_ERROR",
        details: validation.details,
      });
      return;
    }

    const validatedReq = validation.data;
    try {
      const result = await generateHandover(validatedReq, deps.generateDraft);
      logStructured({
        level:
          result.metrics.droppedUngroundedCount > 0 ||
          result.metrics.injectedMissingCount > 0
            ? "warn"
            : "info",
        requestId,
        hotelId: validatedReq.hotel.id,
        morningDate: validatedReq.morningDate,
        eventCount: validatedReq.events.length,
        includedEvents: result.metrics.includedEvents,
        excludedFutureEvents: result.metrics.excludedFutureEvents,
        proseChars: validatedReq.proseText.length,
        proseChunks: result.metrics.proseChunks,
        model: result.metrics.model,
        llmLatencyMs: result.metrics.llmLatencyMs,
        retryCount: result.metrics.retryCount,
        fallbackModelUsed: result.metrics.fallbackModelUsed,
        droppedUngroundedCount: result.metrics.droppedUngroundedCount,
        injectedMissingCount: result.metrics.injectedMissingCount,
        httpStatus: 200,
        durationMs: Date.now() - startedAt,
        why: result.metrics.why,
      });
      res.status(200).json(result.response);
    } catch (err) {
      if (err instanceof GenerationError) {
        logStructured({
          level: "error",
          requestId,
          hotelId: validatedReq.hotel.id,
          morningDate: validatedReq.morningDate,
          eventCount: validatedReq.events.length,
          proseChars: validatedReq.proseText.length,
          model: err.model,
          llmLatencyMs: err.latencyMs,
          retryCount: err.retryCount,
          httpStatus: err.httpStatus,
          durationMs: Date.now() - startedAt,
          errorCode: err.code,
          why: err.message,
        });
        res.status(err.httpStatus).json({
          error: "Handover generation failed. Please retry.",
          code: err.code,
        });
        return;
      }

      const msg = err instanceof Error ? err.message : String(err);
      logStructured({
        level: "error",
        requestId,
        hotelId: validatedReq.hotel.id,
        morningDate: validatedReq.morningDate,
        eventCount: validatedReq.events.length,
        proseChars: validatedReq.proseText.length,
        httpStatus: 500,
        durationMs: Date.now() - startedAt,
        errorCode: "INTERNAL_ERROR",
        why: msg,
      });
      res.status(500).json({
        error: "Internal server error while generating handover.",
        code: "INTERNAL_ERROR",
      });
    }
  });

  // Conditional static serving for local production runs (Vercel serves client/dist from CDN)
  if (fs.existsSync(clientDistDir)) {
    app.use(express.static(clientDistDir));
    app.get("*", (req: Request, res: Response, next: NextFunction) => {
      if (
        req.path.startsWith("/api") ||
        req.path === "/handover" ||
        req.path === "/health"
      ) {
        next();
        return;
      }
      res.sendFile(path.join(clientDistDir, "index.html"));
    });
  }

  return app;
}
