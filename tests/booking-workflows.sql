-- Run in an isolated test database after migrations.
begin;
do $$
declare
  owner_id uuid;
  first_pet uuid;
  second_pet uuid;
  r1 uuid;
  r2 uuid;
  hotel uuid;
  grooming uuid;
  sheet jsonb;
begin
  insert into customers(full_name) values ('test-' || gen_random_uuid()) returning id into owner_id;
  begin
    insert into customers(full_name) select full_name from customers where id=owner_id;
    raise exception 'Duplicate phone-free customer';
  exception when unique_violation then null; end;
  insert into pets(customer_id,name,species) values(owner_id,'ชีโม่','cat') returning id into first_pet;
  insert into pets(customer_id,name,species) values(owner_id,'ปีโป้','cat') returning id into second_pet;
  insert into rooms(code,name,nightly_rate) values(gen_random_uuid()::text,'1',450) returning id into r1;
  insert into rooms(code,name,nightly_rate) values(gen_random_uuid()::text,'2',450) returning id into r2;
  begin
    perform create_booking_with_rooms('hotel',owner_id,first_pet,second_pet,r1,'2026-12-19','2026-12-22',2400,null,null,p_pet_rooms=>array[r1,r1]);
    raise exception 'Accepted overcapacity';
  exception when raise_exception then
    if sqlerrm <> 'Selected room is unavailable or has insufficient capacity' then raise; end if;
  end;
  hotel := create_booking_with_rooms('hotel',owner_id,first_pet,second_pet,r1,'2026-12-19','2026-12-22',2400,null,null,p_pet_rooms=>array[r1,r2]);
  if exists(select 1 from get_available_rooms('2026-12-20','2026-12-21') where room_id in (r1,r2)) then raise exception 'Room still available'; end if;
  if not exists (select 1 from get_daily_schedule('2026-12-20') where booking_id=hotel and room_name like '%, %') then raise exception 'Missing rooms'; end if;
  begin
    perform create_booking_with_rooms('hotel',owner_id,second_pet,null,r2,'2026-12-20','2026-12-21',450,null,null);
    raise exception 'Second room double booked';
  exception when exclusion_violation then null; end;
  grooming := create_booking_with_rooms('grooming',owner_id,first_pet,second_pet,null,'2026-12-20 10:00','2026-12-20 11:00',1000,null,null);
  if not check_grooming_conflict(second_pet,'2026-12-20 10:00','2026-12-20 11:00') then raise exception 'Missing conflict'; end if;
  insert into booking_payments(booking_id,amount) values(grooming,200);
  perform sync_booking_income_transaction_atomic(grooming,'grooming','test',owner_id,200,'cash',null,'2025-01-01');
  select jsonb_build_array(jsonb_build_object('id',id,'updated',updated_at,'paid',200,'total',1000,'pets',
    jsonb_build_array(jsonb_build_object('petId',first_pet,'amount',500,'weight',4.5),jsonb_build_object('petId',second_pet,'amount',500))))
    into sheet from bookings where id=grooming;
  begin
    perform settle_grooming_sheet(sheet || sheet,null,'2025-01-02','transfer');
    raise exception 'Accepted repeated bill';
  exception when raise_exception then
    if sqlerrm <> 'Stale sheet' then raise; end if;
  end;
  if (select amount from booking_payments where booking_id=grooming) <> 200 then raise exception 'Partial settlement'; end if;
  perform settle_grooming_sheet(sheet,null,'2025-01-02','transfer');
  if (select sum(amount) from cash_transactions where booking_id=grooming and transaction_date='2025-01-02') is distinct from 800::numeric then raise exception 'Wrong balance'; end if;
  if (select weight_kg from pets where id=first_pet) is distinct from 4.5 then raise exception 'Wrong weight'; end if;
  update bookings set status='cancelled' where id=hotel;
  if exists(select 1 from hotel_occupancy where booking_id=hotel) then raise exception 'Room not released'; end if;
end;
$$;
rollback;
