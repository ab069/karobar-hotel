import { can, formatDecimal } from "karobar-core/shared";
import { api, ApiError, Dialog, edited, Field, Form, Loaded, Money, newId, readMoney, readNumber, Select, useLang, useLoad, useToast } from "karobar-core/ui";
import { useRef, useState } from "react";
import type { Room, RoomState, RoomType } from "../shared.ts";
import { ReasonDialog, REFRESH, RoomTag, type Screen } from "./parts.tsx";

/** Housekeeping for everyone, and for a manager the rooms themselves. */
export function RoomsScreen({ me }: Screen) {
  const { t } = useLang();
  const toast = useToast();
  const setup = can(me, "rooms.setup");
  const rooms = useLoad<Room[]>(`/rooms${setup ? "?all=1" : ""}`, REFRESH);
  const [dirty, setDirty] = useState(false);
  const [open, setOpen] = useState<{ broken: Room } | { edit: Room | undefined }>();
  const mark = async (room: Room, state: RoomState, reason?: unknown) => {
    await api("POST", `/rooms/${room.id}/state`, { state, reason });
    await rooms.reload();
  };
  const press = (room: Room, state: RoomState) => void mark(room, state).catch((e: Error) => { toast(t(e.message)); void rooms.reload(); });
  const close = () => { setOpen(undefined); void rooms.reload(); };

  return (
    <>
      <section className="wide">
        <div className="title"><h1>{t("Rooms")}</h1>{setup && <button type="button" className="primary" onClick={() => setOpen({ edit: undefined })}>{t("Add room")}</button>}</div>
        <Loaded from={rooms}>{(all) => {
          const shown = all.filter((r) => !dirty || (r.active && r.state === "dirty"));
          return all.length === 0 ? <p className="quiet">{t(setup ? "Add a room type below, such as Standard or Deluxe, and then your rooms." : "No rooms yet. Ask a manager to add them on the Rooms page.")}</p> : (
            <>
              <label className="check"><input type="checkbox" checked={dirty} onChange={(e) => setDirty(e.target.checked)} />{t("Only rooms to clean")}</label>
              {shown.length === 0 && <p className="quiet">{t("Every room is clean.")}</p>}
              {[...new Set(shown.map((r) => r.floor))].map((floor) => (
                <div key={floor} className="floor">
                  {floor && <h2><bdi>{floor}</bdi></h2>}
                  <ul className="rooms">{shown.filter((r) => r.floor === floor).map((r) => (
                    <li key={r.id} className={`ledger ${r.active ? r.state : "unused"}`}>
                      <div className="head"><strong className="num" dir="ltr">{r.number}</strong>{r.active ? <RoomTag state={r.state} /> : <span className="tag">{t("Not in use")}</span>}</div>
                      <p><bdi>{r.typeName}</bdi>{r.occupied && <> · {t("Guest inside")}</>}{r.arriving && <> · <strong>{t("Guest arriving today")}</strong></>}</p>
                      {r.stateReason && <p className="short"><bdi>{r.stateReason}</bdi></p>}
                      <div className="steps">
                        {r.active && (r.state === "clean"
                          ? <button type="button" aria-label={t("Mark room {room} dirty", { room: r.number })} onClick={() => press(r, "dirty")}>{t("Mark dirty")}</button>
                          : <button type="button" className="primary" aria-label={t("Mark room {room} clean", { room: r.number })} onClick={() => press(r, "clean")}>{t("Mark clean")}</button>)}
                        {r.active && r.state !== "out_of_order" && <button type="button" aria-label={t("Room {room} is out of order", { room: r.number })} onClick={() => setOpen({ broken: r })}>{t("Out of order")}</button>}
                        {setup && <button type="button" className="link" aria-label={t("Edit room {room}", { room: r.number })} onClick={() => setOpen({ edit: r })}>{t("Edit")}</button>}
                      </div>
                    </li>
                  ))}</ul>
                </div>
              ))}
            </>
          );
        }}</Loaded>
        {open && "broken" in open && (
          <ReasonDialog title={t("Room {room} is out of order", { room: open.broken.number })} submit={t("Save")} onClose={close}
            onSave={async (reason) => { await mark(open.broken, "out_of_order", reason); setOpen(undefined); }}>
            <p>{t("Nobody can check in to this room until it is marked clean.")}</p>
          </ReasonDialog>
        )}
      </section>
      {setup && <RoomTypes room={open && "edit" in open ? open : undefined} onClose={close} />}
    </>
  );
}

function RoomTypes({ room, onClose }: { room: { edit: Room | undefined } | undefined; onClose: () => void }) {
  const { t } = useLang();
  const types = useLoad<RoomType[]>("/room-types");
  const [open, setOpen] = useState<{ type?: RoomType }>();
  const done = () => { setOpen(undefined); void types.reload(); };
  return (
    <section className="wide">
      <div className="title"><h2>{t("Room types")}</h2><button type="button" onClick={() => setOpen({})}>{t("Add room type")}</button></div>
      <Loaded from={types}>{(all) => all.length === 0 ? <p className="quiet">{t("A room type sets the price for one night. Add one before your first room.")}</p> : (
        <div className="scroll"><table className="ledger rows">
          <thead><tr><th>{t("Name")}</th><th className="end">{t("Price for one night")}</th><th className="end">{t("Tax %")}</th><th className="end">{t("Sleeps")}</th></tr></thead>
          <tbody>{all.map((x) => (
            <tr key={x.id}><td><button type="button" className="link" onClick={() => setOpen({ type: x })}><bdi>{x.name}</bdi></button></td>
              <td className="end"><Money value={x.price} /></td><td className="end num">{formatDecimal(x.taxRate, 3)}</td><td className="end num">{x.sleeps}</td></tr>
          ))}</tbody>
        </table></div>
      )}</Loaded>
      {open && <TypeForm type={open.type} onClose={done} />}
      {room && types.data && <RoomForm room={room.edit} types={types.data} onClose={onClose} />}
    </section>
  );
}

function TypeForm({ type, onClose }: { type: RoomType | undefined; onClose: () => void }) {
  const { t } = useLang();
  const id = useRef(newId());
  return (
    <Dialog title={t(type ? "Edit room type" : "Add room type")} onClose={onClose}>
      <Form submit={t("Save")} onSubmit={async (data) => {
        const body = { name: data.get("name"), price: readMoney(data, "price"), taxRate: readNumber(data, "taxRate"), sleeps: Number(data.get("sleeps")) };
        if (type) {
          const changes = edited(type, body);
          if (Object.keys(changes).length > 0) await api("PATCH", `/room-types/${type.id}`, changes);
        } else await create("/room-types", id, body);
        onClose();
      }}>
        <Field label={t("Name")} name="name" defaultValue={type?.name} required maxLength={60} autoFocus placeholder={t("Standard, Deluxe, Family")} />
        <Field label={t("Price for one night")} name="price" defaultValue={type && formatDecimal(type.price, 2)} inputMode="decimal" required dir="ltr"
          hint={type ? t("Bookings already made keep their price.") : undefined} />
        <div className="pair">
          <Field label={t("Tax %")} name="taxRate" defaultValue={formatDecimal(type?.taxRate ?? 0, 3)} inputMode="decimal" dir="ltr" />
          <Field label={t("Sleeps")} name="sleeps" type="number" min={1} max={50} defaultValue={type?.sleeps ?? 2} required dir="ltr" />
        </div>
      </Form>
    </Dialog>
  );
}

function RoomForm({ room, types, onClose }: { room: Room | undefined; types: RoomType[]; onClose: () => void }) {
  const { t } = useLang();
  const id = useRef(newId());
  return (
    <Dialog title={room ? t("Edit room {room}", { room: room.number }) : t("Add room")} onClose={onClose}>
      {types.length === 0 ? <p>{t("A room type sets the price for one night. Add one before your first room.")}</p> : (
        <Form submit={t("Save")} onSubmit={async (data) => {
          const body = { number: data.get("number"), floor: data.get("floor"), typeId: data.get("typeId") };
          if (room) {
            const changes = edited(room, { ...body, active: data.has("active") });
            if (Object.keys(changes).length > 0) await api("PATCH", `/rooms/${room.id}`, changes);
          } else await create("/rooms", id, body);
          onClose();
        }}>
          <Field label={t("Room number")} name="number" defaultValue={room?.number} required maxLength={12} autoFocus dir="ltr" />
          <Field label={t("Floor (optional)")} name="floor" defaultValue={room?.floor} maxLength={40} placeholder={t("Ground, First, Annexe")} />
          <Select label={t("Room type")} name="typeId" defaultValue={room?.typeId} options={types.map((x) => [x.id, x.name])} />
          {room && <label className="check"><input type="checkbox" name="active" defaultChecked={room.active} />{t("In use")}</label>}
        </Form>
      )}
    </Dialog>
  );
}

/** Adds something under an id that a retry repeats. If an earlier try was saved with other details, the next one starts afresh. */
async function create(path: string, id: { current: string }, body: object) {
  try {
    await api("POST", path, { id: id.current, ...body });
  } catch (e) {
    if (e instanceof ApiError && e.code === "already_saved") id.current = newId();
    throw e;
  }
}
