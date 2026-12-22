begin;
alter table public.customers alter column phone drop not null;
create unique index if not exists customers_no_phone_identity on public.customers
  (lower(btrim(full_name)), lower(btrim(coalesce(facebook_name,'')))) where phone is null and is_active;
alter table public.bookings add column if not exists pet_rooms uuid[],
  add column if not exists estimated_amount numeric(10,2) check (estimated_amount >= 0);

-- One row per distinct room, even when two pets share it. The exclusion constraint
-- serializes competing reservations, including single-room and legacy bookings.
create table if not exists public.hotel_occupancy (
  booking_id uuid references public.bookings on delete cascade,
  room_id uuid references public.rooms,
  stay tstzrange not null,
  primary key (booking_id, room_id),
  exclude using gist (room_id with =, stay with &&)
);
alter table public.hotel_occupancy enable row level security;
revoke all on public.hotel_occupancy from anon, authenticated;
grant select on public.hotel_occupancy to authenticated;
drop policy if exists read_occupancy on public.hotel_occupancy;
create policy read_occupancy on public.hotel_occupancy for select to authenticated using (private.is_active_app_user());

create or replace function public.sync_hotel_occupancy() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from public.hotel_occupancy where booking_id = new.id;
  if new.booking_type = 'hotel' and new.status in ('pending','confirmed','in_progress') then
    insert into public.hotel_occupancy
    select distinct new.id, room, tstzrange(new.start_at,new.end_at,'[)')
    from unnest(coalesce(new.pet_rooms,array[new.room_id])) as room;
  end if;
  return new;
end;
$$;
drop trigger if exists sync_hotel_occupancy on public.bookings;
create trigger sync_hotel_occupancy after insert or update of room_id, pet_rooms, status, start_at, end_at, booking_type
on public.bookings for each row execute function public.sync_hotel_occupancy();
insert into public.hotel_occupancy
select distinct b.id, room, tstzrange(b.start_at,b.end_at,'[)')
from public.bookings b cross join lateral unnest(coalesce(b.pet_rooms,array[b.room_id])) as room
where b.booking_type='hotel' and b.status in ('pending','confirmed','in_progress')
on conflict (booking_id,room_id) do nothing;

create or replace function public.get_available_rooms(
  p_check_in timestamptz,
  p_check_out timestamptz
)
returns table (
  room_id uuid,
  code text,
  name text,
  room_type text,
  nightly_rate numeric
)
language sql
stable
as $$
  select
    r.id as room_id,
    r.code,
    r.name,
    r.room_type,
    r.nightly_rate
  from public.rooms r
  where r.is_active = true
    and not exists (
      select 1
      from public.hotel_occupancy b
      where b.room_id = r.id and b.stay && tstzrange(p_check_in, p_check_out, '[)')
    )
  order by r.code;
$$;

create or replace function public.validate_booking_pets()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  selected_ids uuid[] := array_remove(array[new.pet_id, new.secondary_pet_id, new.third_pet_id, new.fourth_pet_id, new.fifth_pet_id], null);
begin
  if (select count(distinct id) from unnest(selected_ids) id) <> cardinality(selected_ids) then
    raise exception 'Selected pets must be different';
  end if;
  if (select count(*) from public.pets where id = any(selected_ids) and customer_id = new.customer_id) <> cardinality(selected_ids) then
    raise exception 'Selected pets do not belong to the selected customer';
  end if;
  if new.booking_type = 'hotel' then
    if new.pet_rooms is null or (tg_op = 'UPDATE' and new.room_id is distinct from old.room_id and new.pet_rooms = old.pet_rooms and cardinality(array(select distinct unnest(old.pet_rooms))) = 1) then
      new.pet_rooms := array_fill(new.room_id, array[cardinality(selected_ids)]);
    end if;
    if cardinality(new.pet_rooms) <> cardinality(selected_ids) or new.pet_rooms[1] is distinct from new.room_id
      or exists (
        select 1 from unnest(new.pet_rooms) as assigned(room_id)
        left join public.rooms r on r.id = assigned.room_id and r.is_active
        group by assigned.room_id, r.max_pets having count(*) > coalesce(r.max_pets,0)
      ) then
      raise exception 'Selected room is unavailable or has insufficient capacity';
    end if;
  else
    new.pet_rooms := null;
  end if;
  return new;
end;
$$;
drop trigger if exists validate_booking_pets on public.bookings;
create trigger validate_booking_pets before insert or update of customer_id, pet_id, secondary_pet_id, third_pet_id, fourth_pet_id, fifth_pet_id, room_id, pet_rooms, booking_type
on public.bookings for each row execute function public.validate_booking_pets();

create or replace function public.create_booking_with_rooms(
  p_booking_type public.booking_type,
  p_customer_id uuid,
  p_pet_id uuid,
  p_secondary_pet_id uuid,
  p_room_id uuid,
  p_start_at timestamptz,
  p_end_at timestamptz,
  p_total_amount numeric,
  p_note text,
  p_actor_user_id uuid,
  p_items jsonb default '[]'::jsonb,
  p_third_pet_id uuid default null,
  p_fourth_pet_id uuid default null,
  p_fifth_pet_id uuid default null,
  p_pet_rooms uuid[] default null,
  p_estimate numeric default null
)
returns uuid
language plpgsql
security definer
set search_path = public, private
as $$
declare
  booking_id uuid;
  booking_day date := (now() at time zone 'Asia/Bangkok')::date;
  booking_sequence integer;
  booking_number text;
  duplicate_booking_no text;
  max_existing_sequence integer;
  selected_pet_count integer := cardinality(array_remove(array[p_pet_id, p_secondary_pet_id, p_third_pet_id, p_fourth_pet_id, p_fifth_pet_id], null));

  canonical_items jsonb;
  duplicate_fingerprint text;
begin
  canonical_items := coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'service_id', item.service_id,
        'qty', item.qty,
        'unit_price', item.unit_price,
        'duration_minutes', item.duration_minutes,
        'note', item.note
      ) order by item.service_id, item.qty, item.unit_price, item.duration_minutes, item.note
    )
    from jsonb_to_recordset(coalesce(p_items, '[]'::jsonb)) as item(
      service_id uuid,
      qty integer,
      unit_price numeric,
      duration_minutes integer,
      note text
    )
  ), '[]'::jsonb);

  duplicate_fingerprint := concat_ws('|',
    p_booking_type::text,
    p_customer_id::text,
    p_pet_id::text,
    coalesce(p_secondary_pet_id::text, ''), coalesce(p_third_pet_id::text, ''), coalesce(p_fourth_pet_id::text, ''), coalesce(p_fifth_pet_id::text, ''),
    coalesce(p_room_id::text, ''),
    p_start_at::text,
    p_end_at::text,
    p_total_amount::text,
    coalesce(p_note, ''),
    canonical_items::text
  );
  perform pg_advisory_xact_lock(hashtextextended(duplicate_fingerprint, 0));

  select b.booking_no
  into duplicate_booking_no
  from public.bookings b
  where b.status <> 'cancelled'
    and b.booking_type = p_booking_type
    and b.customer_id = p_customer_id
    and b.pet_id = p_pet_id
    and b.secondary_pet_id is not distinct from p_secondary_pet_id
    and b.third_pet_id is not distinct from p_third_pet_id
    and b.fourth_pet_id is not distinct from p_fourth_pet_id
    and b.fifth_pet_id is not distinct from p_fifth_pet_id
    and b.room_id is not distinct from p_room_id
    and b.start_at = p_start_at
    and b.end_at = p_end_at
    and b.total_amount = p_total_amount
    and b.note is not distinct from p_note
    and coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'service_id', bi.service_id,
          'qty', bi.qty,
          'unit_price', bi.unit_price,
          'duration_minutes', bi.duration_minutes,
          'note', bi.note
        ) order by bi.service_id, bi.qty, bi.unit_price, bi.duration_minutes, bi.note
      )
      from public.booking_items bi
      where bi.booking_id = b.id
    ), '[]'::jsonb) = canonical_items
  order by b.created_at
  limit 1;

  if duplicate_booking_no is not null then
    raise exception using
      errcode = '23505',
      message = 'Duplicate booking already exists: ' || duplicate_booking_no;
  end if;

  if p_end_at <= p_start_at then
    raise exception 'End time must be after start time';
  end if;
  if p_secondary_pet_id = p_pet_id then
    raise exception 'Primary and secondary pets must be different';
  end if;
  if (select count(*) from public.pets p where p.id in (p_pet_id, p_secondary_pet_id, p_third_pet_id, p_fourth_pet_id, p_fifth_pet_id) and p.customer_id = p_customer_id) <> selected_pet_count then
    raise exception 'Selected pets do not belong to the selected customer';
  end if;
  if p_booking_type = 'grooming' then
    if public.check_grooming_conflict(p_pet_id, p_start_at, p_end_at, null, 3)
      or (p_secondary_pet_id is not null and public.check_grooming_conflict(p_secondary_pet_id, p_start_at, p_end_at, null, 3))
      or (p_third_pet_id is not null and public.check_grooming_conflict(p_third_pet_id, p_start_at, p_end_at, null, 3))
      or (p_fourth_pet_id is not null and public.check_grooming_conflict(p_fourth_pet_id, p_start_at, p_end_at, null, 3))
      or (p_fifth_pet_id is not null and public.check_grooming_conflict(p_fifth_pet_id, p_start_at, p_end_at, null, 3)) then
      raise exception 'Grooming time is no longer available';
    end if;
  end if;


  select coalesce(max((substring(b.booking_no from '-([0-9]+)$'))::integer), 0)
  into max_existing_sequence
  from public.bookings b
  where b.booking_no like 'BK' || to_char(booking_day, 'YYYYMMDD') || '-%';

  insert into private.booking_number_counters(counter_date, last_value)
  values (booking_day, greatest(max_existing_sequence + 1, 1))
  on conflict (counter_date) do update
    set last_value = greatest(private.booking_number_counters.last_value + 1, excluded.last_value)
  returning last_value into booking_sequence;

  booking_number := 'BK' || to_char(booking_day, 'YYYYMMDD') || '-' || lpad(booking_sequence::text, 4, '0');
  insert into public.bookings (
    booking_no, booking_type, customer_id, pet_id, secondary_pet_id, third_pet_id, fourth_pet_id, fifth_pet_id, room_id,
    start_at, end_at, total_amount, note, created_by, pet_rooms, estimated_amount
  ) values (
    booking_number, p_booking_type, p_customer_id, p_pet_id, p_secondary_pet_id, p_third_pet_id, p_fourth_pet_id, p_fifth_pet_id, p_room_id,
    p_start_at, p_end_at, p_total_amount, p_note, p_actor_user_id, p_pet_rooms, p_estimate
  ) returning id into booking_id;

  insert into public.booking_items (booking_id, service_id, qty, unit_price, duration_minutes, note)
  select booking_id, item.service_id, item.qty, item.unit_price, item.duration_minutes, item.note
  from jsonb_to_recordset(coalesce(p_items, '[]'::jsonb)) as item(
    service_id uuid, qty integer, unit_price numeric, duration_minutes integer, note text
  );
  return booking_id;
end;
$$;
revoke all on function public.create_booking_with_rooms(public.booking_type, uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text, uuid, jsonb, uuid, uuid, uuid, uuid[], numeric) from public, anon, authenticated;
grant execute on function public.create_booking_with_rooms(public.booking_type, uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text, uuid, jsonb, uuid, uuid, uuid, uuid[], numeric) to service_role;

create or replace function public.get_daily_schedule(p_day date)
returns table (
  booking_id uuid,
  booking_no text,
  booking_type public.booking_type,
  status public.booking_status,
  payment_status public.payment_status,
  start_at timestamptz,
  end_at timestamptz,
  customer_name text,
  customer_phone text,
  pet_name text,
  room_name text,
  services_summary text,
  total_amount numeric
)
language sql
stable
as $$
  select
    b.id as booking_id,
    b.booking_no,
    b.booking_type,
    b.status,
    case
      when coalesce(bp.amount, 0) >= b.total_amount and b.total_amount > 0 then 'paid'::public.payment_status
      else coalesce(bp.status, 'pending'::public.payment_status)
    end as payment_status,
    b.start_at,
    b.end_at,
    c.full_name as customer_name,
    c.phone as customer_phone,
    concat_ws(', ', p1.name, p2.name, third_pet.name, fourth_pet.name, fifth_pet.name) as pet_name,
    r.name as room_name,
    coalesce(string_agg(s.name, ', ' order by s.name) filter (where s.name is not null), '') as services_summary,
    b.total_amount
  from public.bookings b
  join public.customers c on c.id = b.customer_id
  join public.pets p1 on p1.id = b.pet_id
  left join public.pets p2 on p2.id = b.secondary_pet_id
  left join public.pets third_pet on third_pet.id = b.third_pet_id
  left join public.pets fourth_pet on fourth_pet.id = b.fourth_pet_id
  left join public.pets fifth_pet on fifth_pet.id = b.fifth_pet_id
  left join lateral (
    select case when count(*) > 1 then string_agg(room.code, ', ' order by room.code) else max(room.name) end as name
    from public.rooms room where room.id = any(coalesce(b.pet_rooms,array[b.room_id]))
  ) r on true
  left join public.booking_payments bp on bp.booking_id = b.id
  left join public.booking_items bi on bi.booking_id = b.id
  left join public.services s on s.id = bi.service_id
  where tstzrange(b.start_at, b.end_at, '[)') && tstzrange(p_day::timestamptz, (p_day + 1)::timestamptz, '[)')
  group by b.id, c.full_name, c.phone, p1.name, p2.name, third_pet.name, fourth_pet.name, fifth_pet.name, r.name, bp.status, bp.amount
  order by b.start_at, b.created_at;
$$;

create or replace function public.get_unpaid_bookings()
returns table (
  booking_id uuid, booking_no text, booking_type public.booking_type,
  status public.booking_status, payment_status public.payment_status,
  start_at timestamptz, end_at timestamptz, customer_name text,
  customer_phone text, pet_name text, room_name text, services_summary text,
  total_amount numeric, paid_amount numeric
)
language sql stable security definer set search_path = public
as $$
  select b.id, b.booking_no, b.booking_type, b.status,
    case when coalesce(bp.amount, 0) >= b.total_amount then 'paid'::public.payment_status
         else coalesce(bp.status, 'pending'::public.payment_status) end,
    b.start_at, b.end_at, c.full_name, c.phone,
    concat_ws(', ', p.name, sp.name, third_pet.name, fourth_pet.name, fifth_pet.name), r.name, coalesce(si.services_summary, ''),
    b.total_amount, coalesce(bp.amount, 0)
  from public.bookings b
  join public.customers c on c.id = b.customer_id
  join public.pets p on p.id = b.pet_id
  left join public.pets sp on sp.id = b.secondary_pet_id
  left join public.pets third_pet on third_pet.id = b.third_pet_id
  left join public.pets fourth_pet on fourth_pet.id = b.fourth_pet_id
  left join public.pets fifth_pet on fifth_pet.id = b.fifth_pet_id
  left join lateral (
    select case when count(*) > 1 then string_agg(room.code, ', ' order by room.code) else max(room.name) end as name
    from public.rooms room where room.id = any(coalesce(b.pet_rooms,array[b.room_id]))
  ) r on true
  left join public.booking_payments bp on bp.booking_id = b.id
  left join lateral (
    select string_agg(s.name, ', ' order by s.name) as services_summary
    from public.booking_items bi join public.services s on s.id = bi.service_id
    where bi.booking_id = b.id
  ) si on true
  where b.status <> 'cancelled' and b.total_amount > 0
    and coalesce(bp.amount, 0) < b.total_amount
  order by b.start_at asc, b.created_at asc;
$$;

-- Lock and recheck all bills in a consistent order. A stale review rolls back the whole sheet.
create or replace function public.settle_grooming_sheet(batch jsonb, actor uuid, received date, payment_method text)
returns void language plpgsql set search_path = public as $$
declare
  entry jsonb;
  bill public.bookings%rowtype;
  prior public.booking_payments%rowtype;
  prefix text;
  seq integer;
  paid_time timestamptz;
  work jsonb;
  total numeric;
begin
  if received is null or received > (now() at time zone 'Asia/Bangkok')::date then raise exception 'Invalid payment date'; end if;
  paid_time := (received + (now() at time zone 'Asia/Bangkok')::time) at time zone 'Asia/Bangkok';
  prefix := coalesce((select receipt_prefix from public.shop_settings where id=1),'RC') ||
    to_char(now() at time zone 'Asia/Bangkok','YYYYMMDD') || '-';
  perform pg_advisory_xact_lock(hashtextextended(prefix,0));
  select coalesce(max(substring(receipt_no from '-([0-9]+)$')::integer),0) into seq
    from public.booking_payments where starts_with(receipt_no,prefix);
  for entry in select value from jsonb_array_elements(batch) order by value->>'id' loop
    select * into strict bill from public.bookings where id=(entry->>'id')::uuid for update;
    select * into prior from public.booking_payments where booking_id=bill.id for update;
    work := entry->'pets';
    total := (entry->>'total')::numeric;
    if bill.booking_type <> 'grooming' or bill.status='cancelled'
      or bill.updated_at is distinct from (entry->>'updated')::timestamptz
      or prior.status in ('paid','cancelled') or coalesce(prior.amount,0) is distinct from (entry->>'paid')::numeric
      or total < coalesce(prior.amount,0) or total <= 0
      or (select array_agg((pet->>'petId')::uuid order by ord) from jsonb_array_elements(work) with ordinality as t(pet,ord))
        is distinct from array_remove(array[bill.pet_id,bill.secondary_pet_id,bill.third_pet_id,bill.fourth_pet_id,bill.fifth_pet_id],null)
      then raise exception 'Stale sheet'; end if;
    update public.pets p set weight_kg=(pet->>'weight')::numeric from jsonb_array_elements(work) pet
      where p.id=(pet->>'petId')::uuid and pet->>'weight' is not null;
    update public.bookings set total_amount=total, status='done',
      performed_by=(work->0->>'performedById')::uuid, secondary_performed_by=(work->0->>'secondaryPerformedById')::uuid,
      grooming_allocation=jsonb_build_object('version',2,'pets',(select jsonb_agg(pet - 'weight' order by ord)
        from jsonb_array_elements(work) with ordinality as t(pet,ord)))
      where id=bill.id;
    seq := seq + 1;
    insert into public.booking_payments(booking_id,amount,method,status,receipt_no,receipt_issued_at,paid_at,confirmed_by)
      values (bill.id,total,payment_method,'paid',prefix || lpad(seq::text,greatest(4,length(seq::text)),'0'),now(),paid_time,actor)
      on conflict (booking_id) do update set amount=excluded.amount,method=excluded.method,status='paid',
        receipt_no=excluded.receipt_no,receipt_issued_at=now(),paid_at=paid_time,confirmed_by=actor
      where booking_payments.status='pending' and booking_payments.amount=coalesce(prior.amount,0);
    if not found then raise exception 'Payment changed'; end if;
    perform public.sync_booking_income_transaction_atomic(bill.id,bill.booking_type,bill.booking_no,bill.customer_id,total,payment_method,'ใบงาน Grooming',received);
  end loop;
end;
$$;
revoke all on function public.settle_grooming_sheet(jsonb,uuid,date,text) from public, anon, authenticated;
grant execute on function public.settle_grooming_sheet(jsonb,uuid,date,text) to service_role;
notify pgrst, 'reload schema';
commit;
