import { can } from "karobar-core/shared";
import { api, Loaded, useLang, useLoad, useSettled, useToast } from "karobar-core/ui";
import { useState } from "react";
import { nightsBetween, type Room, type StaySummary } from "../shared.ts";
import { BookDialog } from "./booking.tsx";
import { Day, nightsText, peopleText, REFRESH, type Screen, StayTag } from "./parts.tsx";
import { type Step, StayDialog } from "./stay.tsx";

/** The day's work: each guest or room with its next step one press away. */
export function TodayScreen({ me }: Screen) {
  const { t } = useLang();
  const toast = useToast();
  const today = useLoad<{ day: string; stays: StaySummary[] }>("/today", REFRESH);
  const rooms = useLoad<Room[]>("/rooms", REFRESH);
  const [open, setOpen] = useState<{ id: string; step?: Step }>();
  const [booking, setBooking] = useState<"book" | "walk-in">();
  const [typed, setTyped] = useState("");
  const q = useSettled(typed.trim());
  const reload = () => { void today.reload(); void rooms.reload(); };
  const clean = async (room: Room) => {
    try {
      await api("POST", `/rooms/${room.id}/state`, { state: "clean" });
      toast(t("Room {room} is clean", { room: room.number }));
    } catch (e) { toast(t((e as Error).message)); }
    reload();
  };

  const name = (s: StaySummary) => <button type="button" className="link" onClick={() => setOpen({ id: s.id })}><bdi>{s.guest}</bdi></button>;
  const step = (s: StaySummary, next: Step, text: string, label: string) => (
    <button type="button" className="primary" aria-label={label} onClick={() => setOpen({ id: s.id, step: next })}>{text}</button>
  );
  const row = (s: StaySummary, about: React.ReactNode, action?: React.ReactNode) => (
    <li key={s.id}><strong className="num" dir="ltr">{s.room}</strong><span className="what">{name(s)}<small>{about}</small></span>{action}</li>
  );
  const list = (title: string, empty: string, rows: React.ReactNode[]) => (
    <div><h2>{title} <span className="quiet num">{rows.length || ""}</span></h2>
      {rows.length === 0 ? <p className="quiet">{empty}</p> : <ul className="ledger jobs">{rows}</ul>}</div>
  );

  return (
    <section className="wide">
      <div className="title"><h1>{t("Today")} {today.data && <small className="date"><Day day={today.data.day} /></small>}</h1>
        {today.data && (rooms.data?.length ?? 0) > 0 && <div className="actions">
          <button type="button" className="primary" onClick={() => setBooking("walk-in")}>{t("Walk-in")}</button>
          <button type="button" className="primary" onClick={() => setBooking("book")}>{t("New booking")}</button>
        </div>}
      </div>
      <div className="filters"><input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} aria-label={t("Find a booking by name, phone or number")} placeholder={t("Find a booking by name, phone or number")} /></div>
      {q !== "" && <Found key={q} q={q} onOpen={(id) => setOpen({ id })} />}
      <Loaded from={rooms}>{(all) => all.length === 0
        ? <p className="quiet">{t(can(me, "rooms.setup") ? "No rooms yet. Add your room types and rooms on the Rooms page to start taking guests." : "No rooms yet. Ask a manager to add them on the Rooms page.")}</p>
        : <Loaded from={today}>{({ day, stays }) => {
          const here = stays.filter((s) => s.status === "in_house");
          const dirty = all.filter((r) => r.state === "dirty").toSorted((a, b) => Number(b.arriving) - Number(a.arriving));
          return (
            <div className="report">
              {list(t("Arriving"), t("Nobody else is due today."), stays.filter((s) => s.status === "booked").toSorted((a, b) => a.arrival.localeCompare(b.arrival)).map((s) => row(s, <>
                {s.arrival < day && <span className="tag">{t("Due")} <Day day={s.arrival} /></span>} {nightsText(t, nightsBetween(s.arrival, s.departure))}, {peopleText(t, s.adults, s.children)}
                {s.roomState !== "clean" && <> <span className="tag wait">{t(s.roomState)}</span></>}</>, step(s, "check-in", t("Check in"), t("Check in {name}", { name: s.guest })))))}
              {list(t("Leaving"), t("Nobody is due to leave today."), here.filter((s) => s.departure <= day).toSorted((a, b) => a.departure.localeCompare(b.departure)).map((s) => row(s, <>
                {s.departure < day && <span className="tag">{t("Due")} <Day day={s.departure} /></span>} {nightsText(t, nightsBetween(s.arrival, day))}{s.phone && <> · <bdi dir="ltr" className="num">{s.phone}</bdi></>}</>, step(s, "check-out", t("Check out"), t("Check out {name}", { name: s.guest })))))}
              {list(t("Rooms to clean"), t("Every room is clean."), dirty.map((r) => (
                <li key={r.id}><strong className="num" dir="ltr">{r.number}</strong><span className="what"><bdi>{r.typeName}</bdi>
                  <small>{r.arriving && <span className="tag">{t("Guest arriving today")}</span>} {r.occupied && t("Guest inside")}</small></span>
                  <button type="button" aria-label={t("Mark room {room} clean", { room: r.number })} onClick={() => void clean(r)}>{t("Mark clean")}</button></li>
              )))}
              {list(t("In house"), t("No guests in the hotel."), here.map((s) => row(s, <>{t("Until")} <Day day={s.departure} />, {peopleText(t, s.adults, s.children)}</>)))}
            </div>
          );
        }}</Loaded>}</Loaded>
      {booking && today.data && <BookDialog me={me} today={today.data.day} walkIn={booking === "walk-in"} onClose={() => { setBooking(undefined); reload(); }}
        onDone={(stay) => { setBooking(undefined); setOpen({ id: stay.id }); reload(); }} />}
      {open && <StayDialog key={open.id} id={open.id} step={open.step} me={me} onClose={() => { setOpen(undefined); reload(); }} />}
    </section>
  );
}

function Found({ q, onOpen }: { q: string; onOpen: (id: string) => void }) {
  const { t } = useLang();
  const found = useLoad<StaySummary[]>(`/stays?q=${encodeURIComponent(q)}`);
  return (
    <Loaded from={found}>{(rows) => rows.length === 0 ? <p className="quiet">{t("No booking matches {text}", { text: q })}</p> : (
      <div className="scroll"><table className="ledger rows">
        <thead><tr><th>{t("Guest")}</th><th>{t("Room")}</th><th>{t("Arrival")}</th><th>{t("Departure")}</th><th>{t("Status")}</th></tr></thead>
        <tbody>{rows.map((s) => (
          <tr key={s.id}><td><button type="button" className="link" onClick={() => onOpen(s.id)}><bdi>{s.guest}</bdi> <bdi dir="ltr" className="num">#{s.number}</bdi></button></td>
            <td><bdi dir="ltr" className="num">{s.room}</bdi></td><td><Day day={s.arrival} withYear /></td><td><Day day={s.departure} withYear /></td><td><StayTag status={s.status} /></td></tr>
        ))}</tbody>
      </table></div>
    )}</Loaded>
  );
}
