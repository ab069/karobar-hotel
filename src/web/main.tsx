import "@fontsource-variable/archivo/wdth.css";
import "@fontsource/noto-nastaliq-urdu/arabic-400.css";
import "@fontsource/noto-nastaliq-urdu/arabic-700.css";
import "karobar-core/ui/styles.css";
import "./hotel.css";
import { ActivityScreen, App, CustomersScreen, DrawerScreen, ItemsScreen, SalesScreen, SettingsScreen, StaffScreen, type Page } from "karobar-core/ui";
import { createRoot } from "react-dom/client";
import { CalendarScreen } from "./calendar.tsx";
import { ReportsPage } from "./reports.tsx";
import { RoomsScreen } from "./rooms.tsx";
import { TodayScreen } from "./today.tsx";
import { labels, urdu } from "./urdu.ts";

const pages: Page[] = [
  { id: "today", label: "Today", needs: "stays.use", screen: TodayScreen },
  { id: "calendar", label: "Calendar", needs: "stays.use", screen: CalendarScreen },
  { id: "rooms", label: "Rooms", needs: "rooms.clean", screen: RoomsScreen },
  { id: "sales", label: "Sales", needs: "sales.read", screen: SalesScreen },
  { id: "guests", label: "Customers", needs: "customers.read", screen: CustomersScreen },
  { id: "extras", label: "Items", needs: "items.write", screen: ItemsScreen },
  { id: "drawer", label: "Drawer", needs: "shift.use", screen: DrawerScreen },
  { id: "reports", label: "Reports", needs: "reports.read", screen: ReportsPage },
  { id: "activity", label: "Activity", needs: "audit.read", screen: ActivityScreen },
  { id: "staff", label: "Staff", needs: "staff.write", screen: StaffScreen },
  { id: "settings", label: "Settings", needs: "settings.write", screen: SettingsScreen },
];

createRoot(document.getElementById("root")!).render(<App product="Karobar Hotel" pages={pages} phrases={urdu} labels={labels} />);
