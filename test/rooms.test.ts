import { randomUUID } from "node:crypto";
import { checkAccess } from "karobar-core/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Night, Room } from "../src/shared.ts";
import { openHotel, type Hotel } from "./hotel.ts";

let h: Hotel;
beforeAll(async () => { h = await openHotel(); });
afterAll(() => h.shop.close());

describe("rooms", () => {
  it("shows housekeepers the rooms, and nothing about guests or money", async () => {
    const [stay, due] = [await h.staying(1, 1), await h.book()];
    const rooms: Room[] = (await h.housekeeper("GET", "/api/rooms")).body;
    expect(rooms.find((r) => r.id === stay.roomId)).toMatchObject({ occupied: true, arriving: false, state: "clean" });
    expect(rooms.find((r) => r.id === due.roomId)).toMatchObject({ occupied: false, arriving: true });
    expect(Object.keys(rooms[0]!).toSorted()).toEqual(["active", "arriving", "floor", "id", "number", "occupied", "sleeps", "state", "stateReason", "typeId", "typeName"]);
  });

  it("logs every change of a room's state, and wants a reason for out of order", async () => {
    const id = await h.room();
    const mark = (state: string, reason?: string) => h.housekeeper("POST", `/api/rooms/${id}/state`, { state, reason });
    expect((await mark("out_of_order")).status).toBe(400);
    expect((await mark("out_of_order", "Broken lock")).body).toMatchObject({ state: "out_of_order", stateReason: "Broken lock" });
    expect((await mark("dirty", "ignored")).body).toMatchObject({ state: "dirty", stateReason: "" });
    for (let i = 0; i < 2; i++) await mark("clean");
    expect(await h.log("room.out_of_order", id)).toMatchObject([{ reason: "Broken lock" }]);
    expect(await h.log("room.clean", id)).toHaveLength(1);
  });

  it("adds a room once when the answer got lost, and keeps numbers unique", async () => {
    const body = { id: randomUUID(), number: "101", floor: "First", typeId: h.standard.id };
    for (let i = 0; i < 2; i++) expect((await h.manager("POST", "/api/rooms", body)).status).toBe(201);
    expect((await h.manager("POST", "/api/rooms", { ...body, floor: "Second" })).body.code).toBe("already_saved");
    expect((await h.manager("POST", "/api/rooms", { ...body, id: randomUUID() })).body.code).toBe("duplicate");
    const type = { id: randomUUID(), name: "Deluxe", price: 1_200_000, taxRate: 16_000, sleeps: 3 };
    for (let i = 0; i < 2; i++) expect((await h.manager("POST", "/api/room-types", type)).status).toBe(201);
    expect((await h.manager("POST", "/api/room-types", { ...type, price: 1 })).body.code).toBe("already_saved");
  });

  it("can't be taken out of use while someone has or will have it", async () => {
    const stay = await h.book({}, 5);
    const body = { number: "909", floor: "", typeId: h.standard.id, active: false };
    expect((await h.manager("PATCH", `/api/rooms/${stay.roomId}`, body)).body.code).toBe("room_in_use");
    await h.desk("POST", `/api/stays/${stay.id}/cancel`, { status: "cancelled", reason: "Changed plans" });
    expect((await h.manager("PATCH", `/api/rooms/${stay.roomId}`, body)).body).toMatchObject({ number: "909", active: false });
    expect((await h.desk("POST", "/api/stays", await h.booking({ roomId: stay.roomId }))).body.code).toBe("room_inactive");
  });
});

it("saves one change to a room or a type without touching the rest", async () => {
  const type = await h.type("Family", 900_000);
  const room = await h.room(type.id);
  expect((await h.manager("PATCH", `/api/room-types/${type.id}`, { price: 950_000 })).body).toMatchObject({ name: "Family", price: 950_000, sleeps: 2 });
  await h.manager("PATCH", `/api/rooms/${room}`, { active: false });
  expect((await h.manager("PATCH", `/api/rooms/${room}`, { floor: "Second" })).body).toMatchObject({ floor: "Second", active: false });
  expect((await h.manager("PATCH", `/api/rooms/${room}`, { active: true })).body).toMatchObject({ floor: "Second", active: true });
});

it("counts a room let twice in one day once, and a retired room up to the day it closed", async () => {
  const other = await openHotel();
  try {
    const [room, retired] = [await other.room(), await other.room()];
    await other.shop.sql`update rooms set created_at = now() - interval '10 days'`;
    const report = async (): Promise<number[][]> => (await other.manager("GET", `/api/occupancy?from=${await other.day(-1)}&to=${await other.day()}`)).body.map((n: Night) => [n.rooms, n.taken]);
    await other.manager("PATCH", `/api/rooms/${retired}`, { active: false });
    expect(await report()).toEqual([[2, 0], [1, 0]]);
    for (let i = 0; i < 2; i++) {
      const stay = await other.staying(0, 1, { roomId: room });
      await other.must(other.checkOut(stay.id, 850_000));
      await other.housekeeper("POST", `/api/rooms/${room}/state`, { state: "clean" });
    }
    expect(await report()).toEqual([[2, 0], [1, 1]]);
  } finally {
    await other.shop.close();
  }
});

it("reports the rooms taken and the money they made each night, before tax", async () => {
  const other = await openHotel();
  try {
    const taxed = await other.type("Taxed", 1_160_000, { taxRate: 16_000 });
    const [a, b] = [await other.room(), await other.room(taxed.id)];
    await other.room();
    await other.shop.sql`update rooms set created_at = now() - interval '10 days'`;
    await other.staying(2, 1, { roomId: a });
    const late = await other.staying(2, 0, { roomId: b }); // should have left yesterday
    await other.shop.sql`update stay_rooms set to_day = to_day - 1 where stay_id = ${late.id}`;
    const report = async () => (await other.manager("GET", `/api/occupancy?from=${await other.day(-3)}&to=${await other.day(3)}`)).body as Night[];
    expect((await report()).map((n) => [n.rooms, n.taken, n.revenue])).toEqual([[3, 0, 0], [3, 2, 1_850_000], [3, 2, 1_850_000], [3, 1, 850_000]]);
    await other.must(other.checkOut(late.id, 2_320_000, { late: "stayed" }));
    expect((await report()).map((n) => n.taken)).toEqual([0, 2, 2, 1]);
    expect((await other.manager("GET", "/api/occupancy?from=2020-01-01&to=2026-01-01")).status).toBe(400);
  } finally {
    await other.shop.close();
  }
});

it("does not show or change another branch's rooms, stays or guests' details", async () => {
  const stay = await h.staying(1, 1);
  const booked = await h.book();
  const { body: city } = await h.owner("POST", "/api/branches", { name: "Murree" });
  const staff = (await h.owner("GET", "/api/staff")).body as { id: string; code: string }[];
  await h.owner("PATCH", `/api/staff/${staff.find((s) => s.code === "cashier2")!.id}`, { branchId: city.id, role: "manager" });
  const far = await h.shop.as("cashier2");
  const [from, to] = [await h.day(), await h.day(1)];

  for (const url of ["/api/rooms", "/api/room-types", "/api/stays?q=Hina", `/api/free-rooms?from=${from}&to=${to}`]) expect((await far("GET", url)).body, url).toEqual([]);
  expect((await far("GET", "/api/today")).body.stays).toEqual([]);
  expect((await far("GET", `/api/calendar?from=${from}`)).body).toMatchObject({ rooms: [], bars: [] });
  expect((await far("GET", `/api/occupancy?from=${from}&to=${from}`)).body).toMatchObject([{ rooms: 0, taken: 0 }]);

  const details = { idCard: "", nationality: "", vehicle: "" };
  const room = { number: "1", floor: "", typeId: h.standard.id };
  for (const [method, url, body] of [
    ["GET", `stays/${stay.id}`], ["PATCH", `stays/${stay.id}`, { note: "x" }], ["PUT", `stays/${stay.id}/guest`, details],
    ["POST", `stays/${booked.id}/check-in`, {}], ["POST", `stays/${booked.id}/cancel`, { status: "cancelled", reason: "x" }],
    ["POST", `stays/${stay.id}/extras`, { id: randomUUID(), itemId: randomUUID(), qty: 1_000 }], ["POST", `stays/${stay.id}/extras/${randomUUID()}/remove`, { reason: "x" }],
    ["POST", `stays/${stay.id}/check-out`, h.cash(850_000)], ["POST", "stays", await h.booking()], ["POST", "stays", await h.booking({ id: stay.id })],
    ["POST", `rooms/${stay.roomId}/state`, { state: "dirty" }], ["PATCH", `rooms/${stay.roomId}`, { ...room, active: true }], ["POST", "rooms", { ...room, id: randomUUID() }],
    ["PATCH", `room-types/${h.standard.id}`, { name: "x", price: 0, taxRate: 0, sleeps: 1 }],
  ] as const) expect((await far(method, `/api/${url}`, body)).status, `${method} ${url}`).toBe(404);
});

it("lets each role do its own job and no more", async () => {
  const [desk, everyone] = [["cashier", "manager"], ["housekeeper", "cashier", "manager"]];
  const days = "from=2026-01-01&to=2026-01-02";
  expect(await checkAccess(h.shop, {
    "GET /api/rooms": everyone, "POST /api/rooms/:id/state": everyone,
    "POST /api/rooms": ["manager"], "PATCH /api/rooms/:id": ["manager"],
    "GET /api/room-types": desk, "POST /api/room-types": ["manager"], "PATCH /api/room-types/:id": ["manager"],
    [`GET /api/free-rooms?${days}`]: desk, [`GET /api/occupancy?${days}`]: ["manager"],
    "GET /api/today": desk, "GET /api/calendar?from=2026-01-01": desk, "GET /api/stays?q=a": desk, "POST /api/stays": desk,
    "GET /api/stays/:id": desk, "PATCH /api/stays/:id": desk, "PUT /api/stays/:id/guest": desk, "POST /api/stays/:id/check-in": desk,
    "POST /api/stays/:id/cancel": desk, "POST /api/stays/:id/extras": desk, "POST /api/stays/:id/check-out": desk,
    "POST /api/stays/:id/extras/:extraId/remove": ["manager"],
    // The core's own routes, for the role this app adds.
    "GET /api/items": desk, [`GET /api/sales?${days}`]: desk, "POST /api/sales": desk, "GET /api/customers": desk, "GET /api/customers/:id": desk,
    "GET /api/shift": desk, [`GET /api/reports?${days}`]: ["manager"], [`GET /api/audit?${days}`]: ["manager"], "GET /api/staff": [],
  }, ["/api/rooms", "/api/room-types", "/api/free-rooms", "/api/occupancy", "/api/today", "/api/calendar", "/api/stays"])).toEqual([]);
});
