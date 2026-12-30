import { type Customer, QTY } from "karobar-core/shared";

/** The longest stay that can be booked at once. */
export const MAX_NIGHTS = 365;
/** How far ahead an arrival can be, to catch a mistyped year. */
export const MAX_DAYS_AHEAD = 730;
/** The most of one extra that can be added at once: a thousand. */
export const MAX_EXTRA = 1_000 * QTY;
/** Days across the calendar. */
export const CALENDAR_DAYS = 14;

export const roomStates = ["clean", "dirty", "out_of_order"] as const;
export type RoomState = (typeof roomStates)[number];
export type StayStatus = "booked" | "in_house" | "checked_out" | "cancelled" | "no_show";

export interface RoomType { id: string; name: string; price: number; taxRate: number; sleeps: number }
/** What everyone may see of a room, housekeepers included: nothing about guests or money. */
export interface Room {
  id: string; number: string; floor: string; typeId: string; typeName: string; sleeps: number; active: boolean;
  state: RoomState; stateReason: string;
  /** A guest has it now. */
  occupied: boolean;
  /** Someone is due to check in to it today. */
  arriving: boolean;
}
/** A room nobody has booked on the nights asked for. */
export interface FreeRoom extends RoomType { typeId: string; number: string; state: RoomState; occupied: boolean }

export interface StaySummary {
  id: string; number: number; status: StayStatus; guest: string; phone: string; adults: number; children: number; note: string;
  roomId: string; room: string; roomState: RoomState; arrival: string; departure: string;
}
/** Nights in one room at one price: from the first night to the morning they leave it. */
export interface StayRoom { id: string; roomId: string; room: string; typeId: string; typeName: string; from: string; to: string; price: number; taxRate: number }
export interface Extra { id: string; itemId: string; name: string; unit: string; qty: number; price: number; taxRate: number; addedAt: string }
export interface GuestDetails { idCard: string; nationality: string; vehicle: string }
export interface Stay extends StaySummary {
  customer: Customer; details: GuestDetails; rooms: StayRoom[]; extras: Extra[]; reason: string;
  checkedInAt: string | null; checkedOutAt: string | null; receipt: number | null;
  /** Today, by the hotel's clock. */
  day: string;
}
export interface Bar { stayId: string; roomId: string; from: string; to: string; status: StayStatus; guest: string; late: boolean }
export interface Calendar { day: string; from: string; rooms: Pick<Room, "id" | "number" | "typeName" | "state">[]; bars: Bar[] }
/** One night's business. Revenue is before tax. */
export interface Night { day: string; rooms: number; taken: number; revenue: number }

/** Days are YYYY-MM-DD, so they compare as text. */
export const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);
export const nightsBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/**
 * The nights to charge a guest who leaves on `until`: every night they slept here, however long they booked,
 * and one night for someone who comes and goes on the same day.
 */
export function nightsStayed(rooms: StayRoom[], until: string): StayRoom[] {
  const last = rooms.at(-1)!;
  const slept = rooms.map((r) => (r === last ? { ...r, to: until } : r)).filter((r) => r.to > r.from);
  return slept.length > 0 ? slept : [{ ...last, to: addDays(last.from, 1) }];
}

export interface BillLine { itemId?: string; name: string; unit: string; qty: number; price: number; taxRate: number }
/** The lines of a bill: nights, then extras. The server charges these and the screen adds up the same ones, so the two always agree. */
export function billLines(stay: Pick<Stay, "rooms" | "extras">, until: string): BillLine[] {
  return [
    ...nightsStayed(stay.rooms, until).map((r) => ({
      name: `Room ${r.room}, ${r.typeName}`, unit: "night", qty: nightsBetween(r.from, r.to) * QTY, price: r.price, taxRate: r.taxRate,
    })),
    ...stay.extras.map(({ itemId, name, unit, qty, price, taxRate }) => ({ itemId, name, unit, qty, price, taxRate })),
  ];
}
