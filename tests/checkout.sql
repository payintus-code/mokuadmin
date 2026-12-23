-- Isolated database only. Simulate a failure after inserting the owner and pets.
begin;
do $$
declare
  owner_id uuid := gen_random_uuid();
  p1 uuid := gen_random_uuid();
  p2 uuid := gen_random_uuid();
  booking uuid;
  hotel uuid;
  room1 uuid;
  room2 uuid;
  draft jsonb := jsonb_build_object('p_booking_type','grooming','p_customer_id',owner_id,'p_pet_id',p1,'p_secondary_pet_id',p2,
    'p_start_at','2025-02-02T10:00Z','p_end_at','2025-02-02T11:00Z','p_total_amount',1000,
    'newOwner',jsonb_build_object('full_name',owner_id::text),
    'newPets',jsonb_build_array(jsonb_build_object('id',p1,'name','one'),jsonb_build_object('id',p2,'name','two','species','dog')));
  deposit jsonb := '{"mode":"create","total":1000,"expectedTotal":1000,"expectedPaid":0,"paid":400,"method":"cash","weights":[3,4.5],"payment_date":"2025-02-01"}';
  finish jsonb := '{"mode":"finish","total":1500,"expectedTotal":1000,"expectedPaid":400,"paid":1500,"method":"transfer","payment_date":"2025-02-03"}';
begin
  begin
    perform create_booking_checkout(draft, deposit || '{"paid":1100}');
    raise exception 'overpayment succeeded';
  exception when raise_exception then
    if sqlerrm not like 'ตรวจยอดจริง%' then raise; end if;
  end;
  if exists(select from customers where id=owner_id) then raise exception 'partial insert'; end if;
  booking := create_booking_checkout(draft,deposit);
  if not exists(select from pets where id=p2 and species='dog' and weight_kg=4.5) then raise exception 'pet mismatch'; end if;
  insert into rooms(code,name,nightly_rate) values(gen_random_uuid()::text,'A',500) returning id into room1;
  insert into rooms(code,name,nightly_rate) values(gen_random_uuid()::text,'B',500) returning id into room2;
  hotel := create_booking_checkout((draft - 'newOwner' - 'newPets') || jsonb_build_object(
    'p_booking_type','hotel','p_room_id',room1,'p_pet_rooms',array[room1,room2],
    'p_start_at','2025-02-02T00:00Z','p_end_at','2025-02-03T00:00Z'),deposit - 'weights');
  perform save_booking_checkout(booking,finish);
  if not exists(select from bookings where id=hotel and total_amount=1000 and pet_rooms=array[room1,room2])
    or not exists(select from booking_payments where booking_id=hotel and amount=400 and status='pending')
    then raise exception 'hotel changed by grooming'; end if;
  begin
    perform create_booking_checkout((draft - 'newOwner' - 'newPets') || '{"worksheet":true}',deposit);
    raise exception 'worksheet created a duplicate';
  exception when raise_exception then
    if sqlerrm not like 'มีคิว Grooming%' then raise; end if;
  end;
  begin
    perform save_booking_checkout(booking,finish);
    raise exception 'stale retry succeeded';
  exception when raise_exception then
    if sqlerrm not like 'คิวหรือยอดรับเปลี่ยน%' then raise; end if;
  end;
  if not exists(select from bookings where id=booking and start_at='2025-02-02T10:00Z' and total_amount=1500 and status='done')
    or not exists(select from booking_payments where booking_id=booking and amount=1500 and status='paid' and receipt_no is not null)
    or not exists(select from cash_transactions where booking_id=booking and transaction_date='2025-02-01' and amount=400 and payment_method='cash')
    or not exists(select from cash_transactions where booking_id=booking and transaction_date='2025-02-03' and amount=1100 and payment_method='transfer')
    or (select count(*) from cash_transactions where booking_id=booking)<>2 then raise exception 'incorrect settlement'; end if;
end;
$$;
rollback;
