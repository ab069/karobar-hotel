import type { Me } from "karobar-core/shared";
import { Dialog, Field, Form, useLang, type Translate } from "karobar-core/ui";
import type { GuestDetails, RoomState, StayStatus } from "../shared.ts";

export interface Screen { me: Me }
/** How often screens that several people work from ask for news. */
export const REFRESH = 10_000;

const short = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const long = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" });
export const dayText = (day: string, withYear = false) => (withYear ? long : short).format(new Date(day)).replace(",", "");
export function Day({ day, withYear = false }: { day: string; withYear?: boolean }) {
  return <time dateTime={day}><bdi dir="ltr" className="num">{dayText(day, withYear)}</bdi></time>;
}

export const nightsText = (t: Translate, n: number) => t(n === 1 ? "1 night" : "{n} nights", { n });
export const peopleText = (t: Translate, adults: number, children: number) =>
  [t(adults === 1 ? "1 adult" : "{n} adults", { n: adults }), ...(children > 0 ? [t(children === 1 ? "1 child" : "{n} children", { n: children })] : [])].join(", ");

export function StayTag({ status }: { status: StayStatus }) {
  const { t } = useLang();
  return <span className={{ booked: "tag wait", in_house: "tag paid", checked_out: "tag done", cancelled: "tag", no_show: "tag" }[status]}>{t(status)}</span>;
}
export function RoomTag({ state }: { state: RoomState }) {
  const { t } = useLang();
  return <span className={{ clean: "tag paid", dirty: "tag wait", out_of_order: "tag" }[state]}>{t(state)}</span>;
}

/** Asks why before something that can't be undone. */
export function ReasonDialog({ title, submit, children, onSave, onClose }: {
  title: string; submit: string; children?: React.ReactNode; onSave: (reason: FormDataEntryValue | null) => Promise<unknown>; onClose: () => void;
}) {
  const { t } = useLang();
  return (
    <Dialog title={title} onClose={onClose}>
      {children}
      <Form submit={submit} onSubmit={(data) => onSave(data.get("reason"))}>
        <Field label={t("Reason")} name="reason" required maxLength={200} autoFocus />
      </Form>
    </Dialog>
  );
}

export function GuestFields({ details, hint }: { details?: GuestDetails; hint?: string }) {
  const { t } = useLang();
  return (
    <>
      <Field label={t("ID card or passport number")} name="idCard" defaultValue={details?.idCard} maxLength={40} dir="ltr" placeholder="35202-1234567-1" {...(hint ? { hint } : {})} />
      <div className="pair">
        <Field label={t("Nationality")} name="nationality" defaultValue={details?.nationality} maxLength={60} />
        <Field label={t("Vehicle number")} name="vehicle" defaultValue={details?.vehicle} maxLength={40} dir="ltr" />
      </div>
    </>
  );
}
export const readGuest = (data: FormData) => ({ idCard: data.get("idCard"), nationality: data.get("nationality"), vehicle: data.get("vehicle") });
