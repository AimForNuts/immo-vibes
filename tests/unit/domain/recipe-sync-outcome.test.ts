import { describe, expect, it } from "vitest";
import {
  classifyRecipeInspectPayload,
  classifyRecipeSyncBatch,
  recipeSyncLogStatus,
  reduceRecipeSyncOutcomes,
  summarizeRecipeSyncCounters,
} from "@/lib/domain/recipe-sync-outcome";

describe("classifyRecipeSyncBatch", () => {
  it("classifies a fully-empty batch as a successful no-op", () => {
    expect(classifyRecipeSyncBatch({ populated: 0, noData: 0, errors: 0 })).toEqual({
      populated: 0, noData: 0, errors: 0,
      outcome: "success", attempted: 0, successful: 0, noOp: true,
    });
  });

  it("classifies populated-only work as success", () => {
    expect(classifyRecipeSyncBatch({ populated: 3, noData: 0, errors: 0 })).toMatchObject({
      outcome: "success", attempted: 3, successful: 3, noOp: false,
    });
  });

  it("classifies all-NONE work as success (successful writes, not a no-op)", () => {
    expect(classifyRecipeSyncBatch({ populated: 0, noData: 2, errors: 0 })).toMatchObject({
      outcome: "success", attempted: 2, successful: 2, noOp: false,
    });
  });

  it("classifies mixed populated/NONE as success", () => {
    expect(classifyRecipeSyncBatch({ populated: 1, noData: 1, errors: 0 })).toMatchObject({
      outcome: "success", attempted: 2, successful: 2, noOp: false,
    });
  });

  it("classifies partial failure when some items succeeded and some errored", () => {
    expect(classifyRecipeSyncBatch({ populated: 1, noData: 1, errors: 1 })).toMatchObject({
      outcome: "partial_failure", attempted: 3, successful: 2, noOp: false,
    });
  });

  it("classifies partial failure when only NONE writes succeeded alongside errors", () => {
    expect(classifyRecipeSyncBatch({ populated: 0, noData: 1, errors: 1 })).toMatchObject({
      outcome: "partial_failure", attempted: 2, successful: 1, noOp: false,
    });
  });

  it("classifies failure when every attempted item errored", () => {
    expect(classifyRecipeSyncBatch({ populated: 0, noData: 0, errors: 3 })).toMatchObject({
      outcome: "failure", attempted: 3, successful: 0, noOp: false,
    });
  });
});

describe("summarizeRecipeSyncCounters", () => {
  it("sums populated + noData + errors", () => {
    expect(summarizeRecipeSyncCounters({ populated: 2, noData: 3, errors: 4 })).toEqual({
      attempted: 9, successful: 5,
    });
  });
});

describe("recipeSyncLogStatus", () => {
  it("maps a successful no-op to skipped", () => {
    expect(recipeSyncLogStatus("success", true)).toBe("skipped");
  });

  it("maps a completed success to success", () => {
    expect(recipeSyncLogStatus("success", false)).toBe("success");
  });

  it("maps partial_failure and deferred to progress", () => {
    expect(recipeSyncLogStatus("partial_failure", false)).toBe("progress");
    expect(recipeSyncLogStatus("deferred", false)).toBe("progress");
  });

  it("maps failure, incomplete and cancelled to failed", () => {
    expect(recipeSyncLogStatus("failure", false)).toBe("failed");
    expect(recipeSyncLogStatus("incomplete", false)).toBe("failed");
    expect(recipeSyncLogStatus("cancelled", false)).toBe("failed");
  });
});

describe("classifyRecipeInspectPayload", () => {
  it("classifies a valid result with a non-empty string ID as populated", () => {
    expect(classifyRecipeInspectPayload({
      item: { recipe: { result: { hashed_item_id: "abc123" } } },
    })).toEqual({ kind: "populated", resultHashedId: "abc123" });
  });

  it("classifies an explicit null result as no_data", () => {
    expect(classifyRecipeInspectPayload({ item: { recipe: { result: null } } })).toEqual({ kind: "no_data" });
  });

  it("rejects malformed payloads rather than writing NONE", () => {
    const invalid = [
      null,
      "not-an-object",
      [],
      {},
      { item: null },
      { item: "nope" },
      { item: {} },
      { item: { recipe: null } },
      { item: { recipe: "nope" } },
      { item: { recipe: {} } },
      { item: { recipe: { result: "not-an-object" } } },
      { item: { recipe: { result: {} } } },
      { item: { recipe: { result: { hashed_item_id: "" } } } },
      { item: { recipe: { result: { hashed_item_id: 42 } } } },
      { item: { recipe: { result: { hashed_item_id: null } } } },
    ];
    for (const payload of invalid) {
      expect(classifyRecipeInspectPayload(payload)).toEqual({ kind: "invalid" });
    }
  });
});

describe("reduceRecipeSyncOutcomes", () => {
  it("returns success for an empty page set", () => {
    expect(reduceRecipeSyncOutcomes([])).toBe("success");
  });

  it("returns success when every page succeeded", () => {
    expect(reduceRecipeSyncOutcomes(["success", "success"])).toBe("success");
  });

  it("propagates the most severe completed outcome", () => {
    expect(reduceRecipeSyncOutcomes(["success", "partial_failure"])).toBe("partial_failure");
    expect(reduceRecipeSyncOutcomes(["partial_failure", "failure"])).toBe("failure");
  });

  it("lets terminal control interruptions dominate", () => {
    expect(reduceRecipeSyncOutcomes(["failure", "deferred"])).toBe("deferred");
    expect(reduceRecipeSyncOutcomes(["deferred", "incomplete"])).toBe("incomplete");
    expect(reduceRecipeSyncOutcomes(["success", "cancelled"])).toBe("cancelled");
  });
});
