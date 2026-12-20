const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export class AccountError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}

export function validate(input) {
  const email = String(input?.email ?? '').trim().toLowerCase();
  const name = String(input?.name ?? '').trim();
  const password = String(input?.password ?? '');
  if (!EMAIL.test(email) || email.length > 254) throw new AccountError('invalid_email');
  if (name.length < 2 || name.length > 80) throw new AccountError('invalid_name');
  if (password.length < 8) throw new AccountError('password_too_short');
  if (new TextEncoder().encode(password).length > 72) throw new AccountError('password_too_long');
  if (password.toLowerCase() === email) throw new AccountError('password_too_weak');
  return { email, name, password };
}

export async function createAccount({ caller, admin, input, log = () => {} }) {
  if (!(await caller.isPlatformAdmin())) throw new AccountError('forbidden', 403);
  const { email, name, password } = validate(input);
  const { data, error } = await admin.createUser({ email, password, email_confirm: true, user_metadata: { name } });
  if (error) {
    if (error.code === 'email_exists' || /already (been )?registered|already exists/i.test(error.message ?? '')) throw new AccountError('email_exists', 409);
    if (error.code === 'weak_password') throw new AccountError('password_too_weak');
    log('error', 'create_user_failed', { code: error.code ?? null, status: error.status ?? null });
    throw new AccountError('create_failed', 502);
  }
  const id = data.user.id;
  try {
    await caller.recordCreated(id);
  } catch {
    log('error', 'audit_failed_account_removed', { user: id });
    try { await admin.deleteUser(id); } catch { log('error', 'account_removal_failed', { user: id }); }
    throw new AccountError('audit_failed', 500);
  }
  log('info', 'account_created', { user: id });
  return { id, email, name };
}
