import Link from "next/link";
import { deleteBooking } from "@/app/actions/bookings";
import { BookingEditForm } from "@/components/forms/booking-edit-form";
import { DeleteButton } from "@/components/forms/delete-button";
import { PageHeader } from "@/components/ui/page-header";
import { PaymentStatusBadge } from "@/components/ui/payment-status-badge";
import { SetupNotice } from "@/components/ui/setup-notice";
import { requireAppUser } from "@/lib/auth";
import { hasSupabaseEnv } from "@/lib/env";
import { getBookingDetail } from "@/lib/bookings";
import { getStaffList } from "@/lib/staff";
import { GroomingWorkSummary } from "@/components/ui/grooming-work-summary";
import { isPerPetAllocation } from "@/lib/grooming-allocation";
import { formatBaht, formatDate, formatDateTime } from "@/lib/format";

const bookingTypeLabel = {
  grooming: "อาบน้ำ / ตัดขน",
  hotel: "โรงแรม / ฝากเลี้ยง"
} as const;

export const dynamic = "force-dynamic";

export default async function BookingDetailPage({
  params,
  searchParams
}: {
  params: Promise<{ bookingId: string }>;
  searchParams?: Promise<{ edit?: string }>;
}) {
  if (!hasSupabaseEnv()) {
    return (
      <main className="stack">
        <PageHeader title="รายละเอียดคิว" subtitle="ดูข้อมูลคิวและจัดการสถานะ" />
        <SetupNotice />
      </main>
    );
  }

  const currentUser = await requireAppUser();
  const { bookingId } = await params;
  const query = await searchParams;
  const [booking, allStaff] = await Promise.all([getBookingDetail(bookingId), getStaffList()]);
  const staffOptions = allStaff.filter((person) => person.is_active);
  const savedGroomingStaff = allStaff.map((person) => ({ id: person.id, name: person.full_name }));
  const serviceStaffNames = booking.grooming_allocation && isPerPetAllocation(booking.grooming_allocation)
    ? Array.from(new Set(booking.grooming_allocation.pets.flatMap((pet) => [pet.performedById, pet.secondaryPerformedById]).filter(Boolean))).map((id) => savedGroomingStaff.find((person) => person.id === id)?.name ?? "พนักงานเดิม")
    : [booking.performed_by_name, booking.secondary_performed_by_name].filter(Boolean);
  const roomOrService = [booking.room_name,booking.services_summary].filter(Boolean).join(" · ") || "-";
  const paidAmount = Number(booking.payment?.amount ?? 0);
  const remainingAmount = Math.max(booking.total_amount - paidAmount, 0);

  return (
    <main className="stack">
      <PageHeader title="รายละเอียดคิว" subtitle={booking.booking_no} actionLabel="กลับไปตารางคิว" actionHref="/schedule" />

      <section className="card stack">
        <div className="schedule-list-top">
          <div>
            <strong>{booking.booking_no}</strong>
            <div className="muted" style={{ marginTop: 4 }}>
              {bookingTypeLabel[booking.booking_type]}
            </div>
          </div>
          <div className="schedule-badge-stack">
            <PaymentStatusBadge paidAmount={paidAmount} status={booking.payment_status} />
          </div>
        </div>

        <div className="grid-2">
          <div>
            <div className="muted">วันที่</div>
            <strong>{formatDate(booking.start_at, "EEEE d MMM yyyy")}</strong>
          </div>
          <div>
            <div className="muted">ยอดรวม</div>
            <strong>{formatBaht(booking.total_amount)}</strong>
          </div>
        </div>

        <div className="grid-2">
          <div>
            <div className="muted">รับแล้ว</div>
            <strong>{formatBaht(paidAmount)}</strong>
          </div>
          <div>
            <div className="muted">คงเหลือ</div>
            <strong>{formatBaht(remainingAmount)}</strong>
          </div>
        </div>

        {booking.receipts.map((entry,i) => <div key={i}>
          รับเงิน {entry.payment_date} · {entry.payment_method} · {formatBaht(entry.amount)}
        </div>)}
        <div className="grid-2">
          <div>
            <div className="muted">เริ่ม</div>
            <strong>{booking.booking_type === "hotel" ? formatDate(booking.start_at) : formatDateTime(booking.start_at)}</strong>
          </div>
          <div>
            <div className="muted">สิ้นสุด</div>
            <strong>{booking.booking_type === "hotel" ? formatDate(booking.end_at) : formatDateTime(booking.end_at)}</strong>
          </div>
        </div>

        <div className="grid-2">
          <div>
            <div className="muted">สัตว์เลี้ยง</div>
            <strong>{booking.pet_name}</strong>
          </div>
          <div>
            <div className="muted">ลูกค้า</div>
            <strong>{booking.customer_name}</strong>
            <div className="muted" style={{ marginTop: 4 }}>
              {booking.customer_phone}
            </div>
          </div>
        </div>

        <div>
          <div className="muted">บริการ / ห้อง</div>
          <strong>{roomOrService}</strong>
          {booking.estimated_amount != null && <span>ประมาณการเดิม {formatBaht(booking.estimated_amount)}</span>}
        </div>

        {booking.booking_type === "grooming" ? (
          <div>
            <div className="muted">พนักงานผู้ให้บริการ</div>
            <strong>{serviceStaffNames.join(" / ") || "ยังไม่ระบุ"}</strong>
          </div>
        ) : null}

        {booking.grooming_allocation ? (
          <GroomingWorkSummary allocation={booking.grooming_allocation} pets={booking.pets} staff={savedGroomingStaff} />
        ) : null}

        <div>
          <div className="muted">หมายเหตุ</div>
          <div>{booking.note?.trim() ? booking.note : "-"}</div>
        </div>

        <BookingEditForm
          savedGroomingStaff={savedGroomingStaff}
          pets={booking.pets}
          bookingId={booking.booking_id}
          bookingType={booking.booking_type}
          startAt={booking.start_at}
          endAt={booking.end_at}
          totalAmount={booking.total_amount}
          paidAmount={paidAmount}
          paymentStatus={booking.payment_status}
          receiptNo={booking.payment?.receipt_no ?? null}
          note={booking.note}
          performedById={booking.performed_by}
          groomingAllocation={booking.grooming_allocation}
          secondaryPerformedById={booking.secondary_performed_by}
          performedByName={booking.performed_by_name}
          secondaryPerformedByName={booking.secondary_performed_by_name}
          staffOptions={staffOptions}
          initialOpen={query?.edit === "1"}
        />

        <div className={currentUser.role === "admin" ? "grid-2" : undefined}>
          <Link className="btn btn-secondary" href="/bookings/new">สร้างรายการถัดไป</Link>
          <Link className="btn btn-secondary" href={`/payments/${booking.booking_id}`}>
            รับชำระเงิน
          </Link>
          {currentUser.role === "admin" ? (
            <DeleteButton
              action={deleteBooking.bind(null, booking.booking_id)}
              label="ลบคิวนี้"
              description={`ยืนยันลบคิว ${booking.booking_no} และข้อมูลที่เกี่ยวข้อง`}
              confirmLabel="ยืนยันลบคิว"
            />
          ) : null}
        </div>
      </section>
    </main>
  );
}
