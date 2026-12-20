-- MarmitaFlow · 0018 · o link do cliente deixa de ser legível por quem só lê pedidos (auditoria A1)
--
-- O `public_token` é a chave do link de acompanhamento do cliente e, pela rota aberta `customer_cancel_order`, também autoriza o
-- cancelamento com reembolso integral. Até aqui qualquer papel com `orders.read` (o financeiro inclusive) lia a coluna, e o texto das
-- mensagens ao cliente (`message_logs.body`, que leva o link). Dava para cancelar e reembolsar sem ter `orders.cancel`, e o registro
-- ficava como «pedido do cliente». Agora:
--   1. `orders.public_token` e `orders.checkout_token` saem do SELECT do papel `authenticated` (permissão por coluna);
--   2. as mensagens enviadas ao cliente só são lidas por quem opera pedidos (`orders.update`, o mesmo critério de `pending_messages`);
--   3. quem precisa do link pede por `order_customer_link`, que exige `orders.update` e deixa registro na auditoria.
-- Efeito colateral bom: o financeiro também deixa de ler telefone e texto das mensagens (minimização de dados, achado M4 em parte).
--
-- Coluna nova em `orders` NÃO é legível pelo painel até ganhar GRANT próprio: é o padrão seguro. `test/link-cliente.test.mjs` confere
-- que a lista de colunas legíveis é exatamente «todas menos as duas».

do $$
declare v_cols text;
begin
  select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into v_cols
    from pg_attribute a
   where a.attrelid = 'public.orders'::regclass and a.attnum > 0 and not a.attisdropped
     and a.attname not in ('public_token', 'checkout_token');
  revoke select on public.orders from authenticated;
  execute format('grant select (%s) on public.orders to authenticated', v_cols);
end $$;

drop policy message_logs_read on public.message_logs;
create policy message_logs_read on public.message_logs for select to authenticated
  using (app.has_permission(tenant_id, branch_id, 'orders.update'));

-- O link do cliente, só para quem já opera pedidos. Cada pedido de link fica na auditoria (quem, quando, de qual pedido).
-- Quem tem o link tem os mesmos poderes do cliente (acompanhar e cancelar), por isso a regra é a mesma de enviar mensagens ao cliente.
create function public.order_customer_link(p_tenant uuid, p_order uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.orders; v_slug text; v_base text;
begin
  select * into o from public.orders where tenant_id = p_tenant and id = p_order;
  if not found or not app.has_permission(p_tenant, o.branch_id, 'orders.update') then perform app.fail('forbidden'); end if;
  select t.slug, nullif(btrim(s.public_base_url), '') into v_slug, v_base
    from public.tenants t join public.tenant_settings s on s.tenant_id = t.id where t.id = p_tenant;
  perform app.audit(p_tenant, 'customer_link', 'orders', o.id::text);
  return jsonb_build_object(
    'token', o.public_token,
    'url', case when v_base is not null then rtrim(v_base, '/') || '/' || v_slug || '/pedido/' || o.public_token end);
end $$;

grant execute on function public.order_customer_link(uuid, uuid) to authenticated;
