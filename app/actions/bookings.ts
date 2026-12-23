"use server";

import { groomingOptions, roomBreakdownError } from "@/lib/booking-options";
import { isPerPetAllocation, parseGroomingAllocation, type GroomingAllocation } from "@/lib/grooming-allocation";
import { remapDraftGroomingPets, type NamedBookingPet } from "@/lib/booking-import-pets";
import { redirect } from "next/navigation";
import {
  cancelBookingRecord,
  checkGroomingDraftAvailability as checkGroomingDraftAvailabilityQuery,
  createBookingRecord,
  deleteBookingRecord,
  getAvailableRooms as getAvailableRoomsQuery,
  getDailySchedule as getDailyScheduleQuery,
  updateBookingRecord,
  updateBookingStatus
} from "@/lib/bookings";
import { requireAdmin, requireAppUser } from "@/lib/auth";
import { validateHotelStayDates, validatePaymentDraft } from "@/lib/booking-draft";
import { revalidateBookingCreationSurfaces, revalidateBookingSurfaces, revalidateFinanceSurfaces } from "@/lib/revalidation";
import { createAdminClient } from "@/lib/supabase/admin";
import type { BookingStatus, PaymentCollectionType, PaymentMethod } from "@/types/database";

function toIsoDateTime(value: string, fieldName: string) {
  const normalized = value.trim();
  const localDateTimeMatch = normalized.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2})?$/);
  const isoValue = localDateTimeMatch ? `${localDateTimeMatch[1]}T${localDateTimeMatch[2]}:00.000Z` : normalized;
  const parsed = new Date(isoValue);

  if (
    Number.isNaN(parsed.getTime()) ||
    (localDateTimeMatch &&
      parsed.toISOString().slice(0, 16) !== `${localDateTimeMatch[1]}T${localDateTimeMatch[2]}`)
  ) {
    throw new Error(`${fieldName} is invalid`);
  }

  return localDateTimeMatch ? isoValue : parsed.toISOString();
}

function assertStartBeforeEnd(startAt: string, endAt: string) {
  const startTime = new Date(startAt).getTime();
  const endTime = new Date(endAt).getTime();

  if (startTime > endTime) {
    throw new Error("Start time must be before or equal to end time");
  }
}

function assertStartBeforeEndStrict(startAt: string, endAt: string) {
  assertStartBeforeEnd(startAt, endAt);

  if (new Date(startAt).getTime() === new Date(endAt).getTime()) {
    throw new Error("End time must be after start time");
  }
}

function normalizeWholeBahtAmount(value: number, fieldLabel: string) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${fieldLabel} is invalid`);
  }

  return Math.round(value);
}

function normalizePhone(value: string) {
  return value.replace(/[^\d+]/g, "");
}

function combineNotes(note: string, importedContextNote: string) {
  const noteParts = [note.trim(), importedContextNote.trim()].filter(Boolean);
  return noteParts.join("\n\n");
}

async function findCustomerByNormalizedPhone(supabase: ReturnType<typeof createAdminClient>, phone: string) {
  const normalizedPhone = normalizePhone(phone);

  if (!normalizedPhone) {
    return null;
  }

  const { data: customer, error } = await supabase
    .from("customers")
    .select("id, full_name, phone, facebook_name, note")
    .eq("normalized_phone", normalizedPhone)
    .eq("is_active", true)
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return customer;
}

export async function createBooking(formData: FormData) {
  const currentUser = await requireAppUser();

  try {
    return { bookingId: await saveBooking(formData, currentUser.id) };
  } catch (error) {
    console.error("createBooking", error);
    const message = error instanceof Error ? error.message : "";
    return { error: /^[ก-๙]/.test(message) ? message : "บันทึกคิวไม่สำเร็จ กรุณาตรวจข้อมูลลูกค้า เวลา และยอดเงิน หรือติดต่อผู้ดูแลระบบ" };
  }
}

async function saveBooking(formData: FormData, actorId: string) {
  const bookingType = String(formData.get("bookingType"));
  const customerMode = String(formData.get("customerMode") ?? "existing");
  let customerId = String(formData.get("customerId") ?? "").trim();
  let petId = String(formData.get("petId") ?? "").trim();
  let additionalPetIds = formData.getAll("additionalPetId").map(String).map((id) => id.trim()).filter(Boolean);
  if (additionalPetIds.length > 3) throw new Error("รองรับสูงสุด 5 ตัวต่อบิล");
  let secondaryPetId = String(formData.get("secondaryPetId") ?? "").trim();
  const roomId = String(formData.get("roomId") ?? "");
  const serviceId = String(formData.get("serviceId") ?? "");
  const performedById = String(formData.get("performedById") ?? "").trim();
  const secondaryPerformedById = String(formData.get("secondaryPerformedById") ?? "").trim();
  const startAt = String(formData.get("startAt"));
  const endAt = String(formData.get("endAt"));
  const totalAmountValue = String(formData.get("totalAmount") ?? "").trim();
  const note = String(formData.get("note") ?? "");
  const importedContextNote = String(formData.get("importedContextNote") ?? "").trim();
  const paymentCollectionType = String(formData.get("paymentCollectionType") ?? "none") as PaymentCollectionType;
  const paymentMethod = String(formData.get("paymentMethod") ?? "cash") as PaymentMethod;
  const receivedAmount = Number(formData.get("receivedAmount") ?? 0);
  const paymentNote = String(formData.get("paymentNote") ?? "").trim();
  const customerFullName = String(formData.get("customerFullName") ?? "").trim();
  const customerPhone = String(formData.get("customerPhone") ?? "").trim();
  const customerFacebookName = String(formData.get("customerFacebookName") ?? "").trim();
  const customerNote = String(formData.get("customerNote") ?? "").trim();
  const petName = String(formData.get("newPetName") ?? "").trim();
  const secondaryPetName = String(formData.get("newSecondaryPetName") ?? "").trim();
  const petSpecies = String(formData.get("newPetSpecies") ?? "").trim() || "cat";
  const petBreed = String(formData.get("newPetBreed") ?? "").trim();
  const petWeightValue = String(formData.get("newPetWeightKg") ?? "").trim();
  const petTemperamentNote = String(formData.get("newPetTemperamentNote") ?? "").trim();
  const petAllergyNote = String(formData.get("newPetAllergyNote") ?? "").trim();

  if (!bookingType || !startAt || !endAt) {
    throw new Error("Booking data is incomplete");
  }

  if (!["grooming","hotel"].includes(bookingType) || !["none","full","deposit"].includes(paymentCollectionType)
    || !Number.isFinite(receivedAmount) || receivedAmount < 0 || (paymentCollectionType === "none" && receivedAmount !== 0))
    throw new Error("กรุณาตรวจประเภทคิวและจำนวนเงิน");

  const parsedTotalAmount = normalizeWholeBahtAmount(totalAmountValue ? Number(totalAmountValue) : 0, "Total amount");
  const normalizedReceivedAmount = receivedAmount > 0 ? normalizeWholeBahtAmount(receivedAmount, "Received amount") : receivedAmount;

  const totalAmount =
    paymentCollectionType === "full" && !totalAmountValue && receivedAmount > 0
      ? normalizedReceivedAmount
      : parsedTotalAmount;

  const startAtIso = toIsoDateTime(startAt, "Start time");
  const endAtIso = toIsoDateTime(endAt, "End time");
  if (bookingType === "hotel") {
    assertStartBeforeEndStrict(startAtIso, endAtIso);
  } else {
    assertStartBeforeEnd(startAtIso, endAtIso);
  }


  const supabase = createAdminClient();

  let roomNote = "";
  if (bookingType === "hotel" && formData.has("roomPrice")) {
    const roomIds = [...new Set(formData.getAll("roomId").map(String))];
    const prices = formData.getAll("roomPrice").map(Number);
    const deposits = formData.getAll("roomPaid").map(Number);
    const problem = roomBreakdownError(prices,deposits,totalAmount,normalizedReceivedAmount);
    if (problem) throw new Error(problem);
    const {data,error} = await supabase.from("rooms").select("id,code").in("id",roomIds);
    if (error || data.length !== roomIds.length || prices.length !== roomIds.length) throw new Error("ตรวจห้องพักที่เลือก");
    roomNote = roomIds.map((id,i)=>data.find(r=>r.id===id)!.code + " · ราคาสุทธิ " + prices[i] + " · รับตอนจอง " + deposits[i]).join("\n");
  }
  const combinedNote = combineNotes(note, [importedContextNote,formData.get("hotelDetails"),roomNote].filter(Boolean).join("\n"));
  const newPets: Array<NamedBookingPet & {id:string}> = [];
  let newOwner;
  if (customerMode === "new") {
    if (!customerFullName || !petName || !petSpecies) {
      throw new Error("กรุณาระบุชื่อลูกค้า ชื่อสัตว์ และชนิดสัตว์");
    }

    const petWeightKg = petWeightValue ? Number(petWeightValue) : null;

    if (petWeightKg !== null && Number.isNaN(petWeightKg)) {
      throw new Error("Weight is invalid");
    }

    const existingCustomerByPhone = await findCustomerByNormalizedPhone(supabase, customerPhone);

    if (existingCustomerByPhone) {
      throw new Error("เบอร์นี้มีเจ้าของแล้ว กรุณาค้นหาและเลือกข้อมูลเดิม");
    }
    customerId = crypto.randomUUID();
    newOwner = { full_name:customerFullName, phone:normalizePhone(customerPhone) || null, facebook_name:customerFacebookName || null, note:customerNote || null };
    const others = formData.getAll("otherSpecies").map(String);
    const drafts = [
      { name: petName, species: petSpecies, breed: petBreed || undefined, weight_kg: petWeightKg ?? undefined,
        temperament_note: petTemperamentNote || undefined, allergy_note: petAllergyNote || undefined },
      ...(secondaryPetName ? [{ name: secondaryPetName, species: others[0] || "cat" }] : []),
      ...formData.getAll("newAdditionalPetName").map(String).map((name,i) => ({ name: name.trim(), species: others[i+1] || "cat" }))
    ];
    if (drafts.length > 5 || drafts.some(p => !["dog","cat"].includes(p.species) || !p.name.trim() || /[／/]/.test(p.name))) throw new Error("แยกชื่อสัตว์แต่ละตัว สูงสุด 5 ตัวต่อบิล");
    const resolvedPetIds = drafts.map(p => {
      const id = crypto.randomUUID();
      newPets.push({...p,id});
      return id;
    });
    petId = resolvedPetIds[0];
    secondaryPetId = resolvedPetIds[1] ?? "";
    additionalPetIds = resolvedPetIds.slice(2);
  }

  if (!customerId || (!petId && !formData.has("extraName"))) {
    throw new Error("Please select or create a customer and pet");
  }

  const paymentDraft = validatePaymentDraft({
    showPaymentNow: paymentCollectionType !== "none" || receivedAmount > 0,
    paymentCollectionType,
    totalAmount,
    receivedAmount: normalizedReceivedAmount
  });

  if (!paymentDraft.ok && paymentDraft.blocking) {
    throw new Error(paymentDraft.message);
  }

  const existing = [petId, secondaryPetId, ...additionalPetIds].filter(Boolean);
  const extra = formData.getAll("extraName").map(name => String(name).trim());
  const species = formData.getAll("extraSpecies").map(String);
  if (extra.length) {
    if (customerMode !== "existing" || existing.length + extra.length > 5 || extra.some((n,i) => !n || /[／/]/.test(n) || !["dog","cat"].includes(species[i])))
      throw new Error("ตรวจชื่อและชนิดสัตว์ใหม่ สูงสุด 5 ตัวต่อบิล");
    const {data,error} = await supabase.from("pets").select("name").eq("customer_id",customerId).eq("is_active",true);
    if (error) throw new Error(error.message);
    if (data.some(p => extra.some(name => name.toLowerCase() === p.name.trim().toLowerCase())))
      throw new Error("มีสัตว์ชื่อนี้แล้ว กรุณาเลือกจากสัตว์เดิม");
    for (const [i,name] of extra.entries()) {
      const id = crypto.randomUUID();
      newPets.push({id,name,species:species[i]});
      existing.push(id);
    }
    petId = existing[0];
    secondaryPetId = existing[1] ?? "";
    additionalPetIds = existing.slice(2);
  }
  const allocation = bookingType === "grooming" ? remapDraftGroomingPets(parseGroomingAllocation(formData.get("groomingAllocation")), existing) : null;
  const items: {serviceId:string;qty:number;unitPrice:number;durationMinutes:number;note?:string}[] = [];
  const weights = formData.getAll("jobWeight").map(v => v ? Number(v) : null);
  if (weights.some(v => v !== null && (!Number.isFinite(v) || v <= 0 || v >= 1000))) throw new Error("น้ำหนักไม่ถูกต้อง");
  if (bookingType === "grooming" || serviceId) {
    const {data,error} = await supabase.from("services").select("id,name,category,price,duration_minutes").eq("is_active",true);
    if (error) throw new Error(error.message);
    if (bookingType === "hotel") {
      const service = data.find(s => s.id === serviceId && s.category === "hotel");
      if (!service) throw new Error("เลือกแพ็กเกจโรงแรมใหม่");
      items.push({serviceId,qty:1,unitPrice:service.price,durationMinutes:service.duration_minutes});
    } else {
      const choices = groomingOptions(data);
      const ids = formData.getAll("serviceId").map(String);
      const details = formData.getAll("serviceDetails").map(String);
      const pets = allocation && isPerPetAllocation(allocation) ? allocation.pets : null;
      if (!performedById || ids.length !== existing.length || (existing.length > 1 && !pets) ||
          (pets && (pets[0].performedById !== performedById || pets[0].secondaryPerformedById !== (secondaryPerformedById || null))))
        throw new Error("ระบุบริการ ราคา และพนักงานให้ครบทุกตัว");
      existing.forEach((id,i) => {
        const option = choices.find(o => o.id === ids[i]);
        const job = pets?.find(p => p.petId === id);
        const stages = job ? job.allocation : allocation && !isPerPetAllocation(allocation) ? allocation : null;
        if (!option || option.profile !== (stages?.profile ?? null)) throw new Error("ตรวจประเภทบริการและขั้นตอนของตัวที่ " + (i+1));
        option.services.forEach((service,k) => items.push({ serviceId:service.id, qty:1, durationMinutes:service.duration_minutes,
          unitPrice:k ? 0 : job?.amount ?? totalAmount, note:[id,details[i]].filter(Boolean).join(" · ") }));
      });
    }
  }

  const bookingId = await createBookingRecord({
      payment: { paid: normalizedReceivedAmount, method: paymentMethod, payment_date: String(formData.get("receivedDate") || "") || null, note: paymentNote },
      bookingType: bookingType as "grooming" | "hotel",
      customerId,
      petId,
      secondaryPetId: secondaryPetId || null,
      additionalPetIds,
      roomId: roomId || null,
      petRooms: bookingType === "hotel" ? formData.getAll("roomId").map(String) : null,
      estimate: bookingType === "grooming" ? normalizeWholeBahtAmount(Number(formData.get("estimate")), "estimate") : null,
      startAt: startAtIso,
      endAt: endAtIso,
      totalAmount,
      note: combinedNote,
      items,
      actorUserId: actorId,
      performedById: bookingType === "grooming" ? performedById || null : null,
      groomingAllocation: allocation, weights, newPets, newOwner,
      secondaryPerformedById: bookingType === "grooming" ? secondaryPerformedById || null : null
    });

  if (normalizedReceivedAmount) revalidateFinanceSurfaces({ includeReport: true });
  revalidateBookingCreationSurfaces();
  return bookingId;
}

export async function updateBooking(input: {
  bookingId: string;
  status?: BookingStatus;
  startAt?: string;
  endAt?: string;
  roomId?: string | null;
  totalAmount?: number;
  note?: string;
  performedById?: string | null;
  secondaryPerformedById?: string | null;
  groomingAllocation?: GroomingAllocation | null;
}) {
  await requireAppUser();
  const startAt = input.startAt ? toIsoDateTime(input.startAt, "Start time") : undefined;
  const endAt = input.endAt ? toIsoDateTime(input.endAt, "End time") : undefined;
  if (
    input.totalAmount !== undefined &&
    (!Number.isFinite(input.totalAmount) || !Number.isInteger(input.totalAmount))
  ) {
    throw new Error("ยอดรวมต้องเป็นจำนวนเงินบาทเต็มบาท");
  }
  const totalAmount =
    input.totalAmount === undefined
      ? undefined
      : normalizeWholeBahtAmount(input.totalAmount, "Total amount");

  if ((startAt && !endAt) || (!startAt && endAt)) {
    throw new Error("กรุณาระบุวันเวลาเริ่มและสิ้นสุดให้ครบ");
  }

  if (startAt && endAt) {
    assertStartBeforeEndStrict(startAt, endAt);
  }

  await updateBookingRecord(input.bookingId, {
    status: input.status,
    startAt,
    endAt,
    roomId: input.roomId,
    totalAmount,
    note: input.note,
    performedById: input.performedById,
    groomingAllocation: input.groomingAllocation,
    secondaryPerformedById: input.secondaryPerformedById
  });
  revalidateBookingSurfaces(input.bookingId);
  revalidateFinanceSurfaces({ includeReport: true });
}

export async function quickUpdateBookingStatus(bookingId: string, status: BookingStatus) {
  await requireAppUser();

  await updateBookingStatus(bookingId, status);
  revalidateBookingSurfaces(bookingId);
}

export async function quickUpdateBookingStatusFromForm(formData: FormData) {
  await requireAppUser();

  const bookingId = String(formData.get("bookingId") ?? "");
  const status = String(formData.get("status") ?? "") as BookingStatus;

  if (!bookingId || !status) {
    throw new Error("Booking status data is incomplete");
  }

  await updateBookingStatus(bookingId, status);
  revalidateBookingSurfaces(bookingId);
}

export async function completeBooking(formData: FormData) {
  await requireAppUser();

  const bookingId = String(formData.get("bookingId") ?? "");
  const totalAmount = normalizeWholeBahtAmount(Number(formData.get("totalAmount")), "Total amount");

  if (!bookingId) {
    throw new Error("ไม่พบรายการจอง");
  }

  if (Number.isNaN(totalAmount) || totalAmount < 0) {
    throw new Error("ยอดเงินไม่ถูกต้อง");
  }

  await updateBookingRecord(bookingId, { totalAmount });
  await updateBookingStatus(bookingId, "done");

  revalidateBookingSurfaces(bookingId);
}

export async function updateBookingTotal(formData: FormData) {
  await requireAppUser();

  const bookingId = String(formData.get("bookingId") ?? "");
  const totalAmount = normalizeWholeBahtAmount(Number(formData.get("totalAmount")), "Total amount");

  if (!bookingId) {
    throw new Error("Booking not found");
  }

  if (Number.isNaN(totalAmount) || totalAmount < 0) {
    throw new Error("Total amount is invalid");
  }

  await updateBookingRecord(bookingId, { totalAmount });

  revalidateBookingSurfaces(bookingId);
}

export async function cancelBooking(bookingId: string) {
  await requireAppUser();

  await cancelBookingRecord(bookingId);
  revalidateBookingSurfaces(bookingId);
}

export async function deleteBooking(bookingId: string) {
  await requireAdmin();

  await deleteBookingRecord(bookingId);
  revalidateBookingCreationSurfaces();
  revalidateFinanceSurfaces();
  redirect(`/schedule?toast=save&toastMessage=${encodeURIComponent("ลบคิวเรียบร้อยแล้ว")}`);
}

export async function getDailySchedule(day: string) {
  await requireAppUser();

  return getDailyScheduleQuery(day);
}

export async function getAvailableRooms(checkIn: string, checkOut: string) {
  await requireAppUser();

  const dateValidation = validateHotelStayDates(checkIn, checkOut);

  if (!dateValidation.ok) {
    throw new Error(dateValidation.message);
  }

  return getAvailableRoomsQuery(checkIn, checkOut);
}

export async function checkGroomingAvailability(input: {
  startAt: string;
  endAt: string;
  petIds: string[];
  bookingId?: string;
}) {
  await requireAppUser();

  const startAtIso = toIsoDateTime(input.startAt, "Start time");
  const endAtIso = toIsoDateTime(input.endAt, "End time");
  assertStartBeforeEnd(startAtIso, endAtIso);

  const supabase = createAdminClient();
  return checkGroomingDraftAvailabilityQuery(
    supabase,
    input.petIds,
    startAtIso,
    endAtIso,
    input.bookingId
  );
}
