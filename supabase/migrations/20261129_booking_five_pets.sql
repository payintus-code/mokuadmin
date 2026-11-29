-- Expand bills to five pets while retaining the existing primary and secondary pets.
begin;
alter table public.bookings
  add column if not exists third_pet_id uuid references public.pets(id) on delete restrict,
  add column if not exists fourth_pet_id uuid references public.pets(id) on delete restrict,
  add column if not exists fifth_pet_id uuid references public.pets(id) on delete restrict;
create index if not exists idx_bookings_third_pet_id on public.bookings (third_pet_id);
create index if not exists idx_bookings_fourth_pet_id on public.bookings (fourth_pet_id);
create index if not exists idx_bookings_fifth_pet_id on public.bookings (fifth_pet_id);

create or replace function public.check_grooming_conflict(
  p_pet_id uuid,
  p_start_at timestamptz,
  p_end_at timestamptz,
  p_exclude_booking_id uuid default null,
  p_capacity integer default 3
)
returns boolean
language sql
stable
as $$
  with overlapping as (
    select count(*) as active_count
    from public.bookings b
    where b.booking_type = 'grooming'
      and b.status in ('pending', 'confirmed', 'in_progress')
      and tstzrange(b.start_at, b.end_at, '[)') && tstzrange(p_start_at, p_end_at, '[)')
      and (p_exclude_booking_id is null or b.id <> p_exclude_booking_id)
  ),
  same_pet as (
    select exists (
      select 1
      from public.bookings b
      where (p_pet_id = any(array[b.pet_id, b.secondary_pet_id, b.third_pet_id, b.fourth_pet_id, b.fifth_pet_id]))
        and b.status in ('pending', 'confirmed', 'in_progress')
        and tstzrange(b.start_at, b.end_at, '[)') && tstzrange(p_start_at, p_end_at, '[)')
        and (p_exclude_booking_id is null or b.id <> p_exclude_booking_id)
    ) as has_conflict
  )
  select (select has_conflict from same_pet) or ((select active_count from overlapping) >= p_capacity);
$$;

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
  left join public.rooms r on r.id = b.room_id
  left join public.booking_payments bp on bp.booking_id = b.id
  left join public.booking_items bi on bi.booking_id = b.id
  left join public.services s on s.id = bi.service_id
  where tstzrange(b.start_at, b.end_at, '[)') && tstzrange(p_day::timestamptz, (p_day + 1)::timestamptz, '[)')
  group by b.id, c.full_name, c.phone, p1.name, p2.name, third_pet.name, fourth_pet.name, fifth_pet.name, r.name, bp.status, bp.amount
  order by b.start_at, b.created_at;
$$;

create or replace function public.get_marketing_lifetime_customers(
  p_end_exclusive timestamptz,
  p_booking_type public.booking_type default null
)
returns table (
  customer_id uuid,
  customer_name text,
  customer_phone text,
  facebook_name text,
  customer_created_at timestamptz,
  last_booking_at timestamptz,
  booking_count bigint,
  total_spend numeric,
  pet_summary text
)
language sql
stable
as $$
  with completed as (
    select b.customer_id, b.pet_id, b.secondary_pet_id, b.third_pet_id, b.fourth_pet_id, b.fifth_pet_id, b.start_at, b.total_amount
    from public.bookings b
    where b.status = 'done'
      and b.start_at < p_end_exclusive
      and (p_booking_type is null or b.booking_type = p_booking_type)
  ), customer_totals as (
    select
      c.customer_id,
      max(c.start_at) as last_booking_at,
      count(*) as booking_count,
      sum(c.total_amount) as total_spend
    from completed c
    group by c.customer_id
  ), customer_pets as (
    select pet_ids.customer_id,
      string_agg(distinct p.name || ' (' || p.species || ')', ', ' order by p.name || ' (' || p.species || ')') as pet_summary
    from (
      select customer_id, pet_id as pet_id from completed
      union all
      select customer_id, secondary_pet_id from completed where secondary_pet_id is not null
      union all
      select customer_id, third_pet_id from completed where third_pet_id is not null
      union all
      select customer_id, fourth_pet_id from completed where fourth_pet_id is not null
      union all
      select customer_id, fifth_pet_id from completed where fifth_pet_id is not null
    ) pet_ids
    join public.pets p on p.id = pet_ids.pet_id
    group by pet_ids.customer_id
  )
  select
    ct.customer_id,
    c.full_name,
    c.phone,
    c.facebook_name,
    c.created_at,
    ct.last_booking_at,
    ct.booking_count,
    ct.total_spend,
    coalesce(cp.pet_summary, '-')
  from customer_totals ct
  join public.customers c on c.id = ct.customer_id
  left join customer_pets cp on cp.customer_id = ct.customer_id;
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
  left join public.rooms r on r.id = b.room_id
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

create or replace function public.create_booking_five_pets(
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
  p_fifth_pet_id uuid default null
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
  room_capacity integer;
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
  if p_booking_type = 'hotel' then
    select r.max_pets into room_capacity from public.rooms r where r.id = p_room_id and r.is_active = true;
    if room_capacity is null or room_capacity < selected_pet_count then
      raise exception 'Selected room is unavailable or has insufficient capacity';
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
    start_at, end_at, total_amount, note, created_by
  ) values (
    booking_number, p_booking_type, p_customer_id, p_pet_id, p_secondary_pet_id, p_third_pet_id, p_fourth_pet_id, p_fifth_pet_id, p_room_id,
    p_start_at, p_end_at, p_total_amount, p_note, p_actor_user_id
  ) returning id into booking_id;

  insert into public.booking_items (booking_id, service_id, qty, unit_price, duration_minutes, note)
  select booking_id, item.service_id, item.qty, item.unit_price, item.duration_minutes, item.note
  from jsonb_to_recordset(coalesce(p_items, '[]'::jsonb)) as item(
    service_id uuid, qty integer, unit_price numeric, duration_minutes integer, note text
  );
  return booking_id;
end;
$$;
revoke all on function public.create_booking_five_pets(public.booking_type, uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text, uuid, jsonb, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.create_booking_five_pets(public.booking_type, uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text, uuid, jsonb, uuid, uuid, uuid) to service_role;

-- Enforce ownership, distinct pets and room capacity on both creation and edits.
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
  if new.booking_type = 'hotel' and not exists (
    select 1 from public.rooms where id = new.room_id and is_active and max_pets >= cardinality(selected_ids)
  ) then
    raise exception 'Selected room is unavailable or has insufficient capacity';
  end if;
  return new;
end;
$$;
drop trigger if exists validate_booking_pets on public.bookings;
create trigger validate_booking_pets before insert or update of customer_id, pet_id, secondary_pet_id, third_pet_id, fourth_pet_id, fifth_pet_id, room_id, booking_type
on public.bookings for each row execute function public.validate_booking_pets();
notify pgrst, 'reload schema';
commit;
