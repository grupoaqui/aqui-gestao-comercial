'use strict';
// Aqui Resultado Comercial — servidor (sem dependências externas; Node 22+)
process.env.TZ = process.env.TZ || 'America/Recife';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = +process.env.PORT || 3000;
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUB = path.join(__dirname, 'public');
const SESSION_DAYS = 14, MINPW = 6;
fs.mkdirSync(DATA, { recursive: true });
const db = new DatabaseSync(path.join(DATA, 'app.db'));
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
create table if not exists emps(id integer primary key, json text not null);
create table if not exists users(id integer primary key autoincrement, email text unique not null, hash text not null, role text not null, emp_id integer, ref integer default 0, nome text);
create table if not exists items(emp_id integer not null, coll text not null, k text not null, val text not null, primary key(emp_id,coll,k));
create table if not exists sessions(tok text primary key, user_id integer not null, exp integer not null);
create table if not exists cfg(k text primary key, v text);`);
const q = (s) => db.prepare(s);
const tx = (fn) => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r } catch (e) { db.exec('ROLLBACK'); throw e } };

/* ---------- utilidades ---------- */
class Err extends Error { constructor(msg, code) { super(msg); this.code = code || 400 } }
const hashPw = (p) => { const s = crypto.randomBytes(16).toString('hex'); return 's1$' + s + '$' + crypto.scryptSync(p, s, 64).toString('hex') };
const checkPw = (p, h) => { const [, s, x] = h.split('$'); const a = Buffer.from(x, 'hex'), b = crypto.scryptSync(p, s, 64); return a.length === b.length && crypto.timingSafeEqual(a, b) };
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const normEmail = (e) => String(e || '').trim().toLowerCase();
const okEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 120;
const str = (s, n) => String(s == null ? '' : s).slice(0, n || 200);
function chkPw(p) { if (typeof p !== 'string' || p.length < MINPW) throw new Err('A senha precisa ter pelo menos ' + MINPW + ' caracteres.'); if (p.length > 200) throw new Err('Senha muito longa.') }

function licOf(e) {
  const t = iso(new Date()), d = Math.round((new Date(e.validade + 'T12:00') - new Date(t + 'T12:00')) / 864e5);
  if (e.ativa === false) return { k: 'bloq', d };
  if (d < 0) return { k: 'venc', d };
  return { k: 'ok', d };
}
const cfgGet = (k, def) => { const r = q('select v from cfg where k=?').get(k); return r ? r.v : def };
const cfgSet = (k, v) => q('insert into cfg(k,v) values(?,?) on conflict(k) do update set v=excluded.v').run(k, v);
const getEmp = (id) => { const r = q('select json from emps where id=?').get(id); return r ? JSON.parse(r.json) : null };
const putEmp = (e) => q('insert into emps(id,json) values(?,?) on conflict(id) do update set json=excluded.json').run(e.id, JSON.stringify(e));
const allEmps = () => q('select json from emps order by id').all().map(r => JSON.parse(r.json));
const emailTaken = (em, exceptUserId) => !!q('select id from users where email=? and id<>?').get(em, exceptUserId || 0);

/* ---------- dados da empresa ---------- */
const ARR = new Set(['v', 'o', 'av']), MAP = new Set(['done', 'res', 'pd', 'files']);
function getNid(eid) { const r = q("select val from items where emp_id=? and coll='nid' and k='x'").get(eid); return r ? +JSON.parse(r.val) : 10 }
function setNid(eid, n) { q("insert into items(emp_id,coll,k,val) values(?,'nid','x',?) on conflict(emp_id,coll,k) do update set val=excluded.val").run(eid, JSON.stringify(n)) }
const DEFX = () => [{ nome: 'Excelente', ate: null, cor: '#185FA5' }];
function loadData(eid, vend) {
  const D = { v: [], o: [], av: [], done: {}, res: {}, pd: {}, files: {}, fx: null, nid: getNid(eid) };
  const pre = vend ? vend + '|' : null;
  for (const r of q('select coll,k,val from items where emp_id=?').all(eid)) {
    const c = r.coll;
    if (c === 'nid') continue;
    const val = JSON.parse(r.val);
    if (ARR.has(c)) D[c].push(val);
    else if (MAP.has(c)) {
      if (pre && !r.k.startsWith(pre)) continue;
      D[c][r.k] = c === 'files' ? { n: val.n } : val;
    } else if (c === 'fx') D.fx = val;
  }
  for (const c of ARR) D[c].sort((a, b) => a.id - b.id);
  if (vend) {
    D.v = D.v.filter(x => x.id == vend);
    D.o = D.o.filter(x => x.para === 'all' || x.para == vend);
    D.av = D.av.filter(x => x.para === 'all' || (Array.isArray(x.para) && x.para.indexOf(vend) >= 0));
  }
  return D;
}
function pubEmp(e, full) {
  const o = { id: e.id, nome: e.nome, validade: e.validade, aviso: e.aviso, ativa: e.ativa !== false };
  if (full) Object.assign(o, { razao: e.razao, cnpj: e.cnpj, resp: e.resp, tel: e.tel, cidade: e.cidade, email: e.email, users: (e.users || []).map(u => ({ id: u.id, nome: u.nome, email: u.email })) });
  return o;
}
function bundle(u) {
  const b = { role: u.role, cfg: { contato: cfgGet('contato', 'rogerio.recife@alterdata.com.br') } };
  if (u.role === 'master') {
    b.user = 'm'; b.ma = u.id; b.un = u.nome;
    b.emps = allEmps().map(e => Object.assign(pubEmp(e, true), { nv: q("select count(*) c from users where role='vend' and emp_id=?").get(e.id).c }));
    b.mas = q("select id,nome,email from users where role='master' order by id").all().map(r => ({ id: r.id, nome: r.nome, email: r.email }));
    return b;
  }
  const e = getEmp(u.emp_id);
  b.cur = e.id;
  if (u.role === 'admin') {
    b.user = 'g'; b.ua = u.ref;
    b.un = u.ref ? u.nome : (e.resp || 'Administrador');
    b.emps = [pubEmp(e, true)]; b.data = loadData(e.id);
  } else {
    b.user = u.ref; b.un = u.nome;
    b.emps = [pubEmp(e, false)]; b.data = loadData(e.id, u.ref);
  }
  if (!b.data.fx) b.data.fx = DEFX();
  return b;
}

/* ---------- sincronização com permissões ---------- */
function applyOps(u, ops) {
  if (!Array.isArray(ops) || ops.length > 2000) throw new Err('Operação inválida.');
  const eid = u.emp_id, adm = u.role === 'admin', vid = u.ref;
  let nid = getNid(eid);
  const get = (c, k) => { const r = q('select val from items where emp_id=? and coll=? and k=?').get(eid, c, k); return r ? JSON.parse(r.val) : null };
  const put = (c, k, v) => { const s = JSON.stringify(v); if (s.length > 4e6) throw new Err('Arquivo muito grande.'); q('insert into items(emp_id,coll,k,val) values(?,?,?,?) on conflict(emp_id,coll,k) do update set val=excluded.val').run(eid, c, k, s) };
  const del = (c, k) => q('delete from items where emp_id=? and coll=? and k=?').run(eid, c, k);
  tx(() => {
    for (const op of ops) {
      if (!op || typeof op !== 'object') throw new Err('Operação inválida.');
      const c = op.c;
      if (ARR.has(c)) {
        const id = Math.floor(+op.id); if (!(id > 0)) throw new Err('Operação inválida.');
        const k = String(id), cur = get(c, k);
        if (!adm) { // vendedor: só pode registrar as próprias férias
          if (c !== 'v' || id != vid || op.del || !cur) throw new Err('Sem permissão.', 403);
          const fer = Array.isArray(op.val && op.val.fer) ? op.val.fer.filter(x => /^\d{4}-\d{2}$/.test(x)).slice(0, 60) : [];
          cur.fer = fer; put('v', k, cur); continue;
        }
        if (op.del) {
          del(c, k);
          if (c === 'v') { const us = q("select id from users where role='vend' and emp_id=? and ref=?").all(eid, id); us.forEach(x => { q('delete from sessions where user_id=?').run(x.id); q('delete from users where id=?').run(x.id) }) }
          continue;
        }
        if (!op.val || typeof op.val !== 'object' || Array.isArray(op.val)) throw new Err('Operação inválida.');
        if (c === 'v' && !cur) throw new Err('Cadastre vendedores pelo botão de cadastro.', 400);
        const val = Object.assign({}, op.val, { id }); delete val.senha;
        if (c === 'v') { val.login = cur.login; val.email = cur.email }
        put(c, k, val);
      } else if (MAP.has(c)) {
        const k = str(op.k, 200);
        if (!k) throw new Err('Operação inválida.');
        if (!adm && !k.startsWith(vid + '|')) throw new Err('Sem permissão.', 403);
        if (op.del) { if (adm || c === 'pd' || c === 'res') del(c, k); else if (!adm) throw new Err('Sem permissão.', 403); continue }
        if (c === 'done') put(c, k, adm ? (+op.val || Date.now()) : Date.now());
        else if (c === 'res') { if (typeof op.val !== 'number' || !isFinite(op.val)) throw new Err('Valor inválido.'); put(c, k, op.val) }
        else if (c === 'files') {
          const old = get('files', k), v = op.val || {};
          const d = v.d !== undefined ? str(v.d, 3.2e6) : (old && old.d);
          if (!d) throw new Err('Arquivo inválido.');
          put(c, k, { n: str(v.n, 200), d });
        } else { if (!op.val || typeof op.val !== 'object') throw new Err('Operação inválida.'); put(c, k, op.val) }
      } else if (c === 'fx') {
        if (!adm || !Array.isArray(op.val) || op.val.length < 1 || op.val.length > 30) throw new Err('Sem permissão.', 403);
        put('fx', 'x', op.val.map(b => ({ nome: str(b.nome, 60), ate: b.ate == null ? null : +b.ate, cor: str(b.cor, 20) })));
      } else if (c === 'nid') {
        if (!adm) continue; nid = Math.max(nid, Math.floor(+op.val) || 0);
      } else throw new Err('Operação inválida.');
    }
    setNid(eid, nid);
  });
  return nid;
}

/* ---------- autenticação ---------- */
const fails = new Map();
function throttle(key, ok) {
  const now = Date.now(), f = fails.get(key) || { n: 0, until: 0 };
  if (ok === undefined) { if (f.until > now) throw new Err('Muitas tentativas. Tente novamente em alguns minutos.', 429); return }
  if (ok) fails.delete(key); else { f.n++; if (f.n >= 8) { f.until = now + 10 * 60e3; f.n = 0 } fails.set(key, f) }
}
function newSession(uid) {
  const tok = crypto.randomBytes(32).toString('hex'), exp = Date.now() + SESSION_DAYS * 864e5;
  q('insert into sessions(tok,user_id,exp) values(?,?,?)').run(sha(tok), uid, exp); return tok;
}
function cookieOf(req) { const o = {}; String(req.headers.cookie || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()) }); return o }
function sessUser(req) {
  const t = cookieOf(req).sid; if (!t) return null;
  const r = q('select s.exp,u.* from sessions s join users u on u.id=s.user_id where s.tok=?').get(sha(t));
  if (!r) return null;
  if (r.exp < Date.now()) { q('delete from sessions where tok=?').run(sha(t)); return null }
  return r;
}
function checkLic(u) {
  if (u.role === 'master') return;
  const e = getEmp(u.emp_id), l = licOf(e), c = cfgGet('contato', '');
  if (l.k === 'bloq') throw new Err('O acesso desta empresa está bloqueado. Fale com: ' + c, 403);
  if (l.k === 'venc') {
    const f = e.validade.split('-').reverse().join('/');
    throw new Err('A licença venceu em ' + f + '. ' + (u.role === 'admin' ? 'Para renovar, fale com: ' + c : 'Avise o administrador da sua empresa.'), 403);
  }
}

/* ---------- criação de usuários / empresas ---------- */
function addUser(email, pw, role, empId, ref, nome) {
  email = normEmail(email); if (!okEmail(email)) throw new Err('E-mail inválido.');
  if (emailTaken(email)) throw new Err('Esse e-mail já está cadastrado.');
  chkPw(pw);
  return Number(q('insert into users(email,hash,role,emp_id,ref,nome) values(?,?,?,?,?,?)').run(email, hashPw(pw), role, empId || null, ref || 0, str(nome, 120)).lastInsertRowid);
}
function empFields(b) {
  const nome = str(b.nome, 120).trim(), validade = str(b.validade, 10), aviso = parseInt(b.aviso, 10);
  if (!nome || !/^\d{4}-\d{2}-\d{2}$/.test(validade)) throw new Err('Preencha nome, e-mail e validade');
  if (isNaN(aviso) || aviso < 0 || aviso > 365) throw new Err('Dias de aviso: de 0 a 365');
  return { nome, razao: str(b.razao, 150), cnpj: str(b.cnpj, 30), resp: str(b.resp, 120), tel: str(b.tel, 40), cidade: str(b.cidade, 80), validade, aviso };
}
function seed() {
  if (!q("select id from users where role='master'").get()) {
    const em = normEmail(process.env.MASTER_EMAIL || 'grupoaqui.adm@gmail.com');
    let pw = process.env.MASTER_PASSWORD, gen = false;
    if (!pw || pw.length < MINPW) { pw = crypto.randomBytes(9).toString('base64url'); gen = true }
    addUser(em, pw, 'master', null, 0, 'Administrador');
    console.log('\n=== Administrador do sistema criado ===\n  e-mail: ' + em + (gen ? '\n  senha provisória: ' + pw + '\n  (anote e troque em "Alterar senha"; defina MASTER_PASSWORD para escolher a sua)' : '\n  senha: a definida em MASTER_PASSWORD') + '\n');
  }
  const rp = process.env.RESET_MASTER_PASSWORD;
  if (rp) {
    if (rp.length < MINPW) console.log('RESET_MASTER_PASSWORD ignorada: use ao menos ' + MINPW + ' caracteres.');
    else {
      const em = normEmail(process.env.MASTER_EMAIL || 'grupoaqui.adm@gmail.com'), r = q("select id from users where email=? and role='master'").get(em);
      if (r) { q('update users set hash=? where id=?').run(hashPw(rp), r.id); q('delete from sessions where user_id=?').run(r.id); console.log('Senha do administrador ' + em + ' redefinida. Remova RESET_MASTER_PASSWORD das variáveis.') }
      else { addUser(em, rp, 'master', null, 0, 'Administrador'); console.log('Administrador ' + em + ' criado com a senha de RESET_MASTER_PASSWORD.') }
    }
  }
  if (!cfgGet('contato', null)) cfgSet('contato', process.env.CONTATO_EMAIL || 'rogerio.recife@alterdata.com.br');
  if (process.env.SEED_DEMO === '1' && !q('select id from emps limit 1').get()) {
    const t = new Date(), ad = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d) };
    const e = { id: 1, nome: 'Empresa Demo', razao: 'Empresa Demo Ltda', cnpj: '', resp: 'Responsável Demo', tel: '', cidade: '', email: 'admin@empresa.com', validade: ad(365), aviso: 30, ativa: true, users: [] };
    putEmp(e); addUser(e.email, 'demo1234', 'admin', 1, 0, e.resp);
    const vs = [['Ana Souza', 'ana@empresa.com'], ['Bruno Lima', 'bruno@empresa.com'], ['Carla Dias', 'carla@empresa.com']];
    vs.forEach((x, i) => { const id = i + 1; addUser(x[1], 'demo1234', 'vend', 1, id, x[0]); q("insert into items values(1,'v',?,?)").run(String(id), JSON.stringify({ id, nome: x[0], login: x[1], email: x[1], tel: '', meta: 0, metas: { [t.getFullYear()]: { meta: 1200000 - i * 200000, ini: null, rampa: false, mm: {} } } })) });
    [[1, 'Registrar visitas do dia no CRM', 'dia'], [2, 'Enviar relatório semanal de pipeline', 'semana']].forEach(x => q("insert into items values(1,'o',?,?)").run(String(x[0]), JSON.stringify({ id: x[0], t: x[1], per: x[2], para: 'all', c: ad(-6) })));
    setNid(1, 10);
    console.log('Dados de demonstração criados (admin@empresa.com / demo1234).');
  }
}

/* ---------- rotas ---------- */
const routes = {};
const R = (m, p, auth, fn) => { routes[m + ' ' + p] = { auth, fn } };

R('POST', '/api/login', null, (req, b, u, res) => {
  const em = normEmail(b.email), modo = b.modo, pw = String(b.senha || ''), key = (req.ip || '') + '|' + em;
  throttle(key);
  const role = modo === 'm' ? 'master' : modo === 'g' ? 'admin' : 'vend';
  const r = q('select * from users where email=?').get(em);
  if (!r || r.role !== role || !checkPw(pw, r.hash)) { throttle(key, false); throw new Err('Login ou senha incorretos.', 401) }
  throttle(key, true); checkLic(r);
  res.tok = newSession(r.id);
  return bundle(r);
});
R('POST', '/api/logout', 'any', (req, b, u, res) => { const t = cookieOf(req).sid; if (t) q('delete from sessions where tok=?').run(sha(t)); res.clear = true; return { ok: true } });
R('GET', '/api/state', 'any', (req, b, u) => bundle(u));
R('POST', '/api/sync', 'comp', (req, b, u) => ({ ok: true, nid: applyOps(u, b.ops) }));
R('POST', '/api/file', 'comp', (req, b, u) => {
  const k = str(b.k, 200); if (u.role === 'vend' && !k.startsWith(u.ref + '|')) throw new Err('Sem permissão.', 403);
  const r = q("select val from items where emp_id=? and coll='files' and k=?").get(u.emp_id, k); if (!r) throw new Err('Arquivo não encontrado.', 404);
  return JSON.parse(r.val);
});
R('POST', '/api/chgpw', 'any', (req, b, u) => {
  if (!checkPw(String(b.atual || ''), u.hash)) throw new Err('A senha atual está incorreta.');
  chkPw(b.nova); if (b.nova === b.atual) throw new Err('A nova senha deve ser diferente da atual.');
  q('update users set hash=? where id=?').run(hashPw(b.nova), u.id);
  const t = cookieOf(req).sid; q('delete from sessions where user_id=? and tok<>?').run(u.id, sha(t || ''));
  return { ok: true };
});
R('POST', '/api/vend', 'adm', (req, b, u) => tx(() => {
  const nome = str(b.nome, 120).trim(), email = normEmail(b.email); if (!nome) throw new Err('Preencha nome, e-mail e senha');
  const nid = getNid(u.emp_id), id = nid;
  addUser(email, b.senha, 'vend', u.emp_id, id, nome);
  const v = { id, nome, login: email, email, tel: str(b.tel, 40), meta: 0 };
  q("insert into items(emp_id,coll,k,val) values(?,'v',?,?)").run(u.emp_id, String(id), JSON.stringify(v));
  setNid(u.emp_id, nid + 1);
  return { v, nid: nid + 1 };
}));
R('POST', '/api/vend/senha', 'adm', (req, b, u) => {
  const r = q("select id from users where role='vend' and emp_id=? and ref=?").get(u.emp_id, Math.floor(+b.id));
  if (!r) throw new Err('Vendedor não encontrado.', 404); chkPw(b.np);
  q('update users set hash=? where id=?').run(hashPw(b.np), r.id); q('delete from sessions where user_id=?').run(r.id); return { ok: true };
});

// painel do administrador do sistema
R('POST', '/api/m/emp', 'master', (req, b) => tx(() => {
  const f = empFields(b), em = normEmail(b.email);
  if (b.id) {
    const e = getEmp(+b.id); if (!e) throw new Err('Empresa não encontrada.', 404);
    const pu = q("select id from users where role='admin' and emp_id=? and ref=0").get(e.id);
    if (em !== e.email) { if (!okEmail(em)) throw new Err('E-mail inválido.'); if (emailTaken(em, pu.id)) throw new Err('Esse e-mail já está cadastrado.'); q('update users set email=? where id=?').run(em, pu.id) }
    if (b.senha) { chkPw(b.senha); q('update users set hash=? where id=?').run(hashPw(b.senha), pu.id); q('delete from sessions where user_id=?').run(pu.id) }
    q('update users set nome=? where id=?').run(f.resp, pu.id);
    putEmp(Object.assign(e, f, { email: em })); return { ok: true, id: e.id, novo: false };
  }
  const id = (q('select max(id) m from emps').get().m || 0) + 1;
  addUser(em, b.senha, 'admin', id, 0, f.resp);
  putEmp(Object.assign({ id, email: em, ativa: true, users: [] }, f)); setNid(id, 10);
  return { ok: true, id, novo: true };
}));
const mEmp = (b) => { const e = getEmp(Math.floor(+b.id)); if (!e) throw new Err('Empresa não encontrada.', 404); return e };
R('POST', '/api/m/renov', 'master', (req, b) => { const e = mEmp(b), t = iso(new Date()), base = e.validade > t ? e.validade : t, d = new Date(base + 'T12:00'); d.setFullYear(d.getFullYear() + 1); e.validade = iso(d); putEmp(e); return { ok: true, validade: e.validade } });
R('POST', '/api/m/blq', 'master', (req, b) => { const e = mEmp(b); e.ativa = e.ativa === false; putEmp(e); if (!e.ativa) q('delete from sessions where user_id in (select id from users where emp_id=?)').run(e.id); return { ok: true, ativa: e.ativa } });
R('POST', '/api/m/user', 'master', (req, b) => tx(() => {
  const e = mEmp(b), nome = str(b.nome, 120).trim(); if (!nome) throw new Err('Preencha nome, e-mail e senha');
  e.users = e.users || []; const uid = Math.max.apply(null, e.users.map(x => x.id).concat([0])) + 1;
  addUser(b.email, b.senha, 'admin', e.id, uid, nome); e.users.push({ id: uid, nome, email: normEmail(b.email) }); putEmp(e); return { ok: true };
}));
R('POST', '/api/m/deluser', 'master', (req, b) => tx(() => {
  const e = mEmp(b), uid = Math.floor(+b.uid), r = q("select id from users where role='admin' and emp_id=? and ref=?").get(e.id, uid);
  if (!r || !uid) throw new Err('Usuário não encontrado.', 404);
  q('delete from sessions where user_id=?').run(r.id); q('delete from users where id=?').run(r.id); e.users = (e.users || []).filter(x => x.id !== uid); putEmp(e); return { ok: true };
}));
R('POST', '/api/m/setpw', 'master', (req, b) => {
  let r;
  if (b.k === 'a') r = q("select id from users where role='master' and id=?").get(Math.floor(+b.a));
  else if (b.k === 'p') r = q("select id from users where role='admin' and emp_id=? and ref=0").get(Math.floor(+b.a));
  else if (b.k === 'u') r = q("select id from users where role='admin' and emp_id=? and ref=?").get(Math.floor(+b.a), Math.floor(+b.b));
  if (!r) throw new Err('Usuário não encontrado.', 404); chkPw(b.np);
  q('update users set hash=? where id=?').run(hashPw(b.np), r.id); q('delete from sessions where user_id=?').run(r.id); return { ok: true };
});
R('POST', '/api/m/adm', 'master', (req, b) => { const nome = str(b.nome, 120).trim(); if (!nome) throw new Err('Preencha nome, e-mail e senha'); addUser(b.email, b.senha, 'master', null, 0, nome); return { ok: true } });
R('POST', '/api/m/deladm', 'master', (req, b, u) => {
  const id = Math.floor(+b.id); if (id === u.id) throw new Err('Você não pode remover o seu próprio acesso');
  if (q("select count(*) c from users where role='master'").get().c <= 1) throw new Err('É preciso manter ao menos um administrador');
  q("delete from sessions where user_id in (select id from users where id=? and role='master')").run(id); q("delete from users where id=? and role='master'").run(id); return { ok: true };
});
R('POST', '/api/m/cfg', 'master', (req, b) => { cfgSet('contato', str(b.contato, 160).trim()); return { ok: true } });

/* ---------- servidor HTTP ---------- */
function send(res, code, obj, extra) {
  const body = JSON.stringify(obj);
  res.writeHead(code, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, extra || {}));
  res.end(body);
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const SEC = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" };

const server = http.createServer((req, res) => {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  req.ip = fwd || req.socket.remoteAddress;
  const secure = process.env.COOKIE_SECURE === '1' || req.headers['x-forwarded-proto'] === 'https';
  const url = new URL(req.url, 'http://x');
  for (const h in SEC) res.setHeader(h, SEC[h]);
  if (secure) res.setHeader('Strict-Transport-Security', 'max-age=15552000');

  if (url.pathname === '/health') return send(res, 200, { ok: true });
  if (url.pathname === '/api/m/backup' && req.method === 'GET') {
    const u = sessUser(req); if (!u || u.role !== 'master') return send(res, 401, { err: 'Sem permissão.' });
    const f = path.join(DATA, 'backup-' + Date.now() + '.db');
    try { db.exec("VACUUM INTO '" + f.replace(/'/g, "''") + "'"); const d = fs.readFileSync(f); fs.unlinkSync(f); res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="backup-' + iso(new Date()) + '.db"', 'Cache-Control': 'no-store' }); return res.end(d) }
    catch (e) { return send(res, 500, { err: 'Falha ao gerar o backup.' }) }
  }
  if (url.pathname.startsWith('/api/')) {
    const rt = routes[req.method + ' ' + url.pathname];
    if (!rt) return send(res, 404, { err: 'Não encontrado.' });
    const chunks = []; let size = 0, dead = false;
    req.on('data', c => { size += c.length; if (size > 7e6) { dead = true; send(res, 413, { err: 'Dados grandes demais.' }); req.destroy() } else chunks.push(c) });
    req.on('end', () => {
      if (dead) return;
      try {
        let b = {};
        if (req.method === 'POST') {
          if (!/application\/json/.test(req.headers['content-type'] || '')) throw new Err('Requisição inválida.');
          try { b = JSON.parse(Buffer.concat(chunks).toString() || '{}') } catch (e) { throw new Err('Requisição inválida.') }
          if (!b || typeof b !== 'object') b = {};
        }
        let u = null;
        if (rt.auth) {
          u = sessUser(req); if (!u) throw new Err('Sessão expirada. Entre novamente.', 401);
          if (rt.auth === 'master' && u.role !== 'master') throw new Err('Sem permissão.', 403);
          if (rt.auth === 'adm' && u.role !== 'admin') throw new Err('Sem permissão.', 403);
          if (rt.auth === 'comp' && u.role === 'master') throw new Err('Sem permissão.', 403);
          if (rt.auth !== 'master') { if (u.role !== 'master') checkLic(u) }
        }
        const ctx = {}, out = rt.fn(req, b, u, ctx), hd = {};
        const ck = 'sid=' + (ctx.tok || '') + '; HttpOnly; SameSite=Lax; Path=/' + (secure ? '; Secure' : '');
        if (ctx.tok) hd['Set-Cookie'] = ck + '; Max-Age=' + SESSION_DAYS * 86400;
        if (ctx.clear) hd['Set-Cookie'] = 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' + (secure ? '; Secure' : '');
        send(res, 200, out, hd);
      } catch (e) {
        if (!(e instanceof Err)) console.error(e);
        send(res, e instanceof Err ? e.code : 500, { err: e instanceof Err ? e.message : 'Erro interno.', lic: e.code === 403 && /licença|bloqueado/.test(e.message) });
      }
    });
    return;
  }
  // arquivos estáticos
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { err: 'Método não permitido.' });
  let p = decodeURIComponent(url.pathname); if (p === '/') p = '/index.html';
  const f = path.normalize(path.join(PUB, p));
  if (!f.startsWith(PUB + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end('Não encontrado') }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': p === '/index.html' ? 'no-cache' : 'public, max-age=3600' });
  fs.createReadStream(f).pipe(res);
});

setInterval(() => { try { q('delete from sessions where exp<?').run(Date.now()) } catch (e) { } }, 3600e3).unref();
seed();
server.listen(PORT, () => console.log('Aqui Resultado Comercial rodando na porta ' + PORT + ' · dados em ' + DATA));
