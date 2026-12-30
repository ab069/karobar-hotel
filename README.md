# Karobar Hotel

The front desk of a small hotel or guest house: bookings, check-in, bills and housekeeping. It runs on one computer in the building and keeps working when the internet is down.

![Today: who is arriving, who is leaving, the rooms to clean and who is in house](docs/today.png)

- **Today on one page**: arrivals, departures and rooms to clean, each with its next step one press away, and late ones marked
- **A calendar** of every room over 14 days. Press a free day to book it. It works from the keyboard too.
- **No double booking**: the database itself refuses two guests in one room on one night, even when two desks press at once
- **During a stay**: walk-ins, longer or shorter stays, and moves to another room. Nights already slept stay on the bill as they were.
- **One bill** for the nights and the extras, such as laundry, meals and drinks. Money paid in advance is used first.
- **Housekeeping**: rooms are clean, waiting to be cleaned or out of order, on the housekeeper's own phone
- **No quiet discounts**: only a manager can agree another price or take something off a bill, and it is logged
- **Everything a till needs**: cash drawer, refunds, guests on account, stock, branches, receipt printing, and reports with occupancy and room revenue
- **English and Urdu**, on a computer, tablet or phone

| The calendar | A stay and its bill |
|---|---|
| <img src="docs/calendar.png" width="420" alt="Eight rooms down the side, 14 days across, and a bar for each stay"> | <img src="docs/stay.png" width="420" alt="A guest's details on the left, the bill so far on the right"> |

> **Early version (0.1).** Try it alongside your register before you rely on it. Not here yet: bookings from Booking.com, Airbnb or your own website, reporting guests to the police (Hotel Eye and similar), group bookings and one bill for several rooms, prices by season or weekend, deposits held for one booking (an advance belongs to the guest, whichever stay it was meant for), a printed registration card, and undoing a check-in. The Urdu needs a native reader's review.

## Install

You need [Docker](https://docs.docker.com/get-docker/).

```sh
git clone https://github.com/ab069/karobar-hotel.git
cd karobar-hotel
cp .env.example .env        # then set DB_PASSWORD in it
docker compose up -d --build
docker compose exec app node src/create-owner.ts
```

Open <http://localhost:3000> and sign in with the staff code and PIN you just chose. Add your room types and rooms on the **Rooms** page. In **Settings**, say whether your prices include tax.

**Tablets and other computers** on the hotel's network need the two settings explained in `.env`. Keep guests on a separate Wi-Fi.

**Backups** are made every hour the computer is on, one file for each day, into the `backups` folder. They are kept for 30 days. They hold your guests' ID card numbers, so keep them private. Set `BACKUP_DIR` in `.env` to a folder that Google Drive or OneDrive syncs, so a fire or a theft doesn't take them too. The number at the end of a file's name belongs to one installation. To bring a backup into a new, empty installation, use the name of your file here:

```sh
docker compose stop app backup
docker compose exec -T db dropdb -U karobar karobar
docker compose exec -T db createdb -U karobar karobar
docker compose exec -T db pg_restore -U karobar -d karobar --single-transaction < backups/karobar-2026-12-31-123456.dump
docker compose start app backup
```

## How nights are charged

| When | What is charged |
|---|---|
| Leaving on the agreed day | Every night, at the agreed price |
| Leaving early | Only the nights they stayed. The rest are free to book again. |
| Leaving on the day they arrived | One night |
| Leaving late | The desk has to choose. "They stayed until today" charges every night. "They left on time" leaves out the extra nights, needs a manager, and is logged. |
| Arriving late | From the booked day, because the room was held. To charge from today, change the arrival before check-in. |
| Moving, or a new price, during a stay | From tonight. A room of the same type keeps the agreed price, and another type has its own. |
| Cancelled, or never came | Nothing. An advance stays on the guest's account, and a manager can pay it back from there. |

A new price for a room type applies to new bookings. Extras cost what they cost on the day they were added. A day starts at midnight in the time zone in **Settings**, so check in a guest who arrives at 1 am on the booking they made for the night before.

## Who can do what

| | Housekeeper | Front desk | Manager | Owner |
|---|:-:|:-:|:-:|:-:|
| Mark rooms clean, waiting to be cleaned or out of order | ✓ | ✓ | ✓ | ✓ |
| Bookings, check-in, changes, extras, check-out, cancellations | | ✓ | ✓ | ✓ |
| Take payment, cash drawer, guests | | ✓ | ✓ | ✓ |
| Agree another price, take an extra off a bill, leave out late nights | | | ✓ | ✓ |
| Room types, rooms, extras, refunds, paying back an advance, reports, activity | | | ✓ | ✓ |
| Staff, branches, settings | | | | ✓ |

Each branch sees only its own rooms and stays. The list of guests, with phone numbers and what they owe, is shared by all branches.

## Work on it

Needs Node 24. Tests run against a real PostgreSQL that is downloaded for you, and in a real browser.

```sh
npm install
npx playwright install chromium
npm test                             # rules, access and money
npm run build && npm run test:e2e    # the screens
```

To run it by hand, set `DATABASE_URL` to a PostgreSQL 18 database, then `npm run dev:server` and `npm run dev`.

Sign-in, items, billing, customers, branches and reports live in [karobar-core](https://github.com/ab069/karobar-core), with [a guide to how apps are built on it](https://github.com/ab069/karobar-core/blob/main/docs/BUILDING.md). Security: see [SECURITY.md](SECURITY.md).

## Licence

[AGPL-3.0](LICENSE). You may use, change and sell it. If you let people use a changed version, including over a network, you must offer them its source.
