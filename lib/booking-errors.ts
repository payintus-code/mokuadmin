export function formatCreateBookingError(error: { code?: string; message?: string } | null | undefined) {
  const message = error?.message ?? "Unable to create booking";
  const duplicatePrefix = "Duplicate booking already exists:";
  if (error?.code === "23505" && message.startsWith(duplicatePrefix)) {
    const bookingNo = message.slice(duplicatePrefix.length).trim();
    return bookingNo
      ? `คิวนี้มีอยู่แล้ว ไม่สามารถสร้างคิวซ้ำได้ (${bookingNo})`
      : "คิวนี้มีอยู่แล้ว ไม่สามารถสร้างคิวซ้ำได้";
  }
  if (message.includes("Grooming time")) return "มีคิว Grooming ของสัตว์ตัวนี้ซ้อนกัน หรือครบ 3 คิวแล้ว กรุณาเลือกเวลาอื่น";
  if (error?.code === "23P01") return "ห้องที่เลือกถูกจองแล้ว กรุณาเลือกห้องใหม่";
  if (message.includes("Selected room")) return "กรุณาตรวจห้องและจำนวนสัตว์ต่อห้องอีกครั้ง";
  if (message.includes("End time")) return "เวลาสิ้นสุดต้องหลังเวลาเริ่ม";
  if (message.includes("Selected pets")) return "กรุณาเลือกสัตว์ไม่ซ้ำกันและอยู่ในบัญชีลูกค้าเดียวกัน";
  return message;
}
