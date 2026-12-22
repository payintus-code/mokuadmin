import test from "node:test";
import assert from "node:assert/strict";
import { parseImportedBookingChat } from "../lib/booking-chat-import.ts";

const separateContactBooking = `✅ ยืนยันการจอง
ชื่อน้อง : น้องคิงคอง (ปอม)
ชื่อเจ้าของ : คุณนุ่น
เบอร์โทร : 065-6496199
รายการ : อาบน้ำ
(โอนมัดจำ 200฿)
วันเวลา : 1/10/69 12:00

✅รับมัดจำการโอนจอง
หากต้องการนั่งรอน้อง หรือต้องการเฝ้าดูน้อง สามารถแจ้งทางร้านล่วงหน้าได้เลยนะคะ เพื่อจัดพื้นที่ไว้ให้ค่ะ 🐱💖`;

test("parses separate owner and phone lines with confirmation footer", () => {
  for (const input of [separateContactBooking, separateContactBooking.replace(/\n/g, "\r\n")]) {
    const result = parseImportedBookingChat(input);
    assert.equal(result.success, true);
    if (!result.success) return;

    assert.deepEqual(result.data, {
      serviceType: "grooming",
      petName: "น้องคิงคอง",
      petNames: ["น้องคิงคอง"],
      customerName: "คุณนุ่น",
      phone: "065-6496199",
      normalizedPhone: "0656496199",
      additionalPhones: [],
      serviceText: "อาบน้ำ",
      depositAmount: 200,
      appointmentDateTime: "2026-10-01 12:00",
      speciesHint: "dog", breed: "ปอม", petNote: "ปอม"
    });
  }
});

test("rejects empty owner without reading the following line", () => {
  for (const [line, field] of [["ชื่อเจ้าของ : คุณนุ่น", "customerName"]]) {
    const result = parseImportedBookingChat(separateContactBooking.replace(line, line.split(":")[0] + ": "));
    assert.equal(result.success, false);
    if (result.success) return;
    assert.match(result.error, new RegExp(field));
  }
});

test("parses grooming booking text", () => {
  const result = parseImportedBookingChat(`✅ ยืนยันการจอง
ชื่อน้อง : น้องอุนจิ
ชื่อเจ้าของ/เบอร์ : คุณซิสตร้า 065-0170175
รายการ : อาบน้ำ ตัดขน สังกะตัง
(โอนมัดจำ 200฿)
วันเวลา : 24/5/69 17:00`);

  assert.equal(result.success, true);

  if (!result.success) {
    return;
  }

  assert.equal(result.data.serviceType, "grooming");
  assert.equal(result.data.petName, "น้องอุนจิ");
  assert.equal(result.data.customerName, "คุณซิสตร้า");
  assert.equal(result.data.phone, "065-0170175");
  assert.equal(result.data.normalizedPhone, "0650170175");
  assert.equal(result.data.depositAmount, 200);
  assert.equal(result.data.serviceText, "อาบน้ำ ตัดขน สังกะตัง");
  assert.equal(result.data.appointmentDateTime, "2026-05-24 17:00");
});

test("parses hotel booking text", () => {
  const result = parseImportedBookingChat(`รายละเอียดการเข้าพัก Moku Hotel

ชื่อน้องแมว : น้องบัดดี้
ชื่อเจ้าของ / เบอร์ : คุณอาภา  069-1656252
เข้าพัก : 2 คืน
จำนวนคืน : 31/5/69 - 2/6/69
รายการเพิ่มเติม : ทราย 1 กระบะ 50฿
รวมยอด : 450฿
(โอนมัดจำ 125฿)`);

  assert.equal(result.success, true);

  if (!result.success) {
    return;
  }

  assert.equal(result.data.serviceType, "hotel");
  assert.equal(result.data.petName, "น้องบัดดี้");
  assert.equal(result.data.customerName, "คุณอาภา");
  assert.equal(result.data.phone, "069-1656252");
  assert.equal(result.data.normalizedPhone, "0691656252");
  assert.equal(result.data.stayNights, 2);
  assert.equal(result.data.checkInDate, "2026-05-31");
  assert.equal(result.data.checkOutDate, "2026-06-02");
  assert.equal(result.data.additionalServiceText, "ทราย 1 กระบะ 50฿");
  assert.equal(result.data.totalAmount, 450);
  assert.equal(result.data.depositAmount, 125);
});

test("parses hotel booking text with stay date first and deposited already wording", () => {
  const result = parseImportedBookingChat(`รายละเอียดการเข้าพัก Moku Hotel

ชื่อน้องแมว : น้องมะอง
ชื่อเจ้าของ / เบอร์ : คุณโอปอ 087-895-1883
เข้าพัก : 29/5/69-2/6/69
จำนวนคืน : 4 คืน
รายการเพิ่มเติม : กล้อง
รวมยอด : 980฿

(โอนมัดจำแล้ว 490฿)`);

  assert.equal(result.success, true);

  if (!result.success) {
    return;
  }

  assert.equal(result.data.serviceType, "hotel");
  assert.equal(result.data.petName, "น้องมะอง");
  assert.equal(result.data.customerName, "คุณโอปอ");
  assert.equal(result.data.phone, "087-895-1883");
  assert.equal(result.data.normalizedPhone, "0878951883");
  assert.equal(result.data.checkInDate, "2026-05-29");
  assert.equal(result.data.checkOutDate, "2026-06-02");
  assert.equal(result.data.stayNights, 4);
  assert.equal(result.data.additionalServiceText, "กล้อง");
  assert.equal(result.data.totalAmount, 980);
  assert.equal(result.data.depositAmount, 490);
});

test("supports phone without hyphen", () => {
  const result = parseImportedBookingChat(`✅ ยืนยันการจอง
ชื่อน้อง : น้องโมจิ
ชื่อเจ้าของ/เบอร์ : คุณเมย์ 0811111111
รายการ : อาบน้ำ
วันเวลา : 1/6/69 09:30`);

  assert.equal(result.success, true);

  if (!result.success) {
    return;
  }

  assert.equal(result.data.normalizedPhone, "0811111111");
});

test("returns clear error when required fields are missing", () => {
  const result = parseImportedBookingChat(`✅ ยืนยันการจอง
ชื่อน้อง : น้องโมจิ
วันเวลา : 1/6/69 09:30`);

  assert.equal(result.success, false);

  if (result.success) {
    return;
  }

  assert.match(result.error, /customerName/);

  assert.match(result.error, /serviceText/);
});

const twoCatBooking = `✅ ยืนยันการจอง
ชื่อน้อง : น้องโอ๊ะ/อุง
ชื่อเจ้าของ : คุณฝน
เบอร์โทร : 080-4803774,088-0663145
รายการ : อาบน้ำ
(โอนมัดจำ 200฿)
วันเวลา : 11/11/69 13:00

✅รับมัดจำการโอนจอง
หากต้องการนั่งรอน้อง หรือต้องการเฝ้าดูน้อง สามารถแจ้งทางร้านล่วงหน้าได้เลยนะคะ เพื่อจัดพื้นที่ไว้ให้ค่ะ 🐱💖`;

test("imports the two-cat confirmation as separate pets and preserves backup contact", () => {
  const result = parseImportedBookingChat(twoCatBooking);
  assert.equal(result.success, true);
  if (!result.success) return;
  assert.deepEqual(result.data.petNames, ["น้องโอ๊ะ", "อุง"]);
  assert.equal(result.data.petName, "น้องโอ๊ะ/อุง");
  assert.equal(result.data.customerName, "คุณฝน");
  assert.equal(result.data.phone, "080-4803774");
  assert.equal(result.data.normalizedPhone, "0804803774");
  assert.deepEqual(result.data.additionalPhones, ["088-0663145"]);
  assert.equal(result.data.depositAmount, 200);
  assert.equal(result.data.serviceType, "grooming");
  if (result.data.serviceType === "grooming") assert.equal(result.data.appointmentDateTime, "2026-11-11 13:00");
  assert.match(result.warnings.join(" "), /เบอร์เพิ่มเติม/);
});

test("trims whitespace around slash while keeping spaces inside an individual pet name", () => {
  for (const names of [" น้องโอ๊ะ / อุง ", "น้องโอ๊ะ／อุง"]) {
    const result = parseImportedBookingChat(twoCatBooking.replace("น้องโอ๊ะ/อุง", names));
    assert.equal(result.success, true);
    if (result.success) assert.deepEqual(result.data.petNames, ["น้องโอ๊ะ", "อุง"]);
  }
  const result = parseImportedBookingChat(twoCatBooking.replace("น้องโอ๊ะ/อุง", "น้องโอ๊ะ จอมซน"));
  assert.equal(result.success, true);
  if (result.success) assert.deepEqual(result.data.petNames, ["น้องโอ๊ะ จอมซน"]);
});

test("rejects missing, duplicate or excessive names instead of silently losing a pet", () => {
  for (const names of ["น้องโอ๊ะ/", "/อุง", "น้องโอ๊ะ//อุง", "น้องโอ๊ะ/น้องโอ๊ะ", "น้องโอ๊ะ/อุง/โมจิ/ลูน่า/มะลิ/มิกกี้"]) {
    const result = parseImportedBookingChat(twoCatBooking.replace("น้องโอ๊ะ/อุง", names));
    assert.equal(result.success, false, names);
  }
});

test("hotel imports also split two named pets", () => {
  const result = parseImportedBookingChat(`รายละเอียดการเข้าพัก Moku Hotel
ชื่อน้องแมว : น้องโอ๊ะ / อุง
ชื่อเจ้าของ : คุณฝน
เบอร์โทร : 080-4803774
เข้าพัก : 11/11/69-12/11/69
จำนวนคืน : 1 คืน`);
  assert.equal(result.success, true);
  if (result.success) assert.deepEqual(result.data.petNames, ["น้องโอ๊ะ", "อุง"]);
});

test("allows missing phone and warns on short full transfer", () => {
  const result = parseImportedBookingChat(separateContactBooking.replace("เบอร์โทร : 065-6496199","ยอดรวม : 1,200").replace("ปอม","กลัวไดร์").replace("โอนมัดจำ","โอนเต็ม"));
  assert.ok(result.success);
  assert.equal(result.data.petNote,"กลัวไดร์");
  assert.equal(result.data.petName,"น้องคิงคอง");
  assert.equal(result.data.totalAmount,1200);
  assert.equal(result.data.depositAmount,200);
  assert.match(result.warnings.join(" "),/โอนเต็ม/);
});
