import test from "node:test";
import assert from "node:assert/strict";
import { buildDefaultDateRange, groomingOptions, roomBreakdownError, assignStages } from "../lib/booking-options.ts";
import { allocateGroomingIncome } from "../lib/grooming-allocation.ts";
import { parseSheetText, sheetStages } from "../lib/worksheet.ts";

test("Bangkok defaults stay on the business day and avoid late starts",()=>{
  assert.deepEqual(buildDefaultDateRange(new Date("2026-12-31T16:45Z")),{startAt:"2026-12-31T10:00",endAt:"2027-01-01T00:00"});
  assert.equal(buildDefaultDateRange(new Date("2026-12-31T18:00Z")).startAt,"2027-01-01T10:00");
  assert.equal(buildDefaultDateRange(new Date("2026-12-31T04:45Z")).startAt,"2026-12-31T12:00");
});

test("combined service references both catalog IDs, no hotel match",()=>{
  const options = groomingOptions(["อาบน้ำ","ตัดขน","ตัดเล็บ","พัก"].map((name,i)=>({name,id:String(i),category:i===3?"hotel":"grooming",duration_minutes:30})));
  assert.deepEqual(options.find(o=>o.profile==="bath_and_haircut")?.services.map(s=>s.id),["0","1"]);
  assert.equal(options.length,4);
});

test("three pets split 1150 once across their actual workers",()=>{
  const pets = [350,350,450].map((amount,i)=>{
    const primary = i===1?"เมด้า":"นัท";
    return {petId:String(i),amount,performedById:primary,secondaryPerformedById:null,
      allocation:assignStages("bath_only",{primary,secondary:"",workers:{}})};
  });
  assert.deepEqual(allocateGroomingIncome(1150,{version:2,pets}),[{staffId:"นัท",amount:800},{staffId:"เมด้า",amount:350}]);
});

test("TSV keeps trailing empty stages and resolves the owner",()=>{
  const bills = ["หนึ่ง","สอง"].map((owner,i)=>({owner,id:String(i),label:owner,updated:"",paid:0,pets:[{id:"p",name:"มีมี่"}]}));
  const [row] = parseSheetText(["2025-02-02","นัท","เมด้า","สอง","มีมี่","4","อาบน้ำ","750","A","B","A+B",""].join("\t"),bills);
  assert.equal(row.target,"1/p");
  assert.deepEqual(sheetStages(row.stages!,"a","b"),{profile:"bath_only",stages:{prep:["a"],bath:["b"],dry:["a","b"]}});
  assert.equal(sheetStages(["A","?","",""],"a","b"),null);
});

test("room breakdown matches one bill and does not overpay a room",()=>{
  assert.equal(roomBreakdownError([600,400],[300,100],1000,400),"");
  assert.ok(roomBreakdownError([600,400],[0,500],1000,500));
  assert.ok(roomBreakdownError([600,400],[200,100],1000,400));
});
