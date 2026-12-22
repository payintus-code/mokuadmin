export type SheetPet = { id: string; name: string };
export type SheetBill = { id: string; label: string; paid: number; pets: SheetPet[]; updated: string };
export type SheetRow = { name: string; price: string; weight: string; worker: string; target: string };

export function matchSheetPet(name: string, bills: SheetBill[]) {
  const key = (s: string) => s.trim().replace(/^น้อง/, "").replace(/\s/g, "").toLowerCase();
  const matches = bills.flatMap(b => b.pets.filter(p => key(p.name) === key(name)).map(p => b.id + "/" + p.id));
  return key(name) && matches.length === 1 ? matches[0] : "";
}

// Keep unmatched lines visible for review, including uncertain OCR results.
export function parseSheetText(text: string, bills: SheetBill[]): SheetRow[] {
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const match = line.match(/^(.+?)[\s|]+(\d{1,3}(?:,\d{3})+|\d+)(?:\s*(?:บาท|฿))?(?:[\s|]+(\d+(?:\.\d+)?)(?:\s*(?:กก\.?|kg))?)?[\s|]+(a\s*\+\s*b|a|b)$/i);
    if (!match) return { name: line, price: "", weight: "", worker: "", target: "" };
    const name = match[1].trim();
    return { name, price: match[2].replaceAll(",", ""), weight: match[3] ?? "",
      worker: match[4].replace(/\s/g,"").toUpperCase(), target: matchSheetPet(name, bills) };
  });
}

export function reviewSheet(rows: SheetRow[], bills: SheetBill[], a: string, b: string) {
  const groups = bills.map(bill => {
    const entries = bill.pets.map(pet => rows.find(row => row.target === bill.id + "/" + pet.id));
    const total = entries.reduce((sum, row) => sum + Number(row?.price || 0), 0);
    return { ...bill, entries, total, due: Math.round((total - bill.paid) * 100) / 100 };
  }).filter(group => group.entries.some(Boolean));
  let error = "";
  if (!rows.length || rows.length > 100) error = "เลือก 1–100 รายการ";
  else if (rows.some(r => !r.target) || groups.flatMap(g => g.entries).filter(Boolean).length !== rows.length)
    error = "เลือกคิวให้ครบและไม่ซ้ำกัน ชื่อซ้ำต้องเลือกเอง";
  else if (groups.some(g => g.entries.includes(undefined))) error = "กรุณาระบุสัตว์ทุกตัวในบิลเดียวกัน";
  else if (rows.some(r => !/^\d{1,8}$/.test(r.price) || (r.weight && (!/^\d{1,3}(\.\d{1,2})?$/.test(r.weight) || Number(r.weight) <= 0))))
    error = "ตรวจราคาเต็มบาทและน้ำหนักเป็นกิโลกรัม";
  else if (rows.some(r => !["A","B","A+B"].includes(r.worker) || (r.worker.includes("A") && !a) || (r.worker.includes("B") && !b)) || (a && a === b))
    error = "ตรวจรหัสผู้ทำและเลือกพนักงาน A และ B ให้ต่างกัน";
  else if (groups.some(g => g.total <= 0 || g.due < 0)) error = "ยอดบิลต้องมากกว่าศูนย์และไม่น้อยกว่ามัดจำ";
  return { groups, error };
}
