"use server";

import { isPerPetAllocation, parseGroomingAllocation, validatePetGroomingAllocation, type GroomingAllocation } from "@/lib/grooming-allocation";
import { redirect } from "next/navigation";
import { requireAppUser } from "@/lib/auth";
import { updateBookingRecord, updateBookingStatus } from "@/lib/bookings";
import { confirmBookingPayment, prepareBookingPayment, updateBookingPayment } from "@/lib/payments";
import { revalidateBookingSurfaces, revalidateFinanceSurfaces } from "@/lib/revalidation";
import { validateGroomingStaffAllocation, validateStaffAssignment } from "@/lib/staff";
import type { BookingType, PaymentMethod } from "@/types/database";

function withSaveToast(path: string) {
  return `${path}${path.includes("?") ? "&" : "?"}toast=save`;
}

function normalizeMoney(value: number) {
  return Number(value.toFixed(2));
}

function isSameMoney(left: number, right: number) {
  return Math.abs(left - right) <= 0.0001;
}

async function resolvePaymentPerformer(
  formData: FormData,
  booking: { bookingType: BookingType; performedById: string | null; secondaryPerformedById: string | null; groomingAllocation: GroomingAllocation | null; pets: Array<{ id: string }>; totalAmount: number },
  totalAmount = booking.totalAmount
) {
  if (booking.bookingType !== "grooming" || (!formData.has("performedById") && !formData.has("secondaryPerformedById"))) {
    return undefined;
  }
  const performedById = formData.has("performedById") ? String(formData.get("performedById") ?? "").trim() || null : booking.performedById;
  const secondaryPerformedById = formData.has("secondaryPerformedById") ? String(formData.get("secondaryPerformedById") ?? "").trim() || null : booking.secondaryPerformedById;
  const groomingAllocation = formData.has("groomingAllocation") ? parseGroomingAllocation(formData.get("groomingAllocation"), [performedById, secondaryPerformedById].filter((id): id is string => Boolean(id))) : undefined;
  if (groomingAllocation === undefined && performedById === booking.performedById && secondaryPerformedById === booking.secondaryPerformedById) return undefined;
  if (groomingAllocation && isPerPetAllocation(groomingAllocation)) {
    validatePetGroomingAllocation(groomingAllocation, booking.pets.map((pet) => pet.id), totalAmount);
    await validateGroomingStaffAllocation(groomingAllocation, booking.groomingAllocation, [booking.performedById, booking.secondaryPerformedById]);
  } else {
    await validateStaffAssignment(performedById, secondaryPerformedById, [booking.performedById, booking.secondaryPerformedById]);
  }
  return { performedById, secondaryPerformedById, groomingAllocation };
}

export async function confirmPayment(formData: FormData) {
  const currentUser = await requireAppUser();

  const bookingId = String(formData.get("bookingId") ?? "").trim();
  const amount = Number(formData.get("amount") ?? 0);
  const totalAmount = Number(formData.get("totalAmount") ?? 0);
  const method = String(formData.get("method") ?? "cash").trim() as PaymentMethod;
  const referenceNo = String(formData.get("referenceNo") ?? "").trim();
  const note = String(formData.get("note") ?? "").trim();

  if (!bookingId) {
    throw new Error("ไม่พบรายการจอง");
  }

  if (Number.isNaN(totalAmount) || totalAmount < 0) {
    throw new Error("ยอดรวมไม่ถูกต้อง");
  }

  const paymentInfo = await prepareBookingPayment(bookingId, { useAdminClient: true, includeQr: false });
  const staffAssignment = await resolvePaymentPerformer(formData, paymentInfo, normalizeMoney(totalAmount));
  const nextTotalAmount = normalizeMoney(totalAmount);
  const paidAmount = normalizeMoney(paymentInfo.paidAmount);

  if (nextTotalAmount + 0.0001 < paidAmount) {
    throw new Error("ยอดรวมต้องไม่น้อยกว่ายอดมัดจำที่รับแล้ว");
  }

  const remainingAmount = normalizeMoney(nextTotalAmount - paidAmount);

  if (remainingAmount < 0) {
    throw new Error("ยอดรวมต้องไม่น้อยกว่ายอดมัดจำที่รับแล้ว");
  }

  if (remainingAmount <= 0) {
    if (staffAssignment !== undefined || !isSameMoney(nextTotalAmount, paymentInfo.totalAmount)) {
      await updateBookingRecord(bookingId, { ...staffAssignment, totalAmount: nextTotalAmount });
    }
    if (paymentInfo.bookingStatus !== "cancelled") {
      await updateBookingStatus(bookingId, "done");
    }

    revalidateBookingSurfaces(bookingId);
    revalidateFinanceSurfaces({ includeReport: true });
    redirect(withSaveToast("/?open=unpaid"));
  }

  if (Number.isNaN(amount) || amount <= 0 || !isSameMoney(normalizeMoney(amount), remainingAmount)) {
    throw new Error("ยอดชำระต้องเท่ากับยอดคงเหลือ");
  }

  if (staffAssignment !== undefined || !isSameMoney(nextTotalAmount, paymentInfo.totalAmount)) {
    await updateBookingRecord(bookingId, { ...staffAssignment, totalAmount: nextTotalAmount });
  }

  await confirmBookingPayment({
    receivedDate: String(formData.get("receivedDate") ?? ""),
    bookingId,
    amount: remainingAmount,
    method,
    referenceNo: referenceNo || undefined,
    note: note || undefined,
    actorUserId: currentUser.id
  });

  if (paymentInfo.bookingStatus !== "cancelled") {
    await updateBookingStatus(bookingId, "done");
  }

  revalidateBookingSurfaces(bookingId);
  revalidateFinanceSurfaces({ includeReport: true });
  redirect(withSaveToast("/?open=unpaid"));
}

export async function updateRecordedPayment(formData: FormData) {
  const currentUser = await requireAppUser();

  const bookingId = String(formData.get("bookingId") ?? "").trim();
  const amount = Number(formData.get("amount") ?? 0);
  const method = String(formData.get("method") ?? "cash").trim() as PaymentMethod;
  const referenceNo = String(formData.get("referenceNo") ?? "").trim();
  const note = String(formData.get("note") ?? "").trim();

  if (!bookingId) {
    throw new Error("ไม่พบรายการจอง");
  }

  const paymentInfo = await prepareBookingPayment(bookingId, { useAdminClient: true, includeQr: false });
  const staffAssignment = await resolvePaymentPerformer(formData, paymentInfo);

  await updateBookingPayment({
    bookingId,
    amount,
    method,
    referenceNo: referenceNo || undefined,
    note: note || undefined,
    actorUserId: currentUser.id
  });

  if (staffAssignment !== undefined) {
    await updateBookingRecord(bookingId, staffAssignment);
  }

  revalidateBookingSurfaces(bookingId);
  revalidateFinanceSurfaces({ includeReport: true });
  redirect(withSaveToast("/?open=unpaid"));
}
