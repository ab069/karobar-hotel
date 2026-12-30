import type { FastifyInstance } from "fastify";
import { type Me, priceCart, QTY } from "karobar-core/shared";
import { alreadySaved, AppError, audit, dayRange, type Db, getSettings, idParam, money, notFound, type Tx } from "karobar-core/server";
import { z } from "zod";
import { type FreeRoom, type Night, nightsBetween, type Room, roomStates, type RoomType } from "./shared.ts";

/** Today, by the hotel's clock and not the server's. */
export async function hotelDay(sql: Db | Tx): Promise<string> {
  const [row] = await sql<{ day: string }[]>`select (now() at time zone timezone)::date::text as day from settings`;
  return row!.day;
}

const text = (max: number) => z.string().trim().max(max);
/** Says which fields of a saved row differ from what a retry sent. */
const same = (saved: object | undefined, sent: object) =>
  !!saved && Object.entries(sent).every(([key, value]) => (saved as Record<string, unknown>)[key] === value);

/** Room types, rooms, housekeeping, and how full the hotel was. */
export function roomRoutes(app: FastifyInstance, sql: Db): void {
  const typeColumns = sql`id, name, price, tax_rate, sleeps`;
  app.get("/api/room-types", { config: { permission: "stays.use" } }, async (req) =>
    sql<RoomType[]>`select ${typeColumns} from room_types where branch_id = ${req.me.branchId} order by price, name`);

  const type = z.object({ name: text(60).min(1), price: money, taxRate: z.int().min(0).max(100_000), sleeps: z.int().min(1).max(50) });
  app.post("/api/room-types", { config: { permission: "rooms.setup" } }, async (req, reply) => {
    const body = type.extend({ id: z.uuid() }).parse(req.body);
    await sql.begin(async (tx) => {
      const added = await tx`insert into room_types ${tx({ ...body, branchId: req.me.branchId })} on conflict (id) do nothing returning id`;
      if (added.length > 0) return audit(tx, req.me.id, "roomType.create", body.id, body);
      const [saved] = await tx`select ${typeColumns} from room_types where id = ${body.id} and branch_id = ${req.me.branchId}`;
      if (!same(saved, body)) throw alreadySaved();
    });
    return reply.code(201).send(body);
  });

  /** Changes a room type. Bookings already made keep the price they were promised. */
  app.patch("/api/room-types/:id", { config: { permission: "rooms.setup" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = type.partial().refine((b) => Object.keys(b).length > 0, "Nothing to change").parse(req.body);
    return sql.begin(async (tx) => {
      const [before] = await tx<RoomType[]>`select ${typeColumns} from room_types where id = ${id} and branch_id = ${req.me.branchId} for update`;
      if (!before) throw notFound("Room type");
      await tx`update room_types set ${tx(body)} where id = ${id}`;
      await audit(tx, req.me.id, "roomType.update", id, { from: before, to: { ...before, ...body } });
      return { ...before, ...body };
    });
  });

  // ---- Rooms

  const list = (me: Me, which: ReturnType<typeof sql>) => sql<Room[]>`
    select r.id, r.number, r.floor, r.type_id, t.name as type_name, t.sleeps, r.active, r.state, r.state_reason,
      exists (select from stay_rooms l where l.room_id = r.id and l.latest and l.status = 'in_house') as occupied,
      exists (select from stay_rooms l where l.room_id = r.id and l.status = 'booked' and l.from_day <= (select (now() at time zone timezone)::date from settings)) as arriving
    from rooms r join room_types t on t.id = r.type_id
    where r.branch_id = ${me.branchId} and ${which} order by length(r.number), r.number`;

  app.get("/api/rooms", { config: { permission: "rooms.clean" } }, async (req) => {
    const { all } = z.object({ all: z.literal("1").optional() }).parse(req.query);
    return list(req.me, all ? sql`true` : sql`r.active`);
  });

  const room = z.object({ number: text(12).min(1), floor: text(40), typeId: z.uuid() });
  const ownType = async (tx: Tx, me: Me, id: string) => {
    const [found] = await tx`select 1 from room_types where id = ${id} and branch_id = ${me.branchId}`;
    if (!found) throw notFound("Room type");
  };
  app.post("/api/rooms", { config: { permission: "rooms.setup" } }, async (req, reply) => {
    const body = room.extend({ id: z.uuid() }).parse(req.body);
    await sql.begin(async (tx) => {
      await ownType(tx, req.me, body.typeId);
      const added = await tx`insert into rooms ${tx({ ...body, branchId: req.me.branchId })} on conflict (id) do nothing returning id`;
      if (added.length > 0) return audit(tx, req.me.id, "room.create", body.id, { room: body.number, floor: body.floor });
      const [saved] = await tx`select id, number, floor, type_id from rooms where id = ${body.id} and branch_id = ${req.me.branchId}`;
      if (!same(saved, body)) throw alreadySaved();
    });
    return reply.code(201).send((await list(req.me, sql`r.id = ${body.id}`))[0]);
  });

  app.patch("/api/rooms/:id", { config: { permission: "rooms.setup" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = room.extend({ active: z.boolean() }).partial().refine((b) => Object.keys(b).length > 0, "Nothing to change").parse(req.body);
    await sql.begin(async (tx) => {
      if (body.typeId) await ownType(tx, req.me, body.typeId);
      const [before] = await tx<{ number: string; floor: string; active: boolean }[]>`select number, floor, active from rooms where id = ${id} and branch_id = ${req.me.branchId} for update`;
      if (!before) throw notFound("Room");
      if (body.active === false) {
        const [busy] = await tx`select 1 from stay_rooms where room_id = ${id} and latest and status in ('booked', 'in_house')`;
        if (busy) throw new AppError(409, "room_in_use", "This room has a guest or a booking. Move them to another room first.");
      }
      const closing = body.active === undefined || body.active === before.active ? {} : { closedOn: body.active ? null : await hotelDay(tx) };
      await tx`update rooms set ${tx({ ...body, ...closing })} where id = ${id}`;
      const now = { ...before, ...body };
      await audit(tx, req.me.id, "room.update", id, { room: now.number, floor: now.floor, active: now.active });
    });
    return (await list(req.me, sql`r.id = ${id}`))[0];
  });

  /** Housekeeping. Logged, because a room called out of order can be let for cash. */
  app.post("/api/rooms/:id/state", { config: { permission: "rooms.clean" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z.object({ state: z.enum(roomStates), reason: text(200).default("") })
      .refine((b) => b.state !== "out_of_order" || b.reason !== "", "Give a reason").parse(req.body);
    const reason = body.state === "out_of_order" ? body.reason : "";
    await sql.begin(async (tx) => {
      const [before] = await tx<{ number: string; state: string; stateReason: string }[]>`
        select number, state, state_reason from rooms where id = ${id} and branch_id = ${req.me.branchId} for update`;
      if (!before) throw notFound("Room");
      if (before.state === body.state && before.stateReason === reason) return;
      await tx`update rooms set state = ${body.state}, state_reason = ${reason} where id = ${id}`;
      await audit(tx, req.me.id, `room.${body.state}`, id, { room: before.number, reason });
    });
    return (await list(req.me, sql`r.id = ${id}`))[0];
  });

  /** Rooms nobody else has on any of these nights. `stay` is the booking being changed, which may keep its own room. */
  app.get("/api/free-rooms", { config: { permission: "stays.use" } }, async (req) => {
    const { from, to, stay } = dayRange.extend({ stay: z.uuid().nullable().default(null) }).refine((q) => q.to > q.from, "The departure must be after the arrival").parse(req.query);
    return sql<FreeRoom[]>`
      select r.id, r.number, r.state, r.type_id, t.name, t.price, t.tax_rate, t.sleeps,
        exists (select from stay_rooms l where l.room_id = r.id and l.latest and l.status = 'in_house' and l.stay_id is distinct from ${stay}::uuid) as occupied
      from rooms r join room_types t on t.id = r.type_id
      where r.branch_id = ${req.me.branchId} and r.active and not exists (select from stay_rooms l
        where l.room_id = r.id and l.status in ('booked', 'in_house') and l.stay_id is distinct from ${stay}::uuid
          and daterange(l.from_day, l.to_day) && daterange(${from}::date, ${to}::date))
      order by length(r.number), r.number`;
  });

  /** How full the hotel was each night, up to tonight. Someone still here past their departure day counts as here. */
  app.get("/api/occupancy", { config: { permission: "reports.read" } }, async (req): Promise<Night[]> => {
    const { from, to } = dayRange.refine((q) => nightsBetween(q.from, q.to) <= 366, "Choose up to a year").parse(req.query);
    const { pricesIncludeTax } = await getSettings(sql);
    const days = await sql<{ day: string; rooms: number; taken: number; sold: { price: number; taxRate: number; nights: number }[] }[]>`
      with zone as (select timezone, (now() at time zone timezone)::date as today from settings),
      days as (select d::date as day from zone, generate_series(${from}::date, least(${to}::date, today), interval '1 day') d),
      nights as (select d.day, l.room_id, l.price, l.tax_rate from zone, days d join stay_rooms l on l.from_day <= d.day join rooms r on r.id = l.room_id
        where r.branch_id = ${req.me.branchId} and l.status in ('in_house', 'checked_out')
          and d.day < case when l.latest and l.status = 'in_house' then greatest(l.to_day, today) else l.to_day end)
      select d.day::text,
        (select count(*) from rooms r where r.branch_id = ${req.me.branchId}
          and (r.id in (select room_id from nights n where n.day = d.day) or ((r.closed_on is null or r.closed_on > d.day) and (r.created_at at time zone timezone)::date <= d.day)))::int as rooms,
        -- A room let twice in one day, once for a few hours, is still one room.
        (select count(distinct room_id) from nights n where n.day = d.day)::int as taken,
        coalesce((select json_agg(json_build_object('price', price, 'taxRate', tax_rate, 'nights', nights)) from
          (select price, tax_rate, count(*) as nights from nights n where n.day = d.day group by price, tax_rate) g), '[]') as sold
      from zone, days d order by d.day`;
    return days.map(({ day, rooms, taken, sold }) => {
      const { total, tax } = priceCart(sold.map((s) => ({ price: s.price, qty: s.nights * QTY, taxRate: s.taxRate })), 0, pricesIncludeTax);
      return { day, rooms, taken, revenue: total - tax };
    });
  });
}
