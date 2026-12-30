import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { accessible, fitsPhone, send, shot, signIn, signOut } from "./helpers.ts";

test.describe.configure({ mode: "serial" });

const link = (page: Page, name: string) => page.getByRole("navigation").getByRole("link", { name, exact: true }).click();
const dialog = (page: Page, name: string | RegExp) => page.getByRole("dialog", { name });
const block = (page: Page, title: string) => page.locator(".report > div").filter({ has: page.getByRole("heading", { name: title }) });
/** Collects anything the browser complains about, apart from answers the tests ask for. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/401|404|409/.test(m.text())) problems.push(m.text()); });
  return problems;
}

let today = "";
const inDays = (n: number) => new Date(Date.parse(today) + n * 86_400_000).toISOString().slice(0, 10);
const words = (day: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(day)).replace(",", "");

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage();
  await signIn(page, "owner");
  const settings = await (await page.request.get("/api/settings")).json();
  const named = await page.request.put("/api/settings", { headers: { "x-karobar": "1" }, data: { ...settings, pricesIncludeTax: false, shopName: "Margalla View Guest House", address: "Street 9, F-7/2, Islamabad" } });
  expect(named.ok(), await named.text()).toBe(true);
  for (const [code, name, role] of [["sana", "Sana", "cashier"], ["bilal", "Bilal", "manager"], ["nasreen", "Nasreen", "housekeeper"]]) {
    await send(page, "/staff", { code, name, role, secret: "246810" });
  }
  const types: Record<string, string> = {};
  for (const [name, price, sleeps] of [["Standard", 650_000, 2], ["Deluxe", 950_000, 2], ["Family suite", 1_450_000, 5]] as const) {
    types[name] = randomUUID();
    await send(page, "/room-types", { id: types[name], name, price, taxRate: 16_000, sleeps });
  }
  const rooms: Record<string, string> = {};
  for (const [number, floor, type] of [["101", "Ground", "Standard"], ["102", "Ground", "Standard"], ["103", "Ground", "Deluxe"], ["201", "First", "Deluxe"],
    ["202", "First", "Deluxe"], ["203", "First", "Standard"], ["301", "Second", "Family suite"], ["302", "Second", "Family suite"]] as const) {
    rooms[number] = randomUUID();
    await send(page, "/rooms", { id: rooms[number], number, floor, typeId: types[type] });
  }
  for (const [name, price, unit] of [["Laundry, shirt", 15_000, "pc"], ["Breakfast", 85_000, "pc"], ["Chicken karahi, half", 145_000, "pc"], ["Mineral water 1.5L", 14_000, "pc"], ["Airport pick-up", 350_000, "trip"]] as const) {
    await send(page, "/items", { id: randomUUID(), name, price, unit, alias: "", barcode: null, category: "", cost: 0, taxRate: 0, reorderLevel: 0, trackStock: false });
  }
  today = (await (await page.request.get("/api/today")).json()).day;

  /** Books someone from `from` days after today, or checks them in `ago` days back. */
  const stay = async (name: string, phone: string, room: string, { from = 0, ago = 0, left = 0, nights = 0, leave = false, arrived = false, adults = 1, children = 0, note = "" }) => {
    const [id, customerId] = [randomUUID(), randomUUID()];
    const count = nights || ago + left;
    await send(page, "/customers", { id: customerId, name, phone });
    await send(page, "/stays", { id, customerId, roomId: rooms[room], arrival: inDays(from), departure: inDays(from + count), adults, children, note, checkIn: arrived || leave });
    if (leave) {
      await send(page, `/test/stays/${id}/back`, { days: ago });
      const { rooms: [{ price }] } = await (await page.request.get(`/api/stays/${id}`)).json();
      const total = (count * price * 116) / 100;
      await send(page, `/stays/${id}/check-out`, { id: randomUUID(), expectedTotal: total, payments: [{ method: "card", tendered: total, reference: "" }] });
      await send(page, `/rooms/${rooms[room]}/state`, { state: "clean" });
    } else if (ago > 0) await send(page, `/test/stays/${id}/back`, { days: ago });
    return id;
  };
  await send(page, "/shift/open", { openingFloat: 0 });
  await stay("Usman Ghani", "0301 5550142", "101", { ago: 3, left: 0, leave: true });
  await stay("Rabia Anwar", "0333 5550177", "301", { ago: 2, left: 0, leave: true, adults: 2, children: 2 });
  await stay("Dr Farooq Azam", "0300 5550119", "102", { ago: 2, left: 0, arrived: true });
  await stay("Kamran Yousaf", "0345 5550163", "201", { ago: 3, left: 3, arrived: true, adults: 2 });
  await stay("Maryam Siddiqui", "0321 5550104", "203", { ago: 1, left: 4, arrived: true });
  // Due out yesterday: booked for one night, two days ago.
  const late = await stay("Naveed Akhtar", "0312 5550188", "202", { ago: 1, left: 0, arrived: true });
  await send(page, `/test/stays/${late}/back`, { days: 1 });
  await stay("Sadia Malik", "0302 5550156", "302", { nights: 3, adults: 2, children: 2, note: "Arriving late, needs a cot" });
  const missed = await stay("Tariq Mehmood", "0334 5550131", "103", { nights: 3 });
  await send(page, `/test/stays/${missed}/back`, { days: 1 });
  await stay("Hassan Raza", "0300 5550122", "102", { from: 2, nights: 4, adults: 2 });
  await stay("Ayla Khan", "0323 5550190", "103", { from: 4, nights: 5, adults: 2, children: 1 });
  await stay("Imran Shafiq", "0315 5550147", "301", { from: 3, nights: 2, adults: 4 });
  await stay("Nadia Javed", "0305 5550168", "101", { from: 8, nights: 3 });
  await send(page, `/rooms/${rooms["103"]}/state`, { state: "dirty" });
  await send(page, `/rooms/${rooms["301"]}/state`, { state: "dirty" });
  await page.close();
});

test("a guest books, pays ahead, stays and checks out", async ({ page }) => {
  const problems = watch(page);
  await page.setViewportSize({ width: 1280, height: 900 });

  await test.step("the front desk's first page", async () => {
    await signIn(page, "sana");
    await expect(page.getByRole("navigation").getByRole("link")).toHaveText(["Today", "Calendar", "Rooms", "Sales", "Guests", "Drawer"]);
    await expect(block(page, "Leaving").getByRole("listitem")).toHaveCount(2);
    await expect(block(page, "Leaving").getByRole("listitem").first()).toContainText(`Due ${words(inDays(-1))}`);
    await expect(block(page, "Arriving")).toContainText("Tariq Mehmood");
    await accessible(page);
    await shot(page, "today-1280");
    await page.setViewportSize({ width: 1024, height: 768 });
    await shot(page, "today-1024");
    await link(page, "Drawer");
    await page.getByLabel("Starting cash").fill("5000");
    await page.getByRole("button", { name: "Open drawer" }).click();
    await expect(page.getByRole("button", { name: "Close drawer" })).toBeVisible();
    await link(page, "Today");
  });

  await test.step("booking", async () => {
    await page.getByRole("button", { name: "New booking" }).click();
    const form = dialog(page, "New booking");
    await form.getByLabel("Guest").fill("Hina Tariq");
    await form.getByRole("button", { name: "Add Hina Tariq as new" }).click();
    await dialog(page, "Add guest").getByLabel("Phone").fill("0322 5550111");
    await accessible(page);
    await dialog(page, "Add guest").getByRole("button", { name: "Save" }).click();
    await expect(form).toContainText("0322 5550111");
    await form.getByLabel("Departure").fill(inDays(1));
    // Room 101 is free tonight, 102 still has a guest who leaves today and may be booked for tonight.
    await form.getByLabel("Room").selectOption({ label: "101 · Standard · Rs 6,500" });
    await expect(form.getByText("Only a manager can agree another price.")).toBeVisible();
    await expect(form.locator(".due")).toContainText("Rs 7,540");
    await form.getByLabel("Adults").fill("2");
    await accessible(page);
    await shot(page, "booking-1024");
    await form.getByRole("button", { name: "Book", exact: true }).click();
    await expect(page.getByText("Booked room 101")).toBeVisible();
  });

  const stay = dialog(page, "Hina Tariq");
  await test.step("an advance", async () => {
    await expect(stay).toContainText("What it will cost");
    await accessible(page);
    await stay.getByRole("button", { name: "Take an advance" }).click();
    const account = page.getByRole("dialog").last();
    await account.getByRole("button", { name: "Take money" }).click();
    const pay = page.getByRole("dialog").last();
    await pay.getByLabel("Amount").fill("3000");
    await accessible(page);
    await pay.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("dialog").last()).toContainText("Paid ahead");
    await accessible(page);
    await page.getByRole("dialog").last().getByRole("button", { name: "Close" }).click();
    await expect(stay).toContainText("Left to pay");
    await expect(stay).toContainText("Rs 4,540");
    await stay.getByRole("button", { name: "Close" }).click();
  });

  await test.step("check-in, and an extra", async () => {
    await page.getByRole("button", { name: "Check in Hina Tariq" }).click();
    const form = dialog(page, "Check in Hina Tariq");
    await form.getByLabel("ID card or passport number").fill("35202-5550111-8");
    await form.getByLabel("Nationality").fill("Pakistani");
    await form.getByLabel("Vehicle number").fill("LEB-4417");
    await accessible(page);
    await shot(page, "check-in-1024");
    await form.getByRole("button", { name: "Check in" }).click();
    await expect(page.getByText("Checked in to room 101")).toBeVisible();
    await block(page, "In house").getByRole("button", { name: "Hina Tariq" }).click();
    await expect(stay).toContainText("35202-5550111-8");
    await stay.getByRole("button", { name: "Add an extra" }).click();
    const extra = dialog(page, "Add an extra");
    await extra.getByLabel("What").selectOption({ label: "Breakfast · Rs 850" });
    await extra.getByLabel("How many").fill("2");
    await accessible(page);
    await extra.getByRole("button", { name: "Add to the bill" }).click();
    await expect(stay).toContainText("Rs 9,240");
    await expect(stay.getByRole("button", { name: /^Remove/ })).toHaveCount(0); // a manager's job
    await accessible(page);
    await shot(page, "stay-1024");
  });

  await test.step("check-out uses the advance first", async () => {
    await stay.getByRole("button", { name: "Check out" }).click();
    const bill = dialog(page, "Check out Hina Tariq");
    await expect(bill).toContainText("Rs 9,240");
    await accessible(page);
    await shot(page, "check-out-1024");
    await bill.getByRole("button", { name: "Take payment" }).click();
    const pay = dialog(page, "Take payment");
    await expect(pay.getByLabel("Amount on account")).toHaveValue("3,000");
    await pay.getByLabel("Cash received").fill("7000");
    await expect(pay).toContainText("Rs 760");
    await accessible(page);
    await shot(page, "pay-1024");
    await pay.getByRole("button", { name: "Finish check-out" }).click();
    await expect(page.getByRole("dialog").last()).toContainText("Give change Rs 760");
    await accessible(page);
    await page.keyboard.press("Escape");
    await expect(stay).toContainText("Checked out");
    await stay.getByRole("button", { name: "Close" }).click();
    await expect(block(page, "Rooms to clean").getByRole("button", { name: "Mark room 101 clean" })).toBeVisible();
    await expect(block(page, "In house")).not.toContainText("Hina Tariq");
    await link(page, "Sales");
    await expect(page.locator("main")).toContainText("9,240");
    await accessible(page);
  });
  expect(problems).toEqual([]);
});

test("a check-out whose answer is lost is billed once", async ({ page, context }) => {
  await signIn(page, "sana");
  await page.getByRole("button", { name: "Check out Dr Farooq Azam" }).click();
  await dialog(page, "Check out Dr Farooq Azam").getByRole("button", { name: "Take payment" }).click();
  await context.route("**/check-out", async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
  const pay = dialog(page, "Take payment");
  await pay.getByRole("button", { name: "Finish check-out" }).click();
  await expect(pay.getByRole("alert")).toBeVisible();
  await pay.getByRole("button", { name: "Finish check-out" }).click();
  await expect(page.getByRole("dialog").last()).toContainText("Payment taken");
  await page.keyboard.press("Escape");
  await page.getByRole("searchbox").fill("Farooq");
  await expect(page.getByRole("row", { name: /Farooq/ })).toHaveCount(1);
  await expect(page.getByRole("row", { name: /Farooq/ })).toContainText("Checked out");
  await accessible(page);
});

test("someone who should have left yesterday", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await signIn(page, "sana");
  await page.getByRole("button", { name: "Check out Naveed Akhtar" }).click();
  const bill = dialog(page, "Check out Naveed Akhtar");
  await expect(bill.getByRole("button", { name: "Take payment" })).toBeDisabled();
  await expect(bill.getByText("a manager can check them out without the extra nights")).toBeVisible();
  await bill.getByLabel("They stayed until today. Charge 2 nights.").check();
  await expect(bill).toContainText("Rs 22,040");
  await accessible(page);
  await shot(page, "late-1024");
  await page.keyboard.press("Escape");
});

test("the housekeeper's day", async ({ page }) => {
  const problems = watch(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "nasreen");
  await expect(page.getByRole("navigation").getByRole("link")).toHaveText(["Rooms"]);
  await expect(page.locator("main")).not.toContainText(/Rs|Tariq|Malik/);
  await accessible(page);
  await shot(page, "housekeeper-390");
  await page.getByLabel("Only rooms to clean").check();
  const cards = page.locator(".rooms li");
  await expect(cards).toHaveCount(4);
  await expect(cards.filter({ hasText: "103" })).toContainText("Guest arriving today");
  for (const [left, room] of [[3, "101"], [2, "102"], [1, "103"]] as const) {
    await page.getByRole("button", { name: `Mark room ${room} clean` }).click();
    await expect(cards).toHaveCount(left);
  }
  await page.getByRole("button", { name: "Room 301 is out of order" }).click();
  const broken = dialog(page, "Room 301 is out of order");
  await broken.getByLabel("Reason").fill("Geyser is leaking");
  await accessible(page);
  await broken.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Every room is clean.")).toBeVisible();
  await page.getByLabel("Only rooms to clean").uncheck();
  await expect(cards.filter({ hasText: "301" })).toContainText("Geyser is leaking");
  expect(problems).toEqual([]);
});

test("a walk-in guest agrees a price, stays longer, and changes room", async ({ page }) => {
  const problems = watch(page);
  await page.setViewportSize({ width: 1024, height: 768 });
  await signIn(page, "bilal");
  await page.getByRole("button", { name: "Walk-in" }).click();
  const form = dialog(page, "Walk-in guest");
  await form.getByLabel("Guest").fill("Zainab Bukhari");
  await form.getByRole("button", { name: "Add Zainab Bukhari as new" }).click();
  await dialog(page, "Add guest").getByRole("button", { name: "Save" }).click();
  await form.getByLabel("Departure").fill(inDays(1));
  await expect(form.getByText("Only clean, empty rooms are listed.")).toBeVisible();
  // The free, clean ones: not 301, which is out of order, nor 302 and 103, which are booked for tonight.
  await expect(form.getByLabel("Room").getByRole("option")).toHaveText(["Choose a room", /^101/, /^102/]);
  await form.getByLabel("Room").selectOption({ index: 1 });
  await form.getByLabel("Price for one night").fill("6000");
  await expect(form.locator(".due")).toContainText("Rs 6,960");
  await accessible(page);
  await shot(page, "walk-in-1024");
  await form.getByRole("button", { name: "Check in" }).click();
  const stay = dialog(page, "Zainab Bukhari");
  await expect(stay).toContainText("Rs 6,000 a night");

  await stay.getByRole("button", { name: "Extend, shorten or move" }).click();
  const change = dialog(page, "Change the stay");
  await change.getByLabel("Departure").fill(inDays(9)); // someone has booked 101 from the eighth day
  await expect(change.getByText("No room is free on all those nights. Try other dates.")).toBeVisible();
  await accessible(page);
  await change.getByLabel("Departure").fill(inDays(2));
  await change.getByLabel("Room").selectOption({ label: "102 · Standard · Rs 6,000" });
  await accessible(page);
  await shot(page, "change-1024");
  await change.getByRole("button", { name: "Save" }).click();
  await expect(stay).toContainText("Room 102, Standard");

  await stay.getByRole("button", { name: "Add an extra" }).click();
  await dialog(page, "Add an extra").getByLabel("What").selectOption({ label: "Airport pick-up · Rs 3,500" });
  await dialog(page, "Add an extra").getByRole("button", { name: "Add to the bill" }).click();
  await stay.getByRole("button", { name: "Remove Airport pick-up" }).click();
  const remove = dialog(page, "Remove Airport pick-up");
  await remove.getByLabel("Reason").fill("Added to the wrong room");
  await accessible(page);
  await remove.getByRole("button", { name: "Remove from the bill" }).click();
  await expect(stay).not.toContainText("Airport pick-up");
  await stay.getByRole("button", { name: "Guest's details" }).click();
  await accessible(page);
  await page.keyboard.press("Escape");
  await expect(stay).toBeVisible();
  await stay.getByRole("button", { name: "Close" }).click();

  await page.getByRole("button", { name: "Tariq Mehmood", exact: true }).click();
  await dialog(page, "Tariq Mehmood").getByRole("button", { name: "Mark as a no-show" }).click();
  const missed = dialog(page, "Mark as a no-show");
  await expect(missed).toContainText("Money paid in advance stays on the guest's account");
  await missed.getByLabel("Reason").fill("Phone switched off");
  await accessible(page);
  await missed.getByRole("button", { name: "Mark as a no-show" }).click();
  await expect(page.getByText("Room 103 is free again")).toBeVisible();
  expect(problems).toEqual([]);
});

test("the calendar works from the keyboard", async ({ page }) => {
  const problems = watch(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, "sana");
  await link(page, "Calendar");
  const grid = page.locator(".calendar");
  await expect(grid).toBeVisible();
  await accessible(page);
  await shot(page, "calendar-1280");
  // The whole grid is one stop for the Tab key.
  await expect(grid.locator("button[tabindex='0']")).toHaveCount(1);
  await page.getByLabel("Go to").focus();
  await page.keyboard.press("Tab"); // some browsers stop on the date field's parts and its picker first
  for (let i = 0; i < 5 && !(await grid.locator(":focus").count()); i++) await page.keyboard.press("Tab");
  await expect(grid.getByRole("button", { name: /^Room 101: Hina Tariq/ })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(grid.getByRole("button", { name: /^Room 102: Zainab Bukhari/ })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(grid.getByRole("button", { name: /^Room 102: Hassan Raza/ })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  const form = dialog(page, "New booking");
  await expect(form.getByLabel("Arrival")).toHaveValue(inDays(6));
  await expect(form.getByLabel("Room").getByRole("option", { selected: true })).toHaveText(/^102/);
  await page.keyboard.press("Escape");
  await expect(form).toHaveCount(0);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Enter");
  await expect(dialog(page, "Hassan Raza")).toContainText("What it will cost");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Next week" }).click();
  await expect(grid.getByRole("columnheader", { name: new RegExp(`${words(inDays(20))}`.replaceAll(" ", "\\s*")) })).toBeVisible();
  await page.getByRole("button", { name: "Previous week" }).click();
  await page.getByRole("button", { name: "Previous week" }).click();
  await expect(grid.getByRole("button", { name: /^Room 101: Usman Ghani/ })).toBeVisible();
  await page.getByRole("main").getByRole("button", { name: "Today", exact: true }).click();
  await page.setViewportSize({ width: 1024, height: 768 });
  expect(await page.evaluate(() => { const box = document.querySelector(".calendar")!.parentElement!; return box.scrollWidth <= box.clientWidth; })).toBe(true);
  await shot(page, "calendar-1024");
  expect(problems).toEqual([]);
});

test("the owner sets up rooms, and sees the reports and the activity", async ({ page }) => {
  const problems = watch(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, "owner");
  await expect(page.getByRole("navigation").getByRole("link")).toHaveText(["Today", "Calendar", "Rooms", "Sales", "Guests", "Extras", "Drawer", "Reports", "Activity", "Staff", "Settings"]);
  await link(page, "Rooms");
  await page.getByRole("button", { name: "Add room type" }).click();
  const type = dialog(page, "Add room type");
  await type.getByLabel("Name").fill("Economy");
  await type.getByLabel("Price for one night").fill("4500");
  await accessible(page);
  await type.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("row", { name: /Economy/ })).toContainText("Rs 4,500");
  await page.getByRole("button", { name: "Add room", exact: true }).click();
  const room = dialog(page, "Add room");
  await room.getByLabel("Room number").fill("G1");
  await room.getByLabel("Floor (optional)").fill("Annexe");
  await room.getByLabel("Room type").selectOption("Economy");
  await accessible(page);
  await room.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".rooms li").filter({ hasText: "G1" })).toContainText("Economy");
  await accessible(page);
  await shot(page, "rooms-1280");
  await page.getByRole("button", { name: "Edit room G1" }).click();
  await dialog(page, "Edit room G1").getByLabel("In use").uncheck();
  await dialog(page, "Edit room G1").getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".rooms li").filter({ hasText: "G1" })).toContainText("Not in use");
  await accessible(page);

  await link(page, "Reports");
  await expect(page.getByRole("heading", { name: "How full the hotel was" })).toBeVisible();
  await expect(page.locator("tfoot")).toContainText("%");
  await accessible(page);
  await shot(page, "reports-1280");
  await link(page, "Activity");
  await expect(page.getByRole("row", { name: /Removed an extra from a bill/ })).toContainText("Added to the wrong room");
  await expect(page.getByRole("row", { name: /Agreed another room price/ }).first()).toContainText("Rs 6,000");
  await expect(page.locator("main")).not.toContainText("35202-5550111-8");
  await accessible(page);
  await shot(page, "activity-1280");
  for (const name of ["Guests", "Extras", "Staff", "Settings"]) {
    await link(page, name);
    await expect(page.locator("main h1, main h2").first()).toBeVisible();
    await accessible(page);
  }
  await signOut(page);
  expect(problems).toEqual([]);
});

test("the front desk works in Urdu on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "sana");
  await page.getByRole("button", { name: "اردو" }).click();
  await expect(page.getByRole("button", { name: "نئی بکنگ" })).toBeVisible();
  const fits = async () => expect(await page.evaluate(() => [document.documentElement, ...document.querySelectorAll("dialog")]
    .filter((box) => box.scrollWidth > box.clientWidth || box.clientWidth > 390).map((box) => `${box.tagName} ${box.scrollWidth}`))).toEqual([]);
  await accessible(page);
  await fits();
  await shot(page, "urdu-today-390");
  await page.getByRole("button", { name: "نئی بکنگ" }).click();
  await accessible(page);
  await fits();
  await shot(page, "urdu-booking-390");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Kamran Yousaf", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("اب تک کا بل");
  await accessible(page);
  await fits();
  await shot(page, "urdu-stay-390");
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "کیلنڈر" }).click();
  await expect(page.locator(".calendar")).toBeVisible();
  await accessible(page);
  await fits();
  await shot(page, "urdu-calendar-390");
  await page.locator(".calendar button[tabindex='0']").focus();
  await page.keyboard.press("ArrowLeft"); // forward, reading from the right
  await expect(page.locator(".calendar button:focus")).toHaveAttribute("aria-label", new RegExp(words(inDays(1))));
});

test("fits a phone on every page, in both languages", async ({ page }) => {
  await signIn(page, "owner");
  await fitsPhone(page);
  await page.getByRole("button", { name: "اردو" }).click();
  await fitsPhone(page);
});
