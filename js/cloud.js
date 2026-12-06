/* Cloud leagues + commissioner accounts (Supabase). Disabled when config.js has no keys. */
SF.cloud = (() => {
  const cfg = window.SF_CONFIG || {};
  const enabled = !!(cfg.supabaseUrl && cfg.supabaseAnonKey && window.supabase?.createClient);
  const sb = enabled
    ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: true, detectSessionInUrl: true, flowType: 'pkce' } })
    : null;

  const here = () => location.origin + location.pathname;
  const need = () => { if (!sb) throw new Error('Cloud accounts are not configured (see config.js).'); };
  const check = ({ data, error }) => { if (error) throw new Error(error.message); return data; };

  async function user() {
    if (!sb) return null;
    const { data } = await sb.auth.getSession();
    return data.session?.user || null;
  }

  function onAuth(cb) {
    if (!sb) return;
    sb.auth.onAuthStateChange((event, session) => cb(event, session?.user || null));
  }

  async function signIn(email, password) { need(); return check(await sb.auth.signInWithPassword({ email, password })); }
  async function signUp(email, password) {
    need();
    return check(await sb.auth.signUp({ email, password, options: { emailRedirectTo: here() } }));
  }
  async function signOut() { if (sb) await sb.auth.signOut(); }
  async function resetPassword(email) { need(); return check(await sb.auth.resetPasswordForEmail(email, { redirectTo: here() })); }
  async function setPassword(password) { need(); return check(await sb.auth.updateUser({ password })); }

  function newCode() {
    const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
    const a = crypto.getRandomValues(new Uint8Array(8));
    return Array.from(a, (x) => abc[x % abc.length]).join('');
  }

  async function myLeagues() {
    if (!sb) return [];
    return check(await sb.from('leagues').select('code,name,updated_at').order('updated_at', { ascending: false }));
  }

  async function getLeague(code) {
    need();
    const rows = check(await sb.rpc('get_league', { p_code: String(code).toLowerCase() }));
    return rows && rows[0] ? rows[0] : null;
  }

  async function owns(code) {
    if (!sb || !(await user())) return false;
    const rows = check(await sb.from('leagues').select('code').eq('code', String(code).toLowerCase()).limit(1));
    return rows.length > 0;
  }

  async function createLeague(league) {
    need();
    for (let tries = 0; tries < 4; tries++) {
      const code = newCode();
      const { error } = await sb.from('leagues').insert({ code, name: league.name, data: league });
      if (!error) return code;
      if (!/duplicate|unique/i.test(error.message)) throw new Error(error.message);
    }
    throw new Error('Could not create a unique league code. Try again.');
  }

  async function saveLeague(code, league) {
    need();
    const rows = check(await sb.from('leagues').update({ name: league.name, data: league }).eq('code', code).select('code'));
    if (!rows.length) throw new Error('Not saved — you are not the commissioner of this league.');
  }

  async function deleteLeague(code) {
    need();
    check(await sb.from('leagues').delete().eq('code', code));
  }

  const shareUrl = (code) => `${here()}?league=${encodeURIComponent(code)}`;

  return { enabled, user, onAuth, signIn, signUp, signOut, resetPassword, setPassword, myLeagues, getLeague, owns, createLeague, saveLeague, deleteLeague, shareUrl };
})();
