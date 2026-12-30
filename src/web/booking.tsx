import { can, parseDecimal, priceCart, formatDecimal, QTY, type Customer, type Me } from "karobar-core/shared";
import { api, ApiError, CustomerPicker, Dialog, edited, Field, Form, Loaded, newId, Select, TextArea, useLang, useLoad, useMoney, useSettings, useToast } from "karobar-core/ui";
import { useRef, useState } from "react";
import { addDays, type FreeRoom, nightsBetween, type Stay } from "../shared.ts";
import { GuestFields, nightsText, readGuest } from "./parts.tsx";

interface Place { arrival: string; departure: string; roomId: string }

/** The dates, the room and the price, which depend on one another. `ready` keeps to rooms a guest can walk into now. */
function usePlace({ me, today, start, stay, ready, fixedArrival }: { me: Me; today: string; start: Place; stay?: Stay; ready: boolean; fixedArrival: boolean }) {
  const { t } = useLang();
  const money = useMoney();
  const { settings } = useSettings();
  const [place, setPlace] = useState(start);
  const [typed, setTyped] = useState("");
  const { arrival, departure } = place;
  // Someone in house needs another room only from tonight.
  const from = stay?.status === "in_house" ? today : arrival;
  const to = departure > from ? departure : addDays(from, 1);
  const free = useLoad<FreeRoom[]>(`/free-rooms?from=${from}&to=${to}${stay ? `&stay=${stay.id}` : ""}`);
  const rooms = free.data?.filter((r) => !ready || r.id === stay?.roomId || (r.state === "clean" && !r.occupied)) ?? [];
  const room = rooms.find((r) => r.id === place.roomId);
  const last = stay?.rooms.at(-1);
  // The same rule as the server: another room of the same type keeps the agreed price.
  const usual = room && (last && last.typeId === room.typeId ? last : room);
  const price = typed.trim() === "" ? usual?.price ?? null : parseDecimal(typed, 2);
  const nights = nightsBetween(arrival, departure);
  const total = !stay && usual && price !== null && nights > 0 ? priceCart([{ price, qty: nights * QTY, taxRate: usual.taxRate }], 0, settings.pricesIncludeTax).total : null;

  const about = (r: FreeRoom) => [r.number, r.name, money(last && last.typeId === r.typeId ? last.price : r.price),
    ...(r.state === "clean" ? [] : [t(r.state)]), ...(r.occupied ? [t("Guest inside")] : [])].join(" · ");
  const fields = (
    <>
      <div className="pair">
        {!fixedArrival && <Field label={t("Arrival")} type="date" value={arrival} min={today < arrival ? today : arrival} required onChange={(e) => {
          const next = e.target.value;
          // Keeps the number of nights when the arrival moves.
          if (next) setPlace({ ...place, arrival: next, departure: addDays(next, Math.max(1, nights)) });
        }} />}
        <Field label={t("Departure")} type="date" value={departure} min={stay?.status === "in_house" ? today : addDays(arrival, 1)} required
          hint={nights > 0 ? nightsText(t, nights) : undefined} onChange={(e) => e.target.value && setPlace({ ...place, departure: e.target.value })} />
      </div>
      <Loaded from={free}>{() => (
        <Select label={t("Room")} required value={room?.id ?? ""} onChange={(e) => setPlace({ ...place, roomId: e.target.value })}
          hint={rooms.length === 0 ? t("No room is free on all those nights. Try other dates.") : !room && place.roomId ? t("The room you had is not free on all those nights. Choose another room or other dates.")
            : room ? t("Sleeps {n}", { n: room.sleeps }) : ready ? t("Only clean, empty rooms are listed.") : t("Only rooms free on all those nights are listed.")}
          options={[["", t("Choose a room")], ...rooms.map((r) => [r.id, about(r)] as const)]} />
      )}</Loaded>
      {usual && (can(me, "stays.manage")
        ? <Field label={t("Price for one night")} inputMode="decimal" dir="ltr" value={typed} placeholder={formatDecimal(usual.price, 2)} onChange={(e) => setTyped(e.target.value)}
            hint={t(stay?.status === "in_house" ? "Leave empty for the usual price. A new price counts from tonight." : "Leave empty for the usual price.")} />
        : <p>{t("{price} a night", { price: money(usual.price) })} <span className="hint">{t("Only a manager can agree another price.")}</span></p>)}
      {total !== null && <p className="due"><span>{nightsText(t, nights)}</span> <bdi dir="ltr" className="num">{money(total)}</bdi></p>}
    </>
  );
  return { fields, read: () => {
    if (!free.fresh) throw new Error("Still checking which rooms are free. Try again in a moment.");
    if (!room) throw new Error("Choose a room");
    if (price === null) throw new Error("Enter an amount like 1250 or 1250.50");
    return { arrival, departure, roomId: room.id, price };
  } };
}

function People({ stay }: { stay?: Stay }) {
  const { t } = useLang();
  return (
    <>
      <div className="pair">
        <Field label={t("Adults")} name="adults" type="number" min={1} max={50} defaultValue={stay?.adults ?? 1} required dir="ltr" />
        <Field label={t("Children")} name="children" type="number" min={0} max={50} defaultValue={stay?.children ?? 0} required dir="ltr" />
      </div>
      <TextArea label={t("Note")} name="note" rows={2} defaultValue={stay?.note} maxLength={500} placeholder={t("Arriving late, extra mattress")} />
    </>
  );
}
const readPeople = (data: FormData) => ({ adults: Number(data.get("adults")), children: Number(data.get("children")), note: String(data.get("note")).trim() });

/** Books a room, or with `walkIn` checks in someone who is standing at the desk. */
export function BookDialog({ me, today, walkIn = false, start, onClose, onDone }: {
  me: Me; today: string; walkIn?: boolean; start?: { arrival: string; roomId: string }; onClose: () => void; onDone: (stay: Stay) => void;
}) {
  const { t } = useLang();
  const toast = useToast();
  const id = useRef(newId());
  const [guest, setGuest] = useState<Customer>();
  const arrival = start?.arrival ?? today;
  const place = usePlace({ me, today, ready: walkIn, fixedArrival: walkIn, start: { arrival, departure: addDays(arrival, 1), roomId: start?.roomId ?? "" } });
  return (
    <Dialog title={t(walkIn ? "Walk-in guest" : "New booking")} onClose={onClose}>
      <Form submit={t(walkIn ? "Check in" : "Book")} onSubmit={async (data) => {
        if (!guest) throw new Error("Choose the guest, or add a new one");
        try {
          const stay = await api<Stay>("POST", "/stays", { id: id.current, customerId: guest.id, ...place.read(), ...readPeople(data),
            ...(walkIn ? { checkIn: true, details: readGuest(data) } : {}) });
          toast(t(walkIn ? "Checked in to room {room}" : "Booked room {room}", { room: stay.room }));
          onDone(stay);
        } catch (e) {
          if (e instanceof ApiError && e.code === "already_saved") id.current = newId();
          throw e;
        }
      }}>
        <CustomerPicker label={t("Guest")} value={guest} onChange={setGuest} required />
        {place.fields}
        {walkIn && <GuestFields hint={t("Leave empty to keep what an earlier stay saved.")} />}
        <People />
      </Form>
    </Dialog>
  );
}

/** Changes a booking, or extends, shortens, moves or reprices the stay of someone in house. */
export function ChangeDialog({ me, stay: latest, onClose }: { me: Me; stay: Stay; onClose: () => void }) {
  const { t } = useLang();
  const [stay] = useState(latest); // what the form starts from, whatever loads behind it
  const inHouse = stay.status === "in_house";
  const place = usePlace({ me, today: stay.day, stay, ready: inHouse, fixedArrival: inHouse, start: stay });
  return (
    <Dialog title={t(inHouse ? "Change the stay" : "Change the booking")} onClose={onClose}>
      <Form submit={t("Save")} onSubmit={async (data) => {
        const { arrival, departure, roomId, adults, children, note } = stay;
        const was = { arrival, departure, roomId, price: stay.rooms.at(-1)!.price, adults, children, note };
        const changes = edited(was, { ...place.read(), ...readPeople(data) });
        if (Object.keys(changes).length > 0) await api("PATCH", `/stays/${stay.id}`, { ...changes, was });
        onClose();
      }}>
        {place.fields}
        {inHouse && <p className="hint">{t("Another room counts from tonight. Nights already slept stay on the bill as they were.")}</p>}
        <People stay={stay} />
      </Form>
    </Dialog>
  );
}
