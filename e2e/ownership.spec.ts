import { test, expect } from "@playwright/test";
import { seedLocalUser } from "./local-account";

test.beforeEach(({ baseURL }) => {
  expect(baseURL).toBe("http://127.0.0.1:3217");
});

test("anonymous and regular accounts cannot administer users or run cron", async ({ request, playwright, baseURL }) => {
  const anonymous = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  try {
    expect((await anonymous.get("/api/investments")).status()).toBe(401);
    for (const client of [anonymous, request]) {
      expect((await client.get("/api/admin/users")).status()).toBe(403);
      for (const job of ["recipes", "prices", "items"]) {
        expect((await client.post(`/api/cron/sync-${job}`)).status()).toBe(401);
      }
    }
  } finally {
    await anonymous.dispose();
  }
});

test("D1 investments validate input, isolate owners and persist deletion", async ({ request, playwright, baseURL }) => {
  const route = "/api/investments";
  const data = {
    itemHashedId: "fixture-sword", itemName: "Fixture Sword",
    itemQuality: "STANDARD", itemType: "SWORD", tier: 2,
  };
  expect((await request.post(route, { data: { ...data, tier: 0 } })).status()).toBe(400);
  const created = await request.post(route, { data });
  expect(created.status()).toBe(200);
  const { item } = await created.json();
  expect(item).toMatchObject({ ...data, id: expect.any(String) });
  const tracked = `${route}/${item.id}`;
  const second = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  try {
    const login = await second.post("/api/auth/sign-in/username", {
      data: await seedLocalUser(baseURL), headers: { Origin: baseURL! }, maxRedirects: 0,
    });
    expect(login.status()).toBe(200);
    expect(await (await second.get(route)).json()).toEqual({ items: [] });
    expect((await second.get(`${tracked}/history`)).status()).toBe(404);
    expect(await (await second.delete(tracked)).json()).toEqual({ ok: true });
    expect(await (await request.get(route)).json()).toEqual({ items: [item] });
    expect(await (await request.get(`${tracked}/history`)).json()).toEqual({ history: [] });
    expect(await (await request.delete(tracked)).json()).toEqual({ ok: true });
    expect(await (await request.get(route)).json()).toEqual({ items: [] });
  } finally {
    await second.dispose();
  }
});
