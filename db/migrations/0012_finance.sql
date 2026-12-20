-- MarmitaFlow · 0012 · financeiro (Fase 7)
-- Livro-razão de só inclusão: cada pagamento aprovado vira uma venda (+) e, se o provedor cobrou, uma tarifa (−);
-- cada reembolso concluído vira uma saída (−). Erro se corrige com lançamento de ajuste, nunca editando nem apagando.
-- O fechamento de caixa fecha uma janela de tempo por unidade (do fechamento anterior até agora); o que entrar depois
-- cai no próximo fechamento, então nenhum aviso do provedor é bloqueado por um caixa fechado.
-- Para a janela não perder lançamento em trânsito: quem lança pega «compartilhado» no cursor da unidade e quem fecha pega
-- «exclusivo»; o horário do lançamento é lido depois de obter a trava, então nunca fica antes do horário de um fechamento
-- que já terminou.

create table public.finance_cursors (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  branch_id uuid not null,
  last_closing_at timestamptz,
  primary key (tenant_id, branch_id),
  foreign key (tenant_id, branch_id) references public.branches (tenant_id, id)
);
alter table public.finance_cursors enable row level security;     -- sem política e sem concessão: só as funções internas mexem

create function app.branch_cursor() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.finance_cursors (tenant_id, branch_id) values (new.tenant_id, new.id) on conflict do nothing;
  return null;
end $$;
create trigger branches_cursor after insert on public.branches for each row execute function app.branch_cursor();
insert into public.finance_cursors (tenant_id, branch_id) select tenant_id, id from public.branches on conflict do nothing;

create table public.financial_transactions (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null,
  kind text not null check (kind in ('sale','provider_fee','refund','adjustment')),
  amount_cents bigint not null,
  method text check (method is null or method in ('pix','credit_card','debit_card')),
  order_id uuid,
  payment_id uuid,
  refund_id uuid,
  reason text check (reason is null or length(reason) <= 300),
  created_by uuid references public.users(id) on delete restrict,
  occurred_at timestamptz not null,
  local_date date not null,
  unique (tenant_id, id),
  foreign key (tenant_id, branch_id) references public.branches (tenant_id, id),
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id),
  foreign key (tenant_id, payment_id) references public.payments (tenant_id, id),
  foreign key (tenant_id, refund_id) references public.refunds (tenant_id, id),
  check ((kind = 'sale' and amount_cents > 0 and payment_id is not null)
      or (kind = 'provider_fee' and amount_cents < 0 and payment_id is not null)
      or (kind = 'refund' and amount_cents < 0 and refund_id is not null and payment_id is not null)
      or (kind = 'adjustment' and amount_cents <> 0 and abs(amount_cents) <= 1000000000 and length(btrim(coalesce(reason, ''))) >= 5 and created_by is not null))
);
create unique index ledger_sale_once on public.financial_transactions (tenant_id, payment_id) where kind = 'sale';
create unique index ledger_fee_once on public.financial_transactions (tenant_id, payment_id) where kind = 'provider_fee';
create unique index ledger_refund_once on public.financial_transactions (tenant_id, refund_id) where kind = 'refund';
create index ledger_branch_time on public.financial_transactions (tenant_id, branch_id, occurred_at);
create index ledger_day on public.financial_transactions (tenant_id, local_date);
select app.make_append_only('public.financial_transactions');

create table public.cash_closings (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null,
  period_start timestamptz,
  closed_at timestamptz not null,
  gross_cents bigint not null,
  fees_cents bigint not null check (fees_cents >= 0),
  refunds_cents bigint not null check (refunds_cents >= 0),
  adjustments_cents bigint not null,
  net_cents bigint not null,
  orders_count int not null check (orders_count >= 0),
  entries_count int not null check (entries_count > 0),
  by_method jsonb not null default '{}'::jsonb,
  notes text check (notes is null or length(notes) <= 500),
  closed_by uuid not null references public.users(id) on delete restrict,
  unique (tenant_id, id),
  unique (tenant_id, branch_id, closed_at),
  foreign key (tenant_id, branch_id) references public.branches (tenant_id, id),
  check (net_cents = gross_cents - fees_cents - refunds_cents + adjustments_cents),
  check (period_start is null or period_start < closed_at)
);
select app.make_append_only('public.cash_closings');

-- ───────────── lançamentos ─────────────
create function app.ledger_lock(p_tenant uuid, p_branch uuid, p_exclusive boolean default false) returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare v timestamptz;
begin
  insert into public.finance_cursors (tenant_id, branch_id) values (p_tenant, p_branch) on conflict do nothing;
  if p_exclusive then
    select c.last_closing_at into v from public.finance_cursors c where c.tenant_id = p_tenant and c.branch_id = p_branch for update;
  else
    select c.last_closing_at into v from public.finance_cursors c where c.tenant_id = p_tenant and c.branch_id = p_branch for share;
  end if;
  return v;
end $$;

create function app.ledger_add(p_tenant uuid, p_branch uuid, p_kind text, p_amount bigint, p_order uuid, p_payment uuid, p_refund uuid,
                               p_method text, p_reason text default null, p_user uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_tz text; v_at timestamptz; v_id uuid;
begin
  perform app.ledger_lock(p_tenant, p_branch);                           -- primeiro a trava, depois o relógio
  select t.timezone into v_tz from public.tenants t where t.id = p_tenant;
  v_at := clock_timestamp();
  insert into public.financial_transactions (tenant_id, branch_id, kind, amount_cents, method, order_id, payment_id, refund_id, reason, created_by, occurred_at, local_date)
  values (p_tenant, p_branch, p_kind, p_amount, p_method, p_order, p_payment, p_refund, p_reason, p_user, v_at, (v_at at time zone v_tz)::date)
  on conflict do nothing                                                 -- o mesmo pagamento ou reembolso nunca lança duas vezes
  returning id into v_id;
  return v_id;
end $$;

-- A unidade tem que ser do restaurante informado (quem é dono de um restaurante não pode lançar na unidade de outro).
create function app.branch_in_tenant(p_tenant uuid, p_branch uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.branches b where b.tenant_id = p_tenant and b.id = p_branch)
$$;

create function app.hook_ledger_payment(p_tenant uuid, p_payment uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.payments; v_branch uuid;
begin
  select * into p from public.payments where tenant_id = p_tenant and id = p_payment;
  if not found or p.approved_at is null then return; end if;
  select o.branch_id into v_branch from public.orders o where o.tenant_id = p_tenant and o.id = p.order_id;
  perform app.ledger_add(p_tenant, v_branch, 'sale', p.amount_cents, p.order_id, p.id, null, p.method);
  if p.provider_fee_cents > 0 then
    perform app.ledger_add(p_tenant, v_branch, 'provider_fee', -p.provider_fee_cents, p.order_id, p.id, null, p.method);
  end if;
end $$;

create function app.hook_ledger_refund(p_tenant uuid, p_refund uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.refunds; v_branch uuid; v_method text;
begin
  select * into r from public.refunds where tenant_id = p_tenant and id = p_refund;
  if not found or r.status <> 'completed' then return; end if;
  select o.branch_id, p.method into v_branch, v_method from public.orders o join public.payments p on p.tenant_id = o.tenant_id and p.order_id = o.id and p.id = r.payment_id
   where o.tenant_id = p_tenant and o.id = r.order_id;
  perform app.ledger_add(p_tenant, v_branch, 'refund', -r.amount_cents, r.order_id, r.payment_id, r.id, v_method);
end $$;

insert into app.hooks (event, seq, fn) values
 ('payment.approved',      60, 'app.hook_ledger_payment(uuid, uuid)'::regprocedure::regproc),
 ('payment.late_approved', 60, 'app.hook_ledger_payment(uuid, uuid)'::regprocedure::regproc),
 ('refund.completed',      60, 'app.hook_ledger_refund(uuid, uuid)'::regprocedure::regproc);

-- Conserto de rotina: lança o que faltar, sem duplicar. Só a rotina de operação chama.
create function public.finance_backfill(p_tenant uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare r record; v_n int := 0; v_before bigint;
begin
  select count(*) into v_before from public.financial_transactions where tenant_id = p_tenant;
  for r in select p.id from public.payments p where p.tenant_id = p_tenant and p.approved_at is not null order by p.approved_at loop
    perform app.hook_ledger_payment(p_tenant, r.id);
  end loop;
  for r in select f.id from public.refunds f where f.tenant_id = p_tenant and f.status = 'completed' order by f.completed_at loop
    perform app.hook_ledger_refund(p_tenant, r.id);
  end loop;
  select count(*) - v_before into v_n from public.financial_transactions where tenant_id = p_tenant;
  if v_n > 0 then perform app.log_event(p_tenant, 'warn', 'finance', 'ledger_backfill', jsonb_build_object('entries', v_n)); end if;
  return v_n;
end $$;

-- Ajuste manual (compensa erro sem mexer no que já foi lançado). Vai para o caixa aberto da unidade.
create function public.add_ledger_adjustment(p_tenant uuid, p_branch uuid, p_amount_cents bigint, p_reason text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if p_branch is null or not app.branch_in_tenant(p_tenant, p_branch) or not app.can_write(p_tenant, p_branch, 'finance.manage') then perform app.fail('forbidden'); end if;
  if p_amount_cents is null or p_amount_cents = 0 or abs(p_amount_cents) > 1000000000 then perform app.fail('invalid_amount'); end if;
  if length(btrim(coalesce(p_reason, ''))) < 5 then perform app.fail('reason_required'); end if;
  v_id := app.ledger_add(p_tenant, p_branch, 'adjustment', p_amount_cents, null, null, null, null, btrim(p_reason), auth.uid());
  perform app.audit(p_tenant, 'ledger_adjustment', 'financial_transactions', v_id::text, null, jsonb_build_object('amount_cents', p_amount_cents));
  return v_id;
end $$;

-- ───────────── fechamento de caixa ─────────────
create function public.close_cash(p_tenant uuid, p_branch uuid, p_notes text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_prev timestamptz; v_now timestamptz; v record; v_method jsonb; v_id uuid;
begin
  if p_branch is null or not app.branch_in_tenant(p_tenant, p_branch) or not app.can_write(p_tenant, p_branch, 'finance.manage') then perform app.fail('forbidden'); end if;
  v_prev := app.ledger_lock(p_tenant, p_branch, true);                   -- espera lançamentos em andamento terminarem
  v_now := clock_timestamp();
  select coalesce(sum(amount_cents) filter (where kind = 'sale'), 0)::bigint as gross,
         coalesce(-sum(amount_cents) filter (where kind = 'provider_fee'), 0)::bigint as fees,
         coalesce(-sum(amount_cents) filter (where kind = 'refund'), 0)::bigint as refunds,
         coalesce(sum(amount_cents) filter (where kind = 'adjustment'), 0)::bigint as adjustments,
         count(distinct order_id) filter (where kind = 'sale')::int as orders,
         count(*)::int as entries
    into v from public.financial_transactions
   where tenant_id = p_tenant and branch_id = p_branch and (v_prev is null or occurred_at > v_prev) and occurred_at <= v_now;
  if v.entries = 0 then perform app.fail('nothing_to_close'); end if;
  select coalesce(jsonb_object_agg(m.method, jsonb_build_object('gross_cents', m.gross, 'fees_cents', m.fees, 'refunds_cents', m.refunds)), '{}'::jsonb) into v_method
    from (select coalesce(method, 'other') as method,
                 coalesce(sum(amount_cents) filter (where kind = 'sale'), 0)::bigint as gross,
                 coalesce(-sum(amount_cents) filter (where kind = 'provider_fee'), 0)::bigint as fees,
                 coalesce(-sum(amount_cents) filter (where kind = 'refund'), 0)::bigint as refunds
            from public.financial_transactions
           where tenant_id = p_tenant and branch_id = p_branch and kind <> 'adjustment' and (v_prev is null or occurred_at > v_prev) and occurred_at <= v_now
           group by 1) m;
  insert into public.cash_closings (tenant_id, branch_id, period_start, closed_at, gross_cents, fees_cents, refunds_cents, adjustments_cents, net_cents,
                                    orders_count, entries_count, by_method, notes, closed_by)
  values (p_tenant, p_branch, v_prev, v_now, v.gross, v.fees, v.refunds, v.adjustments, v.gross - v.fees - v.refunds + v.adjustments,
          v.orders, v.entries, v_method, left(btrim(p_notes), 500), auth.uid())
  returning id into v_id;
  update public.finance_cursors set last_closing_at = v_now where tenant_id = p_tenant and branch_id = p_branch;
  perform app.audit(p_tenant, 'cash_closed', 'cash_closings', v_id::text, null, jsonb_build_object('net_cents', v.gross - v.fees - v.refunds + v.adjustments));
  return jsonb_build_object('closing_id', v_id, 'period_start', v_prev, 'closed_at', v_now, 'gross_cents', v.gross, 'fees_cents', v.fees,
                            'refunds_cents', v.refunds, 'adjustments_cents', v.adjustments, 'net_cents', v.gross - v.fees - v.refunds + v.adjustments,
                            'orders_count', v.orders, 'by_method', v_method);
end $$;

-- Quanto já entrou desde o último fechamento (prévia do próximo).
create function public.open_cash(p_tenant uuid, p_branch uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_prev timestamptz; v record;
begin
  if p_branch is null or not app.branch_in_tenant(p_tenant, p_branch) or not app.has_permission(p_tenant, p_branch, 'finance.read') then perform app.fail('forbidden'); end if;
  select c.last_closing_at into v_prev from public.finance_cursors c where c.tenant_id = p_tenant and c.branch_id = p_branch;
  select coalesce(sum(amount_cents) filter (where kind = 'sale'), 0)::bigint as gross,
         coalesce(-sum(amount_cents) filter (where kind = 'provider_fee'), 0)::bigint as fees,
         coalesce(-sum(amount_cents) filter (where kind = 'refund'), 0)::bigint as refunds,
         coalesce(sum(amount_cents) filter (where kind = 'adjustment'), 0)::bigint as adjustments,
         coalesce(sum(amount_cents), 0)::bigint as net, count(*)::int as entries
    into v from public.financial_transactions
   where tenant_id = p_tenant and branch_id = p_branch and (v_prev is null or occurred_at > v_prev);
  return jsonb_build_object('since', v_prev, 'gross_cents', v.gross, 'fees_cents', v.fees, 'refunds_cents', v.refunds,
                            'adjustments_cents', v.adjustments, 'net_cents', v.net, 'entries', v.entries);
end $$;

-- ───────────── relatórios ─────────────
create function public.finance_summary(p_tenant uuid, p_from date, p_to date, p_branch uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  if not app.has_permission(p_tenant, p_branch, 'finance.read') then perform app.fail('forbidden'); end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then perform app.fail('invalid_period'); end if;
  with r as (
    select l.kind, l.amount_cents, l.method, l.order_id, l.local_date from public.financial_transactions l
     where l.tenant_id = p_tenant and l.local_date between p_from and p_to and (p_branch is null or l.branch_id = p_branch)
       and app.has_permission(l.tenant_id, l.branch_id, 'finance.read')
  ), tot as (
    select coalesce(sum(amount_cents) filter (where kind = 'sale'), 0)::bigint as gross,
           coalesce(-sum(amount_cents) filter (where kind = 'provider_fee'), 0)::bigint as fees,
           coalesce(-sum(amount_cents) filter (where kind = 'refund'), 0)::bigint as refunds,
           coalesce(sum(amount_cents) filter (where kind = 'adjustment'), 0)::bigint as adjustments,
           coalesce(sum(amount_cents), 0)::bigint as net,
           count(distinct order_id) filter (where kind = 'sale')::int as orders
      from r
  ), days as (
    select local_date, coalesce(sum(amount_cents) filter (where kind = 'sale'), 0)::bigint as gross,
           coalesce(-sum(amount_cents) filter (where kind = 'provider_fee'), 0)::bigint as fees,
           coalesce(-sum(amount_cents) filter (where kind = 'refund'), 0)::bigint as refunds,
           coalesce(sum(amount_cents) filter (where kind = 'adjustment'), 0)::bigint as adj,
           sum(amount_cents)::bigint as net, count(distinct order_id) filter (where kind = 'sale')::int as orders
      from r group by local_date
  ), meth as (
    select method, coalesce(sum(amount_cents) filter (where kind = 'sale'), 0)::bigint as gross,
           coalesce(-sum(amount_cents) filter (where kind = 'provider_fee'), 0)::bigint as fees,
           coalesce(-sum(amount_cents) filter (where kind = 'refund'), 0)::bigint as refunds
      from r where method is not null group by method
  )
  select jsonb_build_object('gross_cents', tot.gross, 'fees_cents', tot.fees, 'refunds_cents', tot.refunds, 'adjustments_cents', tot.adjustments,
                            'net_cents', tot.net, 'orders', tot.orders,
                            'average_ticket_cents', case when tot.orders > 0 then round(tot.gross::numeric / tot.orders)::bigint end,
                            'by_day', coalesce((select jsonb_agg(jsonb_build_object('date', d.local_date, 'gross_cents', d.gross, 'fees_cents', d.fees, 'refunds_cents', d.refunds,
                                                                                   'adjustments_cents', d.adj, 'net_cents', d.net, 'orders', d.orders) order by d.local_date) from days d), '[]'::jsonb),
                            'by_method', coalesce((select jsonb_object_agg(m.method, jsonb_build_object('gross_cents', m.gross, 'fees_cents', m.fees, 'refunds_cents', m.refunds)) from meth m), '{}'::jsonb))
    into v from tot;
  return v;
end $$;

-- Confere o livro-razão contra pagamentos e reembolsos. Deve voltar «ok».
create function public.finance_reconciliation(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  if not app.has_permission(p_tenant, null, 'finance.read') then perform app.fail('forbidden'); end if;
  select jsonb_build_object(
    'payments_without_sale', (select count(*) from public.payments p where p.tenant_id = p_tenant and p.approved_at is not null
                               and not exists (select 1 from public.financial_transactions l where l.tenant_id = p.tenant_id and l.payment_id = p.id and l.kind = 'sale')),
    'refunds_without_entry', (select count(*) from public.refunds r where r.tenant_id = p_tenant and r.status = 'completed'
                               and not exists (select 1 from public.financial_transactions l where l.tenant_id = r.tenant_id and l.refund_id = r.id and l.kind = 'refund')),
    'payments_total_cents', (select coalesce(sum(amount_cents), 0) from public.payments p where p.tenant_id = p_tenant and p.approved_at is not null),
    'ledger_sales_cents', (select coalesce(sum(amount_cents), 0) from public.financial_transactions l where l.tenant_id = p_tenant and l.kind = 'sale'),
    'refunds_total_cents', (select coalesce(sum(amount_cents), 0) from public.refunds r where r.tenant_id = p_tenant and r.status = 'completed'),
    'ledger_refunds_cents', (select coalesce(-sum(amount_cents), 0) from public.financial_transactions l where l.tenant_id = p_tenant and l.kind = 'refund'),
    'fees_total_cents', (select coalesce(sum(provider_fee_cents), 0) from public.payments p where p.tenant_id = p_tenant and p.approved_at is not null),
    'ledger_fees_cents', (select coalesce(-sum(amount_cents), 0) from public.financial_transactions l where l.tenant_id = p_tenant and l.kind = 'provider_fee')
  ) into v;
  return v || jsonb_build_object('ok', (v ->> 'payments_without_sale')::int = 0 and (v ->> 'refunds_without_entry')::int = 0
    and (v ->> 'payments_total_cents') = (v ->> 'ledger_sales_cents') and (v ->> 'refunds_total_cents') = (v ->> 'ledger_refunds_cents')
    and (v ->> 'fees_total_cents') = (v ->> 'ledger_fees_cents'));
end $$;

-- Relatório de vendas a partir dos pedidos (não do livro-razão): concluídos, cancelados, canal, modalidade, mais vendidos, horários.
create function public.sales_report(p_tenant uuid, p_from date, p_to date, p_branch uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_tz text; v_tot record; v_top jsonb; v_hours jsonb; v_mod jsonb; v_chan jsonb;
begin
  if not app.has_permission(p_tenant, p_branch, 'reports.read') then perform app.fail('forbidden'); end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then perform app.fail('invalid_period'); end if;
  select timezone into v_tz from public.tenants where id = p_tenant;
  select count(*) filter (where o.status = 'completed')::int as completed,
         count(*) filter (where o.status = 'cancelled')::int as cancelled,
         coalesce(sum(o.total_cents) filter (where o.status = 'completed'), 0)::bigint as revenue,
         coalesce(sum(o.delivery_fee_cents) filter (where o.status = 'completed'), 0)::bigint as delivery_fees,
         coalesce(sum(o.discount_cents) filter (where o.status = 'completed'), 0)::bigint as discounts
    into v_tot from public.orders o
   where o.tenant_id = p_tenant and o.local_date between p_from and p_to and (p_branch is null or o.branch_id = p_branch)
     and app.has_permission(o.tenant_id, o.branch_id, 'reports.read');
  select coalesce(jsonb_agg(jsonb_build_object('name', t.name, 'quantity', t.qty, 'revenue_cents', t.revenue) order by t.qty desc, t.name), '[]'::jsonb) into v_top
    from (select i.name_snapshot as name, sum(i.quantity)::int as qty, sum(i.line_total_cents)::bigint as revenue
            from public.order_items i join public.orders o on o.tenant_id = i.tenant_id and o.id = i.order_id
           where o.tenant_id = p_tenant and o.status = 'completed' and o.local_date between p_from and p_to and (p_branch is null or o.branch_id = p_branch)
             and app.has_permission(o.tenant_id, o.branch_id, 'reports.read')
           group by i.name_snapshot order by qty desc, name limit 10) t;
  select coalesce(jsonb_agg(jsonb_build_object('hour', h.hr, 'orders', h.n) order by h.hr), '[]'::jsonb) into v_hours
    from (select extract(hour from o.created_at at time zone v_tz)::int as hr, count(*)::int as n from public.orders o
           where o.tenant_id = p_tenant and o.status = 'completed' and o.local_date between p_from and p_to and (p_branch is null or o.branch_id = p_branch)
             and app.has_permission(o.tenant_id, o.branch_id, 'reports.read') group by 1) h;
  select coalesce(jsonb_object_agg(m.k, m.n), '{}'::jsonb) into v_mod
    from (select o.modality as k, count(*)::int as n from public.orders o
           where o.tenant_id = p_tenant and o.status = 'completed' and o.local_date between p_from and p_to and (p_branch is null or o.branch_id = p_branch)
             and app.has_permission(o.tenant_id, o.branch_id, 'reports.read') group by 1) m;
  select coalesce(jsonb_object_agg(m.k, m.n), '{}'::jsonb) into v_chan
    from (select o.channel as k, count(*)::int as n from public.orders o
           where o.tenant_id = p_tenant and o.status = 'completed' and o.local_date between p_from and p_to and (p_branch is null or o.branch_id = p_branch)
             and app.has_permission(o.tenant_id, o.branch_id, 'reports.read') group by 1) m;
  return jsonb_build_object('completed_orders', v_tot.completed, 'cancelled_orders', v_tot.cancelled, 'revenue_cents', v_tot.revenue,
                            'delivery_fees_cents', v_tot.delivery_fees, 'discounts_cents', v_tot.discounts,
                            'average_ticket_cents', case when v_tot.completed > 0 then round(v_tot.revenue::numeric / v_tot.completed)::bigint end,
                            'top_products', v_top, 'orders_by_hour', v_hours, 'by_modality', v_mod, 'by_channel', v_chan);
end $$;

-- ───────────── RLS e privilégios ─────────────
alter table public.financial_transactions enable row level security;
alter table public.cash_closings enable row level security;
create policy ledger_read on public.financial_transactions for select to authenticated using (app.has_permission(tenant_id, branch_id, 'finance.read'));
create policy cash_closings_read on public.cash_closings for select to authenticated using (app.has_permission(tenant_id, branch_id, 'finance.read'));

grant select on public.financial_transactions, public.cash_closings to authenticated;
grant execute on function public.add_ledger_adjustment(uuid, uuid, bigint, text), public.close_cash(uuid, uuid, text), public.open_cash(uuid, uuid),
  public.finance_summary(uuid, date, date, uuid), public.finance_reconciliation(uuid), public.sales_report(uuid, date, date, uuid) to authenticated;
grant execute on function public.finance_backfill(uuid) to service_role;
