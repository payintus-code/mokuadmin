import { GROOMING_PROFILES, type GroomingProfile } from "./grooming-allocation.ts";

export function nextDay(day: string) {
  return new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10);
}

export function buildDefaultDateRange(now = new Date()) {
  const local = new Date(now.getTime() + 7 * 3600000);
  const day = local.toISOString().slice(0, 10);
  const rounded = Math.ceil((local.getUTCHours() * 60 + local.getUTCMinutes()) / 30) * 30;
  const minutes = rounded >= 600 && rounded <= 1020 ? rounded : 600;
  const time = new Date(Date.parse(day) + minutes * 60000).toISOString().slice(0, 16);
  return { startAt: time, endAt: nextDay(day) + "T00:00" };
}

type Service = { id: string; name: string; duration_minutes: number; category: string };
export function groomingOptions(services: Service[]) {
  const options = services.filter(s => s.category !== "hotel").map(service => {
    const name = service.name.replace(/\s/g, "");
    let profile: GroomingProfile | null = null;
    if (/^อาบน้ำ(อย่างเดียว)?$/.test(name)) profile = "bath_only";
    if (/^อาบน้ำ(พร้อม|และ|\+)?ตัดขน$/.test(name)) profile = "bath_and_haircut";
    if (/^ตัดขน(อย่างเดียว)?$/.test(name)) profile = "haircut_only";
    if (name === "ตัดเล็บ") profile = "nails";
    return { id: service.id, name: profile === "haircut_only" ? "ตัดขนอย่างเดียว" : service.name,
      profile: profile as GroomingProfile | null, services: [service], duration: service.duration_minutes };
  });
  const bath = options.filter(o => o.profile === "bath_only");
  const cut = options.filter(o => o.profile === "haircut_only");
  if (!options.some(o => o.profile === "bath_and_haircut") && bath.length === 1 && cut.length === 1) {
    options.push({ id: "bath+cut", name: "อาบน้ำ + ตัดขน", profile: "bath_and_haircut",
      services: [...bath[0].services, ...cut[0].services], duration: bath[0].duration + cut[0].duration });
  }
  return options;
}

export type Work = { service: string; primary: string; secondary: string; amount: string; weight: string; details: string; workers: Record<string,string> };
export function assignStages(profile: GroomingProfile | null, work: Pick<Work,"primary"|"secondary"|"workers">) {
  if (!profile) return null;
  return { profile, stages: Object.fromEntries(GROOMING_PROFILES[profile].map(({key}) => {
    const role = work.secondary ? work.workers[key] : "A";
    return [key, role === "A+B" ? [work.primary,work.secondary] : [role === "B" ? work.secondary : work.primary]];
  })) };
}

export function roomBreakdownError(prices:number[], deposits:number[], total:number, received:number) {
  if (prices.length !== deposits.length || !prices.length || prices.some((price,i) =>
      !Number.isSafeInteger(price) || price < 0 || !Number.isSafeInteger(deposits[i]) || deposits[i] < 0 || deposits[i] > price))
    return "ตรวจราคาห้องและยอดรับรายห้อง ต้องไม่ติดลบหรือเกินราคาห้อง";
  if (prices.reduce((a,b)=>a+b,0) !== total || deposits.reduce((a,b)=>a+b,0) !== received)
    return "ยอดรายห้องต้องรวมได้เท่ากับราคาตกลงและยอดรับของบิล";
  return "";
}
