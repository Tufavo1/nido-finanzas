-- Conversión y reversión de gastos personales. Cada RPC confirma todos sus cambios en una sola transacción.
CREATE TABLE IF NOT EXISTS public.expense_debt_conversions (
    request_uuid uuid NOT NULL,
    actor_user_id uuid NOT NULL,
    household_id uuid NOT NULL,
    source_expense_id uuid NOT NULL,
    target_debt_id uuid,
    create_new_debt boolean NOT NULL,
    request_fingerprint text NOT NULL,
    state text NOT NULL,
    resulting_payment_id uuid,
    created_debt_id uuid,
    conflict_code text,
    expense_snapshot jsonb,
    created_debt_snapshot jsonb,
    undo_request_uuid uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    undone_at timestamp with time zone,
    CONSTRAINT expense_debt_conversions_state_check CHECK (state in ('committed', 'undone', 'conflict')),
    CONSTRAINT expense_debt_conversions_pkey PRIMARY KEY (request_uuid),
    CONSTRAINT expense_debt_conversions_undo_request_uuid_key UNIQUE (undo_request_uuid),
    CONSTRAINT expense_debt_conversions_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
    CONSTRAINT expense_debt_conversions_household_id_fkey FOREIGN KEY (household_id) REFERENCES public.households(id) ON DELETE CASCADE
);

COMMENT ON TABLE public.expense_debt_conversions IS 'Registro privado. Copias para deshacer durante 30 días; el resultado se conserva hasta borrar la cuenta o el hogar.';

CREATE INDEX IF NOT EXISTS expense_debt_actor_recent ON public.expense_debt_conversions USING btree (actor_user_id, household_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS expense_debt_one_committed ON public.expense_debt_conversions USING btree (source_expense_id) WHERE (state = 'committed'::text);

ALTER TABLE public.expense_debt_conversions ENABLE ROW LEVEL SECURITY;

revoke all on table public.expense_debt_conversions from public, anon, authenticated;
grant all on table public.expense_debt_conversions to service_role;

CREATE OR REPLACE FUNCTION public.expense_debt_result(c public.expense_debt_conversions)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  select jsonb_build_object(
    'request_uuid', c.request_uuid, 'source_expense_id', c.source_expense_id,
    'state', c.state, 'payment_id', c.resulting_payment_id, 'debt_id', c.target_debt_id,
    'conflict_code', c.conflict_code, 'created_at', c.created_at,
    'can_undo', c.state = 'committed' and c.expense_snapshot is not null and c.created_at > now() - interval '30 days'
  )
$function$;
CREATE OR REPLACE FUNCTION public.convert_expense_to_debt(p_request_uuid uuid, p_expense_id uuid, p_debt_id uuid DEFAULT NULL::uuid, p_new_name text DEFAULT NULL::text, p_new_balance bigint DEFAULT NULL::bigint, p_share_payment boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  actor uuid := auth.uid();
  home uuid;
  e public.expenses%rowtype;
  d public.debts%rowtype;
  c public.expense_debt_conversions%rowtype;
  payment uuid;
  debt_name text := nullif(btrim(p_new_name), '');
  fingerprint text;
begin
  select m.household_id into home from public.members m
    where m.user_id = actor and m.left_at is null for share;
  if not found then raise exception 'Movimiento no disponible' using errcode = '42501'; end if;
  if p_request_uuid is null or p_expense_id is null or p_share_payment is null
     or (p_debt_id is null and (debt_name is null or char_length(debt_name) > 60
         or p_new_balance is null or p_new_balance < 1 or p_new_balance >= 10000000000))
     or (p_debt_id is not null and (p_new_name is not null or p_new_balance is not null)) then
    raise exception 'Destino no válido' using errcode = '22023';
  end if;
  fingerprint := encode(sha256(convert_to(jsonb_build_array(
    p_expense_id, p_debt_id, debt_name, p_new_balance, p_share_payment
  )::text, 'UTF8')), 'hex');
  perform pg_advisory_xact_lock(hashtextextended('contigo:conversion-request:' || p_request_uuid, 0));
  perform pg_advisory_xact_lock(hashtextextended('contigo:conversion-expense:' || p_expense_id, 0));

  select * into c from public.expense_debt_conversions where request_uuid = p_request_uuid;
  if found then
    if c.actor_user_id <> actor or c.household_id <> home then
      raise exception 'Movimiento no disponible' using errcode = '42501';
    end if;
    if c.request_fingerprint <> fingerprint then
      return jsonb_build_object('state', 'conflict', 'conflict_code', 'request_mismatch');
    end if;
    return public.expense_debt_result(c);
  end if;

  select * into c from public.expense_debt_conversions where source_expense_id = p_expense_id and state = 'committed';
  if found then
    if c.actor_user_id <> actor or c.household_id <> home then
      raise exception 'Movimiento no disponible' using errcode = '42501';
    end if;
    insert into public.expense_debt_conversions
      (request_uuid, actor_user_id, household_id, source_expense_id, target_debt_id, create_new_debt, request_fingerprint, state, conflict_code)
      values (p_request_uuid, actor, home, p_expense_id, p_debt_id, p_debt_id is null, fingerprint, 'conflict', 'already_converted')
      returning * into c;
    return public.expense_debt_result(c);
  end if;

  select * into e from public.expenses
    where id = p_expense_id and household_id = home and created_by = actor and paid_by = actor and not shared
    for update;
  if not found then raise exception 'Movimiento no disponible' using errcode = '42501'; end if;

  if p_debt_id is null then
    insert into public.debts (household_id, name, original_amount, kind, owner_id)
      values (home, debt_name, p_new_balance, 'tarjeta', case when p_share_payment then null else actor end)
      returning * into d;
  else
    select * into d from public.debts where id = p_debt_id and household_id = home and not archived
      and (owner_id = actor or owner_id is null) for share;
    if not found then raise exception 'Destino no disponible' using errcode = '42501'; end if;
    if (d.owner_id is null) <> p_share_payment then
      insert into public.expense_debt_conversions
        (request_uuid, actor_user_id, household_id, source_expense_id, target_debt_id, create_new_debt, request_fingerprint, state, conflict_code)
        values (p_request_uuid, actor, home, p_expense_id, d.id, false, fingerprint, 'conflict', 'visibility_changed')
        returning * into c;
      return public.expense_debt_result(c);
    end if;
  end if;
  insert into public.debt_payments (household_id, debt_id, amount, paid_by, paid_on)
    values (home, d.id, e.amount, actor, e.spent_on) returning id into payment;
  if payment is null then raise exception 'No se registró el pago'; end if;
  delete from public.expenses where id = e.id;
  if not found then raise exception 'No se retiró el gasto original'; end if;

  insert into public.expense_debt_conversions
    (request_uuid, actor_user_id, household_id, source_expense_id, target_debt_id, create_new_debt,
     request_fingerprint, state, resulting_payment_id, created_debt_id, expense_snapshot, created_debt_snapshot)
    values (p_request_uuid, actor, home, e.id, d.id, p_debt_id is null, fingerprint, 'committed', payment,
      case when p_debt_id is null then d.id end, to_jsonb(e), case when p_debt_id is null then to_jsonb(d) end)
    returning * into c;
  return public.expense_debt_result(c);
end;
$function$;
CREATE OR REPLACE FUNCTION public.expense_debt_conversion_status(p_request_uuid uuid DEFAULT NULL::uuid)
 RETURNS SETOF jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  select public.expense_debt_result(c)
  from public.expense_debt_conversions c
  where c.actor_user_id = auth.uid() and public.is_member(c.household_id)
    and (c.request_uuid = p_request_uuid or (p_request_uuid is null
      and c.state in ('committed', 'undone') and c.created_at > now() - interval '30 days'))
  order by c.created_at desc
  limit 20
$function$;
CREATE OR REPLACE FUNCTION public.housekeeping()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  deleted int;
begin
  delete from public.invite_attempts where at < now() - interval '1 day';
  get diagnostics deleted = row_count;
  update public.expense_debt_conversions set expense_snapshot = null, created_debt_snapshot = null
    where expense_snapshot is not null and created_at <= now() - interval '30 days';
  return deleted;
end;
$function$;
CREATE OR REPLACE FUNCTION public.undo_expense_to_debt(p_request_uuid uuid, p_undo_request_uuid uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  actor uuid := auth.uid();
  home uuid;
  c public.expense_debt_conversions%rowtype;
  e public.expenses%rowtype;
  d public.debts%rowtype;
  p public.debt_payments%rowtype;
begin
  select m.household_id into home from public.members m
    where m.user_id = actor and m.left_at is null for share;
  if not found then raise exception 'Movimiento no disponible' using errcode = '42501'; end if;
  if p_request_uuid is null or p_undo_request_uuid is null then
    raise exception 'Solicitud no válida' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('contigo:conversion-request:' || p_request_uuid, 0));
  select * into c from public.expense_debt_conversions
    where request_uuid = p_request_uuid and actor_user_id = actor and household_id = home;
  if not found then raise exception 'Movimiento no disponible' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('contigo:conversion-undo:' || p_undo_request_uuid, 0));
  perform pg_advisory_xact_lock(hashtextextended('contigo:conversion-expense:' || c.source_expense_id, 0));
  select * into c from public.expense_debt_conversions where request_uuid = p_request_uuid for update;

  if c.state = 'undone' and c.undo_request_uuid = p_undo_request_uuid then
    return public.expense_debt_result(c);
  end if;
  if c.state <> 'committed' or exists (
    select 1 from public.expense_debt_conversions where undo_request_uuid = p_undo_request_uuid
  ) then
    return jsonb_build_object('state', 'conflict', 'conflict_code', 'undo_mismatch');
  end if;
  if c.expense_snapshot is null or c.created_at <= now() - interval '30 days' then
    return jsonb_build_object('state', 'conflict', 'conflict_code', 'undo_expired');
  end if;

  e := jsonb_populate_record(null::public.expenses, c.expense_snapshot);
  -- Bloquear la deuda antes que el pago evita carreras con borrados en cascada.
  select * into d from public.debts where id = c.target_debt_id and household_id = home
    and (owner_id is null or owner_id = actor) for update;
  if not found then return jsonb_build_object('state', 'conflict', 'conflict_code', 'destination_changed'); end if;
  select * into p from public.debt_payments where id = c.resulting_payment_id for update;
  if not found or p.household_id <> home or p.debt_id <> d.id or p.paid_by <> actor
      or p.amount <> e.amount or p.paid_on <> e.spent_on then
    return jsonb_build_object('state', 'conflict', 'conflict_code', 'payment_changed');
  end if;
  perform 1 from public.categories where id = e.category_id and household_id = home for key share;
  if not found then return jsonb_build_object('state', 'conflict', 'conflict_code', 'expense_links_changed'); end if;
  if e.recurring_id is not null then
    perform 1 from public.recurring_expenses where id = e.recurring_id and household_id = home for key share;
    if not found then return jsonb_build_object('state', 'conflict', 'conflict_code', 'expense_links_changed'); end if;
  end if;
  if e.card_debt_id is not null then
    perform 1 from public.debts where id = e.card_debt_id and household_id = home and kind = 'tarjeta'
      and (owner_id is null or owner_id = actor) for share;
    if not found then return jsonb_build_object('state', 'conflict', 'conflict_code', 'expense_links_changed'); end if;
  end if;
  if exists (select 1 from public.expenses where id = e.id) then
    return jsonb_build_object('state', 'conflict', 'conflict_code', 'expense_exists');
  end if;

  insert into public.expenses
    (id, household_id, category_id, amount, paid_by, shared, note, spent_on, created_by, created_at,
     recurring_id, notified_at, payment_method, card_debt_id)
  values (e.id, e.household_id, e.category_id, e.amount, e.paid_by, e.shared, e.note, e.spent_on, e.created_by, e.created_at,
    e.recurring_id, e.notified_at, e.payment_method, e.card_debt_id);
  if not found then raise exception 'No se restauró el gasto'; end if;
  delete from public.debt_payments where id = p.id;
  if not found then raise exception 'No se retiró el pago'; end if;
  if c.created_debt_id = d.id and c.created_debt_snapshot = to_jsonb(d)
      and not exists (select 1 from public.debt_payments where debt_id = d.id)
      and not exists (select 1 from public.expenses where card_debt_id = d.id)
      and not exists (select 1 from public.expense_debt_conversions x
        where x.request_uuid <> c.request_uuid and x.state = 'committed'
          and x.expense_snapshot ->> 'card_debt_id' = d.id::text) then
    delete from public.debts where id = d.id;
  end if;
  update public.expense_debt_conversions set state = 'undone', undone_at = now(),
    undo_request_uuid = p_undo_request_uuid, expense_snapshot = null, created_debt_snapshot = null
    where request_uuid = p_request_uuid returning * into c;
  return public.expense_debt_result(c);
end;
$function$;

revoke all on function public.expense_debt_result(public.expense_debt_conversions) from public, anon, authenticated;
revoke all on function public.convert_expense_to_debt(uuid, uuid, uuid, text, bigint, boolean) from public, anon, authenticated;
revoke all on function public.undo_expense_to_debt(uuid, uuid) from public, anon, authenticated;
revoke all on function public.expense_debt_conversion_status(uuid) from public, anon, authenticated;
grant execute on function public.convert_expense_to_debt(uuid, uuid, uuid, text, bigint, boolean) to authenticated;
grant execute on function public.undo_expense_to_debt(uuid, uuid) to authenticated;
grant execute on function public.expense_debt_conversion_status(uuid) to authenticated;
revoke all on function public.housekeeping() from public, anon, authenticated;
