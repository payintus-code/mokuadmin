import test from "node:test";
import assert from "node:assert/strict";
import { splitImportedPetNames } from "../lib/booking-chat-import.ts";
import { DRAFT_PET_IDS, resolveNamedBookingPets, remapDraftGroomingPets } from "../lib/booking-import-pets.ts";
import { parsePaymentPetDrafts, remapPaymentPetAllocation } from "../lib/payment-booking-pets.ts";
import { parseGroomingAllocation, validatePetGroomingAllocation, allocateGroomingIncome, type PerPetGroomingAllocation } from "../lib/grooming-allocation.ts";
import { evaluateGroomingDraftAvailability } from "../lib/grooming-draft.ts";

const names = ["โมจิ", "ลูน่า", "มะลิ", "มิกกี้", "อุง"];

test("imports and resolves all five pets in order, rejecting a sixth before writing pets", async () => {
  assert.deepEqual(splitImportedPetNames(names.join(" / ")), names);
  assert.throws(() => splitImportedPetNames([...names, "ตัวที่หก"].join("/")));
  const writes: string[] = [];
  const store = {
    async find(name: string) { return name === names[0] ? "existing" : null; },
    async create(pet: { name: string }) { writes.push(pet.name); return pet.name; },
    async update() {}
  };
  assert.deepEqual(await resolveNamedBookingPets(names.map(name => ({ name, species: "cat" })), store), ["existing", ...names.slice(1)]);
  assert.deepEqual(writes, names.slice(1));
  await assert.rejects(() => resolveNamedBookingPets([...names, "ตัวที่หก"].map(name => ({ name, species: "cat" })), store));
  assert.deepEqual(writes, names.slice(1));
});

test("five-pet prices and worker assignments survive creation and partial payment", () => {
  const draft: PerPetGroomingAllocation = { version: 2, pets: names.map((_, index) => ({
    petId: DRAFT_PET_IDS[index], amount: (index + 1) * 100,
    performedById: `staff-${index}`, secondaryPerformedById: null, allocation: null
  })) };
  const mapped = remapDraftGroomingPets(draft, names) as PerPetGroomingAllocation;
  assert.deepEqual(mapped.pets.map(pet => pet.petId), names);
  assert.deepEqual(parseGroomingAllocation(JSON.stringify(mapped)), mapped);
  validatePetGroomingAllocation(mapped, names, 1500);
  assert.deepEqual(allocateGroomingIncome(750, mapped).map(share => share.amount), [50, 100, 150, 200, 250]);
  const excessive = { version: 2, pets: [...mapped.pets, { ...mapped.pets[0], petId: "sixth" }] };
  assert.throws(() => parseGroomingAllocation(excessive));
});

test("payment editing accepts five pets and retains previous allocations when adding pets", () => {
  const drafts = names.map(name => ({ id: null, name, species: "cat" }));
  assert.equal(parsePaymentPetDrafts(drafts).length, 5);
  assert.throws(() => parsePaymentPetDrafts([...drafts, { id: null, name: "ตัวที่หก", species: "cat" }]));
  const previous: PerPetGroomingAllocation = { version: 2, pets: [
    { petId: names[0], amount: 1500, performedById: "staff", secondaryPerformedById: null, allocation: null }
  ] };
  const next = remapPaymentPetAllocation(previous, [names[0]], names) as PerPetGroomingAllocation;
  validatePetGroomingAllocation(next, names, 1500);
  assert.deepEqual(next.pets.map(pet => pet.amount), [1500, 0, 0, 0, 0]);
  assert.deepEqual(allocateGroomingIncome(750, next), allocateGroomingIncome(750, previous));
});

test("conflicts are detected for the third, fourth and fifth pet of an existing bill", () => {
  for (const petId of names.slice(2)) {
    const result = evaluateGroomingDraftAvailability({ petIds: [petId], capacity: 3, overlappingBookings: [{
      booking_no: "BK-five", pet_id: names[0], secondary_pet_id: names[1],
      third_pet_id: names[2], fourth_pet_id: names[3], fifth_pet_id: names[4], pet_names: names.join(", ")
    }] });
    assert.equal(result.ok, false);
    assert.equal(result.conflictBookingNo, "BK-five");
  }
});
