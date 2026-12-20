-- MarmitaFlow · 0013 · estoque, fichas técnicas e cupons (Fase 8)
-- Estoque: o cadastro de insumos vale para o restaurante todo; o saldo é por unidade. Todo saldo muda por um movimento
-- (livro de só inclusão): compra, desperdício, devolução, ajuste de contagem e baixa automática. A baixa acontece quando
-- a cozinha começa o preparo, uma vez por pedido, a partir da ficha técnica (insumos por unidade do produto e por opção).
-- O saldo pode ficar negativo (a cozinha não para por erro de contagem); em vez de bloquear, avisa quando passa do mínimo.
-- Produto marcado como «bloquear sem estoque» sai do cardápio quando falta insumo da ficha para uma porção.
-- Cupons: a reserva nasce com o pedido (por isso o limite de usos é seguro contra pedidos simultâneos), vira «usado» no
-- pagamento e volta ao saldo se o pedido for cancelado antes de a cozinha começar. Recursos «stock» e «coupons» dependem do plano.

-- ───────────── recursos por plano ─────────────
create function app.plan_feature(p_tenant uuid, p_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select (p.features ->> p_key)::boolean from public.subscriptions s join public.plans p on p.id = s.plan_id where s.tenant_id = p_tenant), false)
$$;

insert into public.permissions (key, description) values
 ('coupons.read', 'Ver cupons'), ('coupons.manage', 'Criar e editar cupons');
insert into public.role_permissions (role_id, permission_key)
select r.id, k from public.roles r, unnest(array['coupons.read','coupons.manage']) k where r.tenant_id is null and r.key in ('owner','manager');

-- avisos internos ganham o alerta de estoque baixo
alter table public.notifications drop constraint notifications_type_check;
alter table public.notifications add constraint notifications_type_check
  check (type in ('accept_pending','delivery_problem','refund_failed','late_payment','message_failed','low_stock'));
alter table public.notifications drop constraint notifications_ref_type_check;
alter table public.notifications add constraint notifications_ref_type_check
  check (ref_type in ('order','delivery','payment','refund','message','inventory_item'));

-- Arquivar desativa (o contrário não vale: desativar não arquiva).
create function app.archive_deactivates() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.archived_at is not null then new.is_active := false; end if;
  return new;
end $$;

-- ───────────── insumos, saldos e movimentos ─────────────
create table public.inventory_items (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 120),
  unit text not null check (unit in ('g','ml','un')),
  min_quantity numeric(14,3) not null default 0 check (min_quantity >= 0),
  unit_cost_cents numeric(14,4) check (unit_cost_cents is null or unit_cost_cents >= 0),        -- custo por g, ml ou un, em centavos
  is_active boolean not null default true,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index inventory_items_name_uq on public.inventory_items (tenant_id, lower(btrim(name))) where archived_at is null;
create trigger inventory_items_updated before update on public.inventory_items for each row execute function app.set_updated_at();
create trigger inventory_items_archived before insert or update on public.inventory_items for each row execute function app.archive_deactivates();
create trigger inventory_items_audit after insert or update on public.inventory_items for each row execute function app.audit_row();

create table public.inventory_balances (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  item_id uuid not null,
  branch_id uuid not null,
  quantity numeric(14,3) not null default 0,
  updated_at timestamptz not null default now(),
  primary key (item_id, branch_id),
  foreign key (tenant_id, item_id) references public.inventory_items (tenant_id, id),
  foreign key (tenant_id, branch_id) references public.branches (tenant_id, id)
);

create table public.inventory_movements (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null,
  branch_id uuid not null,
  kind text not null check (kind in ('purchase','adjustment','consumption','waste','return')),
  quantity numeric(14,3) not null,
  balance_after numeric(14,3) not null,
  unit_cost_cents numeric(14,4) check (unit_cost_cents is null or unit_cost_cents >= 0),
  order_id uuid,
  reason text check (reason is null or length(reason) <= 300),
  user_id uuid references public.users(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp(),
  foreign key (tenant_id, item_id) references public.inventory_items (tenant_id, id),
  foreign key (tenant_id, branch_id) references public.branches (tenant_id, id),
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id),
  check ((kind in ('purchase','return') and quantity > 0) or (kind in ('waste','consumption') and quantity < 0) or (kind = 'adjustment' and quantity <> 0)),
  check (kind <> 'consumption' or order_id is not null),
  check (kind not in ('waste','adjustment') or length(btrim(coalesce(reason, ''))) >= 3)
);
create unique index inventory_consumption_once on public.inventory_movements (tenant_id, order_id, item_id) where kind = 'consumption';
create index inventory_movements_item on public.inventory_movements (tenant_id, item_id, branch_id, created_at desc);
select app.make_append_only('public.inventory_movements');

-- Ficha técnica: quanto de cada insumo vai em UMA unidade do produto; com opção, só quando aquela opção é escolhida.
create table public.recipe_items (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null,
  option_id uuid,
  item_id uuid not null,
  quantity numeric(14,4) not null check (quantity > 0),
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, product_id) references public.products (tenant_id, id),
  foreign key (tenant_id, option_id) references public.product_options (tenant_id, id) on delete cascade,
  foreign key (tenant_id, item_id) references public.inventory_items (tenant_id, id)
);
create unique index recipe_items_uq on public.recipe_items (tenant_id, product_id, coalesce(option_id, '00000000-0000-0000-0000-000000000000'::uuid), item_id);
create index recipe_items_product on public.recipe_items (tenant_id, product_id);

create function app.check_recipe_item() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.option_id is not null and not exists (
       select 1 from public.product_options o join public.product_option_groups g on g.tenant_id = o.tenant_id and g.id = o.group_id
        where o.tenant_id = new.tenant_id and o.id = new.option_id and g.product_id = new.product_id) then
    perform app.fail('recipe_option_not_of_product');
  end if;
  return new;
end $$;
create trigger recipe_items_check before insert or update on public.recipe_items for each row execute function app.check_recipe_item();

alter table public.products
  add column stock_mode text not null default 'off' check (stock_mode in ('off','block'));

create function app.enforce_feature_stock() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not app.plan_feature(new.tenant_id, 'stock') then perform app.fail('plan_feature_unavailable', jsonb_build_object('feature', 'stock')); end if;
  return null;
end $$;
create trigger inventory_items_feature after insert on public.inventory_items for each row execute function app.enforce_feature_stock();
create function app.enforce_feature_stock_mode() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.stock_mode = 'block' and not app.plan_feature(new.tenant_id, 'stock') then perform app.fail('plan_feature_unavailable', jsonb_build_object('feature', 'stock')); end if;
  return null;
end $$;
create trigger products_stock_feature after insert or update of stock_mode on public.products for each row execute function app.enforce_feature_stock_mode();

-- Movimento: trava o saldo, calcula, grava o movimento (uma baixa por pedido e insumo) e só então atualiza o saldo.
create function app.stock_move(p_tenant uuid, p_item uuid, p_branch uuid, p_kind text, p_qty numeric, p_order uuid default null,
                               p_reason text default null, p_user uuid default null, p_cost numeric default null) returns numeric
language plpgsql security definer set search_path = '' as $$
declare v_old numeric; v_new numeric; v_id uuid; it public.inventory_items;
begin
  select * into it from public.inventory_items where tenant_id = p_tenant and id = p_item;
  if not found then perform app.fail('item_not_found'); end if;
  insert into public.inventory_balances (tenant_id, item_id, branch_id) values (p_tenant, p_item, p_branch) on conflict do nothing;
  select b.quantity into v_old from public.inventory_balances b where b.item_id = p_item and b.branch_id = p_branch for update;
  v_new := v_old + p_qty;
  insert into public.inventory_movements (tenant_id, item_id, branch_id, kind, quantity, balance_after, unit_cost_cents, order_id, reason, user_id)
  values (p_tenant, p_item, p_branch, p_kind, p_qty, v_new, p_cost, p_order, left(p_reason, 300), p_user)
  on conflict do nothing returning id into v_id;
  if v_id is null then return v_old; end if;                              -- baixa repetida do mesmo pedido: nada muda
  update public.inventory_balances set quantity = v_new, updated_at = now() where item_id = p_item and branch_id = p_branch;
  if p_kind = 'purchase' and p_cost is not null then update public.inventory_items set unit_cost_cents = p_cost where tenant_id = p_tenant and id = p_item; end if;
  if v_new <= it.min_quantity and v_old > it.min_quantity then
    perform app.notify(p_tenant, p_branch, 'low_stock', 'inventory.read', 'Estoque baixo: ' || it.name, 'inventory_item', p_item,
                       'low:' || p_item || ':' || p_branch || ':' || floor(extract(epoch from clock_timestamp()) * 1000)::bigint);
  elsif v_new > it.min_quantity and v_old <= it.min_quantity then
    update public.notifications set resolved_at = now()
     where tenant_id = p_tenant and type = 'low_stock' and ref_id = p_item and branch_id is not distinct from p_branch and resolved_at is null;
  end if;
  return v_new;
end $$;

-- A baixa do pedido (gancho do início do preparo).
create function app.hook_stock_consume(p_tenant uuid, p_order uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.orders; r record;
begin
  select * into o from public.orders where tenant_id = p_tenant and id = p_order;
  for r in
    select ri.item_id, sum(ri.quantity * oi.quantity) as qty
      from public.order_items oi
      join public.recipe_items ri on ri.tenant_id = oi.tenant_id and ri.product_id = oi.product_id
       and (ri.option_id is null or exists (select 1 from public.order_item_options oo where oo.tenant_id = oi.tenant_id and oo.order_item_id = oi.id and oo.option_id = ri.option_id))
     where oi.tenant_id = p_tenant and oi.order_id = p_order
     group by ri.item_id order by ri.item_id
  loop
    perform app.stock_move(p_tenant, r.item_id, o.branch_id, 'consumption', -round(r.qty, 3), p_order, 'Pedido #' || o.display_number);
  end loop;
end $$;
insert into app.hooks (event, seq, fn) values ('order.preparing', 70, 'app.hook_stock_consume(uuid, uuid)'::regprocedure::regproc);

-- «Bloquear sem estoque»: falta insumo da ficha para uma porção naquela unidade.
create function app.stock_short(p_tenant uuid, p_product uuid, p_branch uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.products p
      join public.recipe_items ri on ri.tenant_id = p.tenant_id and ri.product_id = p.id and ri.option_id is null
     where p.tenant_id = p_tenant and p.id = p_product and p.stock_mode = 'block' and app.plan_feature(p_tenant, 'stock')
       and coalesce((select b.quantity from public.inventory_balances b where b.item_id = ri.item_id and b.branch_id = p_branch), 0) < ri.quantity)
$$;

alter function app.product_orderable(uuid, uuid, uuid, timestamptz) rename to product_orderable_base;
create function app.product_orderable(p_tenant uuid, p_product uuid, p_branch uuid, p_at timestamptz default now()) returns text
language plpgsql stable security definer set search_path = '' as $$
declare v text := app.product_orderable_base(p_tenant, p_product, p_branch, p_at);
begin
  if v <> 'ok' then return v; end if;
  if app.stock_short(p_tenant, p_product, p_branch) then return 'out_of_stock'; end if;
  return 'ok';
end $$;

-- ───────────── ações do estoque ─────────────
create function public.record_stock_movement(p_tenant uuid, p_branch uuid, p_item uuid, p_kind text, p_quantity numeric,
                                             p_reason text default null, p_unit_cost_cents numeric default null) returns numeric
language plpgsql security definer set search_path = '' as $$
declare v_qty numeric;
begin
  if p_branch is null or not app.branch_in_tenant(p_tenant, p_branch) or not app.can_write(p_tenant, p_branch, 'inventory.write') then perform app.fail('forbidden'); end if;
  if p_kind not in ('purchase','waste','return','adjustment') then perform app.fail('invalid_kind'); end if;
  if p_quantity is null or p_quantity = 0 or abs(p_quantity) > 100000000 then perform app.fail('invalid_quantity'); end if;
  if p_kind <> 'adjustment' and p_quantity < 0 then perform app.fail('invalid_quantity'); end if;                   -- só o ajuste leva sinal
  if p_kind in ('waste','adjustment') and length(btrim(coalesce(p_reason, ''))) < 3 then perform app.fail('reason_required'); end if;
  if p_unit_cost_cents is not null and (p_kind <> 'purchase' or p_unit_cost_cents < 0) then perform app.fail('invalid_cost'); end if;
  v_qty := case p_kind when 'waste' then -p_quantity else p_quantity end;
  return app.stock_move(p_tenant, p_item, p_branch, p_kind, round(v_qty, 3), null, btrim(p_reason), auth.uid(), p_unit_cost_cents);
end $$;

-- Contagem: informa o que existe e o sistema lança a diferença como ajuste.
create function public.set_stock_count(p_tenant uuid, p_branch uuid, p_item uuid, p_counted numeric, p_reason text default 'contagem de estoque') returns numeric
language plpgsql security definer set search_path = '' as $$
declare v_cur numeric;
begin
  if p_branch is null or not app.branch_in_tenant(p_tenant, p_branch) or not app.can_write(p_tenant, p_branch, 'inventory.write') then perform app.fail('forbidden'); end if;
  if p_counted is null or p_counted < 0 or p_counted > 100000000 then perform app.fail('invalid_quantity'); end if;
  if not exists (select 1 from public.inventory_items where tenant_id = p_tenant and id = p_item) then perform app.fail('item_not_found'); end if;
  select coalesce((select b.quantity from public.inventory_balances b where b.item_id = p_item and b.branch_id = p_branch), 0) into v_cur;
  if round(p_counted, 3) = v_cur then return v_cur; end if;
  return app.stock_move(p_tenant, p_item, p_branch, 'adjustment', round(p_counted, 3) - v_cur, null, p_reason, auth.uid());
end $$;

create function public.stock_overview(p_tenant uuid, p_branch uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_branch is null or not app.has_permission(p_tenant, p_branch, 'inventory.read') then perform app.fail('forbidden'); end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('item_id', i.id, 'name', i.name, 'unit', i.unit, 'quantity', coalesce(b.quantity, 0),
                                        'min_quantity', i.min_quantity, 'low', coalesce(b.quantity, 0) <= i.min_quantity,
                                        'unit_cost_cents', i.unit_cost_cents, 'is_active', i.is_active) order by i.name)
      from public.inventory_items i
      left join public.inventory_balances b on b.tenant_id = i.tenant_id and b.item_id = i.id and b.branch_id = p_branch
     where i.tenant_id = p_tenant and i.archived_at is null), '[]'::jsonb);
end $$;

-- Custo e margem de um produto (com as opções escolhidas), a partir da ficha técnica.
create function public.recipe_cost(p_tenant uuid, p_product uuid, p_branch uuid default null, p_options uuid[] default '{}') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_cost numeric; v_price bigint; v_delta bigint; v_missing int; v_items jsonb;
begin
  if not app.has_permission(p_tenant, null, 'inventory.read') then perform app.fail('forbidden'); end if;
  if not exists (select 1 from public.products where tenant_id = p_tenant and id = p_product) then perform app.fail('product_not_found'); end if;
  select coalesce(sum(ri.quantity * i.unit_cost_cents), 0), count(*) filter (where i.unit_cost_cents is null),
         coalesce(jsonb_agg(jsonb_build_object('item', i.name, 'unit', i.unit, 'quantity', ri.quantity, 'cost_cents', round(ri.quantity * coalesce(i.unit_cost_cents, 0), 2),
                                               'option_id', ri.option_id) order by i.name), '[]'::jsonb)
    into v_cost, v_missing, v_items
    from public.recipe_items ri join public.inventory_items i on i.tenant_id = ri.tenant_id and i.id = ri.item_id
   where ri.tenant_id = p_tenant and ri.product_id = p_product and (ri.option_id is null or ri.option_id = any (p_options));
  v_price := app.current_price(p_tenant, p_product, p_branch, now());
  select coalesce(sum(o.price_delta_cents), 0) into v_delta from public.product_options o where o.tenant_id = p_tenant and o.id = any (p_options);
  return jsonb_build_object('cost_cents', round(v_cost)::bigint, 'price_cents', case when v_price is not null then v_price + v_delta end,
                            'margin_cents', case when v_price is not null then v_price + v_delta - round(v_cost)::bigint end,
                            'margin_percent', case when v_price is not null and v_price + v_delta > 0 then round((v_price + v_delta - v_cost) * 100 / (v_price + v_delta), 1) end,
                            'items_without_cost', v_missing, 'items', v_items);
end $$;

-- ───────────── cupons ─────────────
create table public.coupons (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  code text not null,
  description text check (description is null or length(description) <= 200),
  kind text not null check (kind in ('percent','fixed')),
  value bigint not null check (value > 0),
  max_discount_cents bigint check (max_discount_cents is null or max_discount_cents > 0),
  min_order_cents bigint not null default 0 check (min_order_cents >= 0),
  starts_at timestamptz,
  ends_at timestamptz,
  max_uses int check (max_uses is null or max_uses > 0),
  max_uses_per_customer int check (max_uses_per_customer is null or max_uses_per_customer > 0),
  channels text[] not null default array['storefront','whatsapp','counter'] check (channels <> '{}' and channels <@ array['storefront','whatsapp','counter']),
  first_order_only boolean not null default false,
  is_active boolean not null default true,
  archived_at timestamptz,
  created_by uuid references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, code),
  check (code ~ '^[A-Z0-9_-]{3,30}$'),
  check (kind <> 'percent' or value between 1 and 100),
  check (kind = 'percent' or max_discount_cents is null),
  check (ends_at is null or starts_at is null or ends_at > starts_at)
);
create trigger coupons_updated before update on public.coupons for each row execute function app.set_updated_at();
create trigger coupons_archived before insert or update on public.coupons for each row execute function app.archive_deactivates();
create trigger coupons_audit after insert or update on public.coupons for each row execute function app.audit_row();

create table public.coupon_products (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  coupon_id uuid not null,
  product_id uuid not null,
  primary key (coupon_id, product_id),
  foreign key (tenant_id, coupon_id) references public.coupons (tenant_id, id) on delete cascade,
  foreign key (tenant_id, product_id) references public.products (tenant_id, id)
);

create table public.coupon_redemptions (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  coupon_id uuid not null,
  order_id uuid not null unique,
  customer_id uuid,
  discount_cents bigint not null check (discount_cents > 0),
  status text not null default 'reserved' check (status in ('reserved','redeemed','released')),
  created_at timestamptz not null default now(),
  redeemed_at timestamptz,
  released_at timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, coupon_id) references public.coupons (tenant_id, id),
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id),
  foreign key (tenant_id, customer_id) references public.customers (tenant_id, id) on delete set null (customer_id),
  check ((status = 'redeemed') = (redeemed_at is not null) or status = 'released'),
  check ((status = 'released') = (released_at is not null))
);
create index coupon_redemptions_coupon on public.coupon_redemptions (tenant_id, coupon_id, status);
create index coupon_redemptions_customer on public.coupon_redemptions (tenant_id, coupon_id, customer_id);
create trigger coupon_redemptions_no_delete before delete on public.coupon_redemptions for each row execute function app.block_mutation();

alter table public.orders add foreign key (tenant_id, coupon_id) references public.coupons (tenant_id, id);

create function app.guard_coupons() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then perform app.fail('coupon_delete_forbidden'); end if;
  new.code := upper(btrim(new.code));
  if tg_op = 'UPDATE' then
    if new.code <> old.code or new.tenant_id <> old.tenant_id then perform app.fail('coupon_code_immutable'); end if;
    if (new.kind <> old.kind or new.value <> old.value or new.min_order_cents <> old.min_order_cents
        or new.max_discount_cents is distinct from old.max_discount_cents or new.first_order_only <> old.first_order_only)
       and exists (select 1 from public.coupon_redemptions r where r.coupon_id = old.id) then
      perform app.fail('coupon_in_use', jsonb_build_object('hint', 'crie outro cupom'));
    end if;
    if new.max_uses is not null and new.max_uses < (select count(*) from public.coupon_redemptions r where r.coupon_id = old.id and r.status in ('reserved','redeemed')) then
      perform app.fail('max_uses_below_used');
    end if;
  end if;
  return new;
end $$;
create trigger coupons_guard before insert or update or delete on public.coupons for each row execute function app.guard_coupons();

create function app.enforce_feature_coupons() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not app.plan_feature(new.tenant_id, 'coupons') then perform app.fail('plan_feature_unavailable', jsonb_build_object('feature', 'coupons')); end if;
  return null;
end $$;
create trigger coupons_feature after insert on public.coupons for each row execute function app.enforce_feature_coupons();

create function app.coupon_uses(p_coupon uuid, p_customer uuid default null, p_except_order uuid default null) returns int
language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.coupon_redemptions r
   where r.coupon_id = p_coupon and r.status in ('reserved','redeemed') and (p_customer is null or r.customer_id = p_customer)
     and (p_except_order is null or r.order_id <> p_except_order)
$$;

-- Cálculo do desconto no momento do pedido (substitui o esboço da Fase 3). Só calcula; quem reserva é o gancho do pedido.
create or replace function app.coupon_discount(p_tenant uuid, p_code text, p_subtotal_cents bigint, p_channel text, p_customer uuid, p_lines jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare c public.coupons; v_base bigint; v_disc bigint; v_restricted boolean;
begin
  if not app.plan_feature(p_tenant, 'coupons') then perform app.fail('coupon_invalid', jsonb_build_object('reason', 'coupons_not_available')); end if;
  select * into c from public.coupons where tenant_id = p_tenant and code = upper(btrim(p_code));
  if not found then perform app.fail('coupon_invalid', jsonb_build_object('reason', 'not_found')); end if;
  if not c.is_active or c.archived_at is not null then perform app.fail('coupon_invalid', jsonb_build_object('reason', 'inactive')); end if;
  if c.starts_at is not null and c.starts_at > now() then perform app.fail('coupon_invalid', jsonb_build_object('reason', 'not_started')); end if;
  if c.ends_at is not null and c.ends_at <= now() then perform app.fail('coupon_invalid', jsonb_build_object('reason', 'expired')); end if;
  if not (p_channel = any (c.channels)) then perform app.fail('coupon_invalid', jsonb_build_object('reason', 'channel')); end if;
  if p_subtotal_cents < c.min_order_cents then perform app.fail('coupon_invalid', jsonb_build_object('reason', 'min_order', 'min_order_cents', c.min_order_cents)); end if;
  if c.first_order_only and exists (select 1 from public.orders o where o.tenant_id = p_tenant and o.customer_id = p_customer and o.paid_at is not null) then
    perform app.fail('coupon_invalid', jsonb_build_object('reason', 'first_order_only'));
  end if;
  if c.max_uses is not null and app.coupon_uses(c.id) >= c.max_uses then perform app.fail('coupon_invalid', jsonb_build_object('reason', 'exhausted')); end if;
  if c.max_uses_per_customer is not null and app.coupon_uses(c.id, p_customer) >= c.max_uses_per_customer then
    perform app.fail('coupon_invalid', jsonb_build_object('reason', 'customer_limit'));
  end if;
  select exists (select 1 from public.coupon_products cp where cp.coupon_id = c.id) into v_restricted;
  if v_restricted then
    select coalesce(sum((l ->> 'line')::bigint), 0) into v_base from jsonb_array_elements(p_lines) l
     where exists (select 1 from public.coupon_products cp where cp.coupon_id = c.id and cp.product_id = (l ->> 'product_id')::uuid);
    if v_base = 0 then perform app.fail('coupon_invalid', jsonb_build_object('reason', 'no_eligible_products')); end if;
  else
    v_base := p_subtotal_cents;
  end if;
  v_disc := case c.kind when 'percent' then least((v_base * c.value) / 100, coalesce(c.max_discount_cents, v_base)) else least(c.value, v_base) end;
  v_disc := least(v_disc, p_subtotal_cents);
  if v_disc <= 0 then perform app.fail('coupon_invalid', jsonb_build_object('reason', 'no_discount')); end if;
  return jsonb_build_object('coupon_id', c.id, 'discount_cents', v_disc, 'code', c.code);
end $$;

-- Reserva (dentro da criação do pedido): trava o cupom e confere o limite de novo, então dois pedidos simultâneos não estouram os usos.
create function app.hook_coupon_reserve(p_tenant uuid, p_order uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.orders; c public.coupons;
begin
  select * into o from public.orders where tenant_id = p_tenant and id = p_order;
  if o.coupon_id is null then return; end if;
  select * into c from public.coupons where tenant_id = p_tenant and id = o.coupon_id for update;
  if c.max_uses is not null and app.coupon_uses(c.id, null, p_order) >= c.max_uses then
    perform app.fail('coupon_invalid', jsonb_build_object('reason', 'exhausted'));
  end if;
  if c.max_uses_per_customer is not null and app.coupon_uses(c.id, o.customer_id, p_order) >= c.max_uses_per_customer then
    perform app.fail('coupon_invalid', jsonb_build_object('reason', 'customer_limit'));
  end if;
  insert into public.coupon_redemptions (tenant_id, coupon_id, order_id, customer_id, discount_cents) values (p_tenant, c.id, p_order, o.customer_id, o.discount_cents);
end $$;

create function app.hook_coupon_redeem(p_tenant uuid, p_order uuid) returns void language sql security definer set search_path = '' as $$
  update public.coupon_redemptions set status = 'redeemed', redeemed_at = now() where tenant_id = p_tenant and order_id = p_order and status = 'reserved' $$;

-- Cancelou antes de a cozinha começar: o uso volta. Depois do preparo, o desconto já foi consumido.
create function app.hook_coupon_release(p_tenant uuid, p_order uuid) returns void language sql security definer set search_path = '' as $$
  update public.coupon_redemptions r set status = 'released', released_at = now()
   where r.tenant_id = p_tenant and r.order_id = p_order and r.status in ('reserved','redeemed')
     and exists (select 1 from public.orders o where o.tenant_id = r.tenant_id and o.id = r.order_id and o.preparing_at is null) $$;

create function app.guard_redemptions() returns trigger language plpgsql set search_path = '' as $$
begin
  if not app.is_internal() then perform app.fail('redemption_via_function_only'); end if;
  if new.coupon_id <> old.coupon_id or new.order_id <> old.order_id or new.discount_cents <> old.discount_cents then perform app.fail('redemption_identity_immutable'); end if;
  if old.status = 'released' then perform app.fail('redemption_released'); end if;
  return new;
end $$;
create trigger coupon_redemptions_guard before update on public.coupon_redemptions for each row execute function app.guard_redemptions();

insert into app.hooks (event, seq, fn) values
 ('order.created',   10, 'app.hook_coupon_reserve(uuid, uuid)'::regprocedure::regproc),
 ('order.paid',      30, 'app.hook_coupon_redeem(uuid, uuid)'::regprocedure::regproc),
 ('order.cancelled', 20, 'app.hook_coupon_release(uuid, uuid)'::regprocedure::regproc);

create function public.coupon_usage(p_tenant uuid, p_coupon uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c public.coupons;
begin
  if not app.has_permission(p_tenant, null, 'coupons.read') then perform app.fail('forbidden'); end if;
  select * into c from public.coupons where tenant_id = p_tenant and id = p_coupon;
  if not found then perform app.fail('coupon_not_found'); end if;
  return jsonb_build_object('code', c.code,
    'reserved', (select count(*) from public.coupon_redemptions r where r.coupon_id = c.id and r.status = 'reserved'),
    'redeemed', (select count(*) from public.coupon_redemptions r where r.coupon_id = c.id and r.status = 'redeemed'),
    'released', (select count(*) from public.coupon_redemptions r where r.coupon_id = c.id and r.status = 'released'),
    'discount_cents', (select coalesce(sum(r.discount_cents), 0) from public.coupon_redemptions r where r.coupon_id = c.id and r.status = 'redeemed'),
    'remaining', case when c.max_uses is null then null else greatest(c.max_uses - app.coupon_uses(c.id), 0) end);
end $$;

-- ───────────── RLS e privilégios ─────────────
alter table public.inventory_items enable row level security;
alter table public.inventory_balances enable row level security;
alter table public.inventory_movements enable row level security;
alter table public.recipe_items enable row level security;
alter table public.coupons enable row level security;
alter table public.coupon_products enable row level security;
alter table public.coupon_redemptions enable row level security;

create policy inventory_items_read on public.inventory_items for select to authenticated using (app.has_permission(tenant_id, null, 'inventory.read'));
create policy inventory_items_insert on public.inventory_items for insert to authenticated with check (app.can_write(tenant_id, null, 'inventory.write'));
create policy inventory_items_update on public.inventory_items for update to authenticated
  using (app.can_write(tenant_id, null, 'inventory.write')) with check (app.can_write(tenant_id, null, 'inventory.write'));
create policy inventory_balances_read on public.inventory_balances for select to authenticated using (app.has_permission(tenant_id, branch_id, 'inventory.read'));
create policy inventory_movements_read on public.inventory_movements for select to authenticated using (app.has_permission(tenant_id, branch_id, 'inventory.read'));
create policy recipe_items_read on public.recipe_items for select to authenticated using (app.has_permission(tenant_id, null, 'inventory.read'));
create policy recipe_items_insert on public.recipe_items for insert to authenticated with check (app.can_write(tenant_id, null, 'inventory.write'));
create policy recipe_items_update on public.recipe_items for update to authenticated
  using (app.can_write(tenant_id, null, 'inventory.write')) with check (app.can_write(tenant_id, null, 'inventory.write'));
create policy recipe_items_delete on public.recipe_items for delete to authenticated using (app.can_write(tenant_id, null, 'inventory.write'));
create policy coupons_read on public.coupons for select to authenticated using (app.has_permission(tenant_id, null, 'coupons.read'));
create policy coupons_insert on public.coupons for insert to authenticated with check (app.can_write(tenant_id, null, 'coupons.manage'));
create policy coupons_update on public.coupons for update to authenticated
  using (app.can_write(tenant_id, null, 'coupons.manage')) with check (app.can_write(tenant_id, null, 'coupons.manage'));
create policy coupon_products_read on public.coupon_products for select to authenticated using (app.has_permission(tenant_id, null, 'coupons.read'));
create policy coupon_products_insert on public.coupon_products for insert to authenticated with check (app.can_write(tenant_id, null, 'coupons.manage'));
create policy coupon_products_delete on public.coupon_products for delete to authenticated using (app.can_write(tenant_id, null, 'coupons.manage'));
create policy coupon_redemptions_read on public.coupon_redemptions for select to authenticated using (app.has_permission(tenant_id, null, 'coupons.read'));

grant select on public.inventory_balances, public.inventory_movements, public.coupon_redemptions to authenticated;
grant select, insert, update on public.inventory_items, public.coupons to authenticated;
grant select, insert, update, delete on public.recipe_items to authenticated;
grant select, insert, delete on public.coupon_products to authenticated;
grant execute on function public.record_stock_movement(uuid, uuid, uuid, text, numeric, text, numeric), public.set_stock_count(uuid, uuid, uuid, numeric, text),
  public.stock_overview(uuid, uuid), public.recipe_cost(uuid, uuid, uuid, uuid[]), public.coupon_usage(uuid, uuid) to authenticated;
