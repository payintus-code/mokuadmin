-- transaction_date is the payment date of each income increment.
-- Leave historical cash entries and the cumulative payment summary intact.
create or replace function public.save_booking_checkout(bid uuid, payload jsonb)
returns void language plpgsql set search_path = public as $$
declare
  bill bookings%rowtype;
  prior booking_payments%rowtype;
  amount_before numeric;
  received date := (payload->>'payment_date')::date;
  total numeric := (payload->>'total')::numeric;
  paid numeric := (payload->>'paid')::numeric;
  actor uuid := (payload->>'actor')::uuid;
  correction boolean := payload->>'mode' = 'correct';
  prefix text;
  seq integer;
  receipt text;
  settled boolean;
begin
  prefix := coalesce((select receipt_prefix from shop_settings where id=1),'RC') ||
    to_char(now() at time zone 'Asia/Bangkok','YYYYMMDD') || '-';
  perform pg_advisory_xact_lock(hashtextextended(prefix,0));
  select * into strict bill from bookings where id=bid for update;
  select * into prior from booking_payments where booking_id=bid for update;
  amount_before := coalesce(prior.amount,0);
  if bill.status='cancelled' or prior.status='cancelled'
    or (payload ? 'expectedUpdated' and (bill.updated_at is distinct from (payload->>'expectedUpdated')::timestamptz
      or prior.status='paid' or bill.booking_type<>'grooming'))
    or amount_before is distinct from (payload->>'expectedPaid')::numeric
    or bill.total_amount is distinct from (payload->>'expectedTotal')::numeric
    or amount_before <> (select coalesce(sum(amount),0) from cash_transactions where booking_id=bid and transaction_type='income')
    then raise exception 'คิวหรือยอดรับเปลี่ยน กรุณาโหลดคิวใหม่และตรวจประวัติการรับเงิน'; end if;
  if prior.status='paid' and prior.receipt_no is not null and total<>bill.total_amount
    then raise exception 'ไม่สามารถแก้ยอดรวมหลังออกใบเสร็จ'; end if;
  if total is null or paid is null or paid < 0 or total < 0 or paid > total
    or (not correction and paid < amount_before) or paid <> round(paid,2)
    then raise exception 'ตรวจยอดจริงและยอดรับอีกครั้ง'; end if;
  if paid > amount_before and (received is null or received > (now() at time zone 'Asia/Bangkok')::date)
    then raise exception 'กรุณาระบุวันที่รับเงินจริงไม่เกินวันนี้'; end if;

  if paid=amount_before and not correction and prior.status='paid' and bill.status='done'
    and nullif(payload->'groomingAllocation','null'::jsonb) is not distinct from bill.grooming_allocation
    and (payload->>'performedById')::uuid is not distinct from bill.performed_by
    and (payload->>'secondaryPerformedById')::uuid is not distinct from bill.secondary_performed_by then return; end if;
  update pets p set weight_kg=w.value::numeric
    from jsonb_array_elements_text(payload->'weights') with ordinality w(value,ord)
    where w.value is not null and p.customer_id=bill.customer_id
      and p.id=(array[bill.pet_id,bill.secondary_pet_id,bill.third_pet_id,bill.fourth_pet_id,bill.fifth_pet_id])[w.ord];
  update bookings set total_amount=total,
    note=case when nullif(payload->>'sheetDetails','') is not null
      then concat_ws(chr(10),nullif(note,''),payload->>'sheetDetails') else note end,
    status=case when payload->>'mode'='finish' then 'done'::booking_status else status end,
    performed_by=case when payload ? 'performedById' then (payload->>'performedById')::uuid else performed_by end,
    secondary_performed_by=case when payload ? 'secondaryPerformedById' then (payload->>'secondaryPerformedById')::uuid else secondary_performed_by end,
    grooming_allocation=case when payload ? 'groomingAllocation' then nullif(payload->'groomingAllocation','null'::jsonb) else grooming_allocation end
    where id=bid;
  if paid=0 then
    if correction then
      delete from booking_payments where booking_id=bid;
      delete from cash_transactions where booking_id=bid and transaction_type='income';
    end if;
    return;
  end if;
  settled := paid=total;
  receipt := prior.receipt_no;
  if settled and receipt is null then
    select coalesce(max(substring(receipt_no from '-([0-9]+)$')::integer),0)+1 into seq
      from booking_payments where starts_with(receipt_no,prefix);
    receipt := prefix || lpad(seq::text,greatest(4,length(seq::text)),'0');
  end if;
  insert into booking_payments(booking_id,amount,method,status,reference_no,receipt_no,receipt_issued_at,paid_at,note,confirmed_by)
    values (bid,paid,case when paid=amount_before and not correction then prior.method else payload->>'method' end,
      case when settled then 'paid'::payment_status else 'pending'::payment_status end,
      coalesce(payload->>'referenceNo',prior.reference_no),receipt,
      case when settled then coalesce(prior.receipt_issued_at,now()) else prior.receipt_issued_at end,
      case when settled then coalesce(prior.paid_at,(received + (now() at time zone 'Asia/Bangkok')::time) at time zone 'Asia/Bangkok') end,
      coalesce(payload->>'note',prior.note),actor)
    on conflict (booking_id) do update set amount=excluded.amount,method=excluded.method,status=excluded.status,
      reference_no=excluded.reference_no,receipt_no=excluded.receipt_no,receipt_issued_at=excluded.receipt_issued_at,
      paid_at=excluded.paid_at,note=excluded.note,confirmed_by=actor;
  if paid<>amount_before or correction then
    perform sync_booking_income_transaction_atomic(bid,bill.booking_type,bill.booking_no,bill.customer_id,
      paid,payload->>'method',payload->>'note',received);
  end if;
end;
$$;
revoke all on function public.save_booking_checkout(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.save_booking_checkout(uuid,jsonb) to service_role;

create or replace function public.create_booking_checkout(draft jsonb, checkout jsonb)
returns uuid language plpgsql set search_path = public as $$
declare
  bid uuid;
  rooms uuid[];
  owner_id uuid := (draft->>'p_customer_id')::uuid;
  owner_data jsonb := draft->'newOwner';
  pet jsonb;
begin
  if owner_data is not null then
    if exists(select 1 from customers where is_active and (
      (owner_data->>'phone' is not null and normalized_phone=normalize_customer_phone(owner_data->>'phone')) or
      (owner_data->>'phone' is null and lower(trim(full_name))=lower(trim(owner_data->>'full_name'))
       and lower(trim(coalesce(facebook_name,'')))=lower(trim(coalesce(owner_data->>'facebook_name',''))))))
      then raise exception 'มีลูกค้าชื่อนี้หรือเบอร์นี้แล้ว กรุณาเลือกข้อมูลเดิมหรือระบุ Facebook เพื่อแยกเจ้าของ'; end if;
    insert into customers(id,full_name,phone,facebook_name,note)
      values(owner_id,owner_data->>'full_name',owner_data->>'phone',owner_data->>'facebook_name',owner_data->>'note');
  end if;
  perform 1 from customers where id=owner_id and is_active for update;
  if not found then raise exception 'กรุณาเลือกลูกค้าที่ยังใช้งาน'; end if;
  for pet in select value from jsonb_array_elements(draft->'newPets') loop
    if exists(select 1 from pets where customer_id=owner_id and is_active and lower(trim(name))=lower(trim(pet->>'name')))
      then raise exception 'มีสัตว์ชื่อนี้แล้ว กรุณาเลือกจากข้อมูลเดิม'; end if;
    insert into pets(id,customer_id,name,species,breed,weight_kg,temperament_note,allergy_note)
      values((pet->>'id')::uuid,owner_id,trim(pet->>'name'),coalesce(pet->>'species','cat'),pet->>'breed',
        (pet->>'weight_kg')::numeric,pet->>'temperament_note',pet->>'allergy_note');
  end loop;
  if jsonb_typeof(draft->'p_pet_rooms')='array' then
    rooms := array(select jsonb_array_elements_text(draft->'p_pet_rooms')::uuid);
  end if;
  if draft->>'p_booking_type'='grooming' then
    perform pg_advisory_xact_lock(hashtextextended('grooming capacity',0));
  end if;
  if draft->>'worksheet'='true' and exists(
    select from bookings where booking_type='grooming' and status<>'cancelled'
      and (start_at at time zone 'UTC')::date=((draft->>'p_start_at')::timestamptz at time zone 'UTC')::date
      and (draft->>'p_pet_id')::uuid=any(array[pet_id,secondary_pet_id,third_pet_id,fourth_pet_id,fifth_pet_id]))
    then raise exception 'มีคิว Grooming ในวันนี้แล้ว กรุณาโหลดใบงานใหม่และเลือกคิวเดิม'; end if;
  bid := create_booking_with_rooms((draft->>'p_booking_type')::booking_type,(draft->>'p_customer_id')::uuid,
    (draft->>'p_pet_id')::uuid,(draft->>'p_secondary_pet_id')::uuid,(draft->>'p_room_id')::uuid,
    (draft->>'p_start_at')::timestamptz,(draft->>'p_end_at')::timestamptz,(draft->>'p_total_amount')::numeric,
    draft->>'p_note',(draft->>'p_actor_user_id')::uuid,draft->'p_items',(draft->>'p_third_pet_id')::uuid,
    (draft->>'p_fourth_pet_id')::uuid,(draft->>'p_fifth_pet_id')::uuid,rooms,(draft->>'p_estimate')::numeric);
  perform save_booking_checkout(bid,checkout);
  return bid;
end;
$$;
revoke all on function public.create_booking_checkout(jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.create_booking_checkout(jsonb,jsonb) to service_role;
