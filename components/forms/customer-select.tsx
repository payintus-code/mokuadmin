"use client";

import { useEffect, useRef, useState } from "react";
import { searchCustomers } from "@/app/actions/lookups";
import type { Customer } from "@/types/database";

export function CustomerSelect({ initialCustomers, required = false }: {
  initialCustomers: Customer[];
  required?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Customer[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const term = query.trim();
  const customers = term ? results : initialCustomers;

  function updateQuery(value: string) {
    setQuery(value);
    if (value.trim() !== term) {
      setResults(null);
      setFailed(false);
    }
  }

  useEffect(() => {
    const form = input.current?.form;
    function reset() {
      setQuery("");
      setResults(null);
      setFailed(false);
    }
    form?.addEventListener("reset", reset);
    return () => form?.removeEventListener("reset", reset);
  }, []);

  useEffect(() => {
    if (!term) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const matches = await searchCustomers(term, 50);
        if (active) setResults(matches);
      } catch {
        if (active) setFailed(true);
      }
    }, 300);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [term, attempt]);

  return (
    <div className="stack">
      <label className="label">
        {required ? "ค้นหาเจ้าของ" : "ค้นหาลูกค้า"}
        <input ref={input} className="input" type="search" placeholder="ชื่อหรือเบอร์โทร"
          value={query} onChange={(event) => updateQuery(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }} />
      </label>
      <label className="label">
        {required ? "เจ้าของ" : "ลูกค้า"}
        <select key={term} className="select" name="customerId" required={required}>
          <option value="">{required ? "เลือกเจ้าของ" : "ไม่ระบุ"}</option>
          {customers?.map((customer) => (
            <option key={customer.id} value={customer.id}>
              {customer.full_name}{customer.phone ? " - " + customer.phone : ""}
            </option>
          ))}
        </select>
      </label>
      <small role="status">
        {failed ? "ค้นหาไม่สำเร็จ" : !customers ? "กำลังค้นหา..." : !customers.length ? "ไม่พบลูกค้า"
          : customers.length >= (term ? 50 : 25) ? "พิมพ์ชื่อหรือเบอร์โทรให้ละเอียดขึ้นเพื่อค้นหาลูกค้าคนอื่น" : ""}
      </small>
      {failed && <button type="button" className="btn btn-secondary" onClick={() => {
        setFailed(false);
        setAttempt((value) => value + 1);
      }}>ลองอีกครั้ง</button>}
    </div>
  );
}
