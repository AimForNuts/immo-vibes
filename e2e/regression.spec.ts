import { test, expect, type Page } from "@playwright/test";
import { seedLocalUser } from "./local-account";

/**
 * Local-only regression coverage for deterministic user interactions.
 * Browser fixtures keep market coverage independent of local D1 contents.
 */

const MARKET_ITEMS = [
  {
    hashed_id: "iron-sword",
    name: "Iron Sword",
    type: "SWORD",
    quality: "STANDARD",
    image_url: null,
    vendor_price: 25,
    last_sold_price: 120,
    last_sold_at: "2026-01-02T00:00:00.000Z",
    is_tradeable: true,
    recipe_skill: null,
    store_price: null,
  },
  {
    hashed_id: "iron-shield",
    name: "Iron Shield",
    type: "SHIELD",
    quality: "REFINED",
    image_url: null,
    vendor_price: 40,
    last_sold_price: 240,
    last_sold_at: "2026-01-03T00:00:00.000Z",
    is_tradeable: true,
    recipe_skill: null,
    store_price: null,
  },
  {
    hashed_id: "willow-log",
    name: "Willow Log",
    type: "LOG",
    quality: "STANDARD",
    image_url: null,
    vendor_price: 5,
    last_sold_price: 18,
    last_sold_at: "2026-01-04T00:00:00.000Z",
    is_tradeable: true,
    recipe_skill: null,
    store_price: null,
  },
] as const;

test.beforeEach(({ baseURL }) => {
  expect(baseURL).toBe("http://127.0.0.1:3217");
});

async function installMarketFixtures(page: Page) {
  await page.route(/\/api\/market\?/, async (route) => {
    const url = new URL(route.request().url());
    const query = url.searchParams.get("query")?.trim().toLowerCase() ?? "";
    const items = MARKET_ITEMS.filter((item) => item.name.toLowerCase().includes(query));

    await route.fulfill({
      json: {
        items,
        pagination: { current_page: 1, last_page: 1, total: items.length },
      },
    });
  });

  await page.route(/\/api\/market\/item\/iron-sword$/, async (route) => {
    await route.fulfill({
      json: {
        item: {
          ...MARKET_ITEMS[0],
          description: "A reliable blade for local regression tests.",
          max_tier: 1,
          requirements: null,
          base_stats: { attack_power: 12 },
          tier_modifiers: null,
          effects: null,
          recipe: null,
        },
      },
    });
  });

  await page.route(/\/api\/market\/crafted-by\/iron-sword$/, async (route) => {
    await route.fulfill({ json: { recipe: null } });
  });

  await page.route(/\/api\/market\/zones\?itemId=iron-sword$/, async (route) => {
    await route.fulfill({ json: { zones: [] } });
  });
}

async function searchMarket(page: Page, query: string) {
  const responsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return response.request().method() === "GET"
      && url.pathname === "/api/market"
      && url.searchParams.get("query") === query;
  });

  await page.getByPlaceholder(/Search all items by name/).fill(query);
  const response = await responsePromise;
  expect(response.status()).toBe(200);
}

function itemCard(page: Page, name: string) {
  return page.getByRole("button", { name: new RegExp(name) });
}

test.describe("market browser interactions", () => {
  test.beforeEach(async ({ page }) => {
    await installMarketFixtures(page);
    await page.goto("/dashboard/market");
    await expect(page.getByRole("heading", { name: "Market", exact: true })).toBeVisible();
  });

  test("searches the market by name and replaces stale results", async ({ page }) => {
    await searchMarket(page, "iron");

    await expect(itemCard(page, "Iron Sword")).toBeVisible();
    await expect(itemCard(page, "Iron Shield")).toBeVisible();
    await expect(itemCard(page, "Willow Log")).not.toBeVisible();

    await searchMarket(page, "willow");

    await expect(itemCard(page, "Willow Log")).toBeVisible();
    await expect(itemCard(page, "Iron Sword")).not.toBeVisible();
    await expect(itemCard(page, "Iron Shield")).not.toBeVisible();
  });

  test("filters search results by rarity and resets the filter", async ({ page }) => {
    await searchMarket(page, "iron");
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    await page.getByRole("button", { name: "REFINED", exact: true }).click();

    await expect(itemCard(page, "Iron Shield")).toBeVisible();
    await expect(itemCard(page, "Iron Sword")).not.toBeVisible();
    await expect(page.getByText("1 of 2 items", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Reset filters", exact: true }).click();

    await expect(itemCard(page, "Iron Sword")).toBeVisible();
    await expect(itemCard(page, "Iron Shield")).toBeVisible();
    await expect(page.getByText("2 items", { exact: true })).toBeVisible();
  });

  test("opens a result and renders its fetched item details", async ({ page }) => {
    await searchMarket(page, "iron");
    await itemCard(page, "Iron Sword").click();

    await expect(page.getByText("A reliable blade for local regression tests.", { exact: true })).toBeVisible();
    await expect(page.getByText("Stats", { exact: true })).toBeVisible();
    await expect(page.getByText("Attack Power", { exact: true })).toBeVisible();
    await expect(page.getByText("+12", { exact: true })).toBeVisible();
  });
});

test("dashboard welcomes a user with a fresh cached primary character", async ({ browser, baseURL }) => {
  const { username, password } = await seedLocalUser(baseURL, { primaryCharacter: true });
  const context = await browser.newContext({ baseURL });
  try {
    const page = await context.newPage();
    await context.addCookies([{ name: "locale", value: "en", url: baseURL! }]);
    const login = await page.request.post("/api/auth/sign-in/username", {
      data: { username, password }, headers: { Origin: baseURL! }, maxRedirects: 0,
    });
    expect(login.status()).toBe(200);
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { name: "Welcome back, Fixture Hero", exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});

test("dungeon efficiency updates and resets the calculated duration", async ({ page }) => {
  await page.goto("/dashboard/dungeons");

  const millstoneMines = page.getByRole("button", { name: /Millstone Mines/ });
  const efficiency = page.locator('input[type="number"][max="9999"]');

  await expect(millstoneMines).toBeVisible();
  await expect(millstoneMines).toContainText("2h");

  await efficiency.fill("100");

  await expect(efficiency).toHaveValue("100");
  await expect(millstoneMines).toContainText("1h");
  await expect(millstoneMines).toContainText("(2h)");

  await page.getByRole("button", { name: "reset", exact: true }).click();

  await expect(efficiency).toHaveValue("0");
  await expect(millstoneMines).toContainText("2h");
  await expect(millstoneMines).not.toContainText("(2h)");
});
