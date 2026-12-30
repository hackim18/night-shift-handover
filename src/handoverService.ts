import { generateWithGemini } from "./geminiClient.js";
import { preprocessHandoverInput } from "./preprocessor.js";
import type {
  HandoverItem,
  HandoverRequest,
  HandoverResponse,
  ItemState,
  LlmGenerateResult,
  PreprocessedInput,
  Priority,
  SourceEntry,
} from "./types.js";

const PRIORITY_RANK: Record<Priority, number> = {
  act: 0,
  pending: 1,
  fyi: 2,
};

const STATE_RANK: Record<ItemState, number> = {
  still_open: 0,
  new_tonight: 1,
  newly_resolved: 2,
  resolved_earlier: 3,
};

const ACTIVE_EVENT_STATUSES = new Set(["unresolved", "pending", "open"]);

export type GenerateDraftFn = (
  request: HandoverRequest,
  preprocessed: PreprocessedInput,
) => Promise<LlmGenerateResult>;

export interface HandoverServiceResult {
  response: HandoverResponse;
  metrics: {
    includedEvents: number;
    excludedFutureEvents: number;
    proseChunks: number;
    model?: string;
    llmLatencyMs?: number;
    retryCount?: number;
    fallbackModelUsed?: boolean;
    droppedUngroundedCount: number;
    injectedMissingCount: number;
    why: string;
  };
}

function isSubstantiveProseChunk(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 25) return false;
  // Skip pure file-level explanatory blockquotes or sign-off headers
  if (trimmed.startsWith(">")) return false;
  return true;
}

export async function generateHandover(
  request: HandoverRequest,
  generateDraft: GenerateDraftFn = generateWithGemini,
): Promise<HandoverServiceResult> {
  // Short-circuit 1: Completely empty feed
  if (request.events.length === 0 && request.proseText.trim() === "") {
    return {
      response: {
        morningDate: request.morningDate,
        items: [],
        sources: {},
        warnings: ["No input received; verify the feed."],
      },
      metrics: {
        includedEvents: 0,
        excludedFutureEvents: 0,
        proseChunks: 0,
        droppedUngroundedCount: 0,
        injectedMissingCount: 0,
        why: "empty feed short-circuit",
      },
    };
  }

  // Stage A: Deterministic preprocessing, cutoff 07:00, window tagging, prose chunking
  const preprocessed = preprocessHandoverInput(request);
  const substantiveProse = preprocessed.proseChunks.filter((c) =>
    isSubstantiveProseChunk(c.text),
  );

  // Short-circuit 2: Input supplied, but no eligible events or operational prose remain on or before cutoff
  const onlyExcludedOrPreambleProse =
    preprocessed.proseChunks.length === 0 ||
    (preprocessed.excludedFutureProseCount > 0 &&
      substantiveProse.length === 0);

  if (
    preprocessed.includedEvents.length === 0 &&
    onlyExcludedOrPreambleProse
  ) {
    return {
      response: {
        morningDate: request.morningDate,
        items: [],
        sources: {},
        warnings: [
          `No events or logs found on or before the 07:00 cutoff for ${request.morningDate}; verify the feed or selected morningDate.`,
        ],
      },
      metrics: {
        includedEvents: 0,
        excludedFutureEvents: preprocessed.excludedFutureEventsCount,
        proseChunks: 0,
        droppedUngroundedCount: 0,
        injectedMissingCount: 0,
        why: "no eligible input on or before cutoff",
      },
    };
  }

  // Stage B: LLM extraction, translation, and cross-night reconciliation
  const llmResult = await generateDraft(request, preprocessed);

  // Stage C: Deterministic Grounding Guard, Coverage Guard, and Action-First Sorting
  const warnings: string[] = [...llmResult.draft.warnings];
  const groundedItems: HandoverItem[] = [];
  const referencedIds = new Set<string>();
  let droppedUngroundedCount = 0;

  // Build deterministic shift-window lookup per sourceId for state consistency verification
  const sourceWindowMap = new Map<string, "THIS_SHIFT" | "PRIOR_NIGHT" | "UNKNOWN">();
  for (const normEvent of preprocessed.includedEvents) {
    sourceWindowMap.set(normEvent.sourceId, normEvent.window);
  }
  for (const chunk of preprocessed.proseChunks) {
    sourceWindowMap.set(chunk.id, chunk.window);
  }

  for (const rawItem of llmResult.draft.items) {
    const validRefs: string[] = [];
    const seenInItem = new Set<string>();
    for (const ref of rawItem.refs) {
      if (preprocessed.sourceMap.has(ref) && !seenInItem.has(ref)) {
        seenInItem.add(ref);
        validRefs.push(ref);
      }
    }

    if (validRefs.length === 0) {
      droppedUngroundedCount += 1;
      continue;
    }

    for (const ref of validRefs) {
      referencedIds.add(ref);
    }

    // Deterministic temporal state guardrail: enforce shift-window invariants against source timestamps
    const refWindows = validRefs.map((r) => sourceWindowMap.get(r) ?? "UNKNOWN");
    const allPriorNight = refWindows.every((w) => w === "PRIOR_NIGHT");
    const allThisShift = refWindows.every((w) => w === "THIS_SHIFT");

    let reconciledState: ItemState = rawItem.state;
    if (allPriorNight) {
      if (reconciledState === "newly_resolved") {
        reconciledState = "resolved_earlier";
      } else if (reconciledState === "new_tonight") {
        reconciledState = "still_open";
      }
    } else if (allThisShift && reconciledState === "newly_resolved") {
      reconciledState = "new_tonight";
    }

    groundedItems.push({
      text: rawItem.text,
      priority: rawItem.priority,
      state: reconciledState,
      refs: validRefs,
    });
  }

  if (droppedUngroundedCount > 0) {
    warnings.push(
      `Dropped ${droppedUngroundedCount} ungrounded handover item(s) without valid source references.`,
    );
  }

  // Coverage Guard Layer 1: Ensure no active (unresolved/pending/open) event before cutoff was silently dropped
  let injectedMissingCount = 0;
  for (const normEvent of preprocessed.includedEvents) {
    const normalizedStatus = normEvent.event.status.trim().toLowerCase();
    if (!ACTIVE_EVENT_STATUSES.has(normalizedStatus)) continue;
    if (referencedIds.has(normEvent.sourceId)) continue;

    const roomLabel = normEvent.event.room
      ? `Room ${normEvent.event.room}`
      : "Hotel-wide";
    const guestLabel = normEvent.event.guest
      ? ` (${normEvent.event.guest})`
      : "";

    // Neutral fallback phrasing avoids echoing untrusted prompt-injection text as an instruction
    groundedItems.push({
      text: `[UNRECONCILED EVENT] ${roomLabel}${guestLabel} — logged ${normEvent.event.type} (status: ${normEvent.event.status}) was omitted by summary generation; inspect source ${normEvent.sourceId} and verify whether action is required.`,
      priority: normalizedStatus === "unresolved" ? "act" : "pending",
      state: normEvent.window === "THIS_SHIFT" ? "new_tonight" : "still_open",
      refs: [normEvent.sourceId],
    });
    referencedIds.add(normEvent.sourceId);
    injectedMissingCount += 1;
  }

  if (injectedMissingCount > 0) {
    warnings.push(
      `Coverage guard added ${injectedMissingCount} active event(s) omitted during synthesis; review source evidence.`,
    );
  }

  // Coverage Guard Layer 2: Detect completely unreferenced substantive prose log
  const anyProseReferenced = [...referencedIds].some((id) =>
    id.startsWith("prose-"),
  );
  if (substantiveProse.length > 0 && !anyProseReferenced) {
    warnings.push(
      "Free-text prose log was provided before cutoff, but no prose entries were referenced in the handover; verify the prose log manually.",
    );
    if (groundedItems.length === 0) {
      const fallbackProseRefs = substantiveProse.map((c) => c.id);
      groundedItems.push({
        text: "[UNRECONCILED PROSE LOG] Free-text relief log entries were provided before cutoff but omitted by summary generation; inspect referenced prose excerpts directly.",
        priority: "act",
        state: substantiveProse.some((c) => c.window === "THIS_SHIFT")
          ? "new_tonight"
          : "still_open",
        refs: fallbackProseRefs,
      });
      for (const ref of fallbackProseRefs) {
        referencedIds.add(ref);
      }
      injectedMissingCount += 1;
    }
  }

  // Deterministic Action-First sort: priority -> state -> first ref
  groundedItems.sort((a, b) => {
    const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (pDiff !== 0) return pDiff;
    const sDiff = STATE_RANK[a.state] - STATE_RANK[b.state];
    if (sDiff !== 0) return sDiff;
    return (a.refs[0] ?? "").localeCompare(b.refs[0] ?? "");
  });

  // Construct sources strictly from code-owned map (100% verbatim, never LLM-authored)
  const sources: Record<string, SourceEntry> = {};
  for (const id of [...referencedIds].sort()) {
    const entry = preprocessed.sourceMap.get(id);
    if (entry) {
      sources[id] = entry;
    }
  }

  const dedupedWarnings = [...new Set(warnings.map((w) => w.trim()).filter(Boolean))];

  return {
    response: {
      morningDate: request.morningDate,
      items: groundedItems,
      sources,
      warnings: dedupedWarnings,
    },
    metrics: {
      includedEvents: preprocessed.includedEvents.length,
      excludedFutureEvents: preprocessed.excludedFutureEventsCount,
      proseChunks: preprocessed.proseChunks.length,
      model: llmResult.model,
      llmLatencyMs: llmResult.latencyMs,
      retryCount: llmResult.retryCount,
      fallbackModelUsed: llmResult.fallbackModelUsed,
      droppedUngroundedCount,
      injectedMissingCount,
      why:
        injectedMissingCount > 0 || droppedUngroundedCount > 0
          ? "handover generated with guardrail adjustments"
          : "handover generated cleanly",
    },
  };
}
