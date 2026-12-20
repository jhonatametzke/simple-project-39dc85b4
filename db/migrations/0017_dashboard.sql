-- MarmitaFlow · 0017 · Dashboard: números agregados para o restaurante (vendas e operação) e para a administração da plataforma
-- Só leitura. Cada função confere a permissão linha a linha (como sales_report) e devolve contagens e valores, nunca dados pessoais de clientes.
-- «Venda» = pedido pago e não cancelado (de «pago» a «concluído»). Pedido cancelado depois de pago é cancelamento (com reembolso);
-- cancelado sem nunca ter sido pago é abandono; ainda aguardando pagamento é «em aberto».

-- ───────────── restaurante ─────────────
create function public.dashboard_overview(p_tenant uuid, p_from date, p_to date, p_branch uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_tz text; v_days int; v jsonb;
begin
  if not app.has_permission(p_tenant, p_branch, 'reports.read') then perform app.fail('forbidden'); end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 92 then perform app.fail('invalid_period'); end if;
  select timezone into v_tz from public.tenants where id = p_tenant;
  v_days := p_to - p_from + 1;

  with vis as (                                  -- o que esta pessoa pode ver: o período e o período anterior, do mesmo tamanho
    select x.id, x.display_number, x.local_date, x.status, x.modality, x.channel, x.customer_id, x.total_cents, x.discount_cents, x.delivery_fee_cents,
           x.created_at, x.paid_at, x.confirmed_at, x.ready_at, x.completed_at, x.promised_at
      from public.orders x
     where x.tenant_id = p_tenant and (p_branch is null or x.branch_id = p_branch)
       and x.local_date between p_from - v_days and p_to
       and app.has_permission(x.tenant_id, x.branch_id, 'reports.read')
  ), cur as (select * from vis where local_date >= p_from),
     s as (select * from cur where status in ('paid','confirmed','preparing','ready','out_for_delivery','completed')),
     ps as (select * from vis where local_date < p_from and status in ('paid','confirmed','preparing','ready','out_for_delivery','completed')),
     dl as (select dv.id, dv.status, dv.driver_id, dv.left_at, dv.delivered_at, dv.promised_at, dv.fee_cents       -- entregas dos pedidos do período
              from public.deliveries dv join cur c on c.id = dv.order_id where dv.tenant_id = p_tenant),
     stk as (select i.name, i.unit, coalesce(b.quantity, 0) qty, i.min_quantity                                       -- estoque da filial (só com inventory.read)
               from public.inventory_items i
               left join public.inventory_balances b on b.tenant_id = i.tenant_id and b.item_id = i.id and b.branch_id = p_branch
              where i.tenant_id = p_tenant and p_branch is not null and i.archived_at is null and i.is_active)
  select jsonb_build_object(
    'period', jsonb_build_object('from', p_from, 'to', p_to, 'days', v_days),
    'totals', jsonb_build_object(
      'placed', (select count(*) from cur),
      'paid', (select count(*) from cur where paid_at is not null),
      'sales', (select count(*) from s),
      'revenue_cents', (select coalesce(sum(total_cents), 0) from s),
      'average_ticket_cents', (select round(avg(total_cents))::bigint from s),
      'delivery_fees_cents', (select coalesce(sum(delivery_fee_cents), 0) from s),
      'discounts_cents', (select coalesce(sum(discount_cents), 0) from s),
      'refunded_cents', (select coalesce(sum(total_cents), 0) from cur where status = 'cancelled' and paid_at is not null),
      'cancelled_after_payment', (select count(*) from cur where status = 'cancelled' and paid_at is not null),
      'abandoned', (select count(*) from cur where status = 'cancelled' and paid_at is null),
      'unpaid_open', (select count(*) from cur where status = 'pending_payment')),
    'previous', jsonb_build_object(
      'placed', (select count(*) from vis where local_date < p_from),
      'paid', (select count(*) from vis where local_date < p_from and paid_at is not null),
      'sales', (select count(*) from ps),
      'revenue_cents', (select coalesce(sum(total_cents), 0) from ps),
      'average_ticket_cents', (select round(avg(total_cents))::bigint from ps)),
    'by_day', (select coalesce(jsonb_agg(jsonb_build_object('date', d.day, 'orders', coalesce(a.n, 0), 'revenue_cents', coalesce(a.rev, 0),
                                                            'placed', coalesce(b.n, 0)) order by d.day), '[]'::jsonb)
                 from (select p_from + i as day from generate_series(0, v_days - 1) i) d
                 left join (select local_date, count(*) n, sum(total_cents) rev from s group by 1) a on a.local_date = d.day
                 left join (select local_date, count(*) n from cur group by 1) b on b.local_date = d.day),
    'by_hour', (select jsonb_agg(jsonb_build_object('hour', h.hr, 'orders', coalesce(c.n, 0)) order by h.hr)
                  from generate_series(0, 23) h(hr)
                  left join (select extract(hour from created_at at time zone v_tz)::int hr, count(*) n from s group by 1) c on c.hr = h.hr),
    'by_weekday', (select jsonb_agg(jsonb_build_object('dow', w.dow, 'orders', coalesce(c.n, 0), 'revenue_cents', coalesce(c.rev, 0),
                                                       'days', (select count(*) from generate_series(0, v_days - 1) i where extract(dow from p_from + i)::int = w.dow)) order by w.dow)
                     from generate_series(0, 6) w(dow)
                     left join (select extract(dow from local_date)::int dow, count(*) n, sum(total_cents)::bigint rev from s group by 1) c on c.dow = w.dow),
    'deliveries', jsonb_build_object(
      'total', (select count(*) from dl),
      'by_status', (select coalesce(jsonb_object_agg(q.k, q.n), '{}'::jsonb) from (select status k, count(*) n from dl group by 1) q),
      'delivered', (select count(*) from dl where status = 'delivered'),
      'avg_route_minutes', (select round(avg(extract(epoch from (delivered_at - left_at)) / 60))::int from dl where delivered_at is not null and left_at is not null),
      'with_promise', (select count(*) from dl where status = 'delivered' and promised_at is not null),
      'on_time', (select count(*) from dl where status = 'delivered' and promised_at is not null and delivered_at <= promised_at),
      'fees_cents', (select coalesce(sum(fee_cents), 0) from dl where status <> 'cancelled'),
      'by_driver', (select coalesce(jsonb_agg(jsonb_build_object('name', q.name, 'deliveries', q.n, 'delivered', q.done, 'avg_minutes', q.avg_min) order by q.n desc, q.name), '[]'::jsonb)
                      from (select dr.name, count(*)::int n, (count(*) filter (where dl.status = 'delivered'))::int done,
                                   round(avg(extract(epoch from (dl.delivered_at - dl.left_at)) / 60) filter (where dl.delivered_at is not null and dl.left_at is not null))::int avg_min
                              from dl join public.delivery_drivers dr on dr.tenant_id = p_tenant and dr.id = dl.driver_id
                             group by dr.id, dr.name order by n desc, dr.name limit 8) q),
      'incidents', jsonb_build_object(
        'total', (select count(*) from public.delivery_incidents di join dl on dl.id = di.delivery_id where di.tenant_id = p_tenant),
        'open', (select count(*) from public.delivery_incidents di join dl on dl.id = di.delivery_id where di.tenant_id = p_tenant and di.resolved_at is null),
        'by_type', (select coalesce(jsonb_object_agg(q.k, q.n), '{}'::jsonb)
                      from (select di.type k, count(*) n from public.delivery_incidents di join dl on dl.id = di.delivery_id where di.tenant_id = p_tenant group by 1) q))),
    'stock', case when p_branch is not null and app.has_permission(p_tenant, p_branch, 'inventory.read') then jsonb_build_object(
      'items', (select count(*) from stk),
      'low', (select count(*) from stk where qty <= min_quantity),
      'list', (select coalesce(jsonb_agg(jsonb_build_object('name', name, 'unit', unit, 'quantity', qty, 'min_quantity', min_quantity) order by qty - min_quantity, name), '[]'::jsonb)
                 from stk where qty <= min_quantity),
      'consumed', (select coalesce(jsonb_agg(jsonb_build_object('name', q.name, 'unit', q.unit, 'quantity', q.qty) order by q.qty desc, q.name), '[]'::jsonb)
                     from (select i.name, i.unit, sum(-m.quantity) qty
                             from public.inventory_movements m join public.inventory_items i on i.tenant_id = m.tenant_id and i.id = m.item_id
                            where m.tenant_id = p_tenant and m.branch_id = p_branch and m.kind = 'consumption'
                              and (m.created_at at time zone v_tz)::date between p_from and p_to
                            group by i.id, i.name, i.unit order by qty desc, i.name limit 6) q)) end,
    'recent', (select coalesce(jsonb_agg(jsonb_build_object('number', r.display_number, 'status', r.status, 'modality', r.modality, 'channel', r.channel,
                                                            'total_cents', r.total_cents, 'date', r.local_date, 'time', to_char(r.created_at at time zone v_tz, 'HH24:MI'))
                                         order by r.created_at desc, r.id), '[]'::jsonb)
                 from (select * from cur order by created_at desc, id limit 10) r),
    'top_products', (select coalesce(jsonb_agg(jsonb_build_object('name', t.name, 'quantity', t.qty, 'revenue_cents', t.revenue) order by t.qty desc, t.name), '[]'::jsonb)
                       from (select i.name_snapshot as name, sum(i.quantity)::int as qty, sum(i.line_total_cents)::bigint as revenue
                               from public.order_items i join s on s.id = i.order_id
                              where i.tenant_id = p_tenant group by 1 order by qty desc, name limit 8) t),
    'by_modality', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select modality k, count(*) n from s group by 1) q),
    'by_channel', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select channel k, count(*) n from s group by 1) q),
    'by_method', (select coalesce(jsonb_object_agg(q.method, jsonb_build_object('orders', q.n, 'revenue_cents', q.rev)), '{}'::jsonb)
                    from (select p.method, count(*) n, sum(p.amount_cents)::bigint rev from public.payments p join s on s.id = p.order_id
                           where p.tenant_id = p_tenant and p.approved_at is not null group by 1) q),
    'coupons', (select coalesce(jsonb_agg(jsonb_build_object('code', q.code, 'uses', q.uses, 'discount_cents', q.disc) order by q.uses desc, q.code), '[]'::jsonb)
                  from (select c.code, count(*)::int uses, sum(cr.discount_cents)::bigint disc
                          from public.coupon_redemptions cr join s on s.id = cr.order_id
                          join public.coupons c on c.tenant_id = cr.tenant_id and c.id = cr.coupon_id
                         where cr.tenant_id = p_tenant and cr.status <> 'released' group by c.code order by uses desc, c.code limit 5) q),
    'customers', jsonb_build_object(
      'unique', (select count(distinct customer_id) from s where customer_id is not null),
      'new', (select count(distinct s.customer_id) from s where s.customer_id is not null
                 and not exists (select 1 from public.orders y where y.tenant_id = p_tenant and y.customer_id = s.customer_id and y.local_date < p_from
                                    and y.status in ('paid','confirmed','preparing','ready','out_for_delivery','completed')))),
    'operations', jsonb_build_object(
      'avg_prep_minutes', (select round(avg(extract(epoch from (ready_at - confirmed_at)) / 60))::int from s where ready_at is not null and confirmed_at is not null),
      'completed', (select count(*) from s where status = 'completed'),
      'with_promise', (select count(*) from s where status = 'completed' and promised_at is not null),
      'on_time', (select count(*) from s where status = 'completed' and promised_at is not null and completed_at <= promised_at)),
    'now', jsonb_build_object(                   -- o que está aberto agora, independente do período escolhido
      'by_status', (select coalesce(jsonb_object_agg(q.k, q.n), '{}'::jsonb)
                      from (select o.status k, count(*) n from public.orders o
                             where o.tenant_id = p_tenant and (p_branch is null or o.branch_id = p_branch)
                               and o.status in ('pending_payment','paid','confirmed','preparing','ready','out_for_delivery')
                               and app.has_permission(o.tenant_id, o.branch_id, 'reports.read') group by 1) q),
      'late', (select count(*) from public.orders o
                where o.tenant_id = p_tenant and (p_branch is null or o.branch_id = p_branch)
                  and o.status in ('confirmed','preparing','ready','out_for_delivery') and o.promised_at < now()
                  and app.has_permission(o.tenant_id, o.branch_id, 'reports.read')))
  ) into v;
  return v;
end $$;

-- ───────────── plataforma ─────────────
-- Para a administração do MarmitaFlow: todos os restaurantes juntos. Só contagens e valores; nenhum dado de cliente final.
create function public.platform_overview(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_days int; v jsonb;
begin
  if not app.is_platform_admin() then perform app.fail('forbidden'); end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 92 then perform app.fail('invalid_period'); end if;
  v_days := p_to - p_from + 1;

  with vis as (
    select o.id, o.tenant_id, o.local_date, o.status, o.modality, o.channel, o.total_cents, o.paid_at
      from public.orders o where o.local_date between p_from - v_days and p_to
  ), cur as (select * from vis where local_date >= p_from),
     s as (select * from cur where status in ('paid','confirmed','preparing','ready','out_for_delivery','completed')),
     ps as (select * from vis where local_date < p_from and status in ('paid','confirmed','preparing','ready','out_for_delivery','completed')),
     dl as (select dv.status, dv.left_at, dv.delivered_at, dv.promised_at from public.deliveries dv join cur c on c.id = dv.order_id)
  select jsonb_build_object(
    'period', jsonb_build_object('from', p_from, 'to', p_to, 'days', v_days),
    'tenants', jsonb_build_object(
      'by_status', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select status k, count(*) n from public.tenants group by 1) q),
      'new', (select count(*) from public.tenants t where (t.created_at at time zone t.timezone)::date between p_from and p_to),
      'with_sales', (select count(distinct tenant_id) from s),
      'with_sales_previous', (select count(distinct tenant_id) from ps)),
    'totals', jsonb_build_object(
      'placed', (select count(*) from cur),
      'paid', (select count(*) from cur where paid_at is not null),
      'sales', (select count(*) from s),
      'revenue_cents', (select coalesce(sum(total_cents), 0) from s),
      'average_ticket_cents', (select round(avg(total_cents))::bigint from s),
      'cancelled_after_payment', (select count(*) from cur where status = 'cancelled' and paid_at is not null),
      'abandoned', (select count(*) from cur where status = 'cancelled' and paid_at is null),
      'unpaid_open', (select count(*) from cur where status = 'pending_payment'),
      'refunded_cents', (select coalesce(sum(total_cents), 0) from cur where status = 'cancelled' and paid_at is not null)),
    'previous', jsonb_build_object(
      'placed', (select count(*) from vis where local_date < p_from),
      'paid', (select count(*) from vis where local_date < p_from and paid_at is not null),
      'sales', (select count(*) from ps),
      'revenue_cents', (select coalesce(sum(total_cents), 0) from ps)),
    'by_weekday', (select jsonb_agg(jsonb_build_object('dow', w.dow, 'orders', coalesce(c.n, 0), 'revenue_cents', coalesce(c.rev, 0),
                                                       'days', (select count(*) from generate_series(0, v_days - 1) i where extract(dow from p_from + i)::int = w.dow)) order by w.dow)
                     from generate_series(0, 6) w(dow)
                     left join (select extract(dow from local_date)::int dow, count(*) n, sum(total_cents)::bigint rev from s group by 1) c on c.dow = w.dow),
    'deliveries', jsonb_build_object(
      'total', (select count(*) from dl),
      'by_status', (select coalesce(jsonb_object_agg(q.k, q.n), '{}'::jsonb) from (select status k, count(*) n from dl group by 1) q),
      'delivered', (select count(*) from dl where status = 'delivered'),
      'avg_route_minutes', (select round(avg(extract(epoch from (delivered_at - left_at)) / 60))::int from dl where delivered_at is not null and left_at is not null),
      'with_promise', (select count(*) from dl where status = 'delivered' and promised_at is not null),
      'on_time', (select count(*) from dl where status = 'delivered' and promised_at is not null and delivered_at <= promised_at)),
    'tenants_list', (select coalesce(jsonb_agg(jsonb_build_object('name', q.name, 'slug', q.slug, 'status', q.status, 'plan', q.plan, 'subscription', q.sub,
                                                                  'orders', q.n, 'revenue_cents', q.rev, 'since', q.since) order by q.rev desc, q.name), '[]'::jsonb)
                       from (select t.name, t.slug, t.status, p.name plan, sub.status sub, coalesce(a.n, 0)::int n, coalesce(a.rev, 0)::bigint rev,
                                    (t.created_at at time zone t.timezone)::date since
                               from public.tenants t
                               left join public.subscriptions sub on sub.tenant_id = t.id
                               left join public.plans p on p.id = sub.plan_id
                               left join (select tenant_id, count(*) n, sum(total_cents) rev from s group by 1) a on a.tenant_id = t.id
                              order by rev desc, t.name limit 50) q),
    'by_day', (select coalesce(jsonb_agg(jsonb_build_object('date', d.day, 'orders', coalesce(a.n, 0), 'revenue_cents', coalesce(a.rev, 0),
                                                            'tenants', coalesce(a.t, 0)) order by d.day), '[]'::jsonb)
                 from (select p_from + i as day from generate_series(0, v_days - 1) i) d
                 left join (select local_date, count(*) n, sum(total_cents) rev, count(distinct tenant_id) t from s group by 1) a on a.local_date = d.day),
    'top_tenants', (select coalesce(jsonb_agg(jsonb_build_object('name', q.name, 'slug', q.slug, 'orders', q.n, 'revenue_cents', q.rev) order by q.rev desc, q.name), '[]'::jsonb)
                      from (select t.name, t.slug, count(*)::int n, sum(s.total_cents)::bigint rev from s join public.tenants t on t.id = s.tenant_id
                             group by t.id order by rev desc, t.name limit 8) q),
    'plans', (select coalesce(jsonb_agg(jsonb_build_object('key', p.key, 'name', p.name, 'tenants', x.n) order by x.n desc, p.name), '[]'::jsonb)
                from public.plans p join (select plan_id, count(*)::int n from public.subscriptions group by 1) x on x.plan_id = p.id),
    'subscriptions', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select status k, count(*) n from public.subscriptions group by 1) q),
    'payments', (select jsonb_build_object('created', count(*), 'approved', count(*) filter (where p.approved_at is not null),
                                           'expired', count(*) filter (where p.status = 'expired'), 'failed', count(*) filter (where p.status = 'failed'),
                                           'late', count(*) filter (where p.late))
                   from public.payments p join cur c on c.id = p.order_id),                 -- pelo dia do pedido, como todo o resto (e não pelo relógio do servidor)
    'by_method', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb)
                    from (select p.method k, count(*) n from public.payments p join cur c on c.id = p.order_id where p.approved_at is not null group by 1) q),
    'by_modality', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select modality k, count(*) n from s group by 1) q),
    'by_channel', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select channel k, count(*) n from s group by 1) q)
  ) into v;
  return v;
end $$;

grant execute on function public.dashboard_overview(uuid, date, date, uuid), public.platform_overview(date, date) to authenticated;
