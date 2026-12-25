// Connects the page to Supabase: accounts, data and the AI tutor.
(() => {
  const C = window.NX_CONFIG || {}, ready = /^https?:\/\//.test(C.url || '') && !/^PASTE/.test(C.key || 'PASTE');
  const recovery = /type=recovery/.test(location.hash);
  const sb = ready ? supabase.createClient(C.url, C.key) : null;
  // Supabase errors become the short codes the page knows.
  const MAP = { invalid_credentials: 'wrong_login', user_already_exists: 'email_taken', email_exists: 'email_taken', weak_password: 'weak_password', same_password: 'same_password', email_address_invalid: 'bad_email', email_not_confirmed: 'confirm_email', email_address_not_authorized: 'email_off', over_email_send_rate_limit: 'email_off', over_request_rate_limit: 'rate_limited' };
  const OWN = ['not_allowed', 'bad_data', 'no_user', 'no_battle', 'rate_limited', 'daily_limit', 'signed_out'];
  const bad = e => { const c = e?.code && MAP[e.code] || OWN.find(k => e?.message === k) || (/fetch|network/i.test(e?.message || '') ? 'offline' : 'server_error'); return { code: c }; };
  const rpc = async (f, args) => { if (!sb) throw { code: 'no_config' }; const { data, error } = await sb.rpc(f, args); if (error) throw bad(error); return data; };
  const auth = async p => { if (!sb) throw { code: 'no_config' }; const { data, error } = await p(); if (error) throw bad(error); return data; };
  const home = () => location.origin + location.pathname;
  const watch = new Set(), poke = () => watch.forEach(w => w());
  setInterval(() => { if (!document.hidden) poke(); }, 5000); document.addEventListener('visibilitychange', () => { if (!document.hidden) poke(); });
  const sub = (load, cb, err) => { let was, off = false, on = false; const run = async () => { if (on || off) return; on = true; if (!(await me.catch(() => ({}))).id) { on = false; return; } try { const v = await load(), k = JSON.stringify(v.raw); if (!off && k !== was) { was = k; cb(v.snap); } } catch (e) { if (was === undefined && err) err(e); } on = false; }; watch.add(run); run(); return () => { off = true; watch.delete(run); }; };
  const one = async p => { const raw = await rpc('doc_get', { p }); return { raw, snap: { exists: raw.exists, data: () => raw.data, metadata: { fromCache: false } } }; };
  const many = async p => { const raw = await rpc('doc_list', { c: p }); return { raw, snap: { docs: raw.map(d => ({ id: d.id, data: () => d.data })), metadata: { fromCache: false } } }; };
  const db = {
    doc: p => ({ get: async () => (await one(p)).snap, set: async v => { await rpc('doc_put', { p, d: v }); poke(); }, delete: async () => { await rpc('doc_delete', { p }); poke(); }, onSnapshot: (cb, err) => sub(() => one(p), cb, err) }),
    collection: p => ({ onSnapshot: (cb, err) => sub(() => many(p), cb, err) }),
  };
  const b64 = b => new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok(f.result.split(',')[1]); f.onerror = no; f.readAsDataURL(b); });
  const sample = async (input, o = {}) => {
    const messages = typeof input === 'string' ? [{ role: 'user', content: input }] : input;
    const { data: { session } } = await sb.auth.getSession(); if (!session) throw { code: 'signed_out' };
    const body = JSON.stringify({ messages, long: !!o.long, image: o.images?.[0] ? await b64(o.images[0]) : undefined });
    let r; try { r = await fetch(C.url + '/functions/v1/ai', { method: 'POST', signal: o.signal, headers: { authorization: 'Bearer ' + session.access_token, apikey: C.key, 'content-type': 'application/json' }, body }); } catch (e) { throw { code: 'offline' }; }
    if (!r.ok) throw { code: (await r.json().catch(() => ({}))).code || 'ai_failed' };
    const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '', text = '', end = null;
    for (;;) { const { done, value } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true }); const L = buf.split('\n'); buf = L.pop(); for (const l of L) if (l) { const e = JSON.parse(l); if (e.end) end = e; else { text += e.t; o.onText?.({ text, delta: e.t }); } } }
    if (!end) throw { code: 'ai_failed' }; return { text, truncated: end.truncated };
  };
  sample.limits = async () => ({ images: true });
  sample.json = async (input, o) => { const { text } = await sample(input, { ...o, long: true }), a = text.indexOf('['), b = text.lastIndexOf(']'); return JSON.parse(text.slice(a, b + 1)); };
  const me = (async () => { if (!sb) return { id: null }; const { data: { session } } = await sb.auth.getSession(); return session ? { id: session.user.id, role: await rpc('my_role') } : { id: null }; })();
  me.catch(() => {});
  const user = { me: async () => { const m = await me; return { id: m.id, isOwner: m.role === 'owner', canEdit: m.role === 'owner' || m.role === 'admin' }; }, profiles: async ids => Object.fromEntries(ids.map(i => [i, { name: '' }])) };
  window.claude = { use: async n => ({ db, user, sample })[n] || null };
  window.NX = {
    recovery, ready,
    check: () => me.then(() => true, () => false),
    // Returns true when the student must open the email link first.
    signup: async b => { const d = await auth(() => sb.auth.signUp({ email: b.email, password: b.password, options: { data: { student: b.student }, emailRedirectTo: home() } })); if (!d.session && d.user && !d.user.identities?.length) throw { code: 'email_taken' }; return !d.session; },
    login: b => auth(() => sb.auth.signInWithPassword({ email: b.email.trim(), password: b.password })),
    forgot: email => auth(() => sb.auth.resetPasswordForEmail(email.trim(), { redirectTo: home() })),
    role: b => rpc('set_role', { mail: b.email, r: b.role }),
    password: async b => { if (!recovery) { const { data: { session } } = await sb.auth.getSession(); await auth(() => sb.auth.signInWithPassword({ email: session.user.email, password: b.old })); } await auth(() => sb.auth.updateUser({ password: b.password })); },
    logout: async () => { await auth(async () => ({ data: null, ...(await sb.auth.signOut({ scope: 'local' })) })); for (const k of ['ustaad', 'sch-log', 'sch-test', 'sch-name', 'sch-in', 'nx-seen']) try { localStorage.removeItem(k); } catch {} },
  };
})();
