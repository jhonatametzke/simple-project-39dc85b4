-- MarmitaFlow · 0001 · base
-- Convenções: ids uuid, dinheiro em centavos (_cents), estados em text + CHECK,
-- escrita sensível só por funções (schema app = interno, schema public = RPC exposta).
-- Pressupõe o ambiente Supabase/Lovable Cloud: schema auth, auth.uid() e os papéis
-- anon, authenticated e service_role.

create extension if not exists btree_gist;

create schema if not exists app;

-- Privilégios: nada é exposto por padrão. Cada migração concede só o que expõe.
-- O EXECUTE implícito de PUBLIC só é removido pelo ajuste global (sem IN SCHEMA).
alter default privileges revoke execute on functions from public;
alter default privileges in schema public revoke all on tables from anon, authenticated, public;
alter default privileges in schema public revoke all on functions from anon, authenticated, public;
alter default privileges in schema public revoke all on sequences from anon, authenticated, public;
alter default privileges in schema app revoke all on functions from anon, authenticated, public;
grant usage on schema app to anon, authenticated, service_role;

-- Erro padronizado: código estável na mensagem, detalhes em JSON no DETAIL.
create function app.fail(p_code text, p_detail jsonb default '{}'::jsonb)
returns void language plpgsql as $$
begin
  raise exception '%', p_code using errcode = 'P0001', detail = p_detail::text;
end $$;

create function app.set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

-- Tabelas só de inclusão: nenhuma alteração, exclusão ou truncate (invariante I9).
create function app.block_mutation() returns trigger language plpgsql as $$
begin
  raise exception 'append_only: % em % não é permitido', tg_op, tg_table_name using errcode = '55000';
end $$;

create function app.make_append_only(p_table regclass) returns void language plpgsql as $$
declare v_name text := replace(p_table::text, '.', '_');
begin
  execute format('create trigger %I before update or delete on %s for each row execute function app.block_mutation()', v_name || '_append_only', p_table);
  execute format('create trigger %I before truncate on %s for each statement execute function app.block_mutation()', v_name || '_no_truncate', p_table);
end $$;

-- Verdadeiro quando o código roda dentro de uma função de negócio (SECURITY DEFINER, executa como
-- dono) ou em manutenção. Falso para quem chega pela API (authenticated, anon, service_role).
-- Não usa parâmetro de sessão de propósito: qualquer usuário consegue ligar um parâmetro sozinho.
create function app.is_internal() returns boolean language sql stable as $$
  select current_user not in ('authenticated', 'anon', 'service_role')
$$;

-- Telefone normalizado: só dígitos, com DDI 55 quando vier com DDD apenas.
create function app.normalize_phone(p text) returns text language sql immutable as $$
  select case
    when d = '' then null
    when length(d) in (10, 11) then '55' || d
    else d
  end
  from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) x
$$;

grant execute on function app.fail(text, jsonb), app.is_internal(), app.normalize_phone(text) to anon, authenticated, service_role;
