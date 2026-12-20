-- MarmitaFlow · 0009 · cozinha (Fase 4)
-- I2: a cozinha nunca vê pedido não pago. Ela não lê a tabela orders: só a consulta kitchen_queue, que traz
-- apenas pedidos Confirmado, Em preparação e Pronto, com nome do cliente e observações, sem telefone nem endereço
-- (nota 5 da matriz de permissões). Os marcos de produção ficam em kitchen_events e dão os tempos de preparo.

create table public.kitchen_events (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null,
  order_id uuid not null,
  type text not null check (type in ('received','started','ready','delay_flagged')),
  user_id uuid references public.users(id) on delete restrict,
  note text check (note is null or length(note) <= 300),
  at timestamptz not null default clock_timestamp(),
  foreign key (tenant_id, branch_id) references public.branches (tenant_id, id),
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id)
);
create index kitchen_events_order on public.kitchen_events (tenant_id, order_id, at);
create index kitchen_events_branch on public.kitchen_events (tenant_id, branch_id, at desc);
select app.make_append_only('public.kitchen_events');

create function app.kitchen_mark(p_tenant uuid, p_order uuid, p_type text, p_note text default null) returns void
language sql security definer set search_path = '' as $$
  insert into public.kitchen_events (tenant_id, branch_id, order_id, type, user_id, note)
  select o.tenant_id, o.branch_id, o.id, p_type, auth.uid(), p_note from public.orders o where o.tenant_id = p_tenant and o.id = p_order
$$;

create function app.hook_kitchen_received(p_tenant uuid, p_order uuid) returns void language sql security definer set search_path = '' as $$
  select app.kitchen_mark(p_tenant, p_order, 'received') $$;
create function app.hook_kitchen_started(p_tenant uuid, p_order uuid) returns void language sql security definer set search_path = '' as $$
  select app.kitchen_mark(p_tenant, p_order, 'started') $$;
-- «Pronto» só marca a primeira vez: o retorno T9 (entrega que voltou) não gera outro marco nem distorce o tempo de preparo.
create function app.hook_kitchen_ready(p_tenant uuid, p_order uuid) returns void language sql security definer set search_path = '' as $$
  select app.kitchen_mark(p_tenant, p_order, 'ready')
   where not exists (select 1 from public.kitchen_events k where k.tenant_id = p_tenant and k.order_id = p_order and k.type = 'ready') $$;

insert into app.hooks (event, seq, fn) values
 ('order.confirmed', 20, 'app.hook_kitchen_received(uuid, uuid)'::regprocedure::regproc),
 ('order.preparing', 20, 'app.hook_kitchen_started(uuid, uuid)'::regprocedure::regproc),
 ('order.ready',     20, 'app.hook_kitchen_ready(uuid, uuid)'::regprocedure::regproc);

-- Rótulo de «Pronto» por modalidade (seção 6.1 do documento da Fase 0).
create function app.order_label(p_status text, p_modality text) returns text language sql immutable as $$
  select case p_status
    when 'pending_payment' then 'Aguardando pagamento'
    when 'paid' then 'Pagamento confirmado'
    when 'confirmed' then 'Pedido confirmado'
    when 'preparing' then 'Em preparo'
    when 'ready' then case p_modality when 'delivery' then 'Aguardando entregador' when 'pickup' then 'Aguardando retirada' else 'Pronto para servir' end
    when 'out_for_delivery' then 'Saiu para entrega'
    when 'completed' then case p_modality when 'delivery' then 'Entregue' when 'pickup' then 'Retirado' else 'Servido' end
    when 'cancelled' then 'Cancelado'
  end
$$;

-- A fila da cozinha (I2). Não passa telefone, endereço, e-mail nem valores.
create function public.kitchen_queue(p_tenant uuid, p_branch uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.tenant_settings;
begin
  if not app.has_permission(p_tenant, p_branch, 'kitchen.read') then perform app.fail('forbidden'); end if;
  select * into s from public.tenant_settings where tenant_id = p_tenant;
  return coalesce((
    select jsonb_agg(q order by q ->> 'sort_at') from (
      select jsonb_build_object(
        'order_id', o.id, 'display_number', o.display_number, 'branch_id', o.branch_id, 'modality', o.modality, 'status', o.status,
        'label', app.order_label(o.status, o.modality), 'confirmed_at', o.confirmed_at, 'promised_at', o.promised_at,
        'sort_at', coalesce(o.promised_at, o.confirmed_at),
        'late', o.promised_at is not null and o.promised_at + make_interval(mins => s.late_threshold_min) < now(),
        'customer_name', o.customer_snapshot ->> 'name', 'notes', o.notes,
        'delay_flagged', exists (select 1 from public.kitchen_events k where k.tenant_id = o.tenant_id and k.order_id = o.id and k.type = 'delay_flagged'),
        'items', (select coalesce(jsonb_agg(jsonb_build_object('name', i.name_snapshot, 'quantity', i.quantity, 'notes', i.notes,
                    'options', (select coalesce(jsonb_agg(jsonb_build_object('group', x.group_name_snapshot, 'name', x.option_name_snapshot)
                                                          order by x.group_name_snapshot, x.option_name_snapshot), '[]'::jsonb)
                                  from public.order_item_options x where x.tenant_id = i.tenant_id and x.order_item_id = i.id))
                    order by i.name_snapshot), '[]'::jsonb)
                    from public.order_items i where i.tenant_id = o.tenant_id and i.order_id = o.id)) as q
        from public.orders o
       where o.tenant_id = p_tenant and o.status in ('confirmed','preparing','ready')
         and (p_branch is null or o.branch_id = p_branch)
         and app.has_permission(o.tenant_id, o.branch_id, 'kitchen.read')
    ) t), '[]'::jsonb);
end $$;

create function public.flag_order_delay(p_tenant uuid, p_order uuid, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  select * into o from public.orders where tenant_id = p_tenant and id = p_order;
  if not found then perform app.fail('order_not_found'); end if;
  if not app.can_write(p_tenant, o.branch_id, 'kitchen.update') then perform app.fail('forbidden'); end if;
  if o.status not in ('confirmed','preparing') then perform app.fail('invalid_transition', jsonb_build_object('status', o.status)); end if;
  perform app.kitchen_mark(p_tenant, p_order, 'delay_flagged', left(p_note, 300));
end $$;

-- O aviso «vai atrasar» da cozinha chega ao cliente no acompanhamento do pedido (a mesma consulta do 0008, com a chave `delay`).
-- Só o horário do aviso sai daqui: a observação interna da cozinha (kitchen_events.note) nunca vai para o cliente, e o aviso só vale
-- enquanto o pedido está em confirmado ou em preparo (depois de pronto, o atraso já não importa).
create or replace function public.track_order(p_public_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare o public.orders;
begin
  select * into o from public.orders where public_token = p_public_token;
  if not found then return null; end if;
  return jsonb_build_object(
    'number', o.display_number, 'status', o.status, 'modality', o.modality, 'created_at', o.created_at, 'promised_at', o.promised_at,
    'subtotal_cents', o.subtotal_cents, 'discount_cents', o.discount_cents, 'delivery_fee_cents', o.delivery_fee_cents, 'total_cents', o.total_cents,
    'store', (select jsonb_build_object('name', t.name, 'slug', t.slug, 'phone', s.contact_phone)
                from public.tenants t join public.tenant_settings s on s.tenant_id = t.id where t.id = o.tenant_id),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('name', i.name_snapshot, 'quantity', i.quantity, 'notes', i.notes, 'line_total_cents', i.line_total_cents,
                'options', (select coalesce(jsonb_agg(x.option_name_snapshot order by x.option_name_snapshot), '[]'::jsonb)
                              from public.order_item_options x where x.tenant_id = i.tenant_id and x.order_item_id = i.id)) order by i.name_snapshot), '[]'::jsonb)
                from public.order_items i where i.tenant_id = o.tenant_id and i.order_id = o.id),
    'timeline', (select coalesce(jsonb_agg(jsonb_build_object('status', h.to_status, 'at', h.created_at) order by h.created_at), '[]'::jsonb)
                   from public.order_status_history h where h.tenant_id = o.tenant_id and h.order_id = o.id),
    'payment', (select jsonb_build_object('status', p.status, 'method', p.method, 'expires_at', p.expires_at,
                  'provider_data', case when p.status = 'pending' then p.provider_data else '{}'::jsonb end)
                  from public.payments p where p.tenant_id = o.tenant_id and p.order_id = o.id order by p.created_at desc limit 1),
    'refund', (select jsonb_build_object('status', r.status, 'amount_cents', r.amount_cents)
                 from public.refunds r where r.tenant_id = o.tenant_id and r.order_id = o.id order by r.created_at desc limit 1),
    'delay', case when o.status in ('confirmed','preparing') then
                (select jsonb_build_object('flagged_at', max(k.at)) from public.kitchen_events k
                  where k.tenant_id = o.tenant_id and k.order_id = o.id and k.type = 'delay_flagged' having count(*) > 0) end,
    'cancel_allowed', o.status in ('pending_payment','paid','confirmed'));
end $$;

-- Tempo de preparo (do início ao pronto) a partir dos marcos.
create function public.kitchen_prep_stats(p_tenant uuid, p_from date, p_to date, p_branch uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_tz text; v record;
begin
  if not app.has_permission(p_tenant, p_branch, 'reports.read') then perform app.fail('forbidden'); end if;
  select timezone into v_tz from public.tenants where id = p_tenant;
  select count(*)::int as n,
         round(avg(extract(epoch from (fim.at - ini.at)) / 60)::numeric, 1) as avg_min,
         round((percentile_cont(0.9) within group (order by extract(epoch from (fim.at - ini.at)) / 60))::numeric, 1) as p90_min
    into v
    from public.kitchen_events ini
    join public.kitchen_events fim on fim.tenant_id = ini.tenant_id and fim.order_id = ini.order_id and fim.type = 'ready'
   where ini.tenant_id = p_tenant and ini.type = 'started' and (p_branch is null or ini.branch_id = p_branch)
     and (ini.at at time zone v_tz)::date between p_from and p_to
     and app.has_permission(ini.tenant_id, ini.branch_id, 'reports.read');
  return jsonb_build_object('orders', v.n, 'avg_minutes', v.avg_min, 'p90_minutes', v.p90_min);
end $$;

alter table public.kitchen_events enable row level security;
create policy kitchen_events_read on public.kitchen_events for select to authenticated
  using (app.has_permission(tenant_id, branch_id, 'kitchen.read'));

-- Tempo real: a cozinha escuta kitchen_events (não tem acesso à tabela de pedidos); o painel escuta orders.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.orders, public.kitchen_events;
  end if;
end $$;

grant select on public.kitchen_events to authenticated;
grant execute on function public.kitchen_queue(uuid, uuid), public.flag_order_delay(uuid, uuid, text),
  public.kitchen_prep_stats(uuid, date, date, uuid) to authenticated;
