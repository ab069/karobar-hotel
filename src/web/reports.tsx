import { mulDiv } from "karobar-core/shared";
import { DayRange, Loaded, Money, ReportsScreen, useLang, useLoad, useWhen } from "karobar-core/ui";
import { useState } from "react";
import { addDays, type Night } from "../shared.ts";
import { Day, type Screen } from "./parts.tsx";

export function ReportsPage({ me }: Screen) {
  return <><ReportsScreen me={me} /><Occupancy /></>;
}

function Occupancy() {
  const { t } = useLang();
  const today = useWhen().today();
  const [range, setRange] = useState({ from: addDays(today, -6), to: today });
  const report = useLoad<Night[]>(`/occupancy?from=${range.from}&to=${range.to}`);
  const cells = ({ rooms, taken, revenue }: Omit<Night, "day">) => (
    <><td className="end num">{taken} / {rooms}</td><td className="end num">{rooms > 0 ? `${mulDiv(taken, 100, rooms)}%` : "–"}</td>
      <td className="end">{taken > 0 ? <Money value={mulDiv(revenue, 1, taken)} /> : "–"}</td><td className="end"><Money value={revenue} /></td></>
  );
  return (
    <section>
      <div className="title"><h2>{t("How full the hotel was")}</h2><DayRange range={range} onChange={setRange} /></div>
      <p className="hint">{t("Each night up to tonight, at the agreed prices and before tax. This counts the nights guests were here; the report above counts bills on the day they were paid.")}</p>
      <Loaded from={report}>{(nights) => nights.length === 0 ? <p className="quiet">{t("These days have not come yet.")}</p> : (
        <div className="scroll" role="region" aria-label={t("Reports")} tabIndex={0}><table className="ledger rows">
          <thead><tr><th>{t("Night of")}</th><th className="end">{t("Rooms taken")}</th><th className="end">{t("Occupancy")}</th><th className="end">{t("Average room price")}</th><th className="end">{t("Room revenue")}</th></tr></thead>
          <tbody>{nights.toReversed().map((n) => <tr key={n.day}><td><Day day={n.day} withYear /></td>{cells(n)}</tr>)}</tbody>
          <tfoot><tr><td>{t("Total")}</td>{cells({
            rooms: nights.reduce((sum, n) => sum + n.rooms, 0), taken: nights.reduce((sum, n) => sum + n.taken, 0), revenue: nights.reduce((sum, n) => sum + n.revenue, 0),
          })}</tr></tfoot>
        </table></div>
      )}</Loaded>
    </section>
  );
}
