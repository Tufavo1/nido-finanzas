-- Solo base local desechable. Todos los datos y el disparador se revierten al final.
begin;
insert into auth.users (id,aud,role,email) values
 ('10000000-0000-4000-8000-000000000001','authenticated','authenticated','conversion-a@example.invalid'),
 ('10000000-0000-4000-8000-000000000002','authenticated','authenticated','conversion-b@example.invalid');
insert into public.households(id,name) values ('10000000-0000-4000-8000-000000000003','QA conversión');
insert into public.members(household_id,user_id,display_name) values
 ('10000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000001','A'),
 ('10000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000002','B');
insert into public.categories(id,household_id,name) values
 ('10000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000003','QA');
insert into public.debts(id,household_id,name,original_amount,kind,owner_id) values
 ('10000000-0000-4000-8000-000000000005','10000000-0000-4000-8000-000000000003','QA',100000,'tarjeta','10000000-0000-4000-8000-000000000001');
insert into public.expenses(id,household_id,category_id,amount,paid_by,created_by,shared,note)
select id::uuid,'10000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000004',30000,
 '10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',false,note
from (values ('10000000-0000-4000-8000-000000000006','QA normal'),
 ('10000000-0000-4000-8000-000000000007','QA rollback')) t(id,note);
create function public.qa_conversion_failure() returns trigger language plpgsql as $$
begin
  if old.note = 'QA rollback' then raise exception 'Fallo sintético después de insertar el pago' using errcode='P0001'; end if;
  return old;
end $$;
create trigger qa_conversion_failure before delete on public.expenses
for each row execute function public.qa_conversion_failure();
create function public.qa_undo_failure() returns trigger language plpgsql as $$
begin
  if current_setting('contigo.qa_fail_undo', true) = 'on' then
    raise exception 'Fallo sintético después de restaurar el gasto' using errcode='P0001';
  end if;
  return old;
end $$;
create trigger qa_undo_failure before delete on public.debt_payments
for each row execute function public.qa_undo_failure();

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000002',true);
do $$
begin
  begin
    perform public.convert_expense_to_debt('10000000-0000-4000-8000-000000000008','10000000-0000-4000-8000-000000000006','10000000-0000-4000-8000-000000000005');
    raise exception 'Un tercero convirtió un gasto ajeno';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.expense_debt_conversions;
    raise exception 'Tabla privada expuesta';
  exception when insufficient_privilege then null;
  end;
end $$;

select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',true);
do $$
declare
  result jsonb;
  retry jsonb;
  uuid_test uuid := '10000000-0000-4000-8000-000000000011';
  good uuid := '10000000-0000-4000-8000-000000000006';
  bad uuid := '10000000-0000-4000-8000-000000000007';
  request uuid := '10000000-0000-4000-8000-000000000008';
  target uuid := '10000000-0000-4000-8000-000000000005';
  home uuid := '10000000-0000-4000-8000-000000000003';
  category uuid := '10000000-0000-4000-8000-000000000004';
begin
  begin
    perform public.convert_expense_to_debt('10000000-0000-4000-8000-000000000009',bad,null,'QA nueva se revierte',30000);
    raise exception 'No se forzó el rollback';
  exception when raise_exception then
    if sqlerrm <> 'Fallo sintético después de insertar el pago' then raise; end if;
  end;
  assert exists(select from public.expenses where id=bad);
  assert not exists(select from public.debt_payments where household_id=home);
  assert (select count(*) from public.debts where household_id=home)=1;
  assert not exists(select from public.expense_debt_conversion_status('10000000-0000-4000-8000-000000000009'));
  raise notice 'QA_CONVERSION_ROLLBACK_OK';

  result := public.convert_expense_to_debt(request,good,target);
  retry := public.convert_expense_to_debt(request,good,target);
  assert result->>'state'='committed' and retry=result;
  assert not exists(select from public.expenses where id=good);
  assert (select count(*) from public.debt_payments where household_id=home and id=(result->>'payment_id')::uuid and amount=30000)=1;
  assert public.convert_expense_to_debt('10000000-0000-4000-8000-000000000010',good,target)->>'conflict_code'='already_converted';
  perform set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000002',true);
  assert not exists(select from public.expense_debt_conversion_status(request));
  perform set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',true);
  perform set_config('contigo.qa_fail_undo','on',true);
  begin
    perform public.undo_expense_to_debt(request,'10000000-0000-4000-8000-000000000012');
    raise exception 'No se forzó el rollback de la reversión';
  exception when raise_exception then
    if sqlerrm <> 'Fallo sintético después de restaurar el gasto' then raise; end if;
  end;
  assert not exists(select from public.expenses where id=good);
  assert exists(select from public.debt_payments where id=(result->>'payment_id')::uuid);
  assert exists(select from public.expense_debt_conversion_status(request) as s(value) where value->>'state'='committed');
  perform set_config('contigo.qa_fail_undo','off',true);
  raise notice 'QA_REVERSIÓN_ROLLBACK_OK';
  retry := public.undo_expense_to_debt(request,'10000000-0000-4000-8000-000000000012');
  assert retry->>'state'='undone' and public.undo_expense_to_debt(request,'10000000-0000-4000-8000-000000000012')=retry;
  assert public.convert_expense_to_debt(request,good,target)->>'state'='undone';
  assert exists(select from public.expenses where id=good);
  assert not exists(select from public.debt_payments where household_id=home);
  raise notice 'QA_CONVERSION_ATOMICA_IDEMPOTENTE_OK';

  insert into public.expenses(id,household_id,category_id,amount,paid_by,shared)
    values(uuid_test,home,category,30000,auth.uid(),false);
  begin
    insert into public.expenses(id,household_id,category_id,amount,paid_by,shared)
      values(uuid_test,home,category,30000,auth.uid(),false);
    raise exception 'UUID duplicado aceptado';
  exception when unique_violation then null;
  end;
  assert (select count(*) from public.expenses where id=uuid_test)=1;
  raise notice 'QA_UUID_SQLSTATE_23505_COUNT_1';
end $$;
reset role;
rollback;
