import { test, expect, type Page } from "@playwright/test";

type CompletedPageOptions = {
  outcome?: "success" | "partial_failure" | "failure";
  page?: number;
  totalPages?: number;
  total?: number;
  populated?: number;
  noData?: number;
  errors?: number;
  noOp?: boolean;
};

function completedPage(options: CompletedPageOptions = {}) {
  const populated = options.populated ?? 0;
  const noData = options.noData ?? 0;
  const errors = options.errors ?? 0;
  const attempted = populated + noData + errors;
  return {
    populated,
    noData,
    errors,
    total: options.total ?? attempted,
    page: options.page ?? 1,
    totalPages: options.totalPages ?? 1,
    outcome: options.outcome ?? "success",
    attempted,
    successful: populated + noData,
    noOp: options.noOp ?? attempted === 0,
  };
}

function controlPage(
  outcome: "deferred" | "incomplete" | "cancelled",
  options: { populated?: number; noData?: number; errors?: number; retryAfterMs?: number | null } = {},
) {
  const populated = options.populated ?? 0;
  const noData = options.noData ?? 0;
  const errors = options.errors ?? 0;
  const retryAfterMs = options.retryAfterMs === undefined ? 5 : options.retryAfterMs;
  return {
    populated,
    noData,
    errors,
    attempted: populated + noData + errors,
    successful: populated + noData,
    outcome,
    noOp: false,
    reason: outcome === "deferred"
      ? "shared_admission"
      : outcome === "incomplete"
        ? "upstream_timeout"
        : "coordinator_cancelled",
    deferred: outcome === "deferred",
    retryAfterMs: outcome === "deferred" ? retryAfterMs : null,
  };
}

async function openItems(page: Page) {
  await page.goto("/dashboard/admin/economy/items");
  await expect(page.getByRole("heading", { name: "Items", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sync Recipes", exact: true })).toBeVisible();
}

test.beforeEach(async ({ page, baseURL }) => {
  expect(baseURL).toBe("http://127.0.0.1:3217");
  await page.route(/\/api\/admin\/items(?:\?|$)/, async (route) => {
    await route.fulfill({ json: { data: [], total: 0, page: 1, pageSize: 50 } });
  });
  await page.route(/\/api\/admin\/sync-logs(?:\?|$)/, async (route) => {
    await route.fulfill({ json: { logs: [] } });
  });
});

test("continues after a failed page and aggregates a later success as partial failure", async ({ page }) => {
  const requestedPages: number[] = [];
  await page.route(/\/api\/admin\/sync-recipes\?/, async (route) => {
    const pageNumber = Number(new URL(route.request().url()).searchParams.get("page"));
    requestedPages.push(pageNumber);
    if (pageNumber === 1) {
      await route.fulfill({ json: completedPage({ outcome: "failure", totalPages: 2, errors: 2 }) });
    } else if (pageNumber === 2) {
      await route.fulfill({ json: completedPage({ page: 2, totalPages: 2, populated: 3 }) });
    } else {
      await route.fulfill({ status: 500, json: { error: "Unexpected page" } });
    }
  });

  await openItems(page);
  await page.getByRole("button", { name: "Sync Recipes", exact: true }).click();

  await expect(page.getByText(/Recipe sync finished with partial failure — 5 attempted, 3 successful, 2 errors/)).toBeVisible();
  await expect(page.getByText(/Recipe sync complete/)).toHaveCount(0);
  expect(requestedPages).toEqual([1, 2]);
});

test("reports total failure without a green completion when every aggregated attempt fails", async ({ page }) => {
  const requestedPages: number[] = [];
  await page.route(/\/api\/admin\/sync-recipes\?/, async (route) => {
    const pageNumber = Number(new URL(route.request().url()).searchParams.get("page"));
    requestedPages.push(pageNumber);
    await route.fulfill({
      json: completedPage({ outcome: "failure", page: pageNumber, totalPages: 2, errors: 1 }),
    });
  });

  await openItems(page);
  await page.getByRole("button", { name: "Sync Recipes", exact: true }).click();

  await expect(page.getByText(/Recipe sync finished with failure — 2 attempted, 0 successful, 2 errors/)).toBeVisible();
  await expect(page.getByText(/Recipe sync complete/)).toHaveCount(0);
  expect(requestedPages).toEqual([1, 2]);
});

test("shows a successful no-op without inventing attempted work", async ({ page }) => {
  const requestedPages: number[] = [];
  await page.route(/\/api\/admin\/sync-recipes\?/, async (route) => {
    requestedPages.push(Number(new URL(route.request().url()).searchParams.get("page")));
    await route.fulfill({ json: completedPage({ total: 0, noOp: true }) });
  });

  await openItems(page);
  await page.getByRole("button", { name: "Sync Recipes", exact: true }).click();

  await expect(page.getByText(/Recipe sync complete — successful no-op: 0 attempted, 0 successful, 0 errors/)).toBeVisible();
  expect(requestedPages).toEqual([1]);
});

test("retries only the deferred page and includes its retained writes in the recovered aggregate", async ({ page }) => {
  const requestedPages: number[] = [];
  await page.route(/\/api\/admin\/sync-recipes\?/, async (route) => {
    const pageNumber = Number(new URL(route.request().url()).searchParams.get("page"));
    requestedPages.push(pageNumber);
    if (requestedPages.length === 1) {
      await route.fulfill({ status: 429, json: controlPage("deferred", { populated: 1, retryAfterMs: 5 }) });
    } else {
      await route.fulfill({ json: completedPage({ populated: 1 }) });
    }
  });

  await openItems(page);
  await page.getByRole("button", { name: "Sync Recipes", exact: true }).click();

  await expect(page.getByText(/Recipe sync complete — success: 2 attempted, 2 successful, 0 errors/)).toBeVisible();
  await expect(page.getByText(/Recipe sync stopped locally while deferred/)).toHaveCount(0);
  expect(requestedPages).toEqual([1, 1]);
});

for (const outcome of ["incomplete", "cancelled"] as const) {
  test(`${outcome} stops without an automatic retry and reports the control outcome`, async ({ page }) => {
    const requestedPages: number[] = [];
    await page.route(/\/api\/admin\/sync-recipes\?/, async (route) => {
      requestedPages.push(Number(new URL(route.request().url()).searchParams.get("page")));
      await route.fulfill({ status: 429, json: controlPage(outcome, { errors: 1 }) });
    });

    await openItems(page);
    await page.getByRole("button", { name: "Sync Recipes", exact: true }).click();

    await expect(page.getByText(new RegExp(`Recipe sync ${outcome} \\(`))).toBeVisible();
    await expect(page.getByRole("button", { name: "Sync Recipes", exact: true })).toBeEnabled();
    await expect(page.getByText(/Recipe sync complete/)).toHaveCount(0);
    expect(requestedPages).toEqual([1]);
  });
}

const invalidControlResponses = [
  { name: "deferred response without retry timing", body: controlPage("deferred", { retryAfterMs: null }) },
  { name: "outcome-less non-deferral", body: { deferred: false, retryAfterMs: null } },
];

for (const { name, body } of invalidControlResponses) {
  test(`${name} is rejected without automatic retry`, async ({ page }) => {
    const requestedPages: number[] = [];
    await page.route(/\/api\/admin\/sync-recipes\?/, async (route) => {
      requestedPages.push(Number(new URL(route.request().url()).searchParams.get("page")));
      await route.fulfill({ status: 429, json: body });
    });

    await openItems(page);
    await page.getByRole("button", { name: "Sync Recipes", exact: true }).click();

    await expect(page.getByText(/Recipes page 1 returned an invalid control response/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Sync Recipes", exact: true })).toBeEnabled();
    await expect(page.getByText(/Recipe sync complete/)).toHaveCount(0);
    expect(requestedPages).toEqual([1]);
  });
}

test("local stop is reachable on mobile and prevents later pages without server cancellation", async ({ page }) => {
  const requestedPages: number[] = [];
  let notifyStarted!: () => void;
  const started = new Promise<void>((resolve) => { notifyStarted = resolve; });
  let releaseRequest!: () => void;
  const released = new Promise<void>((resolve) => { releaseRequest = resolve; });

  await page.route(/\/api\/admin\/sync-recipes\?/, async (route) => {
    requestedPages.push(Number(new URL(route.request().url()).searchParams.get("page")));
    notifyStarted();
    await released;
    await route.fulfill({ json: completedPage({ totalPages: 3, populated: 1 }) });
  });

  await page.setViewportSize({ width: 320, height: 640 });
  await openItems(page);
  try {
    await page.getByRole("button", { name: "Sync Recipes", exact: true }).click();
    await started;
    const stopButton = page.getByRole("button", { name: "Stop after current page (local only)", exact: true });
    // Pre-existing dashboard shell overflow is tracked in #203; normal scrolling must still expose a usable local stop.
    // The visibility check tolerates sub-pixel rounding from fractional font metrics at 320px;
    // the subsequent real click is the usability proof.
    await stopButton.scrollIntoViewIfNeeded();
    await expect(stopButton).toBeVisible();
    await expect(stopButton).toBeEnabled();
    await expect(stopButton).toBeInViewport({ ratio: 0.99 });
    await stopButton.click();
    await expect(page.getByText(/Stop requested — the active server page may finish; no later pages will be requested/)).toBeVisible();

    releaseRequest();
    await expect(page.getByText(/Recipe sync stopped locally — success: 1 attempted, 1 successful, 0 errors/)).toBeVisible();
    await expect(page.getByText(/Recipe sync cancelled/)).toHaveCount(0);
    expect(requestedPages).toEqual([1]);
  } finally {
    releaseRequest();
  }
});

test("sync status shows recipe outcomes and preserves historical and non-recipe lifecycle fallbacks", async ({ page }) => {
  const createdAt = "2026-12-25T12:00:00.000Z";
  await page.route(/\/api\/admin\/sync-logs(?:\?|$)/, async (route) => {
    await route.fulfill({
      json: {
        logs: [
          {
            id: "recipe-structured",
            job: "recipes",
            status: "progress",
            message: "Structured recipe outcome",
            details: { outcome: "partial_failure", noOp: false },
            userId: "admin-1",
            createdAt,
          },
          {
            id: "recipe-historical",
            job: "recipes",
            status: "failed",
            message: "Historical recipe failure",
            details: null,
            userId: "admin-1",
            createdAt,
          },
          {
            id: "recipe-invalid",
            job: "recipes",
            status: "skipped",
            message: "Historical invalid outcome",
            details: { outcome: "not-a-recipe-outcome" },
            userId: "admin-1",
            createdAt,
          },
          {
            id: "price-lifecycle",
            job: "prices",
            status: "success",
            message: "Price lifecycle remains authoritative",
            details: { outcome: "cancelled" },
            userId: "admin-1",
            createdAt,
          },
        ],
      },
    });
  });

  await page.goto("/dashboard/admin/sync");
  await expect(page.getByRole("heading", { name: "Sync Status", exact: true })).toBeVisible();

  const structuredRow = page.locator("tbody tr").filter({ hasText: "Structured recipe outcome" });
  await expect(structuredRow).toContainText("partial failure");

  const historicalRow = page.locator("tbody tr").filter({ hasText: "Historical recipe failure" });
  await expect(historicalRow).toContainText("failed");
  await expect(historicalRow).toContainText("Historical recipe failure");

  const invalidRow = page.locator("tbody tr").filter({ hasText: "Historical invalid outcome" });
  await expect(invalidRow).toContainText("skipped");
  await expect(invalidRow).not.toContainText("not-a-recipe-outcome");

  const priceRow = page.locator("tbody tr").filter({ hasText: "Price lifecycle remains authoritative" });
  await expect(priceRow).toContainText("success");
  await expect(priceRow).not.toContainText("cancelled");
});
