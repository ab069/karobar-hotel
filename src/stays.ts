import type { FastifyInstance } from "fastify";
import { can, formatDecimal, type Customer, type Me } from "karobar-core/shared";
import { alreadySaved, AppError, audit, billInput, charge, type Db, idParam, money, notFound, type Tx } from "karobar-core/server";
import { z } from "zod";
import { hotelDay } from "./rooms.ts";
import {
  addDays, billLines, CALENDAR_DAYS, MAX_DAYS_AHEAD, MAX_EXTRA, MAX_NIGHTS, nightsBetween, nightsStayed,
  type Bar, type Calendar, type Extra, type RoomState, type Stay, type StayRoom, type StayStatus, type StaySummary,
} from "./shared.ts";

const summary = (sql: Db | Tx) => sql`s.id, s.number, s.status, c.name as guest, c.phone, s.adults, s.children, s.note,
  r.id as room_id, r.number as room, r.state as room_state, (select min(from_day) from stay_rooms where stay_id = s.id)::text as arrival, l.to_day::text as departure`;
const joined = (sql: Db | Tx) => sql`stays s join customers c on c.id = s.customer_id
  join stay_rooms l on l.stay_id = s.id and l.latest join rooms r on r.id = l.room_id`;

async function getStay(sql: Db | Tx, me: Me, id: string): Promise<Stay> {
  const [stay] = await sql<(StaySummary & Pick<Stay, "reason" | "checkedInAt" | "checkedOutAt" | "receipt"> & { customerId: string })[]>`
    select ${summary(sql)}, s.customer_id, s.reason, s.checked_in_at, s.checked_out_at, b.number as receipt
    from ${joined(sql)} left join sales b on b.id = s.sale_id where s.id = ${id} and s.branch_id = ${me.branchId}`;
  if (!stay) throw notFound("Stay");
  const { customerId, ...rest } = stay;
  const [customer] = await sql<Customer[]>`select id, name, phone, address, note, credit_limit, active, customer_balance(id) as balance from customers where id = ${customerId}`;
  const [details] = await sql<Stay["details"][]>`select id_card, nationality, vehicle from guests where customer_id = ${customerId}`;
  const rooms = await sql<StayRoom[]>`select l.id, l.room_id, r.number as room, r.type_id, t.name as type_name,
      l.from_day::text as "from", l.to_day::text as "to", l.price, l.tax_rate
    from stay_rooms l join rooms r on r.id = l.room_id join room_types t on t.id = r.type_id where l.stay_id = ${id} order by l.from_day`;
  const extras = await sql<Extra[]>`select id, item_id, name, unit, qty, price, tax_rate, added_at from stay_extras
    where stay_id = ${id} and removed_at is null order by position`;
  return { ...rest, customer: customer!, details: details ?? { idCard: "", nationality: "", vehicle: "" }, rooms: [...rooms], extras: [...extras], day: await hotelDay(sql) };
}

/** Holds a stay still, so it can't be changed, checked in and checked out at the same moment. Always taken before its rooms. */
async function lockStay(tx: Tx, me: Me, id: string): Promise<{ status: StayStatus; saleId: string | null }> {
  const [stay] = await tx<{ status: StayStatus; saleId: string | null }[]>`
    select status, sale_id from stays where id = ${id} and branch_id = ${me.branchId} for update`;
  if (!stay) throw notFound("Stay");
  return stay;
}
const closed = () => new AppError(409, "stay_closed", "This stay is already closed");

interface LockedRoom { id: string; number: string; state: RoomState; active: boolean; typeId: string; price: number; taxRate: number }
/** Holds rooms still, in one order for everyone. Two desks booking one room then take turns, where the constraint alone could deadlock them. */
async function lockRooms(tx: Tx, me: Me, ids: string[]): Promise<Map<string, LockedRoom>> {
  const rooms = await tx<LockedRoom[]>`select r.id, r.number, r.state, r.active, r.type_id, t.price, t.tax_rate
    from rooms r join room_types t on t.id = r.type_id
    where r.id = any(${ids}::uuid[]) and r.branch_id = ${me.branchId} order by r.id for update of r`;
  if (rooms.length !== new Set(ids).size) throw notFound("Room");
  return new Map(rooms.map((r) => [r.id, r]));
}

/** Gives someone a room on some nights. The database refuses a clash, and this says so in plain words. */
async function place(tx: Tx, write: (tx: Tx) => Promise<unknown>): Promise<void> {
  try {
    await tx.savepoint(write);
  } catch (e) {
    if ((e as { code?: string }).code !== "23P01") throw e;
    throw new AppError(409, "room_taken", "This room is already booked on some of those nights. Choose another room or other dates.");
  }
}

/** A guest can only walk into a room that is clean and empty. */
async function mustBeReady(tx: Tx, room: LockedRoom, stayId: string): Promise<void> {
  if (room.state === "dirty") throw new AppError(409, "room_dirty", "This room is not clean yet. Mark it clean first, or choose another room.");
  if (room.state === "out_of_order") throw new AppError(409, "room_out_of_order", "This room is out of order. Choose another room.");
  const [other] = await tx`select 1 from stay_rooms where room_id = ${room.id} and latest and status = 'in_house' and stay_id <> ${stayId}`;
  if (other) throw new AppError(409, "room_occupied", "Another guest is still in this room. Check them out first, or choose another room.");
}
const mustBeInUse = (room: LockedRoom) => {
  if (!room.active) throw new AppError(409, "room_inactive", "This room is not in use. Choose another room.");
};

function checkDays(arrival: string, departure: string, today: string): void {
  if (departure <= arrival) throw new AppError(422, "bad_dates", "The departure must be after the arrival");
  if (nightsBetween(arrival, departure) > MAX_NIGHTS) throw new AppError(422, "bad_dates", "A stay can be up to 365 nights");
  if (nightsBetween(today, arrival) > MAX_DAYS_AHEAD) throw new AppError(422, "bad_dates", "The arrival is more than two years away. Check the date.");
}

/** The price for a night: the usual one, or another that a manager agreed to. */
function agree(me: Me, usual: number, asked: number | undefined): number {
  if (asked === undefined || asked === usual) return usual;
  if (!can(me, "stays.manage")) throw new AppError(403, "price_needs_manager", "Only a manager can agree another price for this room. Check the price and try again.");
  return asked;
}
const arrow = (from: string, to: string) => `${from} → ${to}`;

const text = (max: number) => z.string().trim().max(max);
const day = z.iso.date();
const guestFields = z.object({ idCard: text(40), nationality: text(60), vehicle: text(40) });
const people = { adults: z.int().min(1).max(50), children: z.int().min(0).max(50), note: text(500) };

/** Saves what the hotel asks a guest. The log says it changed, not the numbers, because the log can never be erased. */
async function saveGuest(tx: Tx, me: Me, customer: Pick<Customer, "id" | "name">, input: Partial<z.infer<typeof guestFields>>, blankKeeps = false): Promise<void> {
  const [before] = await tx<z.infer<typeof guestFields>[]>`select id_card, nationality, vehicle from guests where customer_id = ${customer.id} for update`;
  const pick = (key: keyof typeof input) => (blankKeeps && input[key] === "" ? undefined : input[key]) ?? before?.[key] ?? "";
  const now = { idCard: pick("idCard"), nationality: pick("nationality"), vehicle: pick("vehicle") };
  if (before && before.idCard === now.idCard && before.nationality === now.nationality && before.vehicle === now.vehicle) return;
  await tx`insert into guests ${tx({ ...now, customerId: customer.id })} on conflict (customer_id) do update set ${tx(now)}`;
  if (before) await audit(tx, me.id, "guest.update", customer.id, { name: customer.name });
}

export function stayRoutes(app: FastifyInstance, sql: Db): void {
  const use = { config: { permission: "stays.use" } };

  /** Guests in house, and everyone due to arrive by today who hasn't. */
  app.get("/api/today", use, async (req) => {
    const today = await hotelDay(sql);
    const stays = await sql<StaySummary[]>`select ${summary(sql)} from ${joined(sql)}
      where s.branch_id = ${req.me.branchId} and (s.status = 'in_house' or (s.status = 'booked' and l.from_day <= ${today}::date))
      order by length(r.number), r.number, l.from_day`;
    return { day: today, stays };
  });

  /** Finds a booking by the guest's name or phone, or its own number. */
  app.get("/api/stays", use, async (req) => {
    const { q } = z.object({ q: text(80).min(1) }).parse(req.query);
    const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    return sql<StaySummary[]>`select ${summary(sql)} from ${joined(sql)}
      where s.branch_id = ${req.me.branchId} and (c.name ilike ${like} or c.phone ilike ${like} or s.number::text = ${q.replace(/^#/, "")})
      order by s.number desc limit 20`;
  });

  app.get("/api/calendar", use, async (req): Promise<Calendar> => {
    const { from } = z.object({ from: day }).parse(req.query);
    const today = await hotelDay(sql);
    const end = addDays(from, CALENDAR_DAYS);
    // A guest who should have left is still in the room, so their bar runs on through today.
    const bars = await sql<Bar[]>`select * from (
        select s.id as stay_id, l.room_id, l.from_day::text as "from", s.status, c.name as guest,
          (case when s.status = 'in_house' and l.latest and l.to_day < ${today}::date then ${today}::date + 1 else l.to_day end)::text as "to",
          l.latest and ((s.status = 'in_house' and l.to_day < ${today}::date) or (s.status = 'booked' and l.from_day < ${today}::date)) as late
        from stays s join stay_rooms l on l.stay_id = s.id join customers c on c.id = s.customer_id
        where s.branch_id = ${req.me.branchId} and s.status in ('booked', 'in_house', 'checked_out') and l.from_day < ${end}::date) b
      where "to" > ${from} order by "from", "to"`;
    const rooms = await sql<Calendar["rooms"]>`select r.id, r.number, t.name as type_name, r.state from rooms r join room_types t on t.id = r.type_id
      where r.branch_id = ${req.me.branchId} and (r.active or r.id = any(${bars.map((b) => b.roomId)}::uuid[])) order by length(r.number), r.number`;
    return { day: today, from, rooms: [...rooms], bars: [...bars] };
  });

  app.get("/api/stays/:id", use, async (req) => getStay(sql, req.me, idParam.parse(req.params).id));

  /** Books a room. With `checkIn`, for someone at the desk, it checks them in too. */
  app.post("/api/stays", use, async (req, reply) => {
    const { me } = req;
    const { roomId, arrival, departure, price: asked, checkIn, details, ...body } = z.object({
      id: z.uuid(), customerId: z.uuid(), roomId: z.uuid(), arrival: day, departure: day, price: money.optional(),
      adults: people.adults.default(1), children: people.children.default(0), note: people.note.default(""),
      checkIn: z.boolean().default(false), details: guestFields.optional(),
    }).parse(req.body);
    const stay = await sql.begin(async (tx) => {
      const room = (await lockRooms(tx, me, [roomId])).get(roomId)!;
      const [customer] = await tx<{ id: string; name: string }[]>`select id, name from customers where id = ${body.customerId} and active`;
      if (!customer) throw notFound("Guest");
      const [added] = await tx<{ number: number }[]>`insert into stays ${tx({ ...body, branchId: me.branchId, bookedBy: me.id,
        status: checkIn ? "in_house" : "booked", checkedInAt: checkIn ? new Date() : null })} on conflict (id) do nothing returning number`;
      if (!added) {
        const was = await getStay(tx, me, body.id);
        const matches = was.customer.id === body.customerId && was.roomId === roomId && was.arrival === arrival && was.departure === departure
          && was.adults === body.adults && was.children === body.children && was.note === body.note
          && (asked === undefined || was.rooms.at(-1)!.price === asked) && (was.checkedInAt !== null || !checkIn);
        if (!matches) throw alreadySaved();
        // The desk may have added the ID card before pressing again.
        if (!details) return was;
        await saveGuest(tx, me, customer, details, true);
        return getStay(tx, me, body.id);
      }
      const today = await hotelDay(tx);
      if (arrival < today) throw new AppError(422, "bad_dates", "The arrival can't be in the past");
      if (checkIn && arrival !== today) throw new AppError(422, "bad_dates", "Only someone arriving today can be checked in");
      checkDays(arrival, departure, today);
      mustBeInUse(room);
      if (checkIn) await mustBeReady(tx, room, body.id);
      const price = agree(me, room.price, asked);
      await place(tx, (sp) => sp`insert into stay_rooms ${sp({
        stayId: body.id, status: checkIn ? "in_house" : "booked", roomId, fromDay: arrival, toDay: departure, price, taxRate: room.taxRate })}`);
      // The desk can't see what an earlier stay saved until this one exists, so a blank doesn't wipe it.
      if (details) await saveGuest(tx, me, customer, details, true);
      const about = { stay: `#${added.number}`, name: customer.name, room: room.number };
      if (price !== room.price) await audit(tx, me.id, "stay.price", body.id, { ...about, price, usualPrice: room.price });
      if (checkIn) await audit(tx, me.id, "stay.check_in", body.id, about);
      return getStay(tx, me, body.id);
    });
    return reply.code(201).send(stay);
  });

  /**
   * Changes a booking, or extends, shortens, moves or reprices a stay. For a guest in house a new room or price counts
   * from tonight, and the nights already slept stay as they were.
   */
  app.patch("/api/stays/:id", use, async (req) => {
    const { me } = req;
    const { id } = idParam.parse(req.params);
    const fields = z.object({ arrival: day, departure: day, roomId: z.uuid(), price: money, ...people }).partial();
    // `seen` is what the screen showed when the change was made.
    const { was: seen = {}, ...body } = fields.extend({ was: fields.optional() }).refine((b) => Object.keys(b).some((k) => k !== "was"), "Nothing to change").parse(req.body);
    return sql.begin(async (tx) => {
      const { status } = await lockStay(tx, me, id);
      if (status !== "booked" && status !== "in_house") throw closed();
      const was = await getStay(tx, me, id);
      const last = was.rooms.at(-1)!;
      const current = { ...was, price: last.price };
      if (Object.entries(seen).some(([key, value]) => current[key as keyof typeof seen] !== value)) {
        throw new AppError(409, "stay_changed", "Someone else changed this stay in the meantime. Close this and open it again.");
      }
      const { arrival = was.arrival, departure = was.departure, roomId = last.roomId } = body;
      const rooms = await lockRooms(tx, me, [last.roomId, roomId]);
      const [old, room] = [rooms.get(last.roomId)!, rooms.get(roomId)!];
      const moves = room !== old;
      if (moves) mustBeInUse(room);
      // Another room of the same type keeps the agreed price. Another type has a price of its own.
      const usual = room.typeId === old.typeId ? last : room;
      const price = agree(me, usual.price, body.price);
      const today = await hotelDay(tx);

      let from = arrival;
      if (status === "booked") {
        if (arrival !== was.arrival && arrival < today) throw new AppError(422, "bad_dates", "The arrival can't be in the past");
      } else {
        if (arrival !== was.arrival) throw new AppError(422, "bad_dates", "The guest is already here, so the arrival can't change");
        if (moves) await mustBeReady(tx, room, id);
        from = (moves || price !== last.price) && last.from < today ? today : last.from;
        if ((departure !== was.departure && departure < today) || departure <= from) {
          throw new AppError(422, "bad_dates", "Choose a later departure. If the guest is leaving today, check them out.");
        }
      }
      checkDays(arrival, departure, today);
      await place(tx, async (sp) => {
        const next = { roomId, fromDay: from, toDay: departure, price, taxRate: usual.taxRate };
        if (status === "in_house" && from > last.from) {
          const [promised] = await sp<{ number: number }[]>`select s.number from stay_rooms l join stays s on s.id = l.stay_id
            where l.room_id = ${last.roomId} and l.stay_id <> ${id} and l.status = 'booked' and l.from_day < ${from}::date and l.to_day > ${last.from}::date limit 1`;
          if (promised) {
            throw new AppError(409, "room_promised", `${old.number}: another booking for the room they are in has already started. Move or change that booking first.`);
          }
          await sp`update stay_rooms set to_day = ${from}, latest = false where id = ${last.id}`;
          await sp`insert into stay_rooms ${sp({ ...next, stayId: id, status })}`;
        } else await sp`update stay_rooms set ${sp(next)} where id = ${last.id}`;
      });
      if (moves && status === "in_house") await tx`update rooms set state = 'dirty' where id = ${old.id} and state = 'clean'`;
      await tx`update stays set ${tx({ adults: body.adults ?? was.adults, children: body.children ?? was.children, note: body.note ?? was.note })} where id = ${id}`;

      const about = { stay: `#${was.number}`, name: was.guest };
      const changed = {
        ...(moves ? { room: arrow(old.number, room.number) } : {}),
        ...(arrival === was.arrival ? {} : { arrival: arrow(was.arrival, arrival) }),
        ...(departure === was.departure ? {} : { departure: arrow(was.departure, departure) }),
      };
      if (Object.keys(changed).length > 0) await audit(tx, me.id, "stay.change", id, { ...about, ...changed });
      // An agreed amount never changes quietly, even when it is only the price of the new room.
      if (price !== last.price || price !== usual.price) {
        await audit(tx, me.id, "stay.price", id, { ...about, room: room.number, price, priceBefore: last.price, usualPrice: usual.price });
      }
      return getStay(tx, me, id);
    });
  });

  app.put("/api/stays/:id/guest", use, async (req) => {
    const { id } = idParam.parse(req.params);
    const details = guestFields.partial().parse(req.body);
    return sql.begin(async (tx) => {
      await lockStay(tx, req.me, id);
      await saveGuest(tx, req.me, (await getStay(tx, req.me, id)).customer, details);
      return getStay(tx, req.me, id);
    });
  });

  app.post("/api/stays/:id/check-in", use, async (req) => {
    const { me } = req;
    const { id } = idParam.parse(req.params);
    const { details } = z.object({ details: guestFields.partial().optional() }).parse(req.body);
    return sql.begin(async (tx) => {
      const { status } = await lockStay(tx, me, id);
      const stay = await getStay(tx, me, id);
      if (status === "in_house") { // pressed twice, or the first answer got lost
        if (!details) return stay;
        await saveGuest(tx, me, stay.customer, details, true);
        return getStay(tx, me, id);
      }
      if (status !== "booked") throw closed();
      if (stay.arrival > stay.day) throw new AppError(409, "too_early", "This booking starts on a later day. Change the arrival to today first.");
      if (stay.departure < stay.day) throw new AppError(409, "too_late", "The nights of this booking have passed. Change its dates first.");
      const room = (await lockRooms(tx, me, [stay.roomId])).get(stay.roomId)!;
      await mustBeReady(tx, room, id);
      await tx`update stays set status = 'in_house', checked_in_at = now() where id = ${id}`;
      if (details) await saveGuest(tx, me, stay.customer, details);
      await audit(tx, me.id, "stay.check_in", id, { stay: `#${stay.number}`, name: stay.guest, room: room.number });
      return getStay(tx, me, id);
    });
  });

  /** Ends a booking nobody used. Money paid in advance stays on the guest's account. */
  app.post("/api/stays/:id/cancel", use, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z.object({ status: z.enum(["cancelled", "no_show"]), reason: text(200).min(1, "Give a reason") }).parse(req.body);
    return sql.begin(async (tx) => {
      const { status } = await lockStay(tx, req.me, id);
      const stay = await getStay(tx, req.me, id);
      if (status === body.status) return stay;
      if (status === "in_house") throw new AppError(409, "in_house", "This guest has checked in. Check them out instead.");
      if (status !== "booked") throw closed();
      if (body.status === "no_show" && stay.arrival > stay.day) throw new AppError(409, "too_early", "This guest is not due yet. Cancel the booking instead.");
      await tx`update stays set ${tx(body)} where id = ${id}`;
      await audit(tx, req.me.id, `stay.${body.status}`, id, { stay: `#${stay.number}`, name: stay.guest, room: stay.room, arrival: stay.arrival, reason: body.reason });
      return getStay(tx, req.me, id);
    });
  });

  // ---- The bill

  /** Adds something to the bill at today's price. Its stock goes down when the bill is paid. */
  app.post("/api/stays/:id/extras", use, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const body = z.object({ id: z.uuid(), itemId: z.uuid(), qty: z.int().min(1).max(MAX_EXTRA) }).parse(req.body);
    const stay = await sql.begin(async (tx) => {
      const { status } = await lockStay(tx, req.me, id);
      const [saved] = await tx<{ stayId: string; itemId: string; qty: number }[]>`select stay_id, item_id, qty from stay_extras where id = ${body.id}`;
      if (saved) {
        if (saved.stayId !== id || saved.itemId !== body.itemId || saved.qty !== body.qty) throw alreadySaved();
        return getStay(tx, req.me, id);
      }
      if (status === "booked") throw new AppError(409, "not_in_house", "Check the guest in before adding to their bill");
      if (status !== "in_house") throw closed();
      const added = await tx`insert into stay_extras (id, stay_id, item_id, name, unit, qty, price, tax_rate, added_by)
        select ${body.id}, ${id}, id, name, unit, ${body.qty}, price, tax_rate, ${req.me.id} from items where id = ${body.itemId} and active
        on conflict (id) do nothing returning id`;
      if (added.length === 0) throw new AppError(409, "item_gone", "This is no longer sold. Choose something else.");
      return getStay(tx, req.me, id);
    });
    return reply.code(201).send(stay);
  });

  app.post("/api/stays/:id/extras/:extraId/remove", { config: { permission: "stays.manage" } }, async (req) => {
    const { id, extraId } = idParam.extend({ extraId: z.uuid() }).parse(req.params);
    const { reason } = z.object({ reason: text(200).min(1, "Give a reason") }).parse(req.body);
    return sql.begin(async (tx) => {
      const { status } = await lockStay(tx, req.me, id);
      if (status !== "in_house") throw closed();
      const [gone] = await tx<{ name: string; qty: number; amount: number }[]>`update stay_extras set removed_at = now()
        where id = ${extraId} and stay_id = ${id} and removed_at is null returning name, qty, round(price * qty / 1000.0)::bigint as amount`;
      const stay = await getStay(tx, req.me, id);
      if (gone) {
        await audit(tx, req.me.id, "stay.extra_removed", extraId, { stay: `#${stay.number}`, name: stay.guest, room: stay.room,
          extra: `${gone.name} × ${formatDecimal(gone.qty, 3)}`, amount: gone.amount, reason });
      }
      return stay;
    });
  });

  /** Bills the nights and extras, frees the room, and sends it to housekeeping. */
  app.post("/api/stays/:id/check-out", use, async (req, reply) => {
    const { me } = req;
    const { id } = idParam.parse(req.params);
    const { late, balance, ...bill } = z.object({
      id: billInput.id, expectedTotal: billInput.expectedTotal, payments: billInput.payments, late: z.enum(["stayed", "left_on_time"]).optional(),
      balance: z.int().optional(), // of the guest's account, as the screen showed it
    }).parse(req.body);
    const sale = await sql.begin(async (tx) => {
      const { status, saleId } = await lockStay(tx, me, id);
      // The same bill again means the first try worked and its answer got lost. charge() then returns what it saved.
      if (status !== "in_house" && saleId !== bill.id) throw closed();
      const stay = await getStay(tx, me, id);
      const overdue = status === "in_house" && stay.day > stay.departure;
      if (overdue && !late) throw new AppError(409, "late", "This guest was due to leave on an earlier day. Confirm the extra nights first.");
      if (status === "in_house" && balance !== undefined && balance !== stay.customer.balance) {
        throw new AppError(409, "balance_changed", "Money was added to or taken from this guest's account in the meantime. Close this and check the bill again.");
      }
      const onTime = overdue && late === "left_on_time";
      if (onTime && !can(me, "stays.manage")) throw new AppError(403, "forbidden", "Only a manager can leave out the extra nights");
      const until = status === "in_house" && !onTime ? stay.day : stay.departure;

      const rooms = nightsStayed(stay.rooms, until);
      const { sale: made, isNew } = await charge(tx, me, {
        ...bill, lines: billLines(stay, until), settles: { stay: id, extras: stay.extras.map((e) => e.id) }, discount: 0,
        // Someone taken off the guest list while still in house must be able to leave.
        customerId: stay.customer.active ? stay.customer.id : null, note: `#${stay.number}, ${rooms[0]!.from} – ${rooms.at(-1)!.to}`,
      });
      if (!isNew) return made;

      await lockRooms(tx, me, [stay.roomId]);
      await tx`update stays set status = 'checked_out', checked_out_at = now(), sale_id = ${made.id} where id = ${id}`;
      // The record keeps the nights that were charged. A room moved into today and left today had none.
      await tx`delete from stay_rooms where stay_id = ${id} and not (id = any(${rooms.map((r) => r.id)}::uuid[]))`;
      await tx`update stay_rooms set to_day = ${rooms.at(-1)!.to}, latest = true where id = ${rooms.at(-1)!.id}`;
      await tx`update rooms set state = 'dirty' where id = ${stay.roomId} and state = 'clean'`;
      const about = { stay: `#${stay.number}`, name: stay.guest, room: stay.room };
      await audit(tx, me.id, "stay.check_out", id, { ...about, total: made.total });
      if (onTime) await audit(tx, me.id, "stay.left_on_time", id, { ...about, departure: stay.departure });
      return made;
    });
    return reply.code(201).send(sale);
  });
}
