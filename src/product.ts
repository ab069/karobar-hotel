import { fileURLToPath } from "node:url";
import type { Product } from "karobar-core/server";
import { roomRoutes } from "./rooms.ts";
import { stayRoutes } from "./stays.ts";

const path = (to: string) => fileURLToPath(new URL(to, import.meta.url));
const housekeeper = ["rooms.clean"];
const cashier = [...housekeeper, "stays.use"]; // the front desk

export const product: Product = {
  webRoot: path("../dist"),
  migrations: { name: "hotel", dir: path("../migrations") },
  roles: { housekeeper, cashier, manager: [...cashier, "stays.manage", "rooms.setup"] },
  routes: (app, sql) => {
    roomRoutes(app, sql);
    stayRoutes(app, sql);
  },
};
