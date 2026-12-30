import { can, formatDecimal, priceCart, type Item, type Me, type Sale } from "karobar-core/shared";
import {
  api, ApiError, Checkout, CustomerDialog, Dialog, edited, Field, Form, Loaded, Money, newId, readNumber, Select, useLang, useLoad, useMoney, useSettings, useToast, useWhen,
} from "karobar-core/ui";
import { useRef, useState } from "react";
import { billLines, type Extra, nightsBetween, nightsStayed, type Stay } from "../shared.ts";
import { ChangeDialog } from "./booking.tsx";
import { Day, dayText, GuestFields, nightsText, peopleText, readGuest, ReasonDialog, StayTag } from "./parts.tsx";

export type Step = "check-in" | "check-out";
type Doing = Step | "change" | "guest" | "account" | "cancelled" | "no_show" | "extra" | { remove: Extra };

/** One stay: who, where, when and the bill. Given a `step`, it goes straight to that and closes when it is done. */
export function StayDialog({ id, me, step, onClose }: { id: string; me: Me; step?: Step | undefined; onClose: () => void }) {
  const { t } = useLang();
  const toast = useToast();
  const load = useLoad<Stay>(`/stays/${id}`);
  const [doing, setDoing] = useState<Doing | undefined>(step);
  const stay = load.data;
  // Asks the server again after every step, because a save may have worked although its answer got lost.
  const back = () => { setDoing(undefined); if (step) onClose(); else void load.reload(); };

  if (stay && doing === "check-in" && stay.status === "booked") return <CheckIn stay={stay} onReload={load.reload} onChange={() => setDoing("change")} onClose={back} />;
  if (stay && doing === "check-out" && stay.status === "in_house") return <CheckOut me={me} stay={stay} onReload={load.reload} onClose={back} />;
  if (stay && doing === "change" && step) return <ChangeDialog me={me} stay={stay} onClose={() => { setDoing(step); void load.reload(); }} />;

  return (
    <Dialog title={stay?.guest ?? t("Stay")} onClose={onClose}>
      <Loaded from={load}>{(s) => <Details stay={s} me={me} onDo={setDoing} />}</Loaded>
      {stay && doing === "change" && <ChangeDialog me={me} stay={stay} onClose={back} />}
      {stay && doing === "account" && <CustomerDialog id={stay.customer.id} me={me} onClose={back} />}
      {stay && doing === "extra" && <AddExtra stay={stay} onClose={back} />}
      {stay && doing === "guest" && <GuestDialog stay={stay} onClose={back} />}
      {stay && (doing === "cancelled" || doing === "no_show") && (
        <ReasonDialog title={t(doing === "no_show" ? "Mark as a no-show" : "Cancel the booking")} submit={t(doing === "no_show" ? "Mark as a no-show" : "Cancel the booking")} onClose={back}
          onSave={async (reason) => {
            await api("POST", `/stays/${id}/cancel`, { status: doing, reason });
            toast(t("Room {room} is free again", { room: stay.room }));
            back();
          }}>
          <p>{t("Money paid in advance stays on the guest's account. A manager can pay it back from there.")}
            {stay.customer.balance < 0 && <> {t("Paid ahead")}: <strong><Money value={-stay.customer.balance} /></strong></>}</p>
        </ReasonDialog>
      )}
      {stay && typeof doing === "object" && (
        <ReasonDialog title={t("Remove {name}", { name: doing.remove.name })} submit={t("Remove from the bill")} onClose={back}
          onSave={async (reason) => { await api("POST", `/stays/${id}/extras/${doing.remove.id}/remove`, { reason }); back(); }} />
      )}
    </Dialog>
  );
}

function Details({ stay, me, onDo }: { stay: Stay; me: Me; onDo: (doing: Doing) => void }) {
  const { t } = useLang();
  const when = useWhen();
  const { status, details, day } = stay;
  const [booked, inHouse] = [status === "booked", status === "in_house"];
  const last = stay.rooms.at(-1)!;
  const fact = (label: string, value: React.ReactNode) => <div><dt>{label}</dt><dd className="end">{value}</dd></div>;
  return (
    <div className="stay">
      <div className="form">
        <dl className="ledger facts">
          {fact(t("Stay"), <><bdi dir="ltr" className="num">#{stay.number}</bdi> <StayTag status={status} /></>)}
          {fact(t("Room"), <><bdi dir="ltr" className="num">{stay.room}</bdi> <bdi>{last.typeName}</bdi></>)}
          {fact(t("Arrival"), <><Day day={stay.arrival} withYear /> {booked && stay.arrival < day && <span className="tag">{t("Late")}</span>}</>)}
          {fact(t("Departure"), <><Day day={stay.departure} withYear /> {inHouse && stay.departure < day && <span className="tag">{t("Late")}</span>}</>)}
          {fact(t("Guests"), peopleText(t, stay.adults, stay.children))}
          {stay.phone && fact(t("Phone"), <bdi dir="ltr" className="num">{stay.phone}</bdi>)}
          {fact(t("ID card"), details.idCard ? <bdi dir="ltr" className="num">{details.idCard}</bdi> : <span className="quiet">{t("Not given")}</span>)}
          {details.nationality && fact(t("Nationality"), <bdi>{details.nationality}</bdi>)}
          {details.vehicle && fact(t("Vehicle number"), <bdi dir="ltr" className="num">{details.vehicle}</bdi>)}
          {stay.checkedInAt && fact(t("Checked in"), <span className="num" dir="ltr">{when.full(stay.checkedInAt)}</span>)}
          {stay.checkedOutAt && fact(t("Checked out"), <span className="num" dir="ltr">{when.full(stay.checkedOutAt)}</span>)}
          {stay.receipt !== null && fact(t("Receipt"), <bdi dir="ltr" className="num">#{stay.receipt}</bdi>)}
          {stay.note && fact(t("Note"), <bdi>{stay.note}</bdi>)}
          {stay.reason && fact(t("Reason"), <bdi>{stay.reason}</bdi>)}
        </dl>
        <div className="actions">
          {(booked || inHouse) && <button type="button" onClick={() => onDo("change")}>{t(inHouse ? "Extend, shorten or move" : "Change the booking")}</button>}
          <button type="button" onClick={() => onDo("guest")}>{t("Guest's details")}</button>
          {booked && <button type="button" onClick={() => onDo("cancelled")}>{t("Cancel the booking")}</button>}
          {booked && stay.arrival <= day && <button type="button" onClick={() => onDo("no_show")}>{t("Mark as a no-show")}</button>}
        </div>
      </div>
      <div className="form">
        {(booked || inHouse || status === "checked_out") && <>
          <h3>{t(booked ? "What it will cost" : inHouse ? "Bill so far" : "Bill")}</h3>
          <Bill stay={stay} until={inHouse ? day : stay.departure} onRemove={inHouse && can(me, "stays.manage") ? (extra) => onDo({ remove: extra }) : undefined} />
        </>}
        <div className="actions">
          {inHouse && <button type="button" onClick={() => onDo("extra")}>{t("Add an extra")}</button>}
          <button type="button" onClick={() => onDo("account")}>{t(booked || inHouse ? "Take an advance" : "Guest's account")}</button>
        </div>
        {booked && <button type="button" className="primary" onClick={() => onDo("check-in")}>{t("Check in")}</button>}
        {inHouse && <button type="button" className="pay" onClick={() => onDo("check-out")}>{t("Check out")}</button>}
      </div>
    </div>
  );
}

const totals = (stay: Stay, until: string, pricesIncludeTax: boolean) => priceCart(billLines(stay, until), 0, pricesIncludeTax);

function Bill({ stay, until, onRemove }: { stay: Stay; until: string; onRemove?: ((extra: Extra) => void) | undefined }) {
  const { t } = useLang();
  const money = useMoney();
  const { pricesIncludeTax } = useSettings().settings;
  const rooms = nightsStayed(stay.rooms, until);
  const bill = totals(stay, until, pricesIncludeTax);
  const { balance } = stay.customer;
  const open = stay.status !== "checked_out";
  return (
    <dl className="ledger facts bill-lines">
      {rooms.map((r, i) => (
        <div key={r.id}><dt>{t("Room {room}, {type}", { room: r.room, type: r.typeName })}
          <small>{nightsText(t, nightsBetween(r.from, r.to))}, {t("{price} a night", { price: money(r.price) })}</small></dt><dd><Money value={bill.lines[i]!.subtotal} /></dd></div>
      ))}
      {stay.extras.map((e, i) => (
        <div key={e.id}><dt><bdi>{e.name}</bdi><small><bdi dir="ltr" className="num">{formatDecimal(e.qty, 3)} {e.unit} × {formatDecimal(e.price, 2)}</bdi></small></dt>
          <dd>{onRemove && <button type="button" className="link" aria-label={t("Remove {name}", { name: e.name })} onClick={() => onRemove(e)}>{t("Remove")}</button>} <Money value={bill.lines[rooms.length + i]!.subtotal} /></dd></div>
      ))}
      {bill.tax > 0 && <div><dt>{t(pricesIncludeTax ? "Tax included" : "Tax")}</dt><dd><Money value={bill.tax} /></dd></div>}
      <div className="grand"><dt>{t("Total")}</dt><dd><Money value={bill.total} /></dd></div>
      {open && balance < 0 && <>
        <div><dt>{t("Paid ahead")}</dt><dd><Money value={-balance} /></dd></div>
        <div><dt>{t("Left to pay")}</dt><dd><Money value={Math.max(0, bill.total + balance)} /></dd></div>
      </>}
      {open && balance > 0 && <div><dt>{t("Already owes")}</dt><dd><Money value={balance} /></dd></div>}
    </dl>
  );
}

function CheckIn({ stay, onReload, onChange, onClose }: { stay: Stay; onReload: () => Promise<void>; onChange: () => void; onClose: () => void }) {
  const { t } = useLang();
  const toast = useToast();
  const [error, setError] = useState<Error>();
  const [was] = useState(stay.details);
  const early = stay.arrival > stay.day;
  const ready = stay.roomState === "clean" && !early;
  return (
    <Dialog title={t("Check in {name}", { name: stay.guest })} onClose={onClose}>
      <dl className="ledger facts">
        <div><dt>{t("Room")}</dt><dd><bdi dir="ltr" className="num">{stay.room}</bdi> <bdi>{stay.rooms.at(-1)!.typeName}</bdi></dd></div>
        <div><dt>{t("Departure")}</dt><dd className="end"><Day day={stay.departure} /> <small>{nightsText(t, nightsBetween(stay.arrival, stay.departure))}</small></dd></div>
        <div><dt>{t("Guests")}</dt><dd>{peopleText(t, stay.adults, stay.children)}</dd></div>
        {stay.note && <div><dt>{t("Note")}</dt><dd className="end"><bdi>{stay.note}</bdi></dd></div>}
      </dl>
      {stay.arrival < stay.day && <p>{t("This room was held from {day}, so the bill starts from then. To charge from today, change the arrival first.", { day: dayText(stay.arrival) })}</p>}
      {early && <p className="short">{t("This booking starts on a later day. Change the arrival to today first.")}</p>}
      {stay.roomState === "dirty" && <p className="short">{t("This room is not clean yet. Mark it clean first, or choose another room.")}</p>}
      {stay.roomState === "out_of_order" && <p className="short">{t("This room is out of order. Choose another room.")}</p>}
      {error && <p className="short" role="alert">{t(error.message)}</p>}
      {(!ready || stay.arrival < stay.day) && <div className="actions">
        {stay.roomState === "dirty" && <button type="button" onClick={() => api("POST", `/rooms/${stay.roomId}/state`, { state: "clean" }).then(onReload, setError)}>{t("Mark clean")}</button>}
        <button type="button" onClick={onChange}>{t("Change the booking")}</button>
      </div>}
      {ready && (
        <Form submit={t("Check in")} onSubmit={async (data) => {
          await api("POST", `/stays/${stay.id}/check-in`, { details: edited(was, readGuest(data)) });
          toast(t("Checked in to room {room}", { room: stay.room }));
          onClose();
        }}>
          <GuestFields details={was} />
        </Form>
      )}
    </Dialog>
  );
}

function GuestDialog({ stay, onClose }: { stay: Stay; onClose: () => void }) {
  const { t } = useLang();
  const [was] = useState(stay.details);
  return (
    <Dialog title={t("Guest's details")} onClose={onClose}>
      <Form submit={t("Save")} onSubmit={async (data) => { await api("PUT", `/stays/${stay.id}/guest`, edited(was, readGuest(data))); onClose(); }}>
        <GuestFields details={was} />
      </Form>
    </Dialog>
  );
}

function CheckOut({ me, stay, onReload, onClose }: { me: Me; stay: Stay; onReload: () => Promise<void>; onClose: () => void }) {
  const { t } = useLang();
  const { pricesIncludeTax } = useSettings().settings;
  const overdue = stay.day > stay.departure;
  const [late, setLate] = useState<"stayed" | "left_on_time">();
  const [paying, setPaying] = useState(false);
  const until = late === "left_on_time" ? stay.departure : stay.day;
  if (paying) {
    return <Checkout total={totals(stay, until, pricesIncludeTax).total} customer={stay.customer} send={(paid) => api<Sale>("POST", `/stays/${stay.id}/check-out`, { ...paid, late, balance: stay.customer.balance })}
      onClose={(sale) => { if (sale) onClose(); else { setPaying(false); void onReload(); } }} />;
  }
  const count = (day: string) => nightsText(t, nightsStayed(stay.rooms, day).reduce((n, r) => n + nightsBetween(r.from, r.to), 0));
  return (
    <Dialog title={t("Check out {name}", { name: stay.guest })} onClose={onClose}>
      {overdue && (
        <fieldset className="choices late">
          <legend>{t("This guest was due to leave on {day}", { day: dayText(stay.departure) })}</legend>
          <label><input type="radio" name="late" checked={late === "stayed"} onChange={() => setLate("stayed")} />{t("They stayed until today. Charge {nights}.", { nights: count(stay.day) })}</label>
          {can(me, "stays.manage")
            ? <label><input type="radio" name="late" checked={late === "left_on_time"} onChange={() => setLate("left_on_time")} />{t("They left on time. Charge {nights}.", { nights: count(stay.departure) })}</label>
            : <p className="hint">{t("If they left on time, a manager can check them out without the extra nights.")}</p>}
        </fieldset>
      )}
      {stay.day < stay.departure && <p>{t(stay.arrival === stay.day ? "They arrived today, so one night is charged. The other nights are free to book again."
        : "They are leaving early. Only the nights they stayed are charged, and the rest are free to book again.")}</p>}
      <Bill stay={stay} until={until} />
      <button type="button" className="pay" disabled={overdue && !late} onClick={() => setPaying(true)}>{t("Take payment")}</button>
    </Dialog>
  );
}

function AddExtra({ stay, onClose }: { stay: Stay; onClose: () => void }) {
  const { t } = useLang();
  const money = useMoney();
  const items = useLoad<Item[]>("/items");
  const id = useRef(newId());
  return (
    <Dialog title={t("Add an extra")} onClose={onClose}>
      <Loaded from={items}>{(all) => all.length === 0 ? <p className="quiet">{t("Nothing to add yet. A manager can add laundry, meals and drinks on the Extras page.")}</p> : (
        <Form submit={t("Add to the bill")} onSubmit={async (data) => {
          try {
            await api("POST", `/stays/${stay.id}/extras`, { id: id.current, itemId: data.get("itemId"), qty: readNumber(data, "qty") });
          } catch (e) {
            if (e instanceof ApiError && e.code === "already_saved") id.current = newId();
            throw e;
          }
          onClose();
        }}>
          <Select label={t("What")} name="itemId" required autoFocus options={[["", t("Choose something")], ...all.map((i) => [i.id, `${i.name} · ${money(i.price)}`] as const)]} />
          <Field label={t("How many")} name="qty" inputMode="decimal" defaultValue="1" required dir="ltr" />
        </Form>
      )}</Loaded>
    </Dialog>
  );
}
