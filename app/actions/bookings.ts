"use server";

import { parseGroomingAllocation, type GroomingAllocation } from "@/lib/grooming-allocation";
import { remapDraftGroomingPets, resolveNamedBookingPets } from "@/lib/booking-import-pets";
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
import { createOrUpdateBookingPayment } from "@/lib/payments";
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
  if (Number.isNaN(value) || value < 0) {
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
  const petSpecies = String(formData.get("newPetSpecies") ?? "").trim();
  const petBreed = String(formData.get("newPetBreed") ?? "").trim();
  const petWeightValue = String(formData.get("newPetWeightKg") ?? "").trim();
  const petTemperamentNote = String(formData.get("newPetTemperamentNote") ?? "").trim();
  const petAllergyNote = String(formData.get("newPetAllergyNote") ?? "").trim();

  if (!bookingType || !startAt || !endAt) {
    throw new Error("Booking data is incomplete");
  }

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
  const combinedNote = combineNotes(note, importedContextNote);

  const supabase = createAdminClient();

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
      customerId = existingCustomerByPhone.id;

      const customerPatch: Record<string, string | null> = {};

      if (customerFullName && existingCustomerByPhone.full_name !== customerFullName) {
        customerPatch.full_name = customerFullName;
      }

      if (customerFacebookName && existingCustomerByPhone.facebook_name !== customerFacebookName) {
        customerPatch.facebook_name = customerFacebookName;
      }

      if (customerNote && existingCustomerByPhone.note !== customerNote) {
        customerPatch.note = customerNote;
      }

      if (Object.keys(customerPatch).length) {
        const { error: updateCustomerError } = await supabase.from("customers").update(customerPatch).eq("id", customerId);

        if (updateCustomerError) {
          throw new Error(updateCustomerError.message);
        }
      }
    } else {
      const { data: newCustomer, error: customerError } = await supabase
        .from("customers")
        .insert({
          full_name: customerFullName,
          phone: normalizePhone(customerPhone) || null,
          facebook_name: customerFacebookName || null,
          note: customerNote || null
        })
        .select("id")
        .single();

      if (customerError || !newCustomer) {
        if (customerError?.code === "23505") throw new Error("มีลูกค้านี้แล้ว กรุณาค้นหาและเลือกจากลูกค้าเดิม หรือระบุชื่อ Facebook เพื่อแยกคนชื่อซ้ำ");
        throw new Error(customerError?.message ?? "Unable to create customer");
      }

      customerId = newCustomer.id;
    }

    const resolvedPetIds = await resolveNamedBookingPets([
      { name: petName, species: petSpecies, breed: petBreed || undefined, weight_kg: petWeightKg ?? undefined,
        temperament_note: petTemperamentNote || undefined, allergy_note: petAllergyNote || undefined },
      ...(secondaryPetName ? [{ name: secondaryPetName, species: petSpecies }] : []),
      ...formData.getAll("newAdditionalPetName").map(String).map((name) => ({ name: name.trim(), species: petSpecies }))
    ], {
      async find(name) {
        const { data, error } = await supabase.from("pets").select("id").eq("customer_id", customerId).eq("name", name).eq("is_active", true).maybeSingle();
        if (error) throw new Error(error.message);
        return data?.id ?? null;
      },
      async create(pet) {
        const { data, error } = await supabase.from("pets").insert({ ...pet, customer_id: customerId }).select("id").single();
        if (error || !data) throw new Error(error?.message ?? "Unable to create pet");
        return data.id;
      },
      async update(id, pet) {
        const { error } = await supabase.from("pets").update(pet).eq("id", id).eq("customer_id", customerId);
        if (error) throw new Error(error.message);
      }
    });
    petId = resolvedPetIds[0];
    secondaryPetId = resolvedPetIds[1] ?? "";
    additionalPetIds = resolvedPetIds.slice(2);
  }

  if (!customerId || !petId) {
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

  let items:
    | {
        serviceId: string;
        qty: number;
        unitPrice: number;
        durationMinutes: number;
      }[]
    | undefined;

  if (bookingType === "grooming" && !serviceId) {
    throw new Error("Please select a service");
  }

  if (bookingType === "grooming" && !performedById) {
    throw new Error("กรุณาเลือกพนักงานผู้ให้บริการ");
  }


  if (serviceId) {
    const { data: service, error } = await supabase
      .from("services")
      .select("id, price, duration_minutes, category")
      .eq("id", serviceId)
      .single();

    if (error || !service) {
      throw new Error(error?.message ?? "Service not found");
    }

    if (bookingType === "grooming" && service.category === "hotel") {
      throw new Error("Selected service does not match booking type");
    }

    if (bookingType === "hotel" && service.category !== "hotel") {
      throw new Error("Selected service does not match booking type");
    }

    items = [
      {
        serviceId: service.id,
        qty: 1,
        unitPrice: service.price,
        durationMinutes: service.duration_minutes
      }
    ];
  }

  let bookingId: string | null = null;

  try {
    bookingId = await createBookingRecord({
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
      groomingAllocation: bookingType === "grooming" ? remapDraftGroomingPets(parseGroomingAllocation(formData.get("groomingAllocation")), [petId, secondaryPetId, ...additionalPetIds].filter(Boolean)) : null,
      secondaryPerformedById: bookingType === "grooming" ? secondaryPerformedById || null : null
    });

    if (paymentCollectionType !== "none" && normalizedReceivedAmount > 0) {
      await createOrUpdateBookingPayment({
        bookingId,
        amount: normalizedReceivedAmount,
        method: paymentMethod,
        note: paymentNote || (paymentCollectionType === "deposit" ? "Deposit received during booking creation" : "Paid in full during booking creation"),
        actorUserId: actorId
      });
    }
  } catch (error) {
    if (bookingId) {
      await deleteBookingRecord(bookingId);
    }

    throw error;
  }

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
