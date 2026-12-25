"use client";

import { useState, useRef } from "react";
import { Button } from "@/components/ui/button";
import { RefreshCw, Sparkles, TrendingUp, BookOpen } from "lucide-react";
import { AdminTable, type ColumnDef, type FilterDef } from "@/components/admin/AdminTable";
import { SyncLog, type LogEntry } from "@/components/admin/SyncLog";
import { MARKET_TABS } from "@/lib/market-config";
import {
  aggregateRecipeSyncPages,
  RECIPE_SYNC_OUTCOMES,
  type RecipeSyncCounters,
  type RecipeSyncOutcome,
  type RecipeSyncResult,
} from "@/lib/domain/recipe-sync-outcome";
import { cn } from "@/lib/utils";

const ALL_TYPES = MARKET_TABS.flatMap((t) => t.types);

type ItemRow = {
  hashedId: string;
  name: string;
  type: string;
  quality: string | null;
  syncedAt: string | null;
};

type CompletedRecipeSyncResponse = RecipeSyncResult & {
  outcome: "success" | "partial_failure" | "failure";
  total: number;
  page: number;
  totalPages: number;
};

type RecipeSyncControlResponse = RecipeSyncResult & (
  | { outcome: "deferred"; reason: string; deferred: true; retryAfterMs: number }
  | { outcome: "incomplete" | "cancelled"; reason: string; deferred: false; retryAfterMs: null }
);

const COLUMNS: ColumnDef<ItemRow>[] = [
  { key: "name",    label: "Name",    render: (r) => <span className="font-medium">{r.name}</span> },
  { key: "type",    label: "Type",    render: (r) => <span className="text-muted-foreground text-xs">{r.type}</span> },
  { key: "quality", label: "Quality", render: (r) => <span className="text-xs">{r.quality ?? "—"}</span> },
  {
    key: "syncedAt",
    label: "Last Synced",
    render: (r) => (
      <span className="text-muted-foreground text-xs">
        {r.syncedAt ? new Date(r.syncedAt).toLocaleDateString() : "—"}
      </span>
    ),
  },
];

const FILTERS: FilterDef[] = [
  { key: "name",    label: "Search name…", type: "search" },
  {
    key: "type",
    label: "All types",
    type: "select",
    options: ALL_TYPES.map((t) => ({ value: t, label: t })),
  },
  {
    key: "quality",
    label: "All qualities",
    type: "select",
    options: ["Common", "Uncommon", "Rare", "Epic", "Legendary"].map((q) => ({ value: q, label: q })),
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isRetryDelay(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isRecipeSyncOutcome(value: unknown): value is RecipeSyncOutcome {
  return typeof value === "string" && RECIPE_SYNC_OUTCOMES.includes(value as RecipeSyncOutcome);
}

function readRecipeSyncCounters(value: unknown): RecipeSyncCounters | null {
  if (!isRecord(value)) return null;
  if (!isNonNegativeInteger(value.populated) || !isNonNegativeInteger(value.noData) || !isNonNegativeInteger(value.errors)) {
    return null;
  }
  return { populated: value.populated, noData: value.noData, errors: value.errors };
}

function isRecipeSyncResult(value: unknown): value is RecipeSyncResult & Record<string, unknown> {
  if (!isRecord(value)) return false;
  const counters = readRecipeSyncCounters(value);
  if (!counters || !isRecipeSyncOutcome(value.outcome) || typeof value.noOp !== "boolean") return false;
  const attempted = counters.populated + counters.noData + counters.errors;
  const successful = counters.populated + counters.noData;
  return value.attempted === attempted && value.successful === successful;
}

function isCompletedRecipeSyncResponse(value: unknown): value is CompletedRecipeSyncResponse {
  if (!isRecord(value) || !isRecipeSyncResult(value)) return false;
  const completedOutcome = value.outcome === "success" || value.outcome === "partial_failure" || value.outcome === "failure";
  return completedOutcome
    && isNonNegativeInteger(value.total)
    && isNonNegativeInteger(value.page)
    && value.page >= 1
    && isNonNegativeInteger(value.totalPages)
    && value.totalPages >= 1
    && value.noOp === (value.attempted === 0);
}

function isRecipeSyncControlResponse(value: unknown): value is RecipeSyncControlResponse {
  if (!isRecord(value) || !isRecipeSyncResult(value)) return false;
  const controlOutcome = value.outcome === "deferred" || value.outcome === "incomplete" || value.outcome === "cancelled";
  if (!controlOutcome || typeof value.reason !== "string" || value.reason.length === 0 || value.noOp) return false;
  if (value.outcome === "deferred") {
    return value.deferred === true && isRetryDelay(value.retryAfterMs);
  }
  return value.deferred === false && value.retryAfterMs === null;
}

function formatRecipeSyncOutcome(outcome: RecipeSyncOutcome) {
  return outcome.replace(/_/g, " ");
}

function formatRecipeSyncCounters(result: RecipeSyncResult) {
  return `${result.attempted} attempted, ${result.successful} successful, ${result.errors} errors (${result.populated} populated, ${result.noData} no data)`;
}

let _logId = 0;

export default function ItemsPage() {
  const [busy, setBusy]             = useState(false);
  const [logs, setLogs]             = useState<LogEntry[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);
  const [recipeSyncActive, setRecipeSyncActive] = useState(false);
  const cancelRef                   = useRef(false);
  const recipeRetryStopRef          = useRef<(() => void) | null>(null);

  function addLog(msg: string, kind: LogEntry["kind"] = "info") {
    setLogs((prev) => [...prev, { id: _logId++, msg, kind }]);
  }

  function waitForRecipeRetry(waitMs: number) {
    return new Promise<void>((resolve) => {
      const timeout = window.setTimeout(() => {
        recipeRetryStopRef.current = null;
        resolve();
      }, waitMs);
      recipeRetryStopRef.current = () => {
        window.clearTimeout(timeout);
        recipeRetryStopRef.current = null;
        resolve();
      };
    });
  }

  async function runPaginatedSync(
    label: string,
    buildUrl: (page: number) => string
  ) {
    let page = 1, totalPages = 1;
    while (page <= totalPages && !cancelRef.current) {
      const res = await fetch(buildUrl(page), { method: "POST" });
      if (res.status === 429) {
        const data = await res.json();
        const waitMs = (data as { retryAfterMs?: number }).retryAfterMs ?? 60_000;
        addLog(`Rate limit — waiting ${Math.ceil(waitMs / 1000)}s…`, "info");
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      if (!res.ok) { addLog(`${label} page ${page} failed`, "error"); break; }
      const data = await res.json() as { totalPages?: number; synced?: number; populated?: number };
      totalPages = data.totalPages ?? 1;
      addLog(`${label} page ${page}/${totalPages} — ${data.synced ?? data.populated ?? 0} synced`, "success");
      page++;
    }
  }

  async function syncAllItems() {
    setBusy(true); cancelRef.current = false; setLogs([]);
    addLog("Starting item sync…");
    try {
      for (const type of ALL_TYPES) {
        if (cancelRef.current) break;
        await runPaginatedSync(`Items:${type}`, (p) => `/api/admin/sync-items?type=${encodeURIComponent(type)}&page=${p}`);
      }
      if (!cancelRef.current) addLog("Item sync complete", "success");
    } finally {
      setBusy(false);
      setRefreshKey((k) => k + 1);
    }
  }

  async function syncPrices() {
    setBusy(true); cancelRef.current = false; setLogs([]);
    addLog("Starting price sync…");
    try {
      for (const type of ALL_TYPES) {
        if (cancelRef.current) break;
        await runPaginatedSync(`Prices:${type}`, (p) => `/api/admin/sync-prices?type=${encodeURIComponent(type)}&page=${p}&pageSize=80`);
      }
      if (!cancelRef.current) addLog("Price sync complete", "success");
    } finally {
      setBusy(false);
    }
  }

  async function syncStats() {
    setBusy(true); cancelRef.current = false; setLogs([]);
    addLog("Starting stats sync…");
    try {
      for (const type of ALL_TYPES) {
        if (cancelRef.current) break;
        await runPaginatedSync(`Stats:${type}`, (p) => `/api/admin/sync-inspect?type=${encodeURIComponent(type)}&page=${p}&pageSize=40`);
      }
      if (!cancelRef.current) addLog("Stats sync complete", "success");
    } finally {
      setBusy(false);
    }
  }

  async function syncRecipes() {
    setBusy(true); setRecipeSyncActive(true); cancelRef.current = false; setLogs([]);
    addLog("Starting recipe sync…");
    const attempts: RecipeSyncCounters[] = [];
    let page = 1;
    let totalPages = 1;
    let finalControl: RecipeSyncControlResponse | null = null;
    let requestFailed = false;

    try {
      while (page <= totalPages && !cancelRef.current) {
        let res: Response;
        try {
          res = await fetch(`/api/admin/sync-recipes?page=${page}&pageSize=80`, { method: "POST" });
        } catch {
          addLog(`Recipes page ${page} request failed; no later pages were requested.`, "error");
          requestFailed = true;
          break;
        }

        let data: unknown;
        try {
          data = await res.json();
        } catch {
          data = null;
        }

        // Only explicit legacy deferrals retain legacy 429 handling; the shared non-recipe paginator is unchanged.
        if (res.status === 429 && isRecord(data) && data.outcome === undefined && data.deferred === true) {
          const counters = readRecipeSyncCounters(data);
          if (counters) attempts.push(counters);
          const waitMs = isRetryDelay(data.retryAfterMs) ? data.retryAfterMs : 60_000;
          addLog(`Recipes page ${page} rate limited — waiting ${Math.ceil(waitMs / 1000)}s…`, "info");
          if (!cancelRef.current) await waitForRecipeRetry(waitMs);
          continue;
        }

        if (res.status === 429) {
          if (!isRecipeSyncControlResponse(data)) {
            addLog(`Recipes page ${page} returned an invalid control response; no later pages were requested.`, "error");
            requestFailed = true;
            break;
          }

          attempts.push({ populated: data.populated, noData: data.noData, errors: data.errors });
          if (data.outcome === "deferred") {
            if (!cancelRef.current) {
              addLog(`Recipes page ${page} deferred — retrying in ${Math.ceil(data.retryAfterMs / 1000)}s…`, "info");
              await waitForRecipeRetry(data.retryAfterMs);
              if (cancelRef.current) finalControl = data;
              continue;
            }
            finalControl = data;
            addLog(`Recipes page ${page} deferred; retry stopped locally.`, "cancel");
            break;
          }

          finalControl = data;
          addLog(
            `Recipes page ${page} ${formatRecipeSyncOutcome(data.outcome)} (${data.reason.replace(/_/g, " ")}) — ${formatRecipeSyncCounters(data)}.`,
            "error",
          );
          break;
        }

        if (!res.ok) {
          addLog(`Recipes page ${page} failed (HTTP ${res.status}); no later pages were requested.`, "error");
          requestFailed = true;
          break;
        }
        if (!isCompletedRecipeSyncResponse(data)) {
          addLog(`Recipes page ${page} returned an invalid completed response; no later pages were requested.`, "error");
          requestFailed = true;
          break;
        }

        attempts.push({ populated: data.populated, noData: data.noData, errors: data.errors });
        totalPages = data.totalPages;
        addLog(
          `Recipes page ${page}/${totalPages} — ${formatRecipeSyncOutcome(data.outcome)}: ${formatRecipeSyncCounters(data)}.`,
          data.outcome === "success" ? "success" : "error",
        );
        page++;
      }

      const aggregate = aggregateRecipeSyncPages(attempts);
      const counters = formatRecipeSyncCounters(aggregate);
      if (requestFailed) {
        addLog(`Recipe sync stopped before completion — ${counters}.`, "error");
      } else if (finalControl?.outcome === "deferred") {
        addLog(`Recipe sync stopped locally while deferred — ${counters}; no later pages were requested.`, "cancel");
      } else if (finalControl) {
        addLog(
          `Recipe sync ${formatRecipeSyncOutcome(finalControl.outcome)} (${finalControl.reason.replace(/_/g, " ")}) — ${counters}; no later pages were requested.`,
          "error",
        );
      } else if (cancelRef.current) {
        addLog(
          `Recipe sync stopped locally — ${formatRecipeSyncOutcome(aggregate.outcome)}: ${counters}; no later pages were requested.`,
          "cancel",
        );
      } else if (aggregate.outcome === "success") {
        addLog(
          aggregate.noOp
            ? `Recipe sync complete — successful no-op: ${counters}.`
            : `Recipe sync complete — success: ${counters}.`,
          "success",
        );
      } else {
        addLog(`Recipe sync finished with ${formatRecipeSyncOutcome(aggregate.outcome)} — ${counters}.`, "error");
      }
    } catch {
      addLog("Recipe sync failed unexpectedly; no later pages were requested.", "error");
    } finally {
      setRecipeSyncActive(false);
      setBusy(false);
    }
  }

  const headerContent = (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {busy && (
        <Button
          variant="outline"
          size="sm"
          className="h-8"
          aria-label={recipeSyncActive ? "Stop after current page (local only)" : undefined}
          title={recipeSyncActive
            ? "Stop after current page (local only). The active server page may finish; no later pages will be requested."
            : undefined}
          onClick={() => {
            cancelRef.current = true;
            if (recipeSyncActive) {
              recipeRetryStopRef.current?.();
              addLog("Stop requested — the active server page may finish; no later pages will be requested.", "cancel");
            }
          }}
        >
          {recipeSyncActive ? "Stop" : "Cancel"}
        </Button>
      )}
      <Button variant="outline" size="sm" disabled={busy} className="h-8 gap-1.5" onClick={syncStats}>
        <Sparkles className="size-3.5" /> Sync Stats
      </Button>
      <Button variant="outline" size="sm" disabled={busy} className="h-8 gap-1.5" onClick={syncPrices}>
        <TrendingUp className="size-3.5" /> Sync Prices
      </Button>
      <Button variant="outline" size="sm" disabled={busy} className="h-8 gap-1.5" onClick={syncRecipes}>
        <BookOpen className="size-3.5" /> Sync Recipes
      </Button>
      <Button size="sm" disabled={busy} className="h-8 gap-1.5" onClick={syncAllItems}>
        <RefreshCw className={cn("size-3.5", busy && "animate-spin")} />
        Sync All Items
      </Button>
    </div>
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Items</h1>
        <p className="text-muted-foreground text-sm">Item catalog and sync management.</p>
      </div>
      <AdminTable<ItemRow>
        columns={COLUMNS}
        endpoint="/api/admin/items"
        filters={FILTERS}
        pageSize={50}
        refreshKey={refreshKey}
        headerContent={headerContent}
        emptyMessage="No items found."
      />
      <SyncLog logs={logs} />
    </div>
  );
}
