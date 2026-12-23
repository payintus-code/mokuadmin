"use client";

import { useState } from "react";
import { settleSheet, sheetBookings } from "@/app/actions/worksheet";
import { parseSheetText, reviewSheet, sheetWorker, type SheetBill, type SheetRow } from "@/lib/worksheet";
import { formatBaht } from "@/lib/format";
import type { StaffOption } from "@/types/database";

export function Worksheet({ staff }: { staff: StaffOption[] }) {
  const today = new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Bangkok"}).format(new Date());
  const [source,setSource] = useState("");
  const [day,setDay] = useState(today);
  const [received,setReceived] = useState(today);
  const [method,setMethod] = useState("transfer");
  const [workers,setWorkers] = useState(["",""]);
  const [rows,setRows] = useState<SheetRow[]>([]);
  const [bills,setBills] = useState<SheetBill[]>([]);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  const [a,b] = workers;
  const { groups,error } = reviewSheet(rows,bills,a,b);
  const due = groups.reduce((sum,g) => sum + g.due,0);
  function change(index:number, patch:Partial<SheetRow>) {
    setRows(rows.map((r,i) => i === index ? {...r,...patch} : r));
  }
  async function run(task:()=>Promise<void>) {
    setBusy(true);
    setMessage("");
    try { await task(); }
    catch { setMessage("ติดต่อระบบไม่สำเร็จ กรุณาตรวจสถานะคิวก่อนลองอีกครั้ง"); }
    finally { setBusy(false); }
  }
  async function load(importText = false) {
    const parsed = importText ? parseSheetText(source,[]) : rows;
    const first = parsed[0];
    const date = first?.day || day;
    if (parsed.some(r => r.day !== first?.day || r.staffA !== first?.staffA || r.staffB !== first?.staffB))
      return setMessage("แยกชุดตามวันที่และคู่พนักงาน A และ B");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return setMessage("ใช้วันที่ YYYY-MM-DD");
    setDay(date);
    if (first?.day) setWorkers([first.staffA,first.staffB].map(name => {
      const matches = staff.filter(p => p.full_name === name);
      return matches.length === 1 ? matches[0].id : "";
    }));
    const list = await sheetBookings(date,parsed.map(r=>r.name));
    setBills(list);

    if (importText) {
      setRows(parseSheetText(source,list));
    } else {
      setRows(rows.map(r => list.some(bill => bill.pets.some(p => bill.id + "/" + p.id === r.target))
        ? r : {...r,target:""}));
    }
    setMessage("พบ " + list.length + " คิวที่รอรับเงิน · ตรวจชื่อและยอดทุกแถว");
  }
  async function save() {
    const completed = new Set<string>();
    const results: string[] = [];
    for (const group of groups) {
      const entries = group.entries.filter((r): r is SheetRow => !!r);
      let failure = "";
      try { failure = await settleSheet(day,received,method,entries,a,b,[group]); }
      catch { failure = "ตรวจสถานะก่อนลองใหม่ การเชื่อมต่อขัดข้อง"; }
      for (const r of entries) {
        if (!failure) completed.add(r.target);
        results.push(r.name + " · " + (failure || "สำเร็จ"));
      }
    }
    setRows(rows.filter(r => !completed.has(r.target)));
    setBills(bills.filter(bill => !bill.pets.some(p => completed.has(bill.id+"/"+p.id))));
    setMessage(results.join("\n") + (completed.size < rows.length ? "\nแก้ไขแล้วกดยืนยันซ้ำเฉพาะแถวที่เหลือ" : ""));
    if (completed.size === rows.length) setSource("");
  }
  return <details className="card stack">
    <summary className="form-section-title">นำเข้าใบงาน Grooming · รับเงินหลายคิว</summary>
    <fieldset className="stack" disabled={busy} style={{border:0,padding:0,minWidth:0}}>
      <form className="stack" action={() => run(() => load())}>
        <label className="label">วันที่นัด<input className="input" type="date" required value={day} onChange={e => {setDay(e.target.value);setBills([]);setRows([]);}} /></label>
        <label className="label">วางข้อความที่คัดลอกจากรูปใบงาน (ถ้ามี)
          <textarea className="textarea" rows={3} value={source} onChange={e => setSource(e.target.value)}
            placeholder={"ชีโม่ 500 4.5 A\nปีโป้ 600 5 B"} />
          <span className="label-hint">ชื่อ ราคา น้ำหนัก (เว้นได้) และ A / B / A+B หรือวาง 12 คอลัมน์คั่นด้วย Tab ตามลำดับ วันที่ YYYY-MM-DD, พนักงาน A, B, เจ้าของ, สัตว์, กก., บริการ, ราคา, เตรียม, อาบ, เป่า, ตัด</span>
        </label>
        <div className="grid-2">
          <button type="submit" className="btn btn-secondary">โหลดคิวเพื่อกรอกเอง</button>
          <button type="button" className="btn btn-primary" disabled={!day || !source.trim()} onClick={() => run(() => load(true))}>
            {rows.length ? "แทนที่แถวด้วยข้อความใหม่" : "จับคู่จากข้อความ"}
          </button>
        </div>
      </form>
      <div role="status" style={{whiteSpace:"pre-line"}}>{busy ? "กำลังดำเนินการ…" : message}</div>
      {(bills.length > 0 || rows.length > 0) && <>
        <div className="grid-2">{workers.map((id,i) => <label key={i} className="label">พนักงาน {i ? "B" : "A"}
          <select className="select" value={id} onChange={e => setWorkers(i ? [a,e.target.value] : [e.target.value,b])}>
            <option value="">เลือกพนักงาน</option>{staff.map(p => <option key={p.id} value={p.id}>{p.full_name}</option>)}
          </select></label>)}</div>
        {rows.map((r,i) => <section key={i} className="form-section stack">
          <label className="label">{i+1}. {r.name || "เลือกสัตว์"}<select className="select" value={r.target} onChange={e => change(i,{target:e.target.value.startsWith("new:") ? "new:"+crypto.randomUUID()+"/new" : e.target.value})}>
            <option value="">เลือกคิวที่ตรงกัน</option>
            <option value={r.target.startsWith("new:") ? r.target : "new:"+i+"/new"}>เพิ่มเจ้าของและสัตว์ใหม่</option>
            {bills.flatMap(bill => bill.pets.map(p => <option key={bill.id+p.id} value={bill.id+"/"+p.id}>{p.name} · {bill.label}</option>))}
          </select></label>
          <div className="grid-2">
            {r.target.startsWith("new:") && <>
              <label className="label">เจ้าของ<input className="input" value={r.owner || ""} onChange={e => change(i,{owner:e.target.value})}/></label>
              <label className="label">สัตว์<input className="input" value={r.name} onChange={e => change(i,{name:e.target.value})}/></label>
              <label className="label">ชนิด<select className="select" value={r.species || "cat"} onChange={e=>change(i,{species:e.target.value})}><option value="cat">แมว</option><option value="dog">สุนัข</option></select></label>
            </>}
            <label className="label">บริการ<input className="input" value={r.service || ""} onChange={e=>change(i,{service:e.target.value})}/></label>
            <label className="label">ราคา (บาท)<input className="input" inputMode="numeric" value={r.price} onChange={e => change(i,{price:e.target.value})}/></label>
            <label className="label">น้ำหนัก (กก.)<input className="input" inputMode="decimal" placeholder="คงค่าเดิม" value={r.weight} onChange={e => change(i,{weight:e.target.value})}/></label>
            {r.stages ? r.stages.map((code,k) => <label key={k} className="label">{["เตรียม","อาบ","เป่า","ตัด"][k]}
              <select className="select" value={code} onChange={e => {
                const stages = r.stages!.map((v,j) => j===k ? e.target.value : v);
                change(i,{stages,worker:sheetWorker(stages)});
              }}><option value="">ไม่ได้ทำ</option><option>A</option><option>B</option><option>A+B</option></select>
            </label>) : <label className="label">ผู้ทำ<select className="select" value={r.worker} onChange={e => change(i,{worker:e.target.value})}>
              <option value="">เลือก</option><option>A</option><option>B</option><option>A+B</option>
            </select></label>}
            <button className="btn btn-ghost" onClick={() => setRows(rows.filter((_,j) => j!==i))}>ลบแถว</button>
          </div>
        </section>)}
        <button className="btn btn-secondary" onClick={() => setRows([...rows,{name:"",price:"",weight:"",worker:"",target:""}])}>เพิ่มแถว</button>
        {rows.length > 0 && <>
          <div className="grid-2">
            <label className="label">วันที่รับเงิน<input className="input" type="date" max={today} value={received} onChange={e => setReceived(e.target.value)}/></label>
            <label className="label">วิธีรับเงินทั้งชุด<select className="select" value={method} onChange={e => setMethod(e.target.value)}>
              <option value="transfer">โอน</option><option value="cash">เงินสด</option><option value="card">บัตร</option><option value="promptpay_qr">พร้อมเพย์</option><option value="other">อื่น ๆ</option>
            </select></label>
          </div>
          <strong>{rows.length} ตัว · ยอดรวม {formatBaht(groups.reduce((sum,g)=>sum+g.total,0))}</strong>
          {groups.map(g => <div className="soft-note" key={g.id}>{g.label}<br/>ยอด {formatBaht(g.total)} − มัดจำ {formatBaht(g.paid)} · รับเพิ่ม {formatBaht(g.due)}</div>)}
          <p role="status">{error || "เมื่อยืนยัน ระบบจะปิดคิวและใช้ผู้ทำจากใบงานแทนการแบ่งงานเดิม โดย A+B แบ่งเท่ากัน"}</p>
          <button disabled={!!error || !received || received > today} className="btn btn-primary" onClick={() => run(save)}>ยืนยันรับเงิน {groups.length} บิล · {formatBaht(due)}</button>
        </>}
      </>}
    </fieldset>
  </details>;
}
