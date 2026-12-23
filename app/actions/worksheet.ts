"use server";

import { requireAppUser } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { getActiveStaffOptions } from "@/lib/staff";
import { revalidateBookingSurfaces, revalidateFinanceSurfaces } from "@/lib/revalidation";
import { createBookingRecord } from "@/lib/bookings";
import { groomingOptions } from "@/lib/booking-options";
import { reviewSheet, sheetStages, type SheetBill, type SheetRow } from "@/lib/worksheet";

export async function sheetBookings(day: string, names: string[] = []): Promise<SheetBill[]> {
  await requireAppUser();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("วันที่ไม่ถูกต้อง");
  const { data, error } = await createAdminClient().from("bookings").select(`
    id, booking_no, start_at, updated_at, total_amount, customers(full_name), booking_payments(amount,status),
    p1:pets!bookings_pet_id_fkey(id,name), p2:pets!bookings_secondary_pet_id_fkey(id,name),
    p3:pets!bookings_third_pet_id_fkey(id,name), p4:pets!bookings_fourth_pet_id_fkey(id,name),
    p5:pets!bookings_fifth_pet_id_fkey(id,name)`)
    .eq("booking_type","grooming").neq("status","cancelled")
    .gte("start_at", day + "T00:00:00Z").lt("start_at", new Date(Date.parse(day) + 86400000).toISOString()).order("start_at");
  if (error) throw error;
  const bills: SheetBill[] = (data ?? []).flatMap(row => {
    const payment = [row.booking_payments].flat()[0];
    if (payment && payment.status !== "pending") return [];
    return [{ id: row.id, updated: row.updated_at, totalBefore:Number(row.total_amount), paid: Number(payment?.amount ?? 0),
      owner: [row.customers].flat()[0]?.full_name, label: row.start_at.slice(11,16) + " · " + [row.customers].flat()[0]?.full_name + " · " + row.booking_no,
      pets: [row.p1,row.p2,row.p3,row.p4,row.p5].flat().filter(Boolean).map(p => ({ id:p.id, name:p.name })) }];
  });
  const queries = [...new Set(names.map(name => name.trim().replace(/^น้อง/,"").replace(/[^\p{L}\p{M}\p{N} -]/gu,"").slice(0,50)).filter(Boolean))];
  if (!queries.length) return bills;
  if (queries.length > 100) throw new Error("สูงสุด 100 แถว");
  const booked = new Set(data.flatMap(row => [row.p1,row.p2,row.p3,row.p4,row.p5].flat().filter(Boolean).map(p => p.id)));
  const {data:pets,error:petError} = await createAdminClient().from("pets")
    .select("id,name,customer_id,customers!inner(full_name,phone)").eq("is_active",true).eq("customers.is_active",true).ilikeAnyOf("name",queries.map(q=>"%"+q+"%"));
  if (petError) throw petError;
  for (const p of pets) {
    if (booked.has(p.id)) continue;
    const owner = [p.customers].flat()[0];
    bills.push({id:"pet:"+p.id,customerId:p.customer_id,owner:owner.full_name,
      label:"สร้างคิว · " + owner.full_name + " · " + (owner.phone || "ไม่มีเบอร์"),paid:0,updated:"",pets:[{id:p.id,name:p.name}]});
  }
  return bills;
}

export async function settleSheet(day: string, received: string, method: string, rows: SheetRow[], a: string, b: string, preview: SheetBill[]) {
  const user = await requireAppUser();
  const bills = await sheetBookings(day,rows.map(r => r.name));
  const staff = await getActiveStaffOptions();
  const review = reviewSheet(rows, bills, a, b);
  if (review.error) return review.error;
  if (![a,b].every(id => !id || staff.some(person => person.id === id))) return "ตรวจพนักงานอีกครั้ง";
  if (!["cash","transfer","card","promptpay_qr","other"].includes(method)) return "วิธีรับเงินไม่ถูกต้อง";
  if (rows.some(r => r.day !== undefined && r.day !== day)) return "วันที่ใบงานไม่ตรงกับวันที่เลือก";
  if (review.groups.length !== 1) return "ยืนยันทีละบิล";
  const group = review.groups[0];
  if (group.id.startsWith("new:") || group.id.startsWith("pet:")) {
    const row = rows[0];
    const entry = bills.find(bill => bill.id === group.id);
    const petId = entry?.pets[0].id ?? crypto.randomUUID();
    const customerId = entry?.customerId ?? crypto.randomUUID();
    const allocation = row.stages ? sheetStages(row.stages,a,b) : null;
    const {data,error} = await createAdminClient().from("services").select("id,name,duration_minutes,category").eq("is_active",true);
    if (error) return "โหลดบริการไม่ได้";
    const options = groomingOptions(data);
    const matching = options.filter(o => o.name === row.service || (allocation && o.profile === allocation.profile));
    const option = matching.length === 1 ? matching[0] : null;
    if (!option || (allocation && option.profile !== allocation.profile)) return "ระบุชื่อบริการที่ตรงกับระบบและขั้นตอน";
    const startAt = day + "T10:00:00Z";
    try {
      const id = await createBookingRecord({
        bookingType:"grooming",customerId,petId,worksheet:true,actorUserId:user.id,
        newOwner:entry ? undefined : {full_name:row.owner!.trim()},
        newPets:entry ? [] : [{id:petId,name:row.name.trim(),species:row.species === "dog" ? "dog" : "cat"}],
        weights:[row.weight ? Number(row.weight) : null],totalAmount:group.total,startAt,
        endAt:new Date(Date.parse(startAt)+option.duration*60000).toISOString(),
        note:"ใบงานย้อนหลัง · เวลาโดยประมาณ · " + (row.service || option.name),
        performedById:row.worker === "B" ? b : a,secondaryPerformedById:row.worker === "A+B" ? b : null,
        groomingAllocation:allocation,payment:{paid:group.total,method,payment_date:received,note:"ใบงาน Grooming"},
        items:option.services.map((service,i)=>({serviceId:service.id,qty:1,unitPrice:i ? 0 : group.total,durationMinutes:service.duration_minutes}))
      });
      revalidateBookingSurfaces(id);
      revalidateFinanceSurfaces({includeReport:true});
      return "";
    } catch (e) { return e instanceof Error && /^[ก-๙]/.test(e.message) ? e.message : "ตรวจชื่อซ้ำ วันที่ และบริการ"; }
  }
  if (review.groups.some(g => !preview.some(p => p.id === g.id && p.updated === g.updated && p.paid === g.paid))) return "คิวหรือยอดมัดจำเปลี่ยนแล้ว กรุณาโหลดคิวใหม่";
  const pets = group.entries.map((row, i) => ({
    petId:group.pets[i].id, amount:Number(row!.price),
    performedById:row!.worker === "B" ? b : a, secondaryPerformedById:row!.worker === "A+B" ? b : null,
    allocation:row!.stages ? sheetStages(row!.stages,a,b) : null
  }));
  const {error} = await createAdminClient().rpc("save_booking_checkout",{
    bid:group.id, payload:{
      actor:user.id, mode:"finish", expectedPaid:group.paid, expectedTotal:group.totalBefore, expectedUpdated:group.updated,
      total:group.total, paid:group.total, method, payment_date:received, note:"ใบงาน Grooming",
      performedById:pets[0].performedById, secondaryPerformedById:pets[0].secondaryPerformedById,
      groomingAllocation:{version:2,pets}, weights:group.entries.map(r => r!.weight ? Number(r!.weight) : null),
      sheetDetails:group.entries.map(r=>r!.service ? r!.name+" · "+r!.service : "").filter(Boolean).join("\n")
    }
  });
  if (error) return /^[ก-๙]/.test(error.message) ? error.message : "ตรวจวันที่รับเงินและโหลดคิวใหม่";
  revalidateBookingSurfaces(group.id);
  revalidateFinanceSurfaces({ includeReport:true });
  return "";
}
