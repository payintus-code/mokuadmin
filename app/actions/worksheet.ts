"use server";

import { requireAppUser } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { getActiveStaffOptions } from "@/lib/staff";
import { revalidateBookingSurfaces, revalidateFinanceSurfaces } from "@/lib/revalidation";
import { reviewSheet, type SheetBill, type SheetRow } from "@/lib/worksheet";

export async function sheetBookings(day: string): Promise<SheetBill[]> {
  await requireAppUser();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("วันที่ไม่ถูกต้อง");
  const { data, error } = await createAdminClient().from("bookings").select(`
    id, booking_no, start_at, updated_at, customers(full_name), booking_payments(amount,status),
    p1:pets!bookings_pet_id_fkey(id,name), p2:pets!bookings_secondary_pet_id_fkey(id,name),
    p3:pets!bookings_third_pet_id_fkey(id,name), p4:pets!bookings_fourth_pet_id_fkey(id,name),
    p5:pets!bookings_fifth_pet_id_fkey(id,name)`)
    .eq("booking_type","grooming").neq("status","cancelled")
    .gte("start_at", day + "T00:00:00Z").lt("start_at", new Date(Date.parse(day) + 86400000).toISOString()).order("start_at");
  if (error) throw error;
  return (data ?? []).flatMap(row => {
    const payment = [row.booking_payments].flat()[0];
    if (payment && payment.status !== "pending") return [];
    return [{ id: row.id, updated: row.updated_at, paid: Number(payment?.amount ?? 0),
      label: row.start_at.slice(11,16) + " · " + [row.customers].flat()[0]?.full_name + " · " + row.booking_no,
      pets: [row.p1,row.p2,row.p3,row.p4,row.p5].flat().filter(Boolean).map(p => ({ id:p.id, name:p.name })) }];
  });
}

export async function settleSheet(day: string, received: string, method: string, rows: SheetRow[], a: string, b: string, preview: SheetBill[]) {
  const user = await requireAppUser();
  const bills = await sheetBookings(day);
  const staff = await getActiveStaffOptions();
  const review = reviewSheet(rows, bills, a, b);
  if (review.error) return review.error;
  if (![a,b].every(id => !id || staff.some(person => person.id === id))) return "ตรวจพนักงานอีกครั้ง";
  if (!["cash","transfer","card","promptpay_qr","other"].includes(method)) return "วิธีรับเงินไม่ถูกต้อง";
  if (review.groups.some(g => !preview.some(p => p.id === g.id && p.updated === g.updated && p.paid === g.paid))) return "คิวหรือยอดมัดจำเปลี่ยนแล้ว กรุณาโหลดคิวใหม่";
  const batch = review.groups.map(group => ({
    id: group.id, updated: group.updated, paid: group.paid, total: group.total,
    pets: group.entries.map((row, i) => ({
      petId: group.pets[i].id, amount: Number(row!.price), weight: row!.weight ? Number(row!.weight) : null,
      performedById: row!.worker === "B" ? b : a, secondaryPerformedById: row!.worker === "A+B" ? b : null, allocation: null
    }))
  }));
  const { error } = await createAdminClient().rpc("settle_grooming_sheet", {
    batch, actor: user.id, received, payment_method: method
  });
  if (error) {
    console.error("settle_grooming_sheet", error.code, error.message);
    return "ไม่ได้บันทึกทั้งชุด กรุณาตรวจวันที่รับเงินและโหลดคิวใหม่";
  }
  batch.forEach(item => revalidateBookingSurfaces(item.id));
  revalidateFinanceSurfaces({ includeReport:true });
  return "";
}
