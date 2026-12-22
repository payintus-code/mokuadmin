import assert from "node:assert/strict";
import test from "node:test";
import { parseSheetText, matchSheetPet, reviewSheet } from "../lib/worksheet.ts";

const bill = { id:"1", label:"BK", updated:"today", paid:200, pets:[{id:"p",name:"ชีโม่"},{id:"q",name:"ปีโป้"}] };
const rows = bill.pets.map(p => ({target:"1/"+p.id, name:p.name, price:"500", worker:"A+B", weight:"4.5"}));

test("matches only unambiguous pets", () => {
  assert.equal(matchSheetPet("น้องชีโม่",[bill]), "1/p");
  assert.equal(matchSheetPet("ชีโม่",[bill,{...bill,id:"2"}]), "");
});

test("deducts one deposit per complete bill and rejects duplicate or unsafe entries", () => {
  const check = (items = rows) => reviewSheet(items,[bill],"a","b");
  assert.equal(check().groups[0].due,800);
  assert.equal(check().error,"");
  for (const invalid of [[rows[0]],[...rows,rows[0]],rows.map(r=>({...r,price:"5"})),rows.map(r=>({...r,worker:"?"}))]) {
    assert.ok(check(invalid).error);
  }
});

test("matches pasted worksheet lines and keeps uncertain rows for review", () => {
  const rows = parseSheetText("ชีโม่ 1,200 บาท 4.5 กก. A + B\nปีโป้ 600 b\nอ่านไม่ออก", [bill]);
  assert.deepEqual(rows[0], {name:"ชีโม่", price:"1200", weight:"4.5", worker:"A+B", target:"1/p"});
  assert.equal(rows[1].weight,"");
  assert.equal(rows[1].target,"1/q");
  assert.equal(rows[2].target,"");
  assert.ok(reviewSheet(rows,[bill],"a","b").error);
});
