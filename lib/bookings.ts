import { createAdminClient } from "@/lib/supabase/admin";
import { resolvePaymentStatus } from "@/lib/payment-status";
import { createClient } from "@/lib/supabase/server";
import { evaluateGroomingDraftAvailability, type GroomingOverlapRow } from "@/lib/grooming-draft";
import { formatCreateBookingError } from "@/lib/booking-errors";
import { validateBookingAmountEdit } from "@/lib/booking-edit";
import { isPerPetAllocation, parseGroomingAllocation, validatePetGroomingAllocation, type GroomingAllocation } from "@/lib/grooming-allocation";
import { validateGroomingStaffAllocation, validateStaffAssignment } from "@/lib/staff";
import type {
  BookingDetailViewModel,
  BookingPayment,
  BookingStatus,
  BookingType,
  DailyScheduleItem,
  Pet,
  ScheduleMonthSummaryItem
} from "@/types/database";

export type BookingItemInput = {
  serviceId: string;
  qty: number;
  unitPrice: number;
  durationMinutes: number;
  note?: string;
};

export type CreateBookingInput = {
  newOwner?: { full_name: string; phone?: string | null; facebook_name?: string | null; note?: string | null };
  newPets?: Array<import("@/lib/booking-import-pets").NamedBookingPet & { id:string }>;
  worksheet?: boolean;
  weights?: (number | null)[];
  payment?: { paid: number; method: string; payment_date: string | null; note: string };
  petRooms?: string[] | null;
  estimate?: number | null;
  bookingType: BookingType;
  customerId: string;
  petId: string;
  secondaryPetId?: string | null;
  additionalPetIds?: string[];
  roomId?: string | null;
  startAt: string;
  endAt: string;
  note?: string;
  totalAmount: number;
  items?: BookingItemInput[];
  actorUserId?: string | null;
  performedById?: string | null;
  secondaryPerformedById?: string | null;
  groomingAllocation?: GroomingAllocation | null;
};

export type AvailableRoomOption = {
  room_id: string;
  code: string;
  name: string;
  room_type: string;
  nightly_rate: number;
};

export type BookingRepeatDraft = {
  bookingType: BookingType;
  customer: {
    id: string;
    full_name: string;
    phone: string | null;
    facebook_name: string | null;
    note: string | null;
  };
  petId: string;
  secondaryPetId: string | null;
  additionalPetIds: string[];
  pets: Pet[];
  serviceId: string;
  totalAmount: number;
  note: string;
};


const GROOMING_CAPACITY = 3;

type DailyScheduleRpcRow = {
  booking_id: string;
  booking_no: string;
  booking_type: BookingType;
  status: BookingStatus;
  payment_status: DailyScheduleItem["payment_status"];
  start_at: string;
  end_at: string;
  customer_name: string;
  customer_phone?: string | null;
  pet_name: string;
  room_name: string | null;
  services_summary: string | null;
  total_amount: number | string;
};

type UnpaidBookingRpcRow = DailyScheduleRpcRow;

export type DashboardQueueCounts = {
  todayAll: number;
  todayPending: number;
  todayDone: number;
  unpaid: number;
};

function toSingle<T>(value: T | T[] | null | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function mapBookingToScheduleItem(booking: {
  id: string;
  booking_no: string;
  booking_type: BookingType;
  status: BookingStatus;
  start_at: string;
  end_at: string;
  total_amount: number | string;
  customers?: { id?: string; full_name?: string; phone?: string | null } | Array<{ id?: string; full_name?: string; phone?: string | null }> | null;
  pets?: { name?: string } | Array<{ name?: string }> | null;
  secondary_pets?: { name?: string } | Array<{ name?: string }> | null;
  third_pets?: { name?: string } | Array<{ name?: string }> | null;
  fourth_pets?: { name?: string } | Array<{ name?: string }> | null;
  fifth_pets?: { name?: string } | Array<{ name?: string }> | null;
  rooms?: { name?: string } | Array<{ name?: string }> | null;
  booking_payments?:
    | { status?: DailyScheduleItem["payment_status"]; amount?: number | string | null }
    | Array<{ status?: DailyScheduleItem["payment_status"]; amount?: number | string | null }>
    | null;
  booking_items?:
    | Array<{
        services?: { name?: string } | Array<{ name?: string }> | null;
      }>
    | null;
}): DailyScheduleItem {
  const customer = toSingle(booking.customers);
  const pet = toSingle(booking.pets);
  const secondaryPet = toSingle(booking.secondary_pets);
  const thirdPet = toSingle(booking.third_pets);
  const fourthPet = toSingle(booking.fourth_pets);
  const fifthPet = toSingle(booking.fifth_pets);
  const room = toSingle(booking.rooms);
  const payment = toSingle(booking.booking_payments);
  const paymentStatus = resolvePaymentStatus({
    totalAmount: Number(booking.total_amount),
    paidAmount: Number(payment?.amount ?? 0),
    storedStatus: payment?.status ?? "pending"
  });

  return {
    booking_id: booking.id,
    booking_no: booking.booking_no,
    booking_type: booking.booking_type,
    status: booking.status,
    payment_status: paymentStatus,
    start_at: booking.start_at,
    end_at: booking.end_at,
    customer_id: customer?.id,
    customer_name: customer?.full_name ?? "-",
    customer_phone: customer?.phone ?? null,
    pet_name: [pet?.name, secondaryPet?.name, thirdPet?.name, fourthPet?.name, fifthPet?.name].filter((name): name is string => Boolean(name)).join(", ") || "-",
    room_name: room?.name ?? null,
    services_summary:
      booking.booking_items
        ?.map((item) => toSingle(item.services)?.name)
        .filter((name): name is string => Boolean(name))
        .sort((left, right) => left.localeCompare(right))
        .join(", ") ?? "",
    total_amount: Number(booking.total_amount)
  };
}

function assertStartBeforeEnd(startAt: string, endAt: string) {
  const startTime = new Date(startAt).getTime();
  const endTime = new Date(endAt).getTime();

  if (Number.isNaN(startTime) || Number.isNaN(endTime)) {
    throw new Error("Start time or end time is invalid");
  }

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

export async function getDailySchedule(day: string): Promise<DailyScheduleItem[]> {
  const supabase = createAdminClient();
  const { data, error } = await supabase.rpc("get_daily_schedule", {
    p_day: day
  });

  if (error) {
    throw new Error(error.message);
  }

  return ((data ?? []) as DailyScheduleRpcRow[]).map((item) => ({
    booking_id: item.booking_id,
    booking_no: item.booking_no,
    booking_type: item.booking_type,
    status: item.status,
    payment_status: item.payment_status,
    start_at: item.start_at,
    end_at: item.end_at,
    customer_name: item.customer_name,
    customer_phone: item.customer_phone ?? null,
    pet_name: item.pet_name,
    room_name: item.room_name,
    services_summary: item.services_summary ?? "",
    total_amount: Number(item.total_amount)
  }));
}

async function scheduleRoomCodes(rows: Array<{ id: string; pet_rooms: string[] | null }>) {
  const multi = rows.filter(row => new Set(row.pet_rooms).size > 1);
  const codes = new Map<string, { name: string }>();
  if (!multi.length) return codes;
  const { data, error } = await createAdminClient().from("rooms").select("id,code");
  if (error) throw new Error(error.message);
  for (const row of multi) {
    codes.set(row.id, { name: [...new Set(row.pet_rooms)].map(id => data.find(room => room.id === id)?.code).join(", ") });
  }
  return codes;
}

export async function getScheduleByStatus(status: BookingStatus): Promise<DailyScheduleItem[]> {
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("bookings")
    .select(
      `
        id,
        booking_no,
        booking_type,
        status,
        pet_rooms, booking_payments(status, amount),
        start_at,
        end_at,
        total_amount,
        customers!inner(id, full_name, phone),
        pets!bookings_pet_id_fkey!inner(name),
        secondary_pets:pets!bookings_secondary_pet_id_fkey(name),
        third_pets:pets!bookings_third_pet_id_fkey(name),
        fourth_pets:pets!bookings_fourth_pet_id_fkey(name),
        fifth_pets:pets!bookings_fifth_pet_id_fkey(name),
        rooms!bookings_room_id_fkey(name),
        booking_items(services(name))
      `
    )
    .eq("status", status)
    .order("start_at", { ascending: true })
    .order("created_at", { ascending: true });

  if (error) {
    throw new Error(error.message);
  }

  const codes = await scheduleRoomCodes(data ?? []);
  return (data ?? []).map((booking) =>
    mapBookingToScheduleItem({
      ...booking,
      rooms: codes.get(booking.id) ?? booking.rooms,
      booking_type: booking.booking_type as BookingType,
      status: booking.status as BookingStatus
    })
  );
}

export async function getScheduleInRange(startAt: string, endAtExclusive: string): Promise<DailyScheduleItem[]> {
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("bookings")
    .select(
      `
        id,
        booking_no,
        booking_type,
        status,
        pet_rooms, booking_payments(status, amount),
        start_at,
        end_at,
        total_amount,
        customers!inner(id, full_name, phone),
        pets!bookings_pet_id_fkey!inner(name),
        secondary_pets:pets!bookings_secondary_pet_id_fkey(name),
        third_pets:pets!bookings_third_pet_id_fkey(name),
        fourth_pets:pets!bookings_fourth_pet_id_fkey(name),
        fifth_pets:pets!bookings_fifth_pet_id_fkey(name),
        rooms!bookings_room_id_fkey(name),
        booking_items(services(name))
      `
    )
    .lt("start_at", endAtExclusive)
    .gte("end_at", startAt)
    .order("start_at", { ascending: true })
    .order("created_at", { ascending: true });

  if (error) {
    throw new Error(error.message);
  }

  const codes = await scheduleRoomCodes(data ?? []);
  return (data ?? []).map((booking) =>
    mapBookingToScheduleItem({
      ...booking,
      rooms: codes.get(booking.id) ?? booking.rooms,
      booking_type: booking.booking_type as BookingType,
      status: booking.status as BookingStatus
    })
  );
}

export async function getScheduleMonthSummaryInRange(startAt: string, endAtExclusive: string): Promise<ScheduleMonthSummaryItem[]> {
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("bookings")
    .select(
      `
        id,
        booking_type,
        status,
        start_at,
        end_at
      `
    )
    .lt("start_at", endAtExclusive)
    .gte("end_at", startAt);

  if (error) {
    throw new Error(error.message);
  }

  return (data ?? []).map((booking) => ({
    booking_id: booking.id,
    booking_type: booking.booking_type as BookingType,
    status: booking.status as BookingStatus,
    start_at: booking.start_at,
    end_at: booking.end_at
  }));
}

export async function getBookingDetail(bookingId: string): Promise<BookingDetailViewModel> {
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("bookings")
    .select(
      `
        id,
        booking_no,
        booking_type,
        status,
        start_at,
        end_at,
        total_amount, estimated_amount, pet_rooms,
        note,
        performed_by,
        secondary_performed_by,
        grooming_allocation,
        customers!inner(id, full_name, phone),
        pets!bookings_pet_id_fkey!inner(id, name),
        secondary_pets:pets!bookings_secondary_pet_id_fkey(id, name),
        third_pets:pets!bookings_third_pet_id_fkey(id, name),
        fourth_pets:pets!bookings_fourth_pet_id_fkey(id, name),
        fifth_pets:pets!bookings_fifth_pet_id_fkey(id, name),
        rooms!bookings_room_id_fkey(name),
        booking_items(note,services(name)),
        cash_transactions(transaction_type,payment_date:transaction_date,amount,payment_method),
        performer:app_users!bookings_performed_by_fkey(full_name),
        secondary_performer:app_users!bookings_secondary_performed_by_fkey(full_name),
        booking_payments(id, booking_id, amount, method, status, reference_no, receipt_no, receipt_issued_at, paid_at, note)
      `
    )
    .eq("id", bookingId)
    .maybeSingle();

  if (error || !data) {
    throw new Error(error?.message ?? "Booking not found");
  }

  const customer = toSingle(data.customers);
  const primaryPet = toSingle(data.pets);
  const secondaryPet = toSingle(data.secondary_pets);
  const thirdPet = toSingle(data.third_pets);
  const fourthPet = toSingle(data.fourth_pets);
  const fifthPet = toSingle(data.fifth_pets);
  const room = toSingle(data.rooms);
  const roomIds: string[] = data.pet_rooms ?? [];
  const roomList = roomIds.length ? await supabase.from("rooms").select("id,code").in("id", roomIds) : null;
  if (roomList?.error) throw new Error(roomList.error.message);
  const petList = [primaryPet, secondaryPet, thirdPet, fourthPet, fifthPet].filter(Boolean);
  const roomSummary = roomIds.map((id, index) => petList[index]?.name + " · " + roomList?.data?.find(r => r.id === id)?.code).join(" / ");
  const payment = toSingle(data.booking_payments) as BookingPayment | null;
  const performer = toSingle(data.performer);
  const paymentStatus = resolvePaymentStatus({
    totalAmount: Number(data.total_amount),
    paidAmount: Number(payment?.amount ?? 0),
    storedStatus: payment?.status ?? "pending"
  });

  return {
    booking_id: data.id,
    receipts: data.cash_transactions.filter(row => row.transaction_type === "income").sort((a,b)=>a.payment_date.localeCompare(b.payment_date)),
    pets: [primaryPet, secondaryPet, thirdPet, fourthPet, fifthPet].filter((pet): pet is NonNullable<typeof pet> => Boolean(pet)).map((pet) => ({ id: pet.id, name: pet.name })),
    booking_no: data.booking_no,
    booking_type: data.booking_type as BookingType,
    status: data.status as BookingStatus,
    payment_status: paymentStatus,
    start_at: data.start_at,
    end_at: data.end_at,
    customer_id: customer?.id,
    customer_name: customer?.full_name ?? "-",
    customer_phone: customer?.phone ?? "-",
    pet_name: [primaryPet?.name, secondaryPet?.name, thirdPet?.name, fourthPet?.name, fifthPet?.name].filter((name): name is string => Boolean(name)).join(", ") || "-",
    room_name: roomSummary || room?.name || null,
    services_summary:
      data.booking_items
        ?.map((item) => {
          const service = toSingle(item.services)?.name;
          const [id,...details] = item.note?.split(" · ") ?? [];
          const pet = petList.find(p => p?.id === id);
          return pet ? [pet.name,service,...details].filter(Boolean).join(" · ") : service;
        })
        .filter((name): name is string => Boolean(name))
        .sort((left, right) => left.localeCompare(right))
        .join(", ") ?? "",
    estimated_amount: data.estimated_amount,
    total_amount: Number(data.total_amount),
    note: data.note ?? null,
    performed_by: data.performed_by ?? null,
    performed_by_name: performer?.full_name ?? null,
    grooming_allocation: parseGroomingAllocation(data.grooming_allocation),
    secondary_performed_by: data.secondary_performed_by ?? null,
    secondary_performed_by_name: toSingle(data.secondary_performer)?.full_name ?? null,
    payment
  };
}

export async function getBookingRepeatDraft(bookingId: string): Promise<BookingRepeatDraft | null> {
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("bookings")
    .select(
      `
        booking_type,
        customer_id,
        pet_id,
        secondary_pet_id, third_pet_id, fourth_pet_id, fifth_pet_id,
        total_amount,
        note,
        customers!inner(id, full_name, phone, facebook_name, note),
        pets!bookings_pet_id_fkey(id, customer_id, name, species, breed, weight_kg),
        secondary_pets:pets!bookings_secondary_pet_id_fkey(id, customer_id, name, species, breed, weight_kg),
        third_pets:pets!bookings_third_pet_id_fkey(id, customer_id, name, species, breed, weight_kg),
        fourth_pets:pets!bookings_fourth_pet_id_fkey(id, customer_id, name, species, breed, weight_kg),
        fifth_pets:pets!bookings_fifth_pet_id_fkey(id, customer_id, name, species, breed, weight_kg),
        booking_items(service_id)
      `
    )
    .eq("id", bookingId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  if (!data) {
    return null;
  }

  const customer = toSingle(data.customers);
  const primaryPet = toSingle(data.pets);
  const secondaryPet = toSingle(data.secondary_pets);
  const thirdPet = toSingle(data.third_pets);
  const fourthPet = toSingle(data.fourth_pets);
  const fifthPet = toSingle(data.fifth_pets);
  const firstItem = data.booking_items?.[0];

  if (!customer) {
    return null;
  }

  return {
    bookingType: data.booking_type as BookingType,
    customer: {
      id: customer.id,
      full_name: customer.full_name,
      phone: customer.phone,
      facebook_name: customer.facebook_name,
      note: customer.note
    },
    petId: data.pet_id,
    secondaryPetId: data.secondary_pet_id,
    additionalPetIds: [data.third_pet_id, data.fourth_pet_id, data.fifth_pet_id].filter((id): id is string => Boolean(id)),
    pets: [primaryPet, secondaryPet, thirdPet, fourthPet, fifthPet].filter((pet): pet is Pet => Boolean(pet)),
    serviceId: firstItem?.service_id ?? "",
    totalAmount: Number(data.total_amount ?? 0),
    note: data.note ?? ""
  };
}

export async function getAvailableRooms(checkIn: string, checkOut: string) {
  assertStartBeforeEndStrict(checkIn, checkOut);

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_available_rooms", {
    p_check_in: checkIn,
    p_check_out: checkOut
  });

  if (error) {
    throw new Error(error.message);
  }

  return ((data ?? []) as AvailableRoomOption[]).map((room) => ({
    ...room,
    nightly_rate: Number(room.nightly_rate)
  }));
}

export async function checkGroomingDraftAvailability(
  supabase: ReturnType<typeof createAdminClient>,
  petIds: string[],
  startAt: string,
  endAt: string,
  excludeBookingId?: string
) {
  let query = supabase
    .from("bookings")
    .select(
      `
        booking_no,
        pet_id,
        secondary_pet_id, third_pet_id, fourth_pet_id, fifth_pet_id,
        pets!bookings_pet_id_fkey(name),
        secondary_pets:pets!bookings_secondary_pet_id_fkey(name),
        third_pets:pets!bookings_third_pet_id_fkey(name),
        fourth_pets:pets!bookings_fourth_pet_id_fkey(name),
        fifth_pets:pets!bookings_fifth_pet_id_fkey(name)
      `
    )
    .eq("booking_type", "grooming")
    .in("status", ["pending", "confirmed", "in_progress"])
    .lt("start_at", endAt)
    .gt("end_at", startAt);

  if (excludeBookingId) {
    query = query.neq("id", excludeBookingId);
  }

  const { data, error } = await query.order("start_at", { ascending: true });

  if (error) {
    throw new Error(error.message);
  }

  const items: GroomingOverlapRow[] = (data ?? []).map((booking) => {
    const primaryPet = toSingle(booking.pets);
    const secondaryPet = toSingle(booking.secondary_pets);
    const thirdPet = toSingle(booking.third_pets);
    const fourthPet = toSingle(booking.fourth_pets);
    const fifthPet = toSingle(booking.fifth_pets);

    return {
      booking_no: booking.booking_no,
      pet_id: booking.pet_id,
      secondary_pet_id: booking.secondary_pet_id, third_pet_id: booking.third_pet_id, fourth_pet_id: booking.fourth_pet_id, fifth_pet_id: booking.fifth_pet_id,
      pet_names: [primaryPet?.name, secondaryPet?.name, thirdPet?.name, fourthPet?.name, fifthPet?.name].filter((name): name is string => Boolean(name)).join(", ") || "-"
    };
  });

  return evaluateGroomingDraftAvailability({
    petIds,
    overlappingBookings: items,
    capacity: GROOMING_CAPACITY
  });
}

export async function createBookingRecord(input: CreateBookingInput): Promise<string> {
  assertStartBeforeEnd(input.startAt, input.endAt);
  await validateStaffAssignment(input.performedById ?? null, input.secondaryPerformedById ?? null);
  const allocation = parseGroomingAllocation(input.groomingAllocation, [input.performedById, input.secondaryPerformedById].filter((id): id is string => Boolean(id)));
  if (allocation && input.bookingType !== "grooming") throw new Error("ขั้นตอนการทำงานใช้ได้เฉพาะบริการอาบน้ำตัดขน");

  const supabase = createAdminClient();
  const petIds = [input.petId, input.secondaryPetId, ...(input.additionalPetIds ?? [])].filter((value): value is string => Boolean(value));
  validatePetGroomingAllocation(allocation, petIds, input.totalAmount);
  await validateGroomingStaffAllocation(allocation);

  if (petIds.length > 5 || new Set(petIds).size !== petIds.length) {
    throw new Error("กรุณาเลือกสัตว์เลี้ยงคนละตัว");
  }

  const { data: bookingId, error } = await supabase.rpc("create_booking_checkout", {
    checkout: {
      weights: input.weights, mode: input.worksheet ? "finish" : "create", expectedPaid: 0, expectedTotal: input.totalAmount, total: input.totalAmount,
      actor: input.actorUserId, paid: 0, ...input.payment,
      performedById: input.performedById, secondaryPerformedById: input.secondaryPerformedById,
      groomingAllocation: allocation
    },
    draft: {
    newOwner: input.newOwner, newPets: input.newPets, worksheet: input.worksheet,
    p_pet_rooms: input.petRooms ?? null,
    p_estimate: input.estimate ?? null,
    p_booking_type: input.bookingType,
    p_customer_id: input.customerId,
    p_pet_id: input.petId,
    p_secondary_pet_id: input.secondaryPetId ?? null,
    p_third_pet_id: input.additionalPetIds?.[0] ?? null,
    p_fourth_pet_id: input.additionalPetIds?.[1] ?? null,
    p_fifth_pet_id: input.additionalPetIds?.[2] ?? null,
    p_room_id: input.roomId ?? null,
    p_start_at: input.startAt,
    p_end_at: input.endAt,
    p_total_amount: input.totalAmount,
    p_note: input.note ?? null,
    p_actor_user_id: input.actorUserId ?? null,
    p_items: (input.items ?? []).map((item) => ({
      service_id: item.serviceId,
      qty: item.qty,
      unit_price: item.unitPrice,
      duration_minutes: item.durationMinutes,
      note: item.note ?? null
    }))
    }
  });

  if (error || !bookingId) {
    throw new Error(formatCreateBookingError(error));
  }

  return bookingId as string;
}


export async function getUnpaidBookings(): Promise<DailyScheduleItem[]> {
  const supabase = createAdminClient();
  const { data, error } = await supabase.rpc("get_unpaid_bookings");

  if (error) {
    throw new Error(error.message);
  }

  return ((data ?? []) as UnpaidBookingRpcRow[]).map((item) => ({
    booking_id: item.booking_id,
    booking_no: item.booking_no,
    booking_type: item.booking_type,
    status: item.status,
    payment_status: item.payment_status,
    start_at: item.start_at,
    end_at: item.end_at,
    customer_name: item.customer_name,
    customer_phone: item.customer_phone ?? null,
    pet_name: item.pet_name,
    room_name: item.room_name,
    services_summary: item.services_summary ?? "",
    total_amount: Number(item.total_amount)
  }));
}

export async function getDashboardQueueCounts(day: string): Promise<DashboardQueueCounts> {
  const supabase = createAdminClient();
  const { data, error } = await supabase.rpc("get_dashboard_queue_counts", { p_day: day });
  if (error) throw new Error(error.message);
  const row = Array.isArray(data) ? data[0] : data;
  return {
    todayAll: Number(row?.today_all ?? 0),
    todayPending: Number(row?.today_pending ?? 0),
    todayDone: Number(row?.today_done ?? 0),
    unpaid: Number(row?.unpaid ?? 0)
  };
}

export async function updateBookingRecord(
  bookingId: string,
  input: Partial<CreateBookingInput> & { status?: BookingStatus }
) {
  const supabase = createAdminClient();
  const [{ data: existingBooking, error: bookingError }, { data: existingPayment, error: paymentError }] =
    await Promise.all([
      supabase
        .from("bookings")
        .select("booking_type, status, pet_id, secondary_pet_id, third_pet_id, fourth_pet_id, fifth_pet_id, room_id, start_at, end_at, total_amount, performed_by, secondary_performed_by, grooming_allocation")
        .eq("id", bookingId)
        .single(),
      supabase
        .from("booking_payments")
        .select("amount, status, receipt_no")
        .eq("booking_id", bookingId)
        .maybeSingle()
    ]);

  if (bookingError || !existingBooking) {
    throw new Error(bookingError?.message ?? "Booking not found");
  }

  if (paymentError) {
    throw new Error(paymentError.message);
  }

  const effectiveStartAt = input.startAt ?? existingBooking.start_at;
  const effectiveAllocation = input.groomingAllocation === undefined ? existingBooking.grooming_allocation : input.groomingAllocation;
  const allocation = parseGroomingAllocation(effectiveAllocation, [
    input.performedById === undefined ? existingBooking.performed_by : input.performedById,
    input.secondaryPerformedById === undefined ? existingBooking.secondary_performed_by : input.secondaryPerformedById
  ].filter((id): id is string => Boolean(id)));
  if ((!allocation || !isPerPetAllocation(allocation)) && (input.performedById !== undefined || input.secondaryPerformedById !== undefined)) {
    await validateStaffAssignment(
      input.performedById === undefined ? existingBooking.performed_by : input.performedById,
      input.secondaryPerformedById === undefined ? existingBooking.secondary_performed_by : input.secondaryPerformedById,
      [existingBooking.performed_by, existingBooking.secondary_performed_by]
    );
  }
  const effectiveEndAt = input.endAt ?? existingBooking.end_at;

  assertStartBeforeEnd(effectiveStartAt, effectiveEndAt);

  if (input.totalAmount !== undefined) {
    const amountValidation = validateBookingAmountEdit({
      currentTotalAmount: Number(existingBooking.total_amount),
      nextTotalAmount: input.totalAmount,
      paidAmount: Number(existingPayment?.amount ?? 0),
      paymentStatus: existingPayment?.status as BookingPayment["status"] | undefined,
      receiptNo: existingPayment?.receipt_no
    });

    if (!amountValidation.ok) {
      throw new Error(amountValidation.message);
    }
  }

  const effectiveStatus = input.status ?? (existingBooking.status as BookingStatus);
  const timeChanged =
    effectiveStartAt !== existingBooking.start_at || effectiveEndAt !== existingBooking.end_at;

  if (
    timeChanged &&
    existingBooking.booking_type === "grooming" &&
    ["pending", "confirmed", "in_progress"].includes(effectiveStatus)
  ) {
    const availability = await checkGroomingDraftAvailability(
      supabase,
      [existingBooking.pet_id, existingBooking.secondary_pet_id, existingBooking.third_pet_id, existingBooking.fourth_pet_id, existingBooking.fifth_pet_id].filter(
        (petId): petId is string => Boolean(petId)
      ),
      effectiveStartAt,
      effectiveEndAt,
      bookingId
    );

    if (!availability.ok) {
      throw new Error(availability.message);
    }
  }

  if (allocation && existingBooking.booking_type !== "grooming") throw new Error("ขั้นตอนการทำงานใช้ได้เฉพาะบริการอาบน้ำตัดขน");
  validatePetGroomingAllocation(allocation, [existingBooking.pet_id, existingBooking.secondary_pet_id, existingBooking.third_pet_id, existingBooking.fourth_pet_id, existingBooking.fifth_pet_id].filter((id): id is string => Boolean(id)), input.totalAmount ?? Number(existingBooking.total_amount));
  await validateGroomingStaffAllocation(allocation, parseGroomingAllocation(existingBooking.grooming_allocation), [existingBooking.performed_by, existingBooking.secondary_performed_by]);
  const patch: Record<string, unknown> = {};
  if (input.groomingAllocation !== undefined) patch.grooming_allocation = allocation;

  if (input.startAt) patch.start_at = input.startAt;
  if (input.endAt) patch.end_at = input.endAt;
  if (input.note !== undefined) patch.note = input.note ?? null;
  if (input.totalAmount !== undefined) patch.total_amount = input.totalAmount;
  if (input.roomId !== undefined) patch.room_id = input.roomId ?? null;
  if (input.status) patch.status = input.status;
  if (input.performedById !== undefined) patch.performed_by = input.performedById ?? null;
  if (input.secondaryPerformedById !== undefined) patch.secondary_performed_by = input.secondaryPerformedById ?? null;
  if (allocation && isPerPetAllocation(allocation)) {
    patch.performed_by = allocation.pets[0].performedById;
    patch.secondary_performed_by = allocation.pets[0].secondaryPerformedById;
  }

  const { error } = await supabase.from("bookings").update(patch).eq("id", bookingId);

  if (error) {
    if (error.code === "23P01" && existingBooking.booking_type === "hotel") {
      throw new Error("ห้องเดิมไม่ว่างในช่วงวันเวลาที่เลือก กรุณาเลือกช่วงเวลาอื่น");
    }

    throw new Error(error.message);
  }
}

export async function updateBookingStatus(bookingId: string, status: BookingStatus) {
  const supabase = createAdminClient();
  const patch: Record<string, string> = { status };

  if (status === "in_progress") {
    patch.check_in_at = new Date().toISOString();
  }

  if (status === "done") {
    patch.check_out_at = new Date().toISOString();
  }

  const { error } = await supabase.from("bookings").update(patch).eq("id", bookingId);

  if (error) {
    throw new Error(error.message);
  }
}

export async function deleteBookingRecord(bookingId: string) {
  const supabase = createAdminClient();

  const { error: transactionError } = await supabase.from("cash_transactions").delete().eq("booking_id", bookingId);

  if (transactionError) {
    throw new Error(transactionError.message);
  }

  const { error } = await supabase.from("bookings").delete().eq("id", bookingId);

  if (error) {
    throw new Error(error.message);
  }
}

export async function cancelBookingRecord(bookingId: string) {
  return updateBookingStatus(bookingId, "cancelled");
}


