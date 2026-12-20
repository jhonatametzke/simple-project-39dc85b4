-- MarmitaFlow · 0016 · vitrine do cliente
-- 1) store_info passa a dizer como a loja recebe e cobra de verdade (modalidades e formas de pagamento disponíveis) e onde fica a unidade.
-- 2) store_quote: cotação do pedido (subtotal, cupom, taxa de entrega, total) com as MESMAS regras e os mesmos erros do create_order, sem criar nada.

-- ───────────── store_info: acrescenta o que o checkout precisa (nenhuma chave existente muda) ─────────────
create or replace function public.store_info(p_slug text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_t uuid := app.tenant_by_slug(p_slug); v_def uuid;
begin
  if v_t is null or not app.store_visible(v_t) then return null; end if;
  select b.id into v_def from public.branches b where b.tenant_id = v_t and b.is_default;
  return (
    select jsonb_build_object(
      'slug', t.slug, 'name', t.name, 'description', s.description, 'logo', s.logo_path, 'banner', s.banner_path,
      'contact_phone', s.contact_phone, 'whatsapp_phone', s.whatsapp_phone,
      'min_order_cents', s.min_order_cents, 'paused', s.store_paused,
      'open', app.is_open(v_t, v_def, now()),
      -- como o cliente pode receber e pagar AGORA: o que a loja ligou e, no pagamento, só o que a conta do provedor também aceita
      'modalities', (select coalesce(jsonb_agg(m order by case m when 'delivery' then 1 else 2 end), '[]'::jsonb)
                       from unnest(s.modalities_enabled) m where m in ('delivery','pickup')),
      'payment_methods', (select coalesce(jsonb_agg(m order by case m when 'pix' then 1 when 'credit_card' then 2 else 3 end), '[]'::jsonb)
                            from unnest(s.payment_methods_enabled) m
                           where exists (select 1 from public.payment_provider_accounts a
                                          where a.tenant_id = v_t and a.status = 'active' and m = any (a.methods_enabled))),
      'prep_time_min', s.prep_time_min, 'delivery_time_min', s.delivery_time_min,
      'branches', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'city', b.city, 'district', b.district,
                                                             'street', b.street, 'number', b.number, 'state', b.state,
                                                             'default', b.is_default, 'open', app.is_open(v_t, b.id, now()))
                                              order by b.is_default desc, b.name), '[]'::jsonb)
                     from public.branches b where b.tenant_id = v_t and b.is_active),
      'hours', (select coalesce(jsonb_agg(jsonb_build_object('weekday', h.weekday, 'opens_min', h.opens_min, 'closes_min', h.closes_min)
                                          order by h.weekday, h.opens_min), '[]'::jsonb)
                  from public.business_hours h where h.tenant_id = v_t and h.branch_id = v_def))
    from public.tenants t join public.tenant_settings s on s.tenant_id = t.id where t.id = v_t);
end $$;

-- ───────────── store_quote ─────────────
-- Roda o create_order inteiro dentro de um sub-bloco e desfaz tudo no fim (levantando um erro próprio, P0777, que leva o resultado).
-- Assim a cotação nunca difere do pedido de verdade e nada fica gravado: nem cliente, nem número de pedido, nem reserva de cupom.
-- Sem nome e telefone válidos (o cliente ainda está digitando), cota com um cliente fictício; o cupom «uma vez por cliente» só é conferido de verdade no pedido.
create function public.store_quote(p_slug text, p_in jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_t uuid := app.tenant_by_slug(p_slug); v_in jsonb; v_cust jsonb; v_res jsonb; v_phone text; v_detail text;
begin
  if v_t is null then perform app.fail('store_unavailable'); end if;
  if coalesce(jsonb_typeof(p_in), '') <> 'object' then perform app.fail('invalid_payload'); end if;
  v_in := p_in - 'checkout_token' - 'expected_total_cents';                         -- cotar nunca reaproveita um pedido já feito
  v_cust := v_in -> 'customer';
  v_phone := case when jsonb_typeof(v_cust) = 'object' then app.normalize_phone(v_cust ->> 'phone') end;
  if coalesce(jsonb_typeof(v_cust), '') <> 'object' or length(btrim(coalesce(v_cust ->> 'name', ''))) < 2
     or v_phone is null or v_phone !~ '^\d{10,15}$' then
    v_in := jsonb_set(v_in, '{customer}', jsonb_build_object('name', 'Cliente', 'phone', '99999999999'));
  end if;
  begin
    v_res := app.create_order_core(v_t, v_in, 'storefront', null);
    raise exception 'quote_done' using errcode = 'P0777', detail = jsonb_build_object(
      'subtotal_cents', (v_res ->> 'subtotal_cents')::bigint, 'discount_cents', (v_res ->> 'discount_cents')::bigint,
      'delivery_fee_cents', (v_res ->> 'delivery_fee_cents')::bigint, 'total_cents', (v_res ->> 'total_cents')::bigint,
      'coupon_code', (select c.code from public.orders o join public.coupons c on c.tenant_id = o.tenant_id and c.id = o.coupon_id
                       where o.id = (v_res ->> 'order_id')::uuid))::text;
  exception when sqlstate 'P0777' then
    get stacked diagnostics v_detail = pg_exception_detail;
    return v_detail::jsonb;
  end;
end $$;

grant execute on function public.store_quote(text, jsonb) to anon, authenticated;
