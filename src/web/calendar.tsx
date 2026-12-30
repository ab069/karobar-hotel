import { can } from "karobar-core/shared";
import { Field, Loaded, useLang, useLoad, useWhen } from "karobar-core/ui";
import { Fragment, useState, type KeyboardEvent } from "react";
import { addDays, type Bar, type Calendar, CALENDAR_DAYS, nightsBetween } from "../shared.ts";
import { BookDialog } from "./booking.tsx";
import { dayText, REFRESH, type Screen } from "./parts.tsx";
import { StayDialog } from "./stay.tsx";

/** Part of a room's row: some days with bars on them, or one free day. `end` is the column after its last. */
interface Cell { start: number; end: number; bars: Bar[] }

/** Splits a room's fourteen days into cells. Bars that share a day, as when a room is let twice in one, share a cell. */
export function cellsOf(bars: Bar[], from: string): Cell[] {
  const cells: Cell[] = [];
  for (const bar of bars) {
    const start = Math.max(0, nightsBetween(from, bar.from));
    const end = Math.min(CALENDAR_DAYS, nightsBetween(from, bar.to));
    const last = cells.at(-1);
    if (last && start < last.end) { last.bars.push(bar); last.end = Math.max(last.end, end); } else cells.push({ start, end, bars: [bar] });
  }
  const taken = new Set(cells.flatMap((c) => Array.from({ length: c.end - c.start }, (_, i) => c.start + i)));
  for (let i = 0; i < CALENDAR_DAYS; i++) if (!taken.has(i)) cells.push({ start: i, end: i + 1, bars: [] });
  return cells.toSorted((a, b) => a.start - b.start);
}

export function CalendarScreen({ me }: Screen) {
  const { t } = useLang();
  const today = useWhen().today();
  const [from, setFrom] = useState(today);
  const load = useLoad<Calendar>(`/calendar?from=${from}`, REFRESH);
  const [booking, setBooking] = useState<{ arrival: string; roomId: string }>();
  const [open, setOpen] = useState<string>();
  return (
    <section className="wide">
      <div className="title"><h1>{t("Calendar")}</h1>
        <div className="actions">
          <button type="button" onClick={() => setFrom(addDays(from, -7))}>{t("Previous week")}</button>
          <button type="button" onClick={() => setFrom(today)} disabled={from === today}>{t("Today")}</button>
          <button type="button" onClick={() => setFrom(addDays(from, 7))}>{t("Next week")}</button>
          <div className="go"><Field label={t("Go to")} type="date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} /></div>
        </div>
      </div>
      <Loaded from={load}>{(data) => data.rooms.length === 0
        ? <p className="quiet">{t(can(me, "rooms.setup") ? "No rooms yet. Add your room types and rooms on the Rooms page to start taking guests." : "No rooms yet. Ask a manager to add them on the Rooms page.")}</p>
        : <Grid data={data} onBook={setBooking} onOpen={setOpen} />}</Loaded>
      <ul className="legend">
        <li><i className="bar booked" />{t("booked")}</li><li><i className="bar in_house" />{t("in_house")}</li>
        <li><i className="bar checked_out" />{t("checked_out")}</li><li><i className="bar booked late" />{t("Late")}</li>
      </ul>
      {booking && <BookDialog me={me} today={load.data?.day ?? today} start={booking} onClose={() => { setBooking(undefined); void load.reload(); }}
        onDone={(stay) => { setBooking(undefined); setOpen(stay.id); void load.reload(); }} />}
      {open && <StayDialog key={open} id={open} me={me} onClose={() => { setOpen(undefined); void load.reload(); }} />}
    </section>
  );
}

function Grid({ data, onBook, onOpen }: { data: Calendar; onBook: (at: { arrival: string; roomId: string }) => void; onOpen: (stayId: string) => void }) {
  const { t } = useLang();
  // Only the cell you are on takes a Tab, so two hundred free cells don't stand between you and the rest of the page.
  const [at, setAt] = useState({ row: 0, column: 0 });
  const days = Array.from({ length: CALENDAR_DAYS }, (_, i) => addDays(data.from, i));
  const rows = data.rooms.map((room) => ({ room, cells: cellsOf(data.bars.filter((b) => b.roomId === room.id), data.from) }));
  const usable = (cell: Cell) => cell.bars.length > 0 || days[cell.start]! >= data.day;
  const covers = (cell: Cell, column: number) => cell.start <= column && column < cell.end && usable(cell);
  const first = rows.flatMap(({ cells }, row) => cells.filter(usable).map((c) => ({ row, column: c.start })))[0];
  const here = rows[at.row]?.cells.some((c) => covers(c, at.column)) ? at : first;

  const move = (e: KeyboardEvent<HTMLTableElement>) => {
    const forward = document.documentElement.dir === "rtl" ? "ArrowLeft" : "ArrowRight";
    const back = forward === "ArrowLeft" ? "ArrowRight" : "ArrowLeft";
    if (!here || ![forward, back, "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    let next: { row: number; column: number } | undefined;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const by = e.key === "ArrowUp" ? -1 : 1;
      for (let row = here.row + by; rows[row] && !next; row += by) if (rows[row]!.cells.some((c) => covers(c, here.column))) next = { row, column: here.column };
    } else {
      const cells = rows[here.row]!.cells.filter(usable);
      const i = cells.findIndex((c) => covers(c, here.column));
      const cell = e.key === "Home" ? cells[0] : e.key === "End" ? cells.at(-1) : cells[e.key === forward ? i + 1 : i - 1];
      if (cell) next = { row: here.row, column: cell.start };
    }
    if (!next) return;
    setAt(next);
    const index = rows[next.row]!.cells.findIndex((c) => covers(c, next.column));
    e.currentTarget.querySelectorAll("tbody tr")[next.row]!.querySelectorAll("td")[index]!.querySelector("button")!.focus();
  };

  return (
    <>
    <p className="hint" id="calendar-help">{t("Press a free day to book it, or a booking to open it. The arrow keys move around.")}</p>
    <div className="scroll">
      <table className="ledger rows calendar" aria-label={t("Calendar")} aria-describedby="calendar-help" onKeyDown={move}>
        <thead><tr><th scope="col">{t("Room")}</th>{days.map((d) => (
          <th key={d} scope="col" aria-current={d === data.day ? "date" : undefined}><DayHead day={d} /></th>
        ))}</tr></thead>
        <tbody>{rows.map(({ room, cells }, row) => (
          <tr key={room.id}>
            <th scope="row"><bdi dir="ltr" className="num">{room.number}</bdi><small><bdi>{room.typeName}</bdi>{room.state !== "clean" && <> · {t(room.state)}</>}</small></th>
            {cells.map((cell) => {
              const day = days[cell.start]!;
              const tab = here && here.row === row && covers(cell, here.column) ? 0 : -1;
              const focus = () => setAt({ row, column: cell.start });
              return (
                <td key={cell.start} colSpan={cell.end - cell.start}>
                  {cell.bars.map((b) => (
                    <Fragment key={`${b.stayId}${b.from}`}>
                      <button type="button" tabIndex={tab} onFocus={focus} onClick={() => onOpen(b.stayId)}
                        className={`bar ${b.status}${b.late ? " late" : ""}${b.from < data.from ? " before" : ""}${b.to > addDays(data.from, CALENDAR_DAYS) ? " after" : ""}`}
                        aria-label={`${t("Room {room}", { room: room.number })}: ${b.guest}, ${dayText(b.from)} – ${dayText(b.to)}, ${t(b.status)}${b.late ? `, ${t("Late")}` : ""}`}>
                        <bdi>{b.guest}</bdi></button>
                    </Fragment>
                  ))}
                  {cell.bars.length === 0 && usable(cell) && (
                    <button type="button" className="free" tabIndex={tab} onFocus={focus} onClick={() => onBook({ arrival: day, roomId: room.id })}
                      aria-label={t("Book room {room} from {day}", { room: room.number, day: dayText(day) })}>+</button>
                  )}
                </td>
              );
            })}
          </tr>
        ))}</tbody>
      </table>
    </div>
    </>
  );
}

function DayHead({ day }: { day: string }) {
  const [week, date, month] = dayText(day).split(" ");
  return <span className="num" dir="ltr"><small>{week}</small>{date}<small>{month}</small></span>;
}
