import { serveForBrowser } from "karobar-core/testing";
import { z } from "zod";
import { product } from "../src/product.ts";

/** Lets a test put a stay some days into the past, so it can show nights already slept and guests who are late. */
const tested: typeof product = {
  ...product,
  routes: (app, sql) => {
    product.routes?.(app, sql);
    app.post("/api/test/stays/:id/back", { config: { permission: "settings.write" } }, async (req) => {
      const { id } = z.object({ id: z.uuid() }).parse(req.params);
      const { days } = z.object({ days: z.int() }).parse(req.body);
      await sql`update stay_rooms set from_day = from_day - ${days}::int, to_day = to_day - ${days}::int where stay_id = ${id}`;
      return {};
    });
  },
};

export default () => serveForBrowser(tested, { code: "owner", name: "Ayesha" }, 4330);
