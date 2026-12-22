import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// PostgREST also sees bookings -> hotel_occupancy -> rooms. A bare rooms(...)
// embed returns PGRST201 even for grooming bookings with no assigned room.
for (const moduleName of ["bookings", "customer-history", "payments", "marketing"]) {
  test(moduleName + " disambiguates the primary room after multi-room migration", () => {
    const source = readFileSync(new URL("../lib/" + moduleName + ".ts", import.meta.url), "utf8");
    const selects = Array.from(source.matchAll(/\.select\(\s*[\x60"']([^\x60"']+)/g), m => m[1]);
    for (const columns of selects) {
      assert.doesNotMatch(columns, /\brooms\s*\(/, "Specify rooms!bookings_room_id_fkey or rooms!hotel_occupancy");
    }
  });
}
