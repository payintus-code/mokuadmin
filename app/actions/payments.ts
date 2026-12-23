"use server";

import { isPerPetAllocation, parseGroomingAllocation, validatePetGroomingAllocation, type GroomingAllocation } from "@/lib/grooming-allocation";
import { validateBookingAmountEdit } from "@/lib/booking-edit";
import { redirect } from "next/navigation";
import { requireAppUser } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { prepareBookingPayment } from "@/lib/payments";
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
  if (booking.bookingType !== "grooming") {
    return undefined;
  }
  const performedById = formData.has("performedById") ? String(formData.get("performedById") ?? "").trim() || null : booking.performedById;
  const secondaryPerformedById = formData.has("secondaryPerformedById") ? String(formData.get("secondaryPerformedById") ?? "").trim() || null : booking.secondaryPerformedById;
  const groomingAllocation = formData.has("groomingAllocation") ? parseGroomingAllocation(formData.get("groomingAllocation"), [performedById, secondaryPerformedById].filter((id): id is string => Boolean(id))) : undefined;
  if (!performedById) throw new Error("กรุณาเลือกพนักงานหลัก");
  if (booking.pets.length > 1 && (!groomingAllocation || !isPerPetAllocation(groomingAllocation)))
    throw new Error("ระบุยอดและผู้ทำงานรายตัวให้ครบ");
  if (groomingAllocation === undefined && performedById === booking.performedById && secondaryPerformedById === booking.secondaryPerformedById) return undefined;
  if (groomingAllocation && isPerPetAllocation(groomingAllocation)) {
    const first = groomingAllocation.pets[0];
    if (first.performedById !== performedById || first.secondaryPerformedById !== secondaryPerformedById)
      throw new Error("กรุณาตรวจพนักงานของสัตว์ตัวแรก");
    validatePetGroomingAllocation(groomingAllocation, booking.pets.map((pet) => pet.id), totalAmount);
    await validateGroomingStaffAllocation(groomingAllocation, booking.groomingAllocation, [booking.performedById, booking.secondaryPerformedById]);
  } else {
    await validateStaffAssignment(performedById, secondaryPerformedById, [booking.performedById, booking.secondaryPerformedById]);
  }
  return { performedById, secondaryPerformedById, groomingAllocation };
}

async function receivePayment(formData: FormData) {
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

  const check = validateBookingAmountEdit({currentTotalAmount:paymentInfo.totalAmount,nextTotalAmount,paidAmount,
    paymentStatus:paymentInfo.payment?.status,receiptNo:paymentInfo.payment?.receipt_no});
  if (!check.ok) throw new Error(check.message);

  const remainingAmount = normalizeMoney(nextTotalAmount - paidAmount);

  if (remainingAmount < 0) {
    throw new Error("ยอดรวมต้องไม่น้อยกว่ายอดมัดจำที่รับแล้ว");
  }

  if (!Number.isFinite(amount) || amount < 0 || !isSameMoney(amount, remainingAmount) || nextTotalAmount <= 0)
    throw new Error("ยอดชำระต้องเท่ากับยอดคงเหลือและระบุราคาจริงก่อนปิดคิว");

  await saveCheckout(formData, paymentInfo, {
    mode: "finish", actor: currentUser.id, total: nextTotalAmount, paid: nextTotalAmount,
    method, referenceNo, note, ...staffAssignment
  });

  revalidateBookingSurfaces(bookingId);
  revalidateFinanceSurfaces({ includeReport: true });

}

async function correctPayment(formData: FormData) {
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

  await saveCheckout(formData, paymentInfo, {
    mode: "correct", actor: currentUser.id, total: paymentInfo.totalAmount, paid: amount,
    method, referenceNo, note, ...staffAssignment
  });

  revalidateBookingSurfaces(bookingId);
  revalidateFinanceSurfaces({ includeReport: true });

}

async function saveCheckout(form: FormData, info: Awaited<ReturnType<typeof prepareBookingPayment>>,
  payload: { paid: number; total: number; actor: string; method: string; mode: string; referenceNo: string; note: string }) {
  if (!Number.isFinite(payload.paid) || payload.paid < 0 || payload.paid > payload.total)
    throw new Error("ตรวจยอดรับอีกครั้ง");
  if (payload.method === "promptpay_qr" && !info.shop.promptpay_target) throw new Error("ยังไม่ได้ตั้งค่าพร้อมเพย์");
  if (Number(form.get("expectedPaid")) !== info.paidAmount || Number(form.get("expectedTotal")) !== info.totalAmount)
    throw new Error("ยอดเปลี่ยนแล้ว กรุณาโหลดคิวใหม่ก่อนรับเงิน");
  const { error } = await createAdminClient().rpc("save_booking_checkout", {
    bid: info.bookingId, payload: { ...payload, expectedPaid: Number(form.get("expectedPaid")),
      expectedTotal: Number(form.get("expectedTotal")), payment_date: form.get("receivedDate") }
  });
  if (error) throw new Error(error.message);
}

async function submitPayment(form: FormData, action: (data:FormData)=>Promise<void>) {
  await requireAppUser();
  try {
    await action(form);
  } catch (error) {
    if (error instanceof Error && /^[ก-๙]/.test(error.message)) return error.message;
    return "ตรวจวันที่ วิธีรับเงิน และยอดที่บันทึกไว้ก่อนลองใหม่";
  }
  redirect(withSaveToast("/bookings/" + String(form.get("bookingId"))));
}

export async function confirmPayment(_previous: string, form: FormData) {
  return submitPayment(form, receivePayment);
}

export async function updateRecordedPayment(_previous: string, form: FormData) {
  return submitPayment(form, correctPayment);
}
