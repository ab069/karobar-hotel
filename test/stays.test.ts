import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, type Stay } from "../src/shared.ts";
import { openHotel, type Hotel } from "./hotel.ts";

let h: Hotel;
beforeAll(async () => { h = await openHotel(); });
afterAll(() => h.shop.close());
const codes = (tries: { status: number }[]) => tries.map((t) => t.status).toSorted();
const nights = (stay: Stay) => stay.rooms.map((r) => [r.from, r.to, r.price]);

describe("booking", () => {
  it("gives a room to one of two desks that book it at the same moment", async () => {
    const roomId = await h.room();
    const tries = await Promise.all([h.desk, h.manager, h.owner, h.desk].map(async (who) => who("POST", "/api/stays", await h.booking({ roomId }))));
    expect(codes(tries)).toEqual([201, 409, 409, 409]);
    expect(tries.find((t) => t.status === 409)!.body.code).toBe("room_taken");
  });

  it("is held by the database itself, whatever the code does", async () => {
    const [first, second] = [await h.book(), await h.book()];
    const clash = h.shop.sql`update stay_rooms set room_id = ${first.roomId} where stay_id = ${second.id}`;
    await expect(clash).rejects.toMatchObject({ code: "23P01", constraint_name: "one_stay_per_night" });
  });

  it("lets one guest leave and the next arrive on the same day", async () => {
    const roomId = await h.room();
    await h.book({ roomId }, 1, 2);
    await h.book({ roomId }, 3, 1);
    await h.book({ roomId }, 0, 1);
    for (const [from, length] of [[2, 1], [0, 9], [3, 1]] as const) {
      expect((await h.desk("POST", "/api/stays", await h.booking({ roomId }, from, length))).body.code).toBe("room_taken");
    }
  });

  it("frees the room again when a booking is cancelled or never used", async () => {
    const roomId = await h.room();
    for (const status of ["cancelled", "no_show"]) {
      const stay = await h.book({ roomId });
      expect((await h.desk("POST", `/api/stays/${stay.id}/cancel`, { status, reason: " " })).status).toBe(400);
      for (let i = 0; i < 2; i++) expect((await h.desk("POST", `/api/stays/${stay.id}/cancel`, { status, reason: "Flight cancelled" })).body).toMatchObject({ status, reason: "Flight cancelled" });
      expect(await h.log(`stay.${status}`, stay.id)).toMatchObject([{ name: "Hina Tariq", reason: "Flight cancelled" }]);
      expect((await h.desk("POST", `/api/stays/${stay.id}/check-in`, {})).body.code).toBe("stay_closed");
    }
    await h.book({ roomId });
    const later = await h.book({}, 1);
    expect((await h.desk("POST", `/api/stays/${later.id}/cancel`, { status: "no_show", reason: "Did not come" })).body.code).toBe("too_early");
  });

  it("books once when the answer got lost, and says so if the second try differs", async () => {
    const body = await h.booking({ price: 850_000, note: "Late arrival" });
    const both = await Promise.all([h.desk("POST", "/api/stays", body), h.desk("POST", "/api/stays", body)]);
    expect(both.map((r) => [r.status, r.body.number])).toEqual([[201, both[0]!.body.number], [201, both[0]!.body.number]]);
    expect((await h.desk("POST", "/api/stays", { ...body, departure: await h.day(4) })).body.code).toBe("already_saved");
    expect((await h.desk("POST", "/api/stays", { ...body, checkIn: true })).body.code).toBe("already_saved");
  });

  it("starts from the room's price, and only a manager can agree another", async () => {
    const body = await h.booking({ price: 600_000 });
    expect((await h.desk("POST", "/api/stays", body)).body.code).toBe("price_needs_manager");
    const stay: Stay = await h.must(h.manager("POST", "/api/stays", body));
    expect(stay.rooms[0]!.price).toBe(600_000);
    expect(await h.log("stay.price", stay.id)).toMatchObject([{ price: 600_000, usualPrice: 850_000 }]);
    expect((await h.desk("PATCH", `/api/stays/${stay.id}`, { price: 500_000 })).status).toBe(403);
    // The front desk can still change the dates, and the agreed price stays.
    expect((await h.desk("PATCH", `/api/stays/${stay.id}`, { departure: await h.day(5), price: 600_000 })).body.rooms[0].price).toBe(600_000);
  });

  it("keeps the price a guest was promised when the room type's price goes up", async () => {
    const type = await h.type("Seasonal", 700_000);
    const stay = await h.book({ roomId: await h.room(type.id) });
    await h.must(h.manager("PATCH", `/api/room-types/${type.id}`, { name: "Seasonal", price: 990_000, taxRate: 0, sleeps: 2 }), 200);
    expect((await h.desk("PATCH", `/api/stays/${stay.id}`, { departure: await h.day(3) })).body.rooms[0].price).toBe(700_000);
  });

  it("refuses dates that make no sense", async () => {
    const send = async (from: number, length: number) => (await h.desk("POST", "/api/stays", await h.booking({}, from, length))).status;
    expect([await send(-1, 2), await send(2, 0), await send(3, -1), await send(0, 366), await send(800, 1)]).toEqual([422, 422, 422, 422, 422]);
    expect((await h.desk("POST", "/api/stays", await h.booking({ arrival: "tomorrow" }))).status).toBe(400);
    expect((await h.desk("POST", "/api/stays", await h.booking({ checkIn: true }, 1))).status).toBe(422);
  });

  it("uses the hotel's day, not the server's", async () => {
    const zone = (timezone: string) => h.shop.sql`update settings set timezone = ${timezone}`;
    await zone("Pacific/Kiritimati");
    const ahead = await h.day();
    const stay = await h.book();
    expect(stay).toMatchObject({ day: ahead, arrival: ahead });
    // Twenty-five hours behind, that same booking is not due yet, and yesterday's date is a fine day to arrive.
    await zone("Pacific/Pago_Pago");
    const behind = await h.day();
    expect(behind < ahead).toBe(true);
    expect((await h.desk("POST", `/api/stays/${stay.id}/check-in`, {})).body.code).toBe("too_early");
    expect((await h.desk("GET", "/api/today")).body.stays.map((s: Stay) => s.id)).not.toContain(stay.id);
    await h.book({ arrival: behind, departure: ahead });
    await zone("Pacific/Kiritimati");
    expect((await h.desk("POST", "/api/stays", await h.booking({ arrival: behind }))).status).toBe(422);
    await zone("Asia/Karachi");
  });
});

describe("check-in", () => {
  it("needs a clean, empty room, and records the time and the guest's details", async () => {
    const stay = await h.book();
    const enter = (id = stay.id) => h.desk("POST", `/api/stays/${id}/check-in`, { details: { idCard: "35202-1234567-1", nationality: "Pakistani", vehicle: "LEA-4521" } });
    await h.housekeeper("POST", `/api/rooms/${stay.roomId}/state`, { state: "dirty" });
    expect((await enter()).body.code).toBe("room_dirty");
    await h.housekeeper("POST", `/api/rooms/${stay.roomId}/state`, { state: "out_of_order", reason: "Water heater" });
    expect((await enter()).body.code).toBe("room_out_of_order");
    await h.housekeeper("POST", `/api/rooms/${stay.roomId}/state`, { state: "clean" });
    const twice = await Promise.all([enter(), enter()]);
    expect(codes(twice)).toEqual([200, 200]);
    expect(twice[0]!.body).toMatchObject({ status: "in_house", details: { idCard: "35202-1234567-1", vehicle: "LEA-4521" } });
    expect(twice[0]!.body.checkedInAt).not.toBeNull();
    expect(await h.log("stay.check_in", stay.id)).toHaveLength(1);
  });

  it("waits for a guest who is late to leave", async () => {
    const late = await h.staying(2, 0);
    const next = await h.book({ roomId: late.roomId });
    expect((await h.desk("POST", `/api/stays/${next.id}/check-in`, {})).body.code).toBe("room_occupied");
    expect((await h.desk("POST", "/api/stays", await h.booking({ roomId: late.roomId, checkIn: true }, 0, 1))).status).toBe(409);
    await h.must(h.checkOut(late.id, 1_700_000));
    await h.housekeeper("POST", `/api/rooms/${late.roomId}/state`, { state: "clean" });
    expect((await h.desk("POST", `/api/stays/${next.id}/check-in`, {})).body.status).toBe("in_house");
  });

  it("keeps the nights the room was held for someone who comes late", async () => {
    const stay = await h.book({}, 0, 1);
    await h.shop.sql`update stay_rooms set from_day = from_day - 1, to_day = to_day - 1 where stay_id = ${stay.id}`;
    // One in the morning: still last night's booking, for one night.
    expect((await h.must(h.desk("POST", `/api/stays/${stay.id}/check-in`, {}), 200)).status).toBe("in_house");
    expect((await h.must(h.checkOut(stay.id, 850_000))).lines).toMatchObject([{ qty: 1_000 }]);
    const lapsed = await h.book({}, 0, 1);
    await h.shop.sql`update stay_rooms set from_day = from_day - 3, to_day = to_day - 3 where stay_id = ${lapsed.id}`;
    expect((await h.desk("POST", `/api/stays/${lapsed.id}/check-in`, {})).body.code).toBe("too_late");
  });

  it("books and checks in someone at the desk in one step", async () => {
    const body = await h.booking({ checkIn: true, details: { idCard: "P1234567", nationality: "Turkish", vehicle: "" } });
    for (let i = 0; i < 2; i++) expect((await h.desk("POST", "/api/stays", body)).body).toMatchObject({ status: "in_house", details: { nationality: "Turkish" } });
    // What an earlier stay saved is kept when the desk leaves it blank.
    const again = await h.staying(0, 1, { customerId: body.customerId, details: { idCard: "", nationality: "", vehicle: "LEB-77" } });
    expect(again.details).toEqual({ idCard: "P1234567", nationality: "Turkish", vehicle: "LEB-77" });
  });

  it("keeps details added before pressing again when the first answer got lost", async () => {
    const booked = await h.book();
    const walkIn = await h.booking({ checkIn: true });
    const details = { idCard: "42101-1111111-1", nationality: "", vehicle: "" };
    await h.must(h.desk("POST", `/api/stays/${booked.id}/check-in`, {}), 200);
    expect((await h.desk("POST", `/api/stays/${booked.id}/check-in`, { details })).body.details.idCard).toBe(details.idCard);
    await h.must(h.desk("POST", "/api/stays", walkIn));
    expect((await h.desk("POST", "/api/stays", { ...walkIn, details })).body.details.idCard).toBe(details.idCard);
  });

  it("never writes a guest's ID number in the activity log", async () => {
    const stay = await h.staying(0, 1, { details: { idCard: "35202-7654321-9", nationality: "Pakistani", vehicle: "" } });
    const saved = await h.desk("PUT", `/api/stays/${stay.id}/guest`, { idCard: "35202-0000000-1", nationality: "Pakistani", vehicle: "" });
    expect(saved.body.details.idCard).toBe("35202-0000000-1");
    expect((await h.desk("PUT", `/api/stays/${stay.id}/guest`, { vehicle: "LEB-1" })).body.details).toEqual({ idCard: "35202-0000000-1", nationality: "Pakistani", vehicle: "LEB-1" });
    expect(await h.log("guest.update", stay.customer.id)).toEqual([{ name: "Hina Tariq" }, { name: "Hina Tariq" }]);
    expect(await h.shop.sql`select 1 from audit_log where detail::text like '%35202-%'`).toHaveLength(0);
  });
});

describe("during a stay", () => {
  it("extends and shortens, and refuses nights someone else has", async () => {
    const stay = await h.staying(2, 2);
    const next = await h.book({ roomId: stay.roomId }, 4, 1);
    expect((await h.desk("PATCH", `/api/stays/${stay.id}`, { departure: await h.day(5) })).body.code).toBe("room_taken");
    expect((await h.desk("PATCH", `/api/stays/${stay.id}`, { departure: await h.day(4) })).body.departure).toBe(next.arrival);
    expect((await h.desk("PATCH", `/api/stays/${stay.id}`, { departure: await h.day(1) })).body.arrival).toBe(await h.day(-2));
    expect((await h.desk("PATCH", `/api/stays/${stay.id}`, { departure: await h.day(-1) })).status).toBe(422);
    expect((await h.desk("PATCH", `/api/stays/${stay.id}`, { arrival: await h.day() })).status).toBe(422);
    expect(await h.log("stay.change", stay.id)).toHaveLength(2);
  });

  it("doesn't undo a colleague's change from a screen that was open all along", async () => {
    const stay = await h.staying(1, 2);
    const was = { arrival: stay.arrival, departure: stay.departure, roomId: stay.roomId, price: 850_000, adults: stay.adults, children: stay.children, note: stay.note };
    await h.must(h.manager("PATCH", `/api/stays/${stay.id}`, { departure: await h.day(4), was }), 200);
    expect((await h.desk("PATCH", `/api/stays/${stay.id}`, { note: "Late tea", was })).body.code).toBe("stay_changed");
    expect(await h.read(stay.id)).toMatchObject({ departure: await h.day(4), note: stay.note });
    const now = { ...was, departure: await h.day(4) };
    expect((await h.desk("PATCH", `/api/stays/${stay.id}`, { note: "Late tea", was: now })).body.note).toBe("Late tea");
    expect((await h.desk("PATCH", `/api/stays/${stay.id}`, { was: now })).status).toBe(400);
  });

  it("names the room that is promised to someone else when a late guest is moved", async () => {
    const stay = await h.staying(3, 0);
    await h.shop.sql`update stay_rooms set to_day = to_day - 1 where stay_id = ${stay.id}`;
    const next = await h.book({ roomId: stay.roomId }, 0, 2);
    await h.shop.sql`update stay_rooms set from_day = from_day - 1 where stay_id = ${next.id}`;
    const { status, body } = await h.desk("PATCH", `/api/stays/${stay.id}`, { roomId: await h.room(), departure: await h.day(2) });
    expect([status, body.code]).toEqual([409, "room_promised"]);
    expect(body.message).toContain(stay.room);
  });

  it("lets only one stay have the night when one extends as another is booked", async () => {
    for (let i = 0; i < 5; i++) {
      const stay = await h.staying(1, 1);
      const body = await h.booking({ roomId: stay.roomId }, 1, 1);
      const later = await h.day(2);
      expect(codes(await Promise.all([h.desk("PATCH", `/api/stays/${stay.id}`, { departure: later }), h.manager("POST", "/api/stays", body)])).at(-1)).toBe(409);
    }
  });

  it("moves a guest from tonight, and charges the nights already slept as they were", async () => {
    const suite = await h.type("Suite", 1_500_000);
    const stay = await h.staying(2, 2);
    const [today, suiteRoom] = [await h.day(), await h.room(suite.id)];
    // The front desk can't give a better room away at the old price.
    expect((await h.desk("PATCH", `/api/stays/${stay.id}`, { roomId: suiteRoom, price: 850_000 })).body.code).toBe("price_needs_manager");
    const moved: Stay = (await h.desk("PATCH", `/api/stays/${stay.id}`, { roomId: suiteRoom })).body;
    expect(nights(moved)).toEqual([[stay.arrival, today, 850_000], [today, stay.departure, 1_500_000]]);
    expect([await h.roomState(stay.roomId), await h.roomState(suiteRoom)]).toEqual(["dirty", "clean"]);
    expect(await h.log("stay.price", stay.id)).toMatchObject([{ price: 1_500_000, priceBefore: 850_000 }]);
    await h.book({ roomId: stay.roomId }); // the old room is free again
    // A second move on the same day replaces the first: nobody slept there.
    const other = await h.room(suite.id);
    expect(nights((await h.desk("PATCH", `/api/stays/${stay.id}`, { roomId: other })).body)).toEqual(nights(moved));
    expect(await h.roomState(suiteRoom)).toBe("dirty");
    // Leaving today, so there are no nights in the last room.
    const sale = await h.must(h.checkOut(stay.id, 1_700_000));
    expect(sale.lines.map((l: { qty: number }) => l.qty)).toEqual([2_000]);
    const after = await h.read(stay.id);
    expect([after.departure, after.rooms.length, after.roomId, await h.roomState(other)]).toEqual([today, 1, stay.roomId, "dirty"]);
  });

  it("only moves a guest into a room that is ready", async () => {
    const stay = await h.staying(1, 2);
    const [dirty, busy] = [await h.room(), await h.staying(1, 0)];
    await h.desk("POST", `/api/rooms/${dirty}/state`, { state: "dirty" });
    expect((await h.desk("PATCH", `/api/stays/${stay.id}`, { roomId: dirty })).body.code).toBe("room_dirty");
    expect((await h.desk("PATCH", `/api/stays/${stay.id}`, { roomId: busy.roomId })).body.code).toBe("room_occupied");
    expect((await h.read(stay.id)).rooms).toHaveLength(1);
  });

  it("counts a new price from tonight", async () => {
    const stay = await h.staying(3, 1);
    const cheaper: Stay = (await h.manager("PATCH", `/api/stays/${stay.id}`, { price: 500_000, departure: await h.day(2) })).body;
    expect(cheaper.rooms.map((r) => r.price)).toEqual([850_000, 500_000]);
    expect((await h.checkOut(stay.id, 3 * 850_000)).status).toBe(201);
  });

  it("adds extras at today's price, and only a manager can remove one", async () => {
    const [laundry, water] = [await h.shop.item({ name: "Laundry", price: 25_000, trackStock: false, stock: 0 }), await h.shop.item({ name: "Water", price: 10_000, stock: 5_000 })];
    const stay = await h.staying(1, 1);
    const add = (itemId: string, qty: number, id = randomUUID()) => h.desk("POST", `/api/stays/${stay.id}/extras`, { id, itemId, qty });
    const id = randomUUID();
    for (let i = 0; i < 2; i++) expect((await add(laundry.id, 2_000, id)).body.extras).toHaveLength(1);
    expect((await add(laundry.id, 3_000, id)).body.code).toBe("already_saved");
    await add(water.id, 1_000);
    await h.manager("PATCH", `/api/items/${laundry.id}`, { price: 90_000, active: false });
    const [first, second] = (await h.read(stay.id)).extras;
    expect(first!.price).toBe(25_000);

    const remove = (who = h.manager, reason = "Ordered by mistake") => who("POST", `/api/stays/${stay.id}/extras/${second!.id}/remove`, { reason });
    expect((await remove(h.desk)).status).toBe(403);
    expect((await remove(h.manager, "")).status).toBe(400);
    for (let i = 0; i < 2; i++) expect((await remove()).body.extras).toHaveLength(1);
    expect(await h.log("stay.extra_removed", second!.id)).toMatchObject([{ extra: "Water × 1", amount: 10_000, reason: "Ordered by mistake" }]);
    await add(water.id, 3_000);
    // Laundry is no longer sold, but this guest used it.
    const sale = await h.must(h.checkOut(stay.id, 850_000 + 50_000 + 30_000));
    expect(sale.lines.map((l: { name: string }) => l.name).slice(1)).toEqual(["Laundry", "Water"]);
    const [{ qty } = { qty: 0 }] = await h.shop.sql<{ qty: number }[]>`select qty from stock where item_id = ${water.id}`;
    expect(qty).toBe(2_000);
    expect((await add(water.id, 1_000)).body.code).toBe("stay_closed");
    expect((await h.desk("POST", `/api/stays/${(await h.book()).id}/extras`, { id: randomUUID(), itemId: water.id, qty: 1_000 })).body.code).toBe("not_in_house");
  });
});

describe("check-out", () => {
  it("bills the nights, uses the advance first, and sends the room to housekeeping", async () => {
    const stay = await h.staying(2, 0);
    await h.must(h.desk("POST", `/api/customers/${stay.customer.id}/payments`, { id: randomUUID(), method: "cash", amount: 500_000 }));
    expect((await h.read(stay.id)).customer.balance).toBe(-500_000);
    const payments = [{ method: "account", tendered: 500_000 }, { method: "cash", tendered: 1_200_000 }];
    const sale = await h.must(h.checkOut(stay.id, 1_700_000, { payments }));
    expect(sale).toMatchObject({ total: 1_700_000, customerId: stay.customer.id, note: `#${stay.number}, ${stay.arrival} – ${stay.departure}` });
    const after = await h.read(stay.id);
    expect(after).toMatchObject({ status: "checked_out", receipt: sale.number, roomState: "dirty" });
    expect(after.customer.balance).toBe(0);
    // Nothing is left of the advance, and a guest gets no credit without a manager.
    const again = await h.staying(1, 0, { customerId: stay.customer.id });
    expect((await h.checkOut(again.id, 850_000, { payments: [{ method: "account", tendered: 850_000 }] })).body.code).toBe("credit_limit");
  });

  it("charges once when pressed twice, or at two desks", async () => {
    const stay = await h.staying(1, 0);
    const bill = h.cash(850_000);
    const press = (who = h.desk, body = bill) => who("POST", `/api/stays/${stay.id}/check-out`, body);
    const tries = await Promise.all([press(), press(), press(h.manager, h.cash(850_000))]);
    expect(new Set(tries.filter((t) => t.status === 201).map((t) => t.body.id)).size).toBe(1);
    expect((await h.shop.sql`select 1 from sales where customer_id = ${stay.customer.id}`)).toHaveLength(1);
    const winner = tries.find((t) => t.status === 201)!.body.id;
    if (winner === bill.id) expect((await press()).body.id).toBe(winner);
    expect((await press(h.desk, h.cash(850_000))).body.code).toBe("stay_closed");
  });

  it("asks the desk to look again when the guest's account moved", async () => {
    const stay = await h.staying(1, 0);
    await h.must(h.desk("POST", `/api/customers/${stay.customer.id}/payments`, { id: randomUUID(), method: "cash", amount: 500_000 }));
    const bill = h.cash(850_000);
    expect((await h.checkOut(stay.id, 850_000, { balance: 0 })).body.code).toBe("balance_changed");
    for (let i = 0; i < 2; i++) expect((await h.desk("POST", `/api/stays/${stay.id}/check-out`, { ...bill, balance: -500_000 })).status).toBe(201);
  });

  it("can't settle a second stay with a payment already used", async () => {
    // The same guest, room and amount, so nothing but the stay itself tells the two bills apart.
    const first = await h.staying(1, 0);
    const bill = h.cash(850_000);
    await h.must(h.desk("POST", `/api/stays/${first.id}/check-out`, bill));
    await h.housekeeper("POST", `/api/rooms/${first.roomId}/state`, { state: "clean" });
    const second = await h.staying(1, 0, { customerId: first.customer.id, roomId: first.roomId });
    expect(await h.desk("POST", `/api/stays/${second.id}/check-out`, bill)).toMatchObject({ status: 409, body: { code: "id_reused" } });
    expect(await h.read(second.id)).toMatchObject({ status: "in_house", receipt: null });
    expect((await h.desk("POST", `/api/stays/${first.id}/check-out`, bill)).body.id).toBe(bill.id);
  });

  it("lets a guest leave who was taken off the guest list during the stay", async () => {
    const stay = await h.staying(1, 0);
    await h.must(h.manager("PATCH", `/api/customers/${stay.customer.id}`, { active: false }), 200);
    expect((await h.checkOut(stay.id, 850_000)).status).toBe(201);
  });

  it("never loses an extra added at the same moment", async () => {
    const tea = await h.shop.item({ name: "Tea", price: 10_000 });
    for (let i = 0; i < 6; i++) {
      const stay = await h.staying(1, 0);
      const [out, extra] = await Promise.all([h.checkOut(stay.id, 850_000), h.manager("POST", `/api/stays/${stay.id}/extras`, { id: randomUUID(), itemId: tea.id, qty: 1_000 })]);
      // Either the bill went first and the extra is refused, or the extra is on it and the desk must look again.
      expect([[201, "stay_closed"], [409, undefined]]).toContainEqual([out.status, extra.body.code]);
      if (out.status === 409) expect(out.body.code).toBe("price_changed");
    }
  });

  it("charges one night for a guest who comes and goes on the same day, and frees the rest", async () => {
    const stay = await h.staying(0, 5);
    expect((await h.must(h.checkOut(stay.id, 850_000))).lines).toMatchObject([{ qty: 1_000 }]);
    expect((await h.read(stay.id)).departure).toBe(await h.day(1));
    await h.housekeeper("POST", `/api/rooms/${stay.roomId}/state`, { state: "clean" });
    await h.book({ roomId: stay.roomId, checkIn: true }, 0, 5);
  });

  it("charges the nights stayed when a guest leaves early", async () => {
    const stay = await h.staying(2, 3);
    expect((await h.checkOut(stay.id, 5 * 850_000)).body.code).toBe("price_changed");
    expect((await h.checkOut(stay.id, 2 * 850_000)).status).toBe(201);
    expect((await h.read(stay.id)).departure).toBe(await h.day());
  });

  it("makes the desk confirm nights past the departure day", async () => {
    const stay = await h.staying(3, 0);
    await h.shop.sql`update stay_rooms set to_day = to_day - 2 where stay_id = ${stay.id}`;
    const next = await h.book({ roomId: stay.roomId }); // booked for tonight, on the strength of the old departure
    expect((await h.checkOut(stay.id, 3 * 850_000)).body.code).toBe("late");
    expect((await h.checkOut(stay.id, 850_000, { late: "left_on_time" })).status).toBe(403);
    expect((await h.checkOut(stay.id, 3 * 850_000, { late: "stayed" })).status).toBe(201);
    expect((await h.read(stay.id)).departure).toBe(next.arrival);

    const forgotten = await h.staying(3, 0);
    await h.shop.sql`update stay_rooms set to_day = to_day - 2 where stay_id = ${forgotten.id}`;
    expect((await h.checkOut(forgotten.id, 850_000, { late: "left_on_time" }, h.manager)).status).toBe(201);
    expect(await h.log("stay.left_on_time", forgotten.id)).toHaveLength(1);
  });

  it("adds tax on top, or finds it inside, as the hotel's setting says", async () => {
    const taxed = await h.type("Taxed", 1_000_000, { taxRate: 16_000 });
    const check = async (include: boolean, total: number, tax: number) => {
      await h.shop.sql`update settings set prices_include_tax = ${include}`;
      const stay = await h.staying(1, 0, { roomId: await h.room(taxed.id) });
      expect(await h.must(h.checkOut(stay.id, total))).toMatchObject({ total, tax });
    };
    await check(false, 1_160_000, 160_000);
    await check(true, 1_000_000, 137_931);
  });

  it("can't end a stay any other way", async () => {
    const stay = await h.staying(1, 1);
    expect((await h.manager("POST", `/api/stays/${stay.id}/cancel`, { status: "cancelled", reason: "Oops" })).body.code).toBe("in_house");
    expect((await h.checkOut((await h.book()).id, 850_000)).body.code).toBe("stay_closed");
  });
});

describe("finding people", () => {
  it("lists who is due, who is here, and who is late", async () => {
    const [due, late, here, future] = [await h.book(), await h.book(), await h.staying(1, 1), await h.book({}, 1)];
    await h.shop.sql`update stay_rooms set from_day = from_day - 1 where stay_id = ${late.id}`;
    const { day, stays } = (await h.desk("GET", "/api/today")).body as { day: string; stays: Stay[] };
    const ids = stays.map((s) => s.id);
    expect([due, late, here, future].map((s) => ids.includes(s.id))).toEqual([true, true, true, false]);
    expect(stays.find((s) => s.id === late.id)!.arrival).toBe(addDays(day, -1));
  });

  it("finds a stay by name, phone or number, even a cancelled one", async () => {
    const customerId = (await h.must(h.desk("POST", "/api/customers", { id: randomUUID(), name: "Zubaida Akhtar", phone: "0300-5551234" }))).id;
    const stay = await h.book({ customerId });
    await h.desk("POST", `/api/stays/${stay.id}/cancel`, { status: "cancelled", reason: "Changed plans" });
    for (const q of ["zubaida", "5551234", `%23${stay.number}`]) {
      expect((await h.desk("GET", `/api/stays?q=${q}`)).body.map((s: Stay) => s.id)).toContain(stay.id);
    }
    expect((await h.desk("GET", "/api/stays?q=%25")).body).toEqual([]);
  });

  it("draws fourteen days of the calendar, with a late guest's bar running through today", async () => {
    const [stay, late] = [await h.staying(3, 2), await h.staying(3, 0)];
    await h.shop.sql`update stay_rooms set to_day = to_day - 1 where stay_id = ${late.id}`;
    const today = await h.day();
    const at = async (from: string) => (await h.desk("GET", `/api/calendar?from=${from}`)).body as { bars: { stayId: string; to: string; late: boolean }[]; rooms: { id: string }[] };
    const { bars, rooms } = await at(today);
    expect(bars.find((b) => b.stayId === stay.id)).toMatchObject({ to: stay.departure, late: false });
    expect(bars.find((b) => b.stayId === late.id)).toMatchObject({ to: addDays(today, 1), late: true });
    expect(rooms.map((r) => r.id)).toContain(stay.roomId);
    expect((await at(addDays(stay.arrival, -14))).bars.map((b) => b.stayId)).not.toContain(stay.id);
    expect((await at(stay.departure)).bars.map((b) => b.stayId)).not.toContain(stay.id);
  });

  it("offers only rooms that are free on every night asked for", async () => {
    const stay = await h.book({}, 2, 2);
    const free = async (from: number, to: number, own = "") => (await h.desk("GET", `/api/free-rooms?from=${await h.day(from)}&to=${await h.day(to)}${own}`)).body.map((r: { id: string }) => r.id).includes(stay.roomId);
    expect([await free(0, 2), await free(0, 3), await free(3, 9), await free(4, 5), await free(0, 9, `&stay=${stay.id}`)]).toEqual([true, false, false, true, true]);
    expect((await h.desk("GET", `/api/free-rooms?from=${await h.day()}&to=${await h.day()}`)).status).toBe(400);
  });
});
