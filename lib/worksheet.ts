import type { GroomingStageAllocation } from "./grooming-allocation.ts";
export type SheetPet = { id: string; name: string };
export type SheetBill = { id: string; label: string; owner?: string; totalBefore?: number; customerId?: string; paid: number; pets: SheetPet[]; updated: string };
export type SheetRow = { name: string; price: string; weight: string; worker: string; target: string; owner?: string; species?: string; service?: string; stages?: string[]; day?: string; staffA?: string; staffB?: string };

export function matchSheetPet(name: string, bills: SheetBill[]) {
  const key = (s: string) => s.trim().replace(/^น้อง/, "").replace(/\s/g, "").toLowerCase();
  const matches = bills.flatMap(b => b.pets.filter(p => key(p.name) === key(name)).map(p => b.id + "/" + p.id));
  return key(name) && matches.length === 1 ? matches[0] : "";
}

// Keep unmatched lines visible for review, including uncertain OCR results.
export function parseSheetText(text: string, bills: SheetBill[]): SheetRow[] {
  return text.split(/\r?\n/).filter(line => line.trim()).map(raw => {
    const line = raw.trim();
    const fields = raw.split("\t").map(field => field.trim());
    if (fields.length === 12) {
      const [day,staffA,staffB,owner,name,weight,service,price,...codes] = fields;
      const stages = codes.map(value => value.replace(/\s/g,"").toUpperCase());
      const candidates = owner ? bills.filter(b => b.owner === owner) : bills;
      return {day,staffA,staffB,owner,name,weight,service,price,stages,
        worker:sheetWorker(stages),target:matchSheetPet(name,candidates)};
    }
    const match = line.match(/^(.+?)[\s|]+(\d{1,3}(?:,\d{3})+|\d+)(?:\s*(?:บาท|฿))?(?:[\s|]+(\d+(?:\.\d+)?)(?:\s*(?:กก\.?|kg))?)?[\s|]+(a\s*\+\s*b|a|b)$/i);
    if (!match) return { name: line, price: "", weight: "", worker: "", target: "" };
    const name = match[1].trim();
    return { name, price: match[2].replaceAll(",", ""), weight: match[3] ?? "",
      worker: match[4].replace(/\s/g,"").toUpperCase(), target: matchSheetPet(name, bills) };
  });
}

export function reviewSheet(rows: SheetRow[], bills: SheetBill[], a: string, b: string) {
  const additions: SheetBill[] = rows.filter(r => r.target.startsWith("new:")).map(r => ({
    id:r.target.split("/")[0], label:"สร้างคิว · " + r.owner + " · " + r.name, paid:0, updated:"",
    pets:[{id:"new",name:r.name}]
  }));
  const groups = [...bills,...additions].map(bill => {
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
  else if (rows.some(r => r.target.startsWith("new:") && (!r.owner?.trim() || !r.name.trim() || /[／/]/.test(r.name))))
    error = "กรอกชื่อเจ้าของและสัตว์ใหม่ให้ครบ";
  else if (rows.some(r => r.stages && (!sheetStages(r.stages,"a","b") || sheetWorker(r.stages) !== r.worker)))
    error = "ตรวจขั้นตอน เตรียม อาบ เป่า ตัด ใช้ A / B / A+B หรือเว้นช่องที่ไม่ได้ทำ";
  else if (rows.some(r => !["A","B","A+B"].includes(r.worker) || (r.worker.includes("A") && !a) || (r.worker.includes("B") && !b)) || (a && a === b))
    error = "ตรวจรหัสผู้ทำและเลือกพนักงาน A และ B ให้ต่างกัน";
  else if (groups.some(g => g.total <= 0 || g.due < 0)) error = "ยอดบิลต้องมากกว่าศูนย์และไม่น้อยกว่ามัดจำ";
  return { groups, error };
}

export function sheetWorker(stages:string[]) {
  const codes = stages.join("");
  return codes.includes("A") && codes.includes("B") ? "A+B" : codes.includes("B") ? "B" : codes.includes("A") ? "A" : "";
}

export function sheetStages(codes:string[],a:string,b:string): GroomingStageAllocation | null {
  if (codes.length !== 4 || codes.some(code => !["","A","B","A+B"].includes(code))) return null;
  const keys = ["prep","bath","dry","cut"];
  const stages = Object.fromEntries(codes.flatMap((code,i) => code ? [[keys[i],code === "A+B" ? [a,b] : [code === "A" ? a : b]]] : []));
  const pattern = Object.keys(stages).join(",");
  const profile = pattern === "prep,bath,dry" ? "bath_only" : pattern === "prep,bath,dry,cut" ? "bath_and_haircut" :
    pattern === "cut" ? "haircut_only" : pattern === "prep" ? "nails" : null;
  return profile ? {profile,stages} : null;
}
