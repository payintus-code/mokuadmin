import Link from "next/link";
import { deleteCashTransaction } from "@/app/actions/finance";
import { DeleteButton } from "@/components/forms/delete-button";
import { PageHeader } from "@/components/ui/page-header";
import { SetupNotice } from "@/components/ui/setup-notice";
import { requireAdmin } from "@/lib/auth";
import { hasSupabaseEnv } from "@/lib/env";
import { formatBaht, formatDateInput } from "@/lib/format";
import { getCompletedServiceTotal, getCashTransactionsByRange, getFinanceReportSummary, getStaffCommissionReport, groupTransactionsByDate } from "@/lib/finance";
import type { TransactionType } from "@/types/database";

export const dynamic = "force-dynamic";
const REPORT_PAGE_SIZE = 100;

type TransactionFilter = TransactionType | "all";

const categoryLabelMap: Record<string, string> = {
  service_income: "ค่าบริการ",
  hotel_income: "ค่าโรงแรม",
  product_income: "ขายสินค้า",
  other_income: "รายรับอื่น ๆ",
  supplies_expense: "ค่าของใช้",
  wages_expense: "ค่าแรง",
  shampoo_expense: "ค่าน้ำยา",
  food_expense: "ค่าอาหาร",
  other_expense: "รายจ่ายอื่น ๆ"
};

const paymentMethodLabelMap: Record<string, string> = {
  cash: "เงินสด",
  transfer: "โอน",
  promptpay_qr: "PromptPay QR",
  card: "บัตร",
  other: "อื่น ๆ"
};

function getMonthRange(month: string) {
  const [year, monthNumber] = month.split("-").map(Number);
  const lastDayOfMonth = new Date(year, monthNumber, 0).getDate();
  const paddedMonth = String(monthNumber).padStart(2, "0");

  return {
    startDate: `${year}-${paddedMonth}-01`,
    endDate: `${year}-${paddedMonth}-${String(lastDayOfMonth).padStart(2, "0")}`
  };
}

function getTransactionFilter(value: string | undefined): TransactionFilter {
  if (value === "income" || value === "expense") {
    return value;
  }

  return "all";
}

function getTransactionFilterLabel(type: TransactionFilter) {
  if (type === "income") {
    return "รายรับ";
  }

  if (type === "expense") {
    return "รายจ่าย";
  }

  return "ทั้งหมด";
}

function getReportMode(value: string | undefined) {
  if (value === "month" || value === "range") {
    return value;
  }

  return "daily";
}

export default async function FinanceReportPage({
  searchParams
}: {
  searchParams?: Promise<{ mode?: string; date?: string; start?: string; end?: string; month?: string; type?: string; commission?: string; page?: string }>;
}) {
  const params = (await searchParams) ?? {};
  const today = formatDateInput();
  const mode = getReportMode(params.mode);
  const date = params.date ?? today;
  const month = params.month ?? today.slice(0, 7);
  const type = getTransactionFilter(params.type);
  const showCommission = params.commission === "1";
  const page = Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1);

  let startDate = date;
  let endDate = date;

  if (mode === "month") {
    const range = getMonthRange(month);
    startDate = range.startDate;
    endDate = range.endDate;
  }

  if (mode === "range") {
    startDate = params.start ?? today;
    endDate = params.end ?? today;
  }

  const exportHref = `/finance/report/export?mode=${encodeURIComponent(mode)}&date=${encodeURIComponent(date)}&month=${encodeURIComponent(month)}&start=${encodeURIComponent(startDate)}&end=${encodeURIComponent(endDate)}&type=${encodeURIComponent(type)}`;
  const reportQuery = `mode=${encodeURIComponent(mode)}&date=${encodeURIComponent(date)}&month=${encodeURIComponent(month)}&start=${encodeURIComponent(startDate)}&end=${encodeURIComponent(endDate)}&type=${encodeURIComponent(type)}`;
  const commissionHref = `/finance/report?${reportQuery}&commission=1`;
  const closeCommissionHref = `/finance/report?${reportQuery}`;
  const buildModeHref = (nextMode: string) =>
    `/finance/report?mode=${encodeURIComponent(nextMode)}&date=${encodeURIComponent(date)}&month=${encodeURIComponent(month)}&start=${encodeURIComponent(startDate)}&end=${encodeURIComponent(endDate)}&type=${encodeURIComponent(type)}`;

  if (!hasSupabaseEnv()) {
    return (
      <main className="stack">
        <PageHeader title="รายงานการเงิน" subtitle="สรุปรายวัน รายเดือน และช่วงวันที่" />
        <SetupNotice />
      </main>
    );
  }

  await requireAdmin();

  const [transactionsWithSentinel, summary, staffCommission, serviceTotal] = await Promise.all([
    getCashTransactionsByRange(startDate, endDate, {
      offset: (page - 1) * REPORT_PAGE_SIZE,
      limit: REPORT_PAGE_SIZE + 1,
      transactionType: type === "all" ? undefined : type
    }),
    getFinanceReportSummary(startDate, endDate, type === "all" ? undefined : type),
    showCommission && type !== "expense"
      ? getStaffCommissionReport(startDate, endDate)
      : Promise.resolve({ rows: [], totalCommission: 0, unassignedServiceIncome: 0, unassignedRecipientCount: 0 }),
    getCompletedServiceTotal(startDate,endDate)
  ]);
  const hasNextPage = transactionsWithSentinel.length > REPORT_PAGE_SIZE;
  const transactions = transactionsWithSentinel.slice(0, REPORT_PAGE_SIZE);
  const groups = groupTransactionsByDate(transactions);
  const showIncomeSections = type !== "expense";

  return (
    <main className="stack">
      <PageHeader title="รายงานการเงิน" subtitle="สรุปรายวัน รายเดือน และช่วงวันที่" />

      <section className="card stack">
        <strong>ยอดคิวเสร็จตามวันเริ่มบริการ {formatBaht(serviceTotal)}</strong>
        <span className="muted">รายรับและคอมมิชชันด้านล่างแยกตามวันที่รับเงินแต่ละครั้ง</span>
        <div className="btn-grid">
          <Link className="btn btn-secondary" href="/finance">
            กลับหน้าการเงิน
          </Link>
          <Link className="btn btn-secondary" href="/expenses/new">
            เพิ่มรายจ่ายทั่วไป
          </Link>
          <Link className="btn btn-primary" href={exportHref}>
            ดาวน์โหลดรายงาน CSV
          </Link>
          <Link className={`btn ${showCommission ? "btn-secondary" : "btn-primary"}`} href={showCommission ? closeCommissionHref : commissionHref}>
            {showCommission ? "ซ่อนค่าคอมพนักงาน" : "คำนวณค่าคอมพนักงาน"}
          </Link>
        </div>
      </section>

      <form className="card stack">
        <div>
          <div className="section-kicker">Report mode</div>
          <div className="finance-report-mode-tabs" style={{ marginTop: 10 }}>
            <Link className={`finance-report-mode-tab ${mode === "daily" ? "finance-report-mode-tab-active" : ""}`} href={buildModeHref("daily")}>
              รายวัน
            </Link>
            <Link className={`finance-report-mode-tab ${mode === "month" ? "finance-report-mode-tab-active" : ""}`} href={buildModeHref("month")}>
              รายเดือน
            </Link>
            <Link className={`finance-report-mode-tab ${mode === "range" ? "finance-report-mode-tab-active" : ""}`} href={buildModeHref("range")}>
              ช่วงวันที่
            </Link>
          </div>
        </div>

        <input type="hidden" name="mode" value={mode} />

        <label className="label">
          ประเภทรายการ
          <select className="select" name="type" defaultValue={type}>
            <option value="all">ทั้งหมด</option>
            <option value="income">รายรับ</option>
            <option value="expense">รายจ่าย</option>
          </select>
        </label>

        {mode === "daily" ? (
          <label className="label">
            วันที่
            <input className="input" type="date" name="date" defaultValue={date} />
          </label>
        ) : (
          <input type="hidden" name="date" value={date} />
        )}

        {mode === "month" ? (
          <label className="label">
            เดือน
            <input className="input" type="month" name="month" defaultValue={month} />
          </label>
        ) : (
          <input type="hidden" name="month" value={month} />
        )}

        {mode === "range" ? (
          <div className="grid-2">
            <label className="label">
              วันที่เริ่ม
              <input className="input" type="date" name="start" defaultValue={params.start ?? today} />
            </label>
            <label className="label">
              วันที่สิ้นสุด
              <input className="input" type="date" name="end" defaultValue={params.end ?? today} />
            </label>
          </div>
        ) : (
          <>
            <input type="hidden" name="start" value={startDate} />
            <input type="hidden" name="end" value={endDate} />
          </>
        )}

        <button className="btn btn-primary" type="submit">
          ดูรายงาน
        </button>
      </form>

      <section className="grid-2">
        <div className="card">
          <div className="muted">รายรับรวม</div>
          <h2 style={{ margin: "6px 0 0", color: "var(--success)" }}>{formatBaht(summary.income_total)}</h2>
        </div>
        <div className="card">
          <div className="muted">รายจ่ายรวม</div>
          <h2 style={{ margin: "6px 0 0", color: "var(--danger)" }}>{formatBaht(summary.expense_total)}</h2>
        </div>
      </section>

      {showIncomeSections ? (
        <>
          <section className="grid-2">
            <div className="card">
              <div className="muted">รายรับบริการ</div>
              <h2 style={{ margin: "6px 0 0", color: "var(--success)" }}>{formatBaht(summary.service_income_total)}</h2>
            </div>
            <div className="card">
              <div className="muted">รายรับโรงแรม</div>
              <h2 style={{ margin: "6px 0 0", color: "var(--success)" }}>{formatBaht(summary.hotel_income_total)}</h2>
            </div>
          </section>

          <section className="grid-2">
            <div className="card">
              <div className="muted">รายรับอื่น ๆ</div>
              <h2 style={{ margin: "6px 0 0", color: "var(--success)" }}>{formatBaht(summary.other_income_total)}</h2>
            </div>
            <div className="card">
              <div className="muted">ยอดมัดจำ (ยังไม่ paid)</div>
              <h2 style={{ margin: "6px 0 0", color: "var(--warning)" }}>{formatBaht(summary.deposit_total)}</h2>
              <p className="muted" style={{ marginBottom: 0 }}>
                ยอดนี้รวมอยู่ในรายรับรวมแล้ว
              </p>
            </div>
          </section>

          {showCommission ? (
            <section className="card stack">
              <div>
                <div className="muted">ค่าคอมพนักงานรวม</div>
                <h2 style={{ margin: "6px 0 0", color: "var(--accent-strong)" }}>{formatBaht(staffCommission.totalCommission)}</h2>
                <p className="muted" style={{ marginBottom: 0 }}>
                  แบ่งยอดรับจริงตามสัดส่วนขั้นตอนที่ทำ (ขั้นตอนที่ทำ 2 คนแบ่งคนละครึ่ง) แล้วคิดค่าคอมขั้นบันไดรายคน รายการที่ยังไม่ระบุขั้นตอนใช้การแบ่งยอดแบบเดิม
                </p>
              </div>

              <div className="stack">
                {staffCommission.rows.map((staff) => (
                  <article key={staff.staffId} className="card panel-muted stack">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                      <div>
                        <strong>{staff.staffName}</strong>
                        <div className="muted" style={{ marginTop: 4 }}>
                          ยอดบริการ {formatBaht(staff.serviceIncomeTotal)}
                        </div>
                      </div>
                      <strong style={{ color: "var(--accent-strong)" }}>{formatBaht(staff.totalCommission)}</strong>
                    </div>
                    <div className="muted">
                      {staff.breakdown
                        .filter((item) => item.tierAmount > 0)
                        .map((item) => `${Math.round(item.rate * 100)}% ของ ${formatBaht(item.tierAmount)} = ${formatBaht(item.commission)}`)
                        .join(" · ")}
                    </div>
                  </article>
                ))}

                {!staffCommission.rows.length ? (
                  <div className="soft-note">ยังไม่มียอดบริการที่ระบุพนักงานผู้ให้บริการในช่วงนี้</div>
                ) : null}

                {staffCommission.unassignedServiceIncome > 0 ? (
                  <div className="soft-note">
                    ยอดบริการที่ยังไม่ระบุพนักงาน {formatBaht(staffCommission.unassignedServiceIncome)} ถูกนำไปเป็นฐานค่าคอมเต็มจำนวนให้พนักงานที่ใช้งานอยู่ทุกคน รวม {staffCommission.unassignedRecipientCount} คน (ไม่เฉลี่ยหาร)
                  </div>
                ) : null}
              </div>
            </section>
          ) : null}

          <section className="card stack">
            <div className="muted">สรุปตามช่องทางรับเงิน</div>
            <div className="grid-2">
              {Object.entries(summary.income_by_payment_method).map(([method, amount]) => (
                <div key={method} className="card">
                  <div className="muted">{paymentMethodLabelMap[method] ?? method}</div>
                  <h2 style={{ margin: "6px 0 0", color: "var(--success)" }}>{formatBaht(amount)}</h2>
                </div>
              ))}
            </div>
          </section>
        </>
      ) : null}

      <section className="card">
        <div className="muted">กำไร / คงเหลือสุทธิ</div>
        <h2 style={{ margin: "6px 0 0", color: summary.net_total >= 0 ? "var(--success)" : "var(--danger)" }}>{formatBaht(summary.net_total)}</h2>
        <p className="muted" style={{ marginBottom: 0 }}>
          ช่วงข้อมูล: {startDate} ถึง {endDate} | {getTransactionFilterLabel(type)}
        </p>
      </section>

      <section className="stack">
        {groups.length ? (
          groups.map((group) => (
            <article key={group.date} className="card">
              <div className="stack">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                  <strong>{group.date}</strong>
                  <span>{formatBaht(group.summary.net_total)}</span>
                </div>
                {group.items.map((transaction) => (
                  <div key={transaction.id} style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                      <span>{transaction.title}</span>
                      <strong style={{ color: transaction.transaction_type === "income" ? "var(--success)" : "var(--danger)" }}>
                        {transaction.transaction_type === "income" ? "+" : "-"}
                        {formatBaht(transaction.amount)}
                      </strong>
                    </div>
                    <div className="muted">
                      {categoryLabelMap[transaction.category] ?? transaction.category} | {paymentMethodLabelMap[transaction.payment_method] ?? transaction.payment_method}
                    </div>
                    {transaction.pet_name ? <div className="muted">สัตว์เลี้ยง: {transaction.pet_name}</div> : null}
                    <div style={{ marginTop: 10 }}>
                      <DeleteButton
                        action={deleteCashTransaction.bind(null, transaction.id)}
                        label={transaction.booking_id ? "ลบรายการและคิวนี้" : "ลบรายการนี้"}
                        description={transaction.booking_id ? "รายการนี้ผูกกับคิว เมื่อยืนยันระบบจะลบรายการและคิวที่เกี่ยวข้อง" : "ยืนยันลบรายการการเงินนี้ออกจากรายงาน"}
                        confirmLabel={transaction.booking_id ? "ยืนยันลบรายการและคิว" : "ยืนยันลบรายการ"}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </article>
          ))
        ) : (
          <div className="card">
            <strong>ยังไม่มีข้อมูลในช่วงนี้</strong>
          </div>
        )}
      </section>

      {page > 1 || hasNextPage ? (
        <nav className="btn-grid" aria-label="หน้ารายการการเงิน">
          {page > 1 ? <Link className="btn btn-secondary" href={`/finance/report?${reportQuery}&page=${page - 1}`}>หน้าก่อน</Link> : <span />}
          {hasNextPage ? <Link className="btn btn-secondary" href={`/finance/report?${reportQuery}&page=${page + 1}`}>หน้าถัดไป</Link> : null}
        </nav>
      ) : null}
    </main>
  );
}
