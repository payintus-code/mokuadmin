import type { PaymentStatus } from "@/types/database";

export function PaymentStatusBadge({ status, paidAmount = 0 }: { paidAmount?: number; status: PaymentStatus }) {
  const isPaid = status === "paid";

  return (
    <span className={`status-badge payment-status-${isPaid ? "paid" : "pending"}`}>
      {isPaid ? "ชำระเงินแล้ว" : paidAmount > 0 ? "รับมัดจำแล้ว" : "ยังไม่ชำระเงิน"}
    </span>
  );
}
