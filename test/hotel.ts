import { randomUUID } from "node:crypto";
import { openShop, type Call, type Shop } from "karobar-core/testing";
import { product } from "../src/product.ts";
import { addDays, type Stay } from "../src/shared.ts";

/** A small hotel to test against, with helpers for what the tests do most. */
export async function openHotel() {
  const shop: Shop = await openShop(product);
  const [owner, manager, desk, housekeeper] = await Promise.all(["owner", "manager", "cashier", "housekeeper"].map((r) => shop.as(r))) as [Call, Call, Call, Call];
  for (const who of [desk, manager]) await who("POST", "/api/shift/open", { openingFloat: 0 });

  const must = async (call: ReturnType<Call>, status = 201) => {
    const res = await call;
    if (res.status !== status) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const day = async (offset = 0) => addDays((await shop.sql<{ day: string }[]>`select (now() at time zone timezone)::date::text as day from settings`)[0]!.day, offset);
  const type = async (name: string = randomUUID(), price = 850_000, over: object = {}): Promise<{ id: string }> =>
    must(manager("POST", "/api/room-types", { id: randomUUID(), name, price, taxRate: 0, sleeps: 2, ...over }));
  const standard = await type("Standard");
  const room = async (typeId = standard.id): Promise<string> =>
    (await must(manager("POST", "/api/rooms", { id: randomUUID(), number: randomUUID().slice(0, 8), floor: "First", typeId }))).id;
  const guest = async (name = "Hina Tariq"): Promise<string> => (await must(desk("POST", "/api/customers", { id: randomUUID(), name }))).id;
  /** A booking's body, from today for two nights unless told otherwise. */
  const booking = async (over: Record<string, unknown> = {}, from = 0, nights = 2) => ({
    id: randomUUID(), customerId: over.customerId ?? await guest(), roomId: over.roomId ?? await room(),
    arrival: await day(from), departure: await day(from + nights), ...over,
  });
  const book = async (...args: Parameters<typeof booking>): Promise<Stay> => must(desk("POST", "/api/stays", await booking(...args)));
  /** Someone in house, who arrived `ago` days back and leaves `left` days from now. */
  const staying = async (ago: number, left: number, over: Record<string, unknown> = {}): Promise<Stay> => {
    const stay = await book({ checkIn: true, ...over }, 0, ago + left);
    await shop.sql`update stay_rooms set from_day = from_day - ${ago}::int, to_day = to_day - ${ago}::int where stay_id = ${stay.id}`;
    return read(stay.id);
  };
  const read = async (id: string): Promise<Stay> => must(manager("GET", `/api/stays/${id}`), 200);
  const cash = (total: number, over: object = {}) => ({ id: randomUUID(), expectedTotal: total, payments: total > 0 ? [{ method: "cash", tendered: total }] : [], ...over });
  const checkOut = (id: string, total: number, over: object = {}, who = desk) => who("POST", `/api/stays/${id}/check-out`, cash(total, over));
  const roomState = async (id: string): Promise<string> => (await shop.sql<{ state: string }[]>`select state from rooms where id = ${id}`)[0]!.state;
  const log = async (action: string, id: string) => (await shop.sql<{ detail: Record<string, unknown> }[]>`select detail from audit_log where action = ${action} and entity_id = ${id} order by id`).map((r) => r.detail);
  return { shop, owner, manager, desk, housekeeper, must, day, type, standard, room, guest, booking, book, staying, read, cash, checkOut, roomState, log };
}
export type Hotel = Awaited<ReturnType<typeof openHotel>>;
