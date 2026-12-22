import { BookingPaymentForm } from "@/components/forms/booking-payment-form";
import { BookingPaymentPets } from "@/components/forms/booking-payment-pets";
import { lookupCustomerPets } from "@/lib/lookups";
import { PageHeader } from "@/components/ui/page-header";
import { PaymentStatusBadge } from "@/components/ui/payment-status-badge";
import { SetupNotice } from "@/components/ui/setup-notice";
import { requireAppUser } from "@/lib/auth";
import { hasSupabaseEnv } from "@/lib/env";
import { prepareBookingPayment } from "@/lib/payments";
import { getStaffList } from "@/lib/staff";

export const dynamic = "force-dynamic";

export default async function PaymentPage({
  params
}: {
  params: Promise<{ bookingId: string }>;
}) {
  if (!hasSupabaseEnv()) {
    return (
      <main className="stack">
        <PageHeader title="รับชำระเงิน" subtitle="บันทึกมัดจำหรือยอดที่เหลือของคิว" />
        <SetupNotice />
      </main>
    );
  }

  await requireAppUser();

  const { bookingId } = await params;
  const [paymentInfo, allStaff] = await Promise.all([
    prepareBookingPayment(bookingId, { useAdminClient: true }),
    getStaffList()
  ]);
  const customerPets = paymentInfo.bookingType === "grooming" && paymentInfo.customerId ? await lookupCustomerPets(paymentInfo.customerId) : [];

  return (
    <main className="stack">
      <PageHeader title="รับชำระเงิน" subtitle="บันทึกยอดสะสมของคิวนี้" actionLabel="กลับไปตารางคิว" actionHref="/schedule" />

      <section className="card stack">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <div>
            <strong>{paymentInfo.bookingNo}</strong>
            <div className="muted">{paymentInfo.bookingType === "hotel" ? "โรงแรม" : "อาบน้ำ / ตัดขน"}</div>
          </div>
          <div className="schedule-badge-stack">
            <PaymentStatusBadge paidAmount={paymentInfo.paidAmount} status={paymentInfo.paymentStatus} />
          </div>
        </div>

        <div className="grid-2">
          <div>
            <div className="muted">ลูกค้า</div>
            <strong>{paymentInfo.customerName}</strong>
          </div>
          <div>
            <div className="muted">สัตว์เลี้ยง</div>
            <strong>{paymentInfo.petName}</strong>
          </div>
        </div>

        <div>
          <div className="muted">บริการ / ห้อง</div>
          <strong>{[paymentInfo.roomName,paymentInfo.servicesSummary].filter(Boolean).join(" · ") || "-"}</strong>
        </div>
        {paymentInfo.estimate != null && <div className="muted">ประมาณการเดิม {paymentInfo.estimate} บาท · ระบุยอดจริงก่อนรับเงิน</div>}
      </section>

      {paymentInfo.bookingType === "grooming" ? <BookingPaymentPets key={paymentInfo.pets.map((pet) => `${pet.id}:${pet.name}`).join("|")} bookingId={paymentInfo.bookingId} pets={paymentInfo.pets} customerPets={customerPets} /> : null}

      <BookingPaymentForm
        key={paymentInfo.pets.map((pet) => pet.id).join("|")}
        savedGroomingStaff={allStaff.map((person) => ({ id: person.id, name: person.full_name }))}
        pets={paymentInfo.pets}
        bookingId={paymentInfo.bookingId}
        totalAmount={paymentInfo.totalAmount}
        paidAmount={paymentInfo.paidAmount}
        remainingAmount={paymentInfo.remainingAmount}
        bookingNo={paymentInfo.bookingNo}
        qrDataUrl={paymentInfo.promptpayQrDataUrl}
        promptpayAvailable={Boolean(paymentInfo.shop.promptpay_target)}
        payment={paymentInfo.payment}
        bookingType={paymentInfo.bookingType}
        performedById={paymentInfo.performedById}
        performedByName={paymentInfo.performedByName}
        groomingAllocation={paymentInfo.groomingAllocation}
        secondaryPerformedById={paymentInfo.secondaryPerformedById}
        secondaryPerformedByName={paymentInfo.secondaryPerformedByName}
        staffOptions={allStaff.filter((person) => person.is_active)}
      />
    </main>
  );
}
