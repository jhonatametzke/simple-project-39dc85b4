-- Substituto LOCAL do login do Supabase (o GoTrue): senha com bcrypt, sessão com token, trava de tentativas.
-- NÃO é uma migração do produto e nunca vai junto com elas: em produção quem faz tudo isto é o Supabase Auth, e o banco só enxerga auth.uid().
-- Este arquivo entra depois do substituto básico (papéis, schema auth, auth.uid()) e antes das migrações.
--
-- Regras:
--   * a senha nunca é guardada: só o hash bcrypt (auth.users.encrypted_password); nenhum papel (anon/authenticated) lê esse schema;
--   * o login erra do mesmo jeito para e-mail inexistente e senha errada, e gasta o mesmo tempo de bcrypt nos dois casos;
--   * 5 erros em 15 minutos trancam aquele e-mail por 15 minutos (a contagem é por e-mail, exista ele ou não);
--   * a sessão é um token aleatório de 256 bits; o banco guarda só o SHA-256 dele; vale 12 horas ou até sair/trocar a senha.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

alter table auth.users
  add column encrypted_password text,
  add column last_sign_in_at timestamptz,
  add column banned_until timestamptz;
create unique index auth_users_email_lower_key on auth.users (lower(email));

create table auth.login_attempts (
  email text primary key,
  failures integer not null default 0,
  window_started_at timestamptz not null default now(),
  locked_until timestamptz
);

create table auth.local_sessions (
  token_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index local_sessions_user_idx on auth.local_sessions (user_id) where revoked_at is null;

-- Política de senha: devolve o código do problema, ou nulo quando a senha serve.
create function auth.password_check(p_password text, p_email text) returns text
language sql immutable as $$
  select case
    when p_password is null or char_length(p_password) < 8 then 'password_too_short'
    when octet_length(p_password) > 72 then 'password_too_long'
    when lower(p_password) = any (array['12345678','123456789','1234567890','12341234','11111111','00000000','password','password1',
                                        'senha123','senha1234','qwertyui','abcd1234','abcdefgh','marmita123','marmitaflow'])
      or p_password ~ '^(.)\1+$'
      or (p_email is not null and lower(p_password) in (lower(p_email), lower(split_part(p_email, '@', 1)))) then 'password_too_weak'
  end
$$;

-- Define a senha de um usuário (cadastro, redefinição feita por quem administra). Encerra as sessões abertas dele.
create function auth.set_password(p_user uuid, p_password text) returns void
language plpgsql security definer set search_path = auth, extensions, pg_temp as $$
declare v_email text; v_err text;
begin
  select email into v_email from auth.users where id = p_user;
  if not found then raise exception 'user_not_found'; end if;
  v_err := auth.password_check(p_password, v_email);
  if v_err is not null then raise exception '%', v_err; end if;
  -- o GoTrue usa custo 10; 8 aqui para a demonstração subir depressa
  update auth.users set encrypted_password = crypt(p_password, gen_salt('bf', 8)) where id = p_user;
  update auth.local_sessions set revoked_at = now() where user_id = p_user and revoked_at is null;
end $$;

-- Entrar com e-mail e senha. Devolve jsonb { ok, token, user_id, expires_at } ou { ok:false, error, locked_until? }.
-- Falha de credencial NÃO levanta erro: levantar desfaria a contagem de tentativas junto com a transação.
create function auth.sign_in_password(p_email text, p_password text) returns jsonb
language plpgsql security definer set search_path = auth, extensions, pg_temp as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_att auth.login_attempts%rowtype;
  v_user auth.users%rowtype;
  v_hash text; v_ok boolean; v_fail integer; v_token text; v_exp timestamptz; v_until timestamptz;
  v_dummy constant text := '$2a$08$' || repeat('.', 53);   -- hash de mentira: e-mail inexistente também gasta o tempo do bcrypt
begin
  if v_email = '' or char_length(v_email) > 254 or coalesce(p_password, '') = '' or octet_length(p_password) > 1024 then
    return jsonb_build_object('ok', false, 'error', 'invalid_credentials');
  end if;

  select * into v_att from auth.login_attempts where email = v_email for update;
  if found and v_att.locked_until is not null and v_att.locked_until > now() then
    return jsonb_build_object('ok', false, 'error', 'too_many_attempts', 'locked_until', v_att.locked_until);
  end if;

  select * into v_user from auth.users where lower(email) = v_email;
  v_hash := coalesce(v_user.encrypted_password, v_dummy);
  v_ok := crypt(p_password, v_hash) = v_hash
          and v_user.id is not null and v_user.encrypted_password is not null
          and (v_user.banned_until is null or v_user.banned_until <= now());

  if not v_ok then
    insert into auth.login_attempts as a (email, failures, window_started_at) values (v_email, 1, now())
    on conflict (email) do update set
      failures = case when a.window_started_at < now() - interval '15 minutes' then 1 else a.failures + 1 end,
      window_started_at = case when a.window_started_at < now() - interval '15 minutes' then now() else a.window_started_at end
    returning failures into v_fail;
    if v_fail >= 5 then
      v_until := now() + interval '15 minutes';
      update auth.login_attempts set locked_until = v_until where email = v_email;
      return jsonb_build_object('ok', false, 'error', 'too_many_attempts', 'locked_until', v_until);
    end if;
    return jsonb_build_object('ok', false, 'error', 'invalid_credentials');
  end if;

  delete from auth.login_attempts where email = v_email;
  delete from auth.local_sessions where expires_at < now() - interval '7 days' or revoked_at < now() - interval '7 days';
  v_token := encode(gen_random_bytes(32), 'hex');
  v_exp := now() + interval '12 hours';
  insert into auth.local_sessions (token_hash, user_id, expires_at) values (encode(digest(v_token, 'sha256'), 'hex'), v_user.id, v_exp);
  update auth.users set last_sign_in_at = now() where id = v_user.id;
  return jsonb_build_object('ok', true, 'token', v_token, 'user_id', v_user.id, 'expires_at', v_exp);
end $$;

-- Quem é o dono deste token? Nulo se não existe, venceu, foi encerrado ou o usuário foi bloqueado.
create function auth.session_user(p_token text) returns uuid
language sql stable security definer set search_path = auth, extensions, pg_temp as $$
  select s.user_id from auth.local_sessions s join auth.users u on u.id = s.user_id
   where s.token_hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex')
     and s.revoked_at is null and s.expires_at > now()
     and (u.banned_until is null or u.banned_until <= now())
$$;

create function auth.sign_out(p_token text) returns void
language sql security definer set search_path = auth, extensions, pg_temp as $$
  update auth.local_sessions set revoked_at = now()
   where token_hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex') and revoked_at is null
$$;

-- Trocar a própria senha (exige a atual). Encerra as outras sessões e mantém a de quem trocou (p_keep_token).
create function auth.change_password(p_old text, p_new text, p_keep_token text default null) returns jsonb
language plpgsql security definer set search_path = auth, extensions, pg_temp as $$
declare v_uid uuid := auth.uid(); v_user auth.users%rowtype; v_err text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  select * into v_user from auth.users where id = v_uid for update;
  if not found or v_user.encrypted_password is null or crypt(coalesce(p_old, ''), v_user.encrypted_password) <> v_user.encrypted_password then
    return jsonb_build_object('ok', false, 'error', 'wrong_password');
  end if;
  if p_new = p_old then return jsonb_build_object('ok', false, 'error', 'password_unchanged'); end if;
  v_err := auth.password_check(p_new, v_user.email);
  if v_err is not null then return jsonb_build_object('ok', false, 'error', v_err); end if;
  update auth.users set encrypted_password = crypt(p_new, gen_salt('bf', 8)) where id = v_uid;
  update auth.local_sessions set revoked_at = now()
   where user_id = v_uid and revoked_at is null
     and token_hash <> coalesce(encode(digest(p_keep_token, 'sha256'), 'hex'), '');
  return jsonb_build_object('ok', true);
end $$;

revoke all on function auth.password_check(text, text), auth.set_password(uuid, text), auth.sign_in_password(text, text),
  auth.session_user(text), auth.sign_out(text), auth.change_password(text, text, text) from public;
grant execute on function auth.sign_in_password(text, text), auth.session_user(text), auth.sign_out(text) to anon, authenticated, service_role;
grant execute on function auth.change_password(text, text, text) to authenticated;
grant execute on function auth.set_password(uuid, text) to service_role;
