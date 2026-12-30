import { missingUrdu } from "karobar-core/testing";
import { expect, it } from "vitest";
import { labels, urdu } from "../src/web/urdu.ts";

it("has Urdu for every phrase on screen, and every sentence the server answers with", () => {
  const screens = ["main", "parts", "today", "calendar", "booking", "stay", "rooms", "reports"].map((f) => `src/web/${f}.tsx`);
  expect(missingUrdu([...screens, "src/rooms.ts", "src/stays.ts"], urdu)).toEqual([]);
  expect(Object.keys(labels).filter((key) => !urdu[key])).toEqual([]);
});
