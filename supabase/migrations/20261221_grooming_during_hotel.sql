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
      where b.booking_type = 'grooming' and (p_pet_id = any(array[b.pet_id, b.secondary_pet_id, b.third_pet_id, b.fourth_pet_id, b.fifth_pet_id]))
        and b.status in ('pending', 'confirmed', 'in_progress')
        and tstzrange(b.start_at, b.end_at, '[)') && tstzrange(p_start_at, p_end_at, '[)')
        and (p_exclude_booking_id is null or b.id <> p_exclude_booking_id)
    ) as has_conflict
  )
  select (select has_conflict from same_pet) or ((select active_count from overlapping) >= p_capacity);
$$;
