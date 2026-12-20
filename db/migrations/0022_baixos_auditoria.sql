-- MarmitaFlow · 0022 · achados baixos da auditoria de 19/12/2026 (docs/AUDITORIA.md, B1 a B7)
--
-- B1  histórico de preços: nada altera nem apaga um período, e o autor é sempre o do servidor
-- B2  telefone dos colegas só para quem gere a equipe
-- B3  btree_gist sai do schema público
-- B4  índices de apoio nas chaves estrangeiras de consulta frequente
-- B7  payments.net_cents com limites
-- (B5 e B6 não são do banco: ver a auditoria; B6 foi para panel/server.mjs.)

-- ───────────── B1 · preços ─────────────
-- Os preços só mudam por set_product_price (security definer, com auditoria «price_changed»). O gatilho garante o resto,
-- inclusive contra quem entra com privilégio de serviço: o autor (created_by) é sempre o usuário da sessão, o único UPDATE
-- permitido é fechar o período vigente (valid_to nulo → data), e período fechado não muda nem some.
create function app.guard_product_prices() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();                          -- ignora o que veio no comando
    return new;
  elsif tg_op = 'UPDATE' then
    if old.valid_to is not null or new.valid_to is null
       or (new.tenant_id, new.id, new.product_id, new.branch_id, new.price_cents, new.valid_from, new.created_by)
          is distinct from (old.tenant_id, old.id, old.product_id, old.branch_id, old.price_cents, old.valid_from, old.created_by) then
      perform app.fail('price_history_locked');
    end if;
    return new;
  end if;
  perform app.fail('price_history_locked');                -- DELETE
  return null;
end $$;

create trigger product_prices_guard before insert or update or delete on public.product_prices
  for each row execute function app.guard_product_prices();

-- Quem insere preço sem sessão de usuário (serviço, importação) deixa rastro; o caminho normal já é auditado pela função.
create function app.audit_product_price_direct() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    perform app.audit(new.tenant_id, 'price_inserted_direct', 'products', new.product_id::text, null,
                      jsonb_build_object('price_cents', new.price_cents, 'branch_id', new.branch_id, 'valid_from', new.valid_from));
  end if;
  return null;
end $$;

create trigger product_prices_audit_direct after insert on public.product_prices
  for each row execute function app.audit_product_price_direct();

-- ───────────── B2 · telefone dos colegas ─────────────
-- A tabela users deixa de entregar o telefone: nome e foto continuam legíveis para quem divide restaurante (o painel mostra
-- quem fez o quê). O telefone vem pela visão users_visible, só para a própria pessoa, para quem pode ver a equipe
-- (team.read: dono e gerente) de um restaurante a que a pessoa pertence, e para a administração da plataforma.
revoke select on public.users from authenticated;
grant select (id, name, avatar_path, created_at, updated_at) on public.users to authenticated;

create function app.can_see_user_phone(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_user = auth.uid() or app.is_platform_admin() or exists (
    select 1 from public.tenant_memberships m
     where m.user_id = p_user and app.has_permission(m.tenant_id, null, 'team.read'))
$$;

-- A visão pertence ao dono do esquema (não vê RLS), então repete a regra de linhas de users_read.
create view public.users_visible with (security_barrier = true) as
  select u.id, u.name, u.avatar_path, u.created_at, u.updated_at,
         case when app.can_see_user_phone(u.id) then u.phone end as phone
    from public.users u
   where u.id = auth.uid() or app.shares_tenant(u.id) or app.is_platform_admin();
revoke all on public.users_visible from public;
grant select on public.users_visible to authenticated;
-- Quem lê uma visão precisa poder executar as funções que ela chama (o Postgres as executa com os privilégios de quem consulta).
grant execute on function app.can_see_user_phone(uuid) to authenticated;

-- ───────────── B3 · btree_gist fora do schema público ─────────────
-- As ~190 funções da extensão (gbt_*, *_dist) apareciam no schema exposto pela API. Os índices e as restrições de exclusão
-- (preços, horários, zonas) referenciam a extensão por OID e seguem valendo.
create schema if not exists extensions;
do $$
begin
  if (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname = 'btree_gist') <> 'extensions' then
    alter extension btree_gist set schema extensions;
  end if;
end $$;

-- ───────────── B4 · índices nas chaves estrangeiras de consulta frequente ─────────────
-- Tabelas que crescem com os pedidos e são lidas «dos filhos de um pedido, de um pagamento ou de um cliente». As demais chaves
-- sem índice ficam de fora de propósito: ver a lista com o motivo em test/baixos.test.mjs (um teste confere que toda chave
-- nova sem índice precisa ser decidida).
do $$
declare spec text; v_table text; v_cols text;
begin
  foreach spec in array array[
    'payments|tenant_id,order_id', 'refunds|tenant_id,order_id', 'payment_attempts|tenant_id,payment_id',
    'deliveries|tenant_id,order_id', 'deliveries|tenant_id,driver_id', 'delivery_incidents|tenant_id,delivery_id',
    'financial_transactions|tenant_id,order_id', 'financial_transactions|tenant_id,payment_id', 'financial_transactions|tenant_id,refund_id',
    'coupon_redemptions|tenant_id,order_id', 'coupon_redemptions|tenant_id,customer_id',
    'coupon_products|tenant_id,coupon_id', 'coupon_products|tenant_id,product_id',
    'message_logs|tenant_id,customer_id',
    'order_notes|tenant_id,order_id', 'order_cancellations|tenant_id,order_id',
    'order_items|tenant_id,product_id', 'order_item_options|tenant_id,order_item_id',
    'inventory_movements|tenant_id,order_id', 'inventory_balances|tenant_id,item_id',
    'recipe_items|tenant_id,item_id', 'recipe_items|tenant_id,option_id',
    'customer_consents|tenant_id,customer_id', 'customer_preferences|tenant_id,customer_id', 'data_subject_requests|tenant_id,customer_id',
    'notification_reads|user_id',
    'product_options|tenant_id,group_id', 'product_option_groups|tenant_id,product_id', 'product_images|tenant_id,product_id'
  ] loop
    v_table := split_part(spec, '|', 1); v_cols := split_part(spec, '|', 2);
    execute format('create index if not exists %I on public.%I (%s)', v_table || '_' || replace(v_cols, ',', '_') || '_fk', v_table, v_cols);
  end loop;
end $$;

-- ───────────── B7 · limites em payments.net_cents ─────────────
-- Valor líquido = valor menos a tarifa do provedor (nunca mais que o valor): entre 0 e o valor cobrado. Reembolso não mexe nele.
alter table public.payments add constraint payments_net_cents_range
  check (net_cents is null or (net_cents >= 0 and net_cents <= amount_cents));
