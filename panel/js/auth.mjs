// Login do painel no ambiente local: fala com o substituto do GoTrue que mora no banco (db/local/auth_stub.sql).
// Para o Supabase de verdade, troque este arquivo por uma versão que chame supabase.auth.signInWithPassword, getSession, signOut e updateUser,
// devolvendo o mesmo que aqui; o resto do painel não muda, porque as permissões vêm do banco (my_access) e não do navegador.
//
// Interface:
//   signIn(email, senha)                  → { uid, token, expiresAt }   (erros: invalid_credentials, too_many_attempts{locked_until})
//   restore(token)                        → uid, ou null se a sessão venceu ou foi encerrada
//   signOut(token)                        → encerra a sessão no banco
//   changePassword(uid, atual, nova, token) → encerra as outras sessões e mantém a atual
import { ApiError } from './api.mjs';

export function createAuth(driver) {
  const check = r => {
    if (r?.ok) return r;
    throw new ApiError(r?.error ?? 'invalid_credentials', r?.locked_until ? { locked_until: r.locked_until } : {});
  };
  const code = e => new ApiError(String(e?.message ?? e).replace(/^error:\s*/i, ''));

  return {
    async signIn(email, password) {
      let r;
      try { r = (await driver.anon(`select auth.sign_in_password($1, $2) as r`, [email, password])).rows[0].r; }
      catch (e) { throw code(e); }
      check(r);
      return { uid: r.user_id, token: r.token, expiresAt: r.expires_at };
    },
    async restore(token) {
      if (!token) return null;
      try { return (await driver.anon(`select auth.session_user($1) as r`, [token])).rows[0].r ?? null; }
      catch (e) { throw code(e); }
    },
    async signOut(token) {
      if (!token) return;
      try { await driver.anon(`select auth.sign_out($1)`, [token]); } catch (e) { throw code(e); }
    },
    async changePassword(uid, oldPassword, newPassword, keepToken) {
      let r;
      try { r = (await driver.as(uid, `select auth.change_password($1, $2, $3) as r`, [oldPassword, newPassword, keepToken ?? null])).rows[0].r; }
      catch (e) { throw code(e); }
      check(r);
    },
  };
}
