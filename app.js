/* H Morais Lançamentos · app do celular (PWA) ligado ao Painel Financeiro.
 * - Funciona sem internet: os dados ficam no celular (IndexedDB) e o que for lançado entra numa fila,
 *   enviada sozinha quando a internet volta. Cada envio tem um código: reenviar não duplica no painel.
 * - Login Google: o painel confere o login e a lista de e-mails autorizados (nada disso fica aqui).
 */
'use strict';
const APP_VERSAO = '24';
const CFG = window.HM_CONFIG || {};

/* ================================================================== */
/* Utilidades                                                           */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brl = c => (c < 0 ? '-' : '') + 'R$ ' + (Math.abs(c) / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const centsDe = t => { const d = String(t).replace(/\D/g, ''); return d ? parseInt(d.slice(-11), 10) : 0; };
const MES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const agoraLocal = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
const dataHoraBR = s => { const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}:\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}` : s; };
const hojeISO = () => agoraLocal().slice(0, 10);
const dataBR = d => d.slice(8, 10) + '/' + d.slice(5, 7) + '/' + d.slice(0, 4);
const reduz = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));
const idPers = idApp => 'PA' + String(idApp).replace(/[^A-Za-z0-9]/g, '').slice(0, 24).toUpperCase();   // mesmo ID que o painel grava
const ehCredito = nome => /cr[ée]dito/i.test(nome || '');
const CHEV = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M6 9l6 6 6-6"/></svg>';

/* ---------- guardar no celular (IndexedDB; sem ele, só na memória) ---------- */
const BD = (() => {
  let db = null, mem = {};
  const abrir = () => new Promise(res => {
    try { const r = indexedDB.open('hmorais-app', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => { db = r.result; res(); }; r.onerror = () => res(); }
    catch (e) { res(); }
  });
  const pronto = abrir();
  return {
    async get(k) { await pronto; if (!db) return mem[k]; return new Promise(res => { try { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(mem[k]); } catch (e) { res(mem[k]); } }); },
    async set(k, v) { mem[k] = v; await pronto; if (!db) return; return new Promise(res => { try { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => res(); t.onerror = () => res(); } catch (e) { res(); } }); },
    async del(k) { delete mem[k]; await pronto; if (!db) return; return new Promise(res => { try { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').delete(k); t.oncomplete = () => res(); t.onerror = () => res(); } catch (e) { res(); } }); }
  };
})();

/* ================================================================== */
/* Estado                                                               */
/*  sessao: {token, exp, email, nome}  · dados: o que o painel mandou (planos, listas, lançamentos, personal)
 *  fila: envios pendentes, na ordem  · recusados: lançamentos que o painel não aceitou (para corrigir)        */
const ST = { sessao: null, dados: null, dre: null, fila: [], recusados: [], aba: 'lista', filtro: { mes: '', quem: 'todos', q: '', plano: '', forma: '' }, online: navigator.onLine, erroLogin: '' };
let R = null;                 // rascunho do formulário
let enviando = false, atualizando = false, gis = false, renovando = null;
const guardar = (...ks) => Promise.all(ks.map(k => BD.set(k, k === 'rascunho' ? R : ST[k])));

const eu = () => (ST.sessao ? ST.sessao.email : '');
const planos = () => ((ST.dados && ST.dados.planos) || []);
const planoPorId = id => planos().find(p => p.id === id);
const lista = k => ((ST.dados && ST.dados.listas && ST.dados.listas[k]) || []);
const opcao = (k, id) => lista(k).find(x => x.id === id);
const nomeOpcao = (k, id) => (opcao(k, id) || {}).valor || '';
const naLista = (k, planoId) => !!planoId && lista(k).some(x => x.ativo && x.planoId === planoId);
const extrasDe = planoId => ({ viagem: naLista('plano_reembolsavel', planoId) || naLista('plano_farid', planoId), farid: naLista('plano_farid', planoId), fazenda: naLista('plano_fazenda', planoId) });
const formaNome = id => nomeOpcao('forma', id);
const veTodos = () => !(ST.dados && ST.dados.usuario && ST.dados.usuario.todos === false);
const ehAdmin = () => !!(ST.dados && ST.dados.usuario && ST.dados.usuario.admin);
const temPersonal = () => !!(ST.dados && ST.dados.usuario && ST.dados.usuario.personal && ST.dados.personal);

/** O que aparece na tela: o que veio do painel + o que ainda está na fila (e os recusados, para corrigir). */
function vista() {
  const d = ST.dados || {};
  let lanc = (d.lancamentos || []).map(l => Object.assign({}, l));
  const pers = d.personal ? { locais: d.personal.locais || [], lanc: (d.personal.lanc || []).map(x => Object.assign({}, x)) } : null;
  const comoLanc = (op, marca) => {
    const x = op.dados, antes = lanc.find(l => l.id === x.id) || {};
    return Object.assign({}, antes, {
      id: x.id, data: x.data, usuario: antes.usuario || (ST.dados && ST.dados.usuario && ST.dados.usuario.nome) || '', dono: antes.dono || eu(), valor: x.valor, desc: x.desc, estabId: x.estabId || '', formaId: x.formaId,
      parcelas: x.parcelas || 1, contaPix: x.contaPix || '', obs: x.obs || '', fotoId: x.tirarFoto ? '' : antes.fotoId, miniatura: op.miniatura || (x.tirarFoto ? '' : antes.miniatura),
      partes: x.partes.map(p => Object.assign({ plano: (planoPorId(p.planoId) || {}).nome || '' }, p)), status: marca.status, erro: marca.erro || '', envio: op.envio,
      pp: x.pp ? Object.assign({}, x.pp, { pagas: (antes.pp || {}).pagas || {} }) : null
    });
  };
  const aplica = (op, marca) => {
    if (op.tipo === 'salvar') { const l = comoLanc(op, marca), i = lanc.findIndex(x => x.id === l.id); if (i >= 0) lanc[i] = l; else lanc.unshift(l); }
    else if (op.tipo === 'excluir') lanc = lanc.filter(x => x.id !== op.dados.id);
    else if (op.tipo === 'personal' && pers) {
      if (op.dados.acao === 'cancelar') { const x = pers.lanc.find(y => y.id === op.dados.id); if (x) { x.cancelado = true; x.fila = true; } }
      else if (!pers.lanc.some(y => y.id === idPers(op.dados.idApp))) pers.lanc.push({ id: idPers(op.dados.idApp), data: op.dados.data, localId: op.dados.localId, tipo: op.dados.tipo, qtd: op.dados.qtd, cancelado: false, fila: true, criadoEm: '9' });
    }
  };
  ST.recusados.forEach(op => aplica(op, { status: 'erro', erro: op.erro }));
  ST.fila.forEach(op => aplica(op, { status: 'fila' }));
  return { lanc, pers };
}

/* ================================================================== */
/* Conversa com o painel                                                */
function erroDe(msg, o) { const e = new Error(msg); Object.assign(e, o || {}); return e; }
async function api(acao, dados, espera) {
  if (!CFG.API_URL) throw erroDe('O app ainda não foi configurado (falta o endereço do painel em config.js).', { config: true });
  if (!tokenValido()) throw erroDe('Entre de novo para enviar.', { login: true });
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), espera || 90000);
  let r;
  try {
    // texto simples: o navegador não precisa perguntar antes (sem "preflight"), que o Apps Script não responde
    r = await fetch(CFG.API_URL, { method: 'POST', body: JSON.stringify({ acao, token: ST.sessao.token, dados: dados || {} }), headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow', signal: ctl.signal, credentials: 'omit' });
  } catch (e) { throw erroDe('Sem conexão com o painel.', { rede: true }); }
  finally { clearTimeout(t); }
  let j; try { j = await r.json(); } catch (e) { throw erroDe('O painel não respondeu direito. Tenta de novo em instantes.', { rede: true }); }
  if (!j.ok) {
    // sessão do app derrubada ou vencida: volta a pedir o login Google
    if (j.login && ST.sessao && ST.sessao.tipo === 'app') { ST.sessao.token = ''; ST.sessao.exp = 0; ST.sessao.tipo = ''; guardar('sessao'); pintaTopo(); }
    throw erroDe(j.erro || 'Erro no painel.', { login: !!j.login, conflito: !!j.conflito });
  }
  if (ST.sessao && ST.sessao.tipo === 'app') {         // cada uso renova os 30 dias (no painel e aqui)
    const novo = Math.floor(Date.now() / 1000) + 30 * 86400; if (novo - ST.sessao.exp > 3600) { ST.sessao.exp = novo; guardar('sessao'); }
  }
  return j.dados;
}

/** Busca tudo de novo no painel (ao abrir, ao voltar para o app e depois de enviar a fila). */
async function atualizar(silencioso) {
  if (atualizando || !ST.online || !tokenValido()) return;
  atualizando = true; if (!ST.dados) tela();
  try {
    const d = await api('inicio');
    ST.dados = d; ST.erroLogin = '';
    if (d.usuario && ST.sessao) ST.sessao.nome = d.usuario.nome;
    await guardar('dados', 'sessao');
    if (ST.sessao && ST.sessao.tipo !== 'app') criarSessao();
  } catch (e) {
    if (e.login) { if (/não tem acesso/.test(e.message)) return sairDeVez(e.message); pedirLogin(); }
    else if (!ST.dados) erroInicio(e.message);
    else if (!silencioso && !e.rede) aviso(e.message, true);
  } finally { atualizando = false; tela(); }
}

/** Primeira abertura sem conseguir falar com o painel: mostra o motivo e "Tentar de novo" (em vez de ficar carregando). */
function erroInicio(msg) { ST.erroInicio = msg; }
/** Logado, mas ainda sem os dados do painel no celular: mostra o que está acontecendo (nunca fica só girando). */
function telaSemDados() {
  const caixa = (tit, txt, botoes) => `<div class="cartao" style="text-align:center;gap:12px"><b style="color:var(--navy);font-size:16px">${tit}</b><span class="mini" role="alert">${txt}</span>${botoes}</div>`;
  const sair = '<button type="button" class="btn sec" id="semSair">Sair e entrar com outra conta</button>';
  if (atualizando) $('#corpo').innerHTML = `<div class="carregando" style="gap:14px;display:grid;justify-items:center"><i></i><span class="mini" style="text-align:center">Buscando seus dados no painel…<br>Na primeira vez pode levar até 1 minuto.</span></div>`;
  else if (!ST.online) $('#corpo').innerHTML = caixa('Sem internet', 'Conecte o celular à internet para carregar os dados pela primeira vez. Depois o app funciona sem internet.', '<button type="button" class="btn pri" id="tentar">Tentar de novo</button>');
  else if (!tokenValido()) {
    $('#corpo').innerHTML = caixa('Entre de novo', `O login de ${esc(eu())} venceu ou este aparelho foi desconectado. Entre de novo para carregar os dados.`, '<div class="gbox" id="gbtn3" style="display:grid;place-items:center;min-height:44px"></div>' + sair);
    try { google.accounts.id.renderButton($('#gbtn3'), { theme: 'filled_blue', size: 'large', shape: 'pill', text: 'continue_with', locale: 'pt-BR' }); } catch (e) { $('#gbtn3').textContent = 'Carregando o login do Google…'; }
    renovarLogin();
  }
  else $('#corpo').innerHTML = caixa('Não consegui abrir os dados do painel', esc(ST.erroInicio || 'Toque em "Tentar de novo".'), '<button type="button" class="btn pri" id="tentar">Tentar de novo</button>' + sair);
  const t = $('#tentar'); if (t) t.onclick = () => { ST.erroInicio = ''; atualizar(); };
  const s = $('#semSair'); if (s) s.onclick = () => { if (ST.fila.length) return aviso(`Há ${ST.fila.length} envio(s) guardado(s) no celular. Entre com ${eu()} para enviar antes de sair.`, true); sairDeVez(''); };
}

/** Envia a fila, um por vez, na ordem em que foi lançada. */
async function enviarFila() {
  if (enviando || !ST.online || !ST.fila.length) return;
  if (!tokenValido()) { pedirLogin(); return; }
  enviando = true; pintaTopo();
  let enviados = 0, parou = false;
  try {
    while (ST.fila.length) {
      const op = ST.fila[0];
      op.tentou = true; await guardar('fila');
      let r;
      try { r = await api(op.tipo === 'excluir' ? 'excluir' : op.tipo, prepararEnvio(op)); }
      catch (e) {
        if (e.rede || e.config) { parou = true; break; }
        if (e.login) { parou = true; pedirLogin(); break; }
        ST.fila.shift();                                                     // o painel não aceitou: sai da fila
        if (e.conflito) { aviso(e.message, true); }
        else if (op.tipo === 'salvar') { ST.recusados = ST.recusados.filter(x => x.dados.id !== op.dados.id).concat([Object.assign({}, op, { erro: e.message })]); aviso('Um lançamento não foi aceito pelo painel. Veja em Lançamentos.', true); }
        else aviso(e.message, true);
        await guardar('fila', 'recusados');
        continue;
      }
      ST.fila.shift(); enviados++;
      aplicarResposta(op, r);
      ST.recusados = ST.recusados.filter(x => !(op.tipo === 'salvar' && x.dados.id === op.dados.id));
      await guardar('fila', 'dados', 'recusados');
      pintaTopo();
    }
  } finally { enviando = false; }
  if (enviados && !ST.fila.length) { const d = avisoDre; avisoDre = ''; aviso(d && enviados === 1 ? d : enviados === 1 ? 'Enviado para o painel' : `${enviados} lançamentos enviados para o painel`); }
  if (!parou) await atualizar(true); else tela();
}
/** Dados do envio. Alteração feita na fila depois de um lançamento novo usa a versão que o painel acabou de devolver. */
function prepararEnvio(op) {
  if (op.tipo !== 'salvar') return op.dados;
  const d = Object.assign({}, op.dados);
  if (op.seguir) { const l = ((ST.dados && ST.dados.lancamentos) || []).find(x => x.id === d.id); d.versao = l ? l.versao : undefined; }
  return d;
}
function aplicarResposta(op, r) {
  const D = ST.dados || (ST.dados = { lancamentos: [] });
  if (op.tipo === 'salvar' && r.lancamento) {
    const i = D.lancamentos.findIndex(x => x.id === r.lancamento.id);
    if (i >= 0) D.lancamentos[i] = r.lancamento; else D.lancamentos.unshift(r.lancamento);
  } else if (op.tipo === 'excluir') D.lancamentos = D.lancamentos.filter(x => x.id !== op.dados.id);
  else if (op.tipo === 'personal' && r.personal) D.personal = r.personal;
}
async function enfileirar(op) {
  op.envio = op.envio || uuid(); op.criado = Date.now();
  if (op.tipo === 'salvar') op.dados.envio = op.envio;
  ST.fila.push(op); await guardar('fila');
  tela(); enviarFila();
}

/* ================================================================== */
/* Login Google                                                         */
const lerToken = t => { try { return JSON.parse(decodeURIComponent(escape(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))))); } catch (e) { return {}; } };
const tokenValido = () => !!(ST.sessao && ST.sessao.token && ST.sessao.exp * 1000 > Date.now() + 60000);

window.gisPronto = function () {
  if (!CFG.CLIENT_ID || !window.google || !google.accounts) return;
  google.accounts.id.initialize({ client_id: CFG.CLIENT_ID, callback: r => entrou(r.credential), auto_select: true, cancel_on_tap_outside: false, itp_support: true, use_fedcm_for_prompt: true });
  gis = true;
  if (!ST.sessao) telaLogin();
  else { if (!ST.dados) tela(); if (!tokenValido() && ST.online) renovarLogin(); }
};
/** Sessão do Google dura 1 hora: renova sozinho (sem tocar em nada, se o Google deixar). */
function renovarLogin() {
  if (!gis || renovando) return;
  renovando = setTimeout(() => { renovando = null; pintaTopo(); }, 10000);
  try { google.accounts.id.prompt(); } catch (e) { }
}
async function entrou(cred) {
  const p = lerToken(cred), email = String(p.email || '').toLowerCase();
  if (!email) return;
  if (ST.sessao && ST.sessao.email !== email) {
    if (ST.fila.length) { aviso(`Há ${ST.fila.length} envio(s) de ${ST.sessao.email} guardados neste celular. Entre com essa conta para enviar.`, true); return; }
    ST.dados = null; ST.dre = null; ST.recusados = []; R = null; DV.per = ''; await limparDreCache(); await guardar('dados', 'recusados', 'rascunho', 'dre');
  }
  clearTimeout(renovando); renovando = null;
  ST.sessao = { token: cred, exp: p.exp || 0, email, nome: (ST.sessao && ST.sessao.email === email && ST.sessao.nome) || p.given_name || p.name || '' };
  ST.erroLogin = '';
  await guardar('sessao');
  await criarSessao();
  document.querySelectorAll('.login').forEach(x => x.remove()); fecharFolha(true);
  if (!ST.dados) $('#corpo').innerHTML = '<div class="carregando"><i></i></div>';
  await atualizar();
  enviarFila();
}
/** Depois do login Google, pede ao painel a sessão do app (30 dias sem pedir o Google de novo; cada uso renova). */
async function criarSessao() {
  if (!ST.sessao || ST.sessao.tipo === 'app' || !tokenValido() || !ST.online) return;
  try {
    const r = await api('sessao', { aparelho: nomeAparelho() });
    ST.sessao = Object.assign({}, ST.sessao, { token: r.sessao, tipo: 'app', exp: Math.floor(Date.now() / 1000) + (r.dias || 30) * 86400 });
    await guardar('sessao'); pintaTopo();
  } catch (e) { /* sem sessão agora: segue com o login Google (1 hora) e tenta de novo na próxima atualização */ }
}
function nomeAparelho() {
  const u = navigator.userAgent || '';
  const so = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'Android' : /Windows/.test(u) ? 'Windows' : /Mac OS/.test(u) ? 'Mac' : 'Celular';
  const nav = /SamsungBrowser/.test(u) ? 'Samsung Internet' : /EdgA?\//.test(u) ? 'Edge' : /CriOS|Chrome\//.test(u) ? 'Chrome' : /Firefox|FxiOS/.test(u) ? 'Firefox' : /Safari/.test(u) ? 'Safari' : 'navegador';
  return so + ' · ' + nav + (matchMedia('(display-mode: standalone)').matches ? ' (app instalado)' : '');
}
/** Precisa entrar de novo: sem dados guardados, tela de login; com dados, o app continua e o topo avisa. */
function pedirLogin() { if (!ST.dados) telaLogin(); else { renovarLogin(); pintaTopo(); } }
async function sairDeVez(msg) {
  ST.sessao = null; ST.dados = null; ST.dre = null; ST.recusados = []; ST.erroLogin = msg || ''; R = null; DV.per = ''; Object.keys(DREC).forEach(k => delete DREC[k]);
  try { if (gis) google.accounts.id.disableAutoSelect(); } catch (e) { }
  await Promise.all([BD.del('sessao'), BD.del('dados'), BD.del('recusados'), BD.del('rascunho'), BD.del('dre'), BD.del('drefiltro'), BD.del('drecache'), apagarDocsDoCelular()]);
  tela();
}
function telaLogin() {
  let l = $('.login');
  if (!l) { l = document.createElement('div'); l.className = 'login'; $('#app').appendChild(l); }
  const motivo = !CFG.CLIENT_ID || !CFG.API_URL ? 'O app ainda não foi configurado: preencha o arquivo config.js (veja o guia de publicação).'
    : !ST.online ? 'Sem internet. Conecte para entrar pela primeira vez; depois o app funciona sem internet.'
      : !gis ? 'Carregando o login do Google…' : '';
  l.innerHTML = `<div class="marca" aria-hidden="true">H</div><h2>H Morais</h2><p>Lançamentos de despesas, ligados ao Painel Financeiro.</p>
    ${ST.erroLogin ? `<div class="erro" role="alert">${esc(ST.erroLogin)}</div>` : ''}
    ${motivo ? `<p style="font-size:13px">${esc(motivo)}</p>` : '<div class="gbox" id="gbtn"></div>'}
    <p style="font-size:12px">Só os e-mails autorizados entram.</p>`;
  if (!motivo) try { google.accounts.id.renderButton(l.querySelector('#gbtn'), { theme: 'outline', size: 'large', shape: 'pill', text: 'signin_with', locale: 'pt-BR' }); google.accounts.id.prompt(); } catch (e) { }
}
function folhaLogin() {
  const f = abrirFolha(`<div class="folha-cab"><h3>Entrar de novo</h3></div><div class="folha-corpo det">
    <span class="mini">Seu login venceu (30 dias sem usar o app) ou este aparelho foi desconectado no painel. Entre de novo para enviar o que está guardado no celular e ver os lançamentos mais novos.</span>
    <div class="gbox" id="gbtn2" style="display:grid;place-items:center;min-height:44px"></div></div>`);
  try { google.accounts.id.renderButton(f.querySelector('#gbtn2'), { theme: 'filled_blue', size: 'large', shape: 'pill', text: 'continue_with', locale: 'pt-BR' }); } catch (e) { f.querySelector('#gbtn2').textContent = 'Sem internet agora.'; }
}

/* ================================================================== */
/* Telas                                                                */
function pintaTopo() {
  const net = $('#net'), fila = ST.fila.length, precisaLogin = ST.sessao && !tokenValido() && ST.online && !renovando;
  net.className = 'net' + (!ST.online ? ' off' : '') + (enviando ? ' env' : '') + (precisaLogin ? ' entrar' : '');
  net.querySelector('span').textContent = enviando ? 'Enviando…' : !ST.online ? (fila ? `Sem internet · ${fila}` : 'Sem internet') : precisaLogin ? (fila ? `Entrar para enviar · ${fila}` : 'Entrar de novo') : fila ? `Na fila · ${fila}` : 'Conectado';
  net.onclick = precisaLogin ? folhaLogin : null;
  const bol = $('#bolinha'), n = fila + ST.recusados.length; bol.hidden = !n; bol.textContent = n;
}
function tela() {
  pintaTopo();
  if (!ST.sessao) { telaLogin(); return; }
  document.querySelectorAll('.login').forEach(x => x.remove());
  if (!ST.dados) { telaSemDados(); return; }
  // (index.html antigo sem alguma aba não pode travar o app)
  const ap = $('#abaPers'), ar = $('#abaRel');
  if (ap) ap.hidden = !temPersonal();      // index.html antigo (abas separadas)
  if (ar) ar.hidden = !(temRelatorios() || temRdv());
  if (ST.aba === 'pers' && !temPersonal()) ST.aba = 'lista';
  if (ST.aba === 'rel' && !(temRelatorios() || temRdv())) ST.aba = 'lista';
  if (ST.aba === 'dre' && !temDre()) ST.aba = 'lista';
  if (ST.aba === 'cart' && !temCarteira()) ST.aba = 'lista';
  if (ST.aba === 'fluxo' && !temFluxo()) ST.aba = 'lista';
  if ((ST.aba === 'docs' || ST.aba === 'inv') && !temDocs()) ST.aba = 'lista';
  if (!temDocs() && (DC.lista || Object.keys(DC.off).length)) apagarDocsDoCelular();   // perdeu o acesso: os documentos saem do celular
  if (!temDre() && (ST.dre || Object.keys(DREC).length)) { ST.dre = null; DV.per = ''; limparDreCache(); guardar('dre'); }   // perdeu o acesso: o DRE sai do celular
  document.querySelectorAll('.abas [data-aba]').forEach(b => b.setAttribute('aria-current', b.dataset.aba === ST.aba ? 'page' : 'false'));
  const mais = $('#abaMais'); if (mais) mais.setAttribute('aria-current', ABAS_MAIS.includes(ST.aba) ? 'page' : 'false');
  $('#titulo').firstChild.textContent = ST.aba === 'novo' ? (R && R.dre ? 'Classificar conta do DRE' : R && R.id ? 'Editar lançamento' : 'Novo lançamento') : ST.aba === 'lista' ? 'Lançamentos' : ST.aba === 'pers' ? 'Personal' : ST.aba === 'rel' ? 'RDV' : ST.aba === 'dre' ? 'DRE' : ST.aba === 'cart' ? 'Carteira' : ST.aba === 'fluxo' ? 'Fluxo de caixa' : ST.aba === 'docs' ? 'Documentos' : ST.aba === 'inv' ? 'Investimentos' : 'Conta';
  $('#quem').textContent = ST.dados.usuario ? ST.dados.usuario.nome : '';
  if (ST.aba === 'novo') telaNovo(); else if (ST.aba === 'lista') telaLista(); else if (ST.aba === 'pers') telaPers(); else if (ST.aba === 'rel') telaRel(); else if (ST.aba === 'dre') telaDre(); else if (ST.aba === 'cart') telaCarteira(); else if (ST.aba === 'fluxo') telaFluxo(); else if (ST.aba === 'docs') telaDocs(); else if (ST.aba === 'inv') telaInv(); else telaConta();
}
const faixaTeste = () => ST.dados.modoTeste ? '<div class="faixa" role="note"><span><b>Modo teste.</b> O que for lançado aqui fica no app e no painel, mas ainda não entra na conciliação nem na DRE.</span></div>' : '';

/* ---------- formulário de lançamento ---------- */
/* ---------- Pix parcelado (v23) ----------
   "Entrada + Pix Parcelado": entrada com qualquer outra forma + o restante em parcelas no Pix. "Pix Parcelado": só as parcelas.
   R.pp = {ent: {v, d 'aaaa-mm-ddThh:mm', f, n}, cart, n, venc1 'aaaa-mm-dd', par: [{d, v}], pagas: {k: data}}. As parcelas viram contas no
   Contas a pagar (painel) e aparecem no Fluxo de caixa; parcela já paga não muda. Só para quem vê o Fluxo (ou administrador). */
const PP_ENT = 'PIXPARC-ENT', PP_SO = 'PIXPARC';
const ehPP = id => id === PP_ENT || id === PP_SO;
const podePP = () => ehAdmin() || !!(ST.dados && ST.dados.usuario && ST.dados.usuario.fluxo);
/* ---------- Conta do Pix (v24) ----------
   Forma "Pix": escolhe de qual conta saiu (Itaú, Caixa, Sicoob Pessoal, Sicoob H Morais), com a logo do banco; a última usada já vem marcada.
   A conciliação procura o Pix no extrato dessa conta. Vale também para a entrada no Pix do "Entrada + Pix Parcelado". */
const CONTAS_PIX = [['itau', 'Itaú', 'Itaú'], ['caixa', 'Caixa', 'Caixa'], ['pes', 'Sicoob Pessoal', 'Sicoob'], ['hm', 'Sicoob H Morais', 'Sicoob']];
const nomeContaPix = c => (CONTAS_PIX.find(x => x[0] === c) || [])[1] || '';
const ehPixForma = id => !!id && !ehPP(id) && normTxt(formaNome(id)).replace(/[^a-z]/g, '') === 'pix';
const ultimaContaPix = () => { try { const c = localStorage.getItem('hm-conta-pix') || ''; return nomeContaPix(c) ? c : ''; } catch (e) { return ''; } };
function logoBanco(b) {
  const L = (ST.dados && ST.dados.bancos && ST.dados.bancos.logos) || {}, k = Object.keys(L).find(x => normTxt(x) === normTxt(b)), src = k && L[k];
  return src && /^data:image\/[a-z+.-]+;base64,[A-Za-z0-9+/=]+$/.test(src) ? `<img class="lgf" src="${src}" alt="">` : `<span class="lgf ic gen" aria-hidden="true">${ICO_CARTAO}</span>`;
}
const blocoContaPix = (sel, attr, rot) => `<div class="campo"><span class="rot">${rot}</span><div class="cpix" role="group" aria-label="${rot}">${CONTAS_PIX.map(([k, t, b]) => `<button type="button" ${attr}="${k}" aria-pressed="${sel === k}">${logoBanco(b)}<span>${t}</span></button>`).join('')}</div></div>`;
function ligarContaPix(attr, set) {
  document.querySelectorAll(`[${attr}]`).forEach(b => b.onclick = () => { set(b.getAttribute(attr)); document.querySelectorAll(`[${attr}]`).forEach(x => x.setAttribute('aria-pressed', String(x === b))); salvaRascunho(); });
}
const itensForma = (atual, semPP) => itensLista('forma', atual).filter(x => !ehPP(x.v) || (!semPP && x.v === atual) || (!semPP && podePP()));
/** Soma k meses a uma data, mantendo o dia (31/01 + 1 → 28/02). */
const somaMesDia = (iso, k) => { const y = +iso.slice(0, 4), m = +iso.slice(5, 7) - 1 + k, d = +iso.slice(8, 10), a = y + Math.floor(m / 12), mm = ((m % 12) + 12) % 12, ult = new Date(a, mm + 1, 0).getDate(); return a + '-' + String(mm + 1).padStart(2, '0') + '-' + String(Math.min(d, ult)).padStart(2, '0'); };
function ppNovo() {
  let cart = 'hm'; try { cart = localStorage.getItem('hm-pp-cart') || 'hm'; } catch (e) { }
  const d = R.data || agoraLocal();
  return { ent: { v: 0, d, f: '', n: 1 }, cart, n: 1, venc1: somaMesDia(d.slice(0, 10), 1), par: [], pagas: {} };
}
/** Refaz as parcelas que não foram pagas: o que falta dividido igual (o centavo que sobra vai na última) e uma por mês a partir do 1º vencimento. */
function ppGerar() {
  const P = R.pp, pg = P.pagas || {}, rest = R.valor - (R.formaId === PP_ENT ? (P.ent.v || 0) : 0);
  P.n = Math.max(P.n || 1, 1, ...Object.keys(pg).map(Number));
  const fixas = {}; let somaPg = 0; Object.keys(pg).forEach(k => { const p = P.par[k - 1]; if (p) { fixas[k] = p; somaPg += p.v; } });
  const livres = []; for (let k = 1; k <= P.n; k++) if (!fixas[k]) livres.push(k);
  const falta = rest - somaPg, base = livres.length ? Math.floor(falta / livres.length) : 0, sobra = falta - base * livres.length;
  P.par = Array.from({ length: P.n }, (_, i) => fixas[i + 1] || { d: somaMesDia(P.venc1, i), v: base + (i + 1 === livres[livres.length - 1] ? sobra : 0) });
}
const ppSoma = () => (R.formaId === PP_ENT ? (R.pp.ent.v || 0) : 0) + R.pp.par.reduce((a, p) => a + (p.v || 0), 0);
const ppIguais = P => P.par.length && P.par.every(p => p.v === P.par[0].v);
const ppResumo = P => ppIguais(P) ? `${P.par.length}× de ${brl(P.par[0].v)}` : `${P.par.length} parcelas`;
/** Bloco "Entrada e parcelas" do formulário. */
function blocoPP() {
  const P = R.pp, comEnt = R.formaId === PP_ENT, fe = formaNome(P.ent.f), cred = ehCredito(fe);
  return `<div class="pp-sec" id="ppBox">
    <div class="tit">${iconeForma(R.formaId)}<span>${comEnt ? 'Entrada e parcelas' : 'Parcelas no Pix'}</span></div>
    ${comEnt ? `<div class="pp-ent">
      <div class="pp-dois"><div class="campo"><label class="rot" for="ppEnt">Entrada</label><input class="pp-in" id="ppEnt" inputmode="numeric" value="${brl(P.ent.v)}"></div>
        <div class="campo"><label class="rot" for="ppEntD">Paga em</label><input type="date" class="pp-in" id="ppEntD" value="${esc(P.ent.d.slice(0, 10))}"></div></div>
      <div class="campo"><span class="rot">Forma de pagamento da entrada</span><button type="button" class="sel" id="ppEntF" aria-haspopup="dialog">${iconeForma(P.ent.f)}<span class="${fe ? '' : 'vazio'}">${esc(fe || 'Escolher')}</span>${CHEV}</button></div>
      ${ehPixForma(P.ent.f) ? blocoContaPix(P.ent.c || '', 'data-cpe', 'Conta de onde saiu a entrada') : ''}
      ${cred ? `<div class="campo"><span class="rot">Parcelas da entrada no cartão</span><div class="passo"><button type="button" id="ppEm" aria-label="Menos parcelas na entrada">−</button><b id="ppEt">${P.ent.n}× de ${brl(Math.round((P.ent.v || 0) / P.ent.n))}</b><button type="button" id="ppEM" aria-label="Mais parcelas na entrada">+</button></div></div>` : ''}
    </div>` : ''}
    <div class="campo"><span class="rot">Parcelas ${comEnt ? 'do restante ' : ''}no Pix</span><div class="passo"><button type="button" id="ppNm" aria-label="Menos parcelas">−</button><b id="ppNt">${ppResumo(P)}</b><button type="button" id="ppNM" aria-label="Mais parcelas">+</button></div></div>
    <div class="campo"><label class="rot" for="ppV1">1º vencimento · depois, todo mês no mesmo dia</label><input type="date" class="pp-in" id="ppV1" value="${esc(P.venc1)}"></div>
    <div class="campo"><span class="rot">Carteira que paga</span><div class="seg" role="group" aria-label="Carteira que paga">${[['hm', 'Sicoob H Morais'], ['pes', 'Sicoob Pessoal']].map(([k, t]) => `<button type="button" data-ppc="${k}" aria-pressed="${P.cart === k}">${t}</button>`).join('')}</div></div>
    <div id="ppLista">${listaPP()}</div>
    <div class="pp-mini">Toque numa parcela para mudar o valor ou a data. Mudar o número de parcelas, o 1º vencimento${comEnt ? ', a entrada' : ''} ou o total refaz as parcelas que não foram pagas. Elas entram no Contas a pagar e aparecem no Fluxo de caixa.</div>
  </div>`;
}
function listaPP() {
  const P = R.pp, comEnt = R.formaId === PP_ENT, fe = formaNome(P.ent.f), pg = P.pagas || {}, dif = R.valor - ppSoma();
  return `<div class="pp-lista">${comEnt ? `<div class="r ent"><span class="n">Entr.</span><span class="d">${ddmmaaaa(P.ent.d.slice(0, 10))} <small>· ${esc(fe ? formaPgCurta(P.ent.f) + (ehPixForma(P.ent.f) && P.ent.c ? ' · ' + nomeContaPix(P.ent.c) : '') + (ehCredito(fe) ? ' · ' + P.ent.n + '×' : '') : 'escolha a forma')}</small></span><span class="v">${brl(P.ent.v || 0)}</span></div>` : ''}
    ${P.par.map((p, i) => pg[i + 1] ? `<div class="r paga"><span class="n">${i + 1}/${P.n}</span><span class="d">${ddmmaaaa(p.d)} <small>· paga em ${ddmm(pg[i + 1])}</small></span><span class="v">${brl(p.v)}</span><span class="ed" aria-hidden="true">✓</span></div>`
      : `<button type="button" class="r" data-ppi="${i}" aria-label="Parcela ${i + 1}: ${ddmmaaaa(p.d)}, ${brl(p.v)}. Toque para alterar"><span class="n">${i + 1}/${P.n}</span><span class="d">${ddmmaaaa(p.d)} <small>· ${semDia(p.d)}</small></span><span class="v${p.v > 0 ? '' : ' neg'}">${brl(p.v)}</span><span class="ed" aria-hidden="true">✎</span></button>`).join('')}</div>
    <div class="pp-tot${dif ? ' dif' : ''}" role="status">${dif === 0 ? `<span>${comEnt ? 'Entrada ' + brl(P.ent.v || 0) + ' + ' : ''}${ppResumo(P)}</span><span>= ${brl(R.valor)} ✓</span>`
      : `<span>${dif > 0 ? 'Faltam ' : 'Passou '}${brl(Math.abs(dif))} para fechar ${brl(R.valor)}</span><button type="button" id="ppAj">Ajustar última</button>`}</div>`;
}
/** Atualiza só a lista e os totais (sem redesenhar os campos: não perde o que está sendo digitado). */
function pintaListaPP() {
  const L = $('#ppLista'); if (!L) return;
  L.innerHTML = listaPP(); const t = $('#ppNt'); if (t) t.textContent = ppResumo(R.pp);
  const et = $('#ppEt'); if (et) et.textContent = `${R.pp.ent.n}× de ${brl(Math.round((R.pp.ent.v || 0) / R.pp.ent.n))}`;
  ligarListaPP();
}
function ligarListaPP() {
  const aj = $('#ppAj');
  if (aj) aj.onclick = () => { const P = R.pp, pg = P.pagas || {}, dif = R.valor - ppSoma(); for (let i = P.par.length - 1; i >= 0; i--) if (!pg[i + 1]) { if (P.par[i].v + dif > 0) { P.par[i].v += dif; salvaRascunho(); pintaListaPP(); } else aviso('A última parcela ficaria sem valor. Ajuste as parcelas.', true); return; } };
  document.querySelectorAll('[data-ppi]').forEach(b => b.onclick = () => editarParcelaPP(+b.dataset.ppi));
}
function editarParcelaPP(i) {
  const P = R.pp, p = P.par[i];
  const f = abrirFolha(`<div class="folha-cab"><h3>Parcela ${i + 1} de ${P.n}<small>${esc(R.desc || 'Compra')} · ${brl(R.valor)}</small></h3></div><div class="folha-corpo" style="display:flex;flex-direction:column;gap:12px">
    <div class="pp-dois"><div class="campo"><label class="rot" for="ppPd">Vencimento</label><input type="date" class="pp-in" id="ppPd" value="${esc(p.d)}"></div>
      <div class="campo"><label class="rot" for="ppPv">Valor</label><input class="pp-in" id="ppPv" inputmode="numeric" value="${brl(p.v)}"></div></div>
    <span class="mini" id="ppPe" role="alert" style="color:var(--neg);font-weight:700"></span>
    <div class="pp-acoes"><button type="button" class="btn sec" id="ppPc">Cancelar</button><button type="button" class="btn pri" id="ppPs">Salvar parcela</button></div></div>`);
  let v = p.v; dinheiro(f.querySelector('#ppPv'), c => { v = c; });
  f.querySelector('#ppPc').onclick = () => fecharFolha();
  f.querySelector('#ppPs').onclick = () => {
    const d = f.querySelector('#ppPd').value, e = f.querySelector('#ppPe');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return e.textContent = 'Informe a data.';
    if (!(v > 0)) return e.textContent = 'Informe o valor.';
    if ((i > 0 && d < P.par[i - 1].d) || (i < P.par.length - 1 && d > P.par[i + 1].d)) return e.textContent = 'A data precisa ficar entre a parcela anterior e a seguinte.';
    P.par[i] = { d, v }; if (i === 0) P.venc1 = d; salvaRascunho(); fecharFolha(); const c = $('#ppV1'); if (c) c.value = P.venc1; pintaListaPP();
  };
}
function ligarPP() {
  const P = R.pp; if (!P || !$('#ppBox')) return;
  const refaz = () => { ppGerar(); salvaRascunho(); pintaListaPP(); };
  const ent = $('#ppEnt'); if (ent) dinheiro(ent, c => { P.ent.v = c; refaz(); });
  const ed = $('#ppEntD'); if (ed) ed.onchange = () => { if (/^\d{4}-\d{2}-\d{2}$/.test(ed.value)) { P.ent.d = ed.value + (P.ent.d.slice(10) || 'T12:00'); salvaRascunho(); pintaListaPP(); } };
  const ef = $('#ppEntF'); if (ef) ef.onclick = async () => { const v = await escolher('Forma de pagamento da entrada', itensForma(P.ent.f, true), P.ent.f, { recentes: formasRecentes().filter(x => !ehPP(x)), rotuloRecentes: 'Usadas recentemente', rotuloTodos: 'Todas', icone: iconeForma }); if (v == null) return; P.ent.f = v; if (!ehCredito(formaNome(v))) P.ent.n = 1; if (ehPixForma(v) && !P.ent.c) P.ent.c = ultimaContaPix(); salvaRascunho(); tela(); };
  ligarContaPix('data-cpe', c => { P.ent.c = c; });
  const em = $('#ppEm'), eM = $('#ppEM');
  if (em) { em.onclick = () => { P.ent.n = Math.max(1, P.ent.n - 1); salvaRascunho(); pintaListaPP(); }; eM.onclick = () => { P.ent.n = Math.min(24, P.ent.n + 1); salvaRascunho(); pintaListaPP(); }; }
  const minN = Math.max(1, ...Object.keys(P.pagas || {}).map(Number));
  $('#ppNm').onclick = () => { if (P.n > minN) { P.n--; refaz(); } else if (minN > 1) aviso('Já há parcelas pagas: não dá para ter menos de ' + minN + '.', true); };
  $('#ppNM').onclick = () => { if (P.n < 60) { P.n++; refaz(); } };
  const v1 = $('#ppV1'); v1.onchange = () => { if (/^\d{4}-\d{2}-\d{2}$/.test(v1.value)) { P.venc1 = v1.value; refaz(); } };
  document.querySelectorAll('[data-ppc]').forEach(b => b.onclick = () => { P.cart = b.dataset.ppc; document.querySelectorAll('[data-ppc]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); salvaRascunho(); });
  ligarListaPP();
}
const novoRascunho = () => ({ id: null, versao: null, data: agoraLocal(), valor: 0, desc: '', estabId: '', formaId: '', contaPix: '', parcelas: 1, obs: '', foto: null, miniatura: null, fotoId: '', tirarFoto: false, dividir: false, partes: [parteVazia()] });
const parteVazia = () => ({ planoId: '', valor: 0, viagemId: '', unidadeId: '', verba: false, valorVerba: 0, fazendaId: '' });
const somaPartes = () => R.partes.reduce((a, p) => a + (p.valor || 0), 0);
const salvaRascunho = () => { guardar('rascunho'); };
const planoNome = id => (planoPorId(id) || {}).nome || '';

function chipsDe(k, i, campo, atual) {
  return lista(k).filter(x => x.ativo || x.id === atual).map(x => `<button type="button" class="chip" data-x="${i}|${campo}|${esc(x.id)}" aria-pressed="${x.id === atual}">${esc(x.valor)}</button>`).join('');
}
function telaNovo() {
  if (!R) R = novoRascunho();
  const resto = R.valor - somaPartes(), forma = formaNome(R.formaId);
  const partesHtml = R.partes.map((p, i) => {
    const ex = extrasDe(p.planoId);
    return `<div class="parte${R.dividir ? ' dividida' : ''}">
      <div class="parte-cab">${R.dividir ? `<span class="n">${i + 1}</span>` : ''}<button type="button" class="sel" data-plano="${i}" aria-haspopup="dialog"><span class="${p.planoId ? '' : 'vazio'}">${esc(planoNome(p.planoId) || 'Escolher plano de contas')}</span>${CHEV}</button>
        ${R.dividir && R.partes.length > 1 ? `<button type="button" class="ic" data-tirar="${i}" aria-label="Tirar a parte ${i + 1}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6L6 18"/></svg></button>` : ''}</div>
      ${R.dividir ? `<div class="parte-valor"><input inputmode="numeric" data-pval="${i}" value="${brl(p.valor || 0)}" aria-label="Valor da parte ${i + 1}"></div>` : ''}
      ${ex.viagem ? `<div class="reemb"><span class="tag">Reembolsável</span>
        <div class="campo"><span class="rot">Tipo de despesa de viagem *</span><div class="chips">${chipsDe('tipo_viagem', i, 'viagemId', p.viagemId)}</div></div>
        ${ex.farid ? `<div class="campo"><span class="rot">Unidade Farid *</span><div class="chips">${chipsDe('unidade_farid', i, 'unidadeId', p.unidadeId)}</div></div>
        <div class="campo"><span class="rot">Verba diretor</span><div class="chips">${['Não', 'Sim'].map(v => `<button type="button" class="chip" data-x="${i}|verba|${v}" aria-pressed="${(p.verba ? 'Sim' : 'Não') === v}">${v}</button>`).join('')}</div>
          ${p.verba ? `<div class="campo verba"><label class="rot" for="verba${i}">Valor da verba diretor</label><input inputmode="numeric" class="busca" id="verba${i}" data-verba="${i}" value="${brl(p.valorVerba || 0)}" aria-describedby="verbaMsg${i}"><span class="verba-msg" id="verbaMsg${i}"></span></div>` : ''}</div>` : ''}</div>` : ''}
      ${ex.fazenda ? `<div class="reemb"><div class="campo"><span class="rot">Tipo de despesa da fazenda</span><div class="chips">${chipsDe('tipo_fazenda', i, 'fazendaId', p.fazendaId)}</div></div></div>` : ''}
    </div>`;
  }).join('');
  const foto = R.miniatura ? `<img src="${R.miniatura}" alt="Foto do comprovante">` : R.fotoId && !R.tirarFoto ? '<span class="tag">Comprovante salvo</span>' : '';
  const temFoto = R.miniatura || (R.fotoId && !R.tirarFoto);
  const descs = [...new Set(vista().lanc.filter(l => l.dono === eu()).map(l => l.desc))].slice(0, 60);
  $('#corpo').innerHTML = `${faixaTeste()}${R.dre ? faixaDre(R.dre) : ''}
  <div class="cartao">
    <div class="valor-box"><span class="rot">Valor total${R.dre ? ' · da conta do DRE' : ''}</span><input class="valor-in" id="valor" inputmode="numeric" value="${brl(R.valor)}" aria-label="Valor total" ${R.dre ? 'readonly aria-readonly="true" tabindex="-1"' : ''}></div>
    <div class="campo"><label class="rot" for="desc">Descrição</label><input type="text" id="desc" value="${esc(R.desc)}" placeholder="Ex.: Supermercado, almoço com cliente" list="descs" autocomplete="off" maxlength="200"><datalist id="descs">${descs.map(d => `<option value="${esc(d)}">`).join('')}</datalist></div>
    <div class="campo"><span class="rot">${R.dividir ? 'Planos de contas' : 'Plano de contas'}</span>
      <div class="partes">${partesHtml}</div>
      ${R.dividir ? `<div class="resto ${resto === 0 ? 'ok' : resto < 0 ? 'neg' : ''}" role="status"><span>${resto === 0 ? 'Distribuído ✓' : resto > 0 ? 'Falta distribuir ' + brl(resto) : 'Passou do total em ' + brl(-resto)}</span><button type="button" id="ajusta" ${resto === 0 ? 'hidden' : ''}>Ajustar última parte</button></div>
        ${R.partes.length < 10 ? `<button type="button" class="btn sec" id="addParte"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M12 5v14M5 12h14"/></svg>Adicionar parte</button>` : ''}
        <button type="button" class="btn" id="juntar" style="color:var(--muted);min-height:36px">Voltar para um plano só</button>`
      : `<button type="button" class="btn ouro" id="dividir"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v7M12 10l-6 6v5M12 10l6 6v5"/></svg>Dividir em planos</button>`}
    </div>
  </div>
  <div class="cartao">
    <div class="campo"><span class="rot">Forma de pagamento</span><button type="button" class="sel" id="forma" aria-haspopup="dialog">${iconeForma(R.formaId)}<span class="${forma ? '' : 'vazio'}">${esc(forma || 'Escolher')}</span>${CHEV}</button></div>
    ${ehPixForma(R.formaId) ? blocoContaPix(R.contaPix || '', 'data-cpx', 'Conta de onde saiu o Pix') : ''}
    ${ehPP(R.formaId) && R.pp ? blocoPP() : ''}
    ${ehCredito(forma) ? `<div class="campo"><span class="rot">Parcelas</span><div class="passo"><button type="button" id="pmenos" aria-label="Menos parcelas">−</button><b id="parcTxt">${txtParc()}</b><button type="button" id="pmais" aria-label="Mais parcelas">+</button></div></div>` : ''}
    <div class="campo"><span class="rot">Estabelecimento</span><button type="button" class="sel" id="estab" aria-haspopup="dialog"><span class="${R.estabId ? '' : 'vazio'}">${esc(nomeOpcao('estabelecimento', R.estabId) || 'Escolher (opcional)')}</span>${CHEV}</button></div>
    <div class="campo"><label class="rot" for="data">Data e hora</label><input type="datetime-local" id="data" value="${esc(R.data)}"></div>
    <div class="campo"><span class="rot">Comprovante</span><div class="foto">${foto}
      <label class="btn sec" for="fotoCam"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>Câmera</label>
      <label class="btn sec" for="fotoIn"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-8 8"/></svg>Galeria</label>
      ${temFoto ? '<button type="button" class="ic" id="tiraFoto" aria-label="Remover a foto"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6L6 18"/></svg></button>' : ''}
      <input type="file" id="fotoCam" accept="image/*" capture="environment" hidden><input type="file" id="fotoIn" accept="image/*" hidden></div></div>
    <div class="campo"><label class="rot" for="obs">Observação</label><textarea id="obs" placeholder="Opcional" maxlength="500">${esc(R.obs)}</textarea></div>
  </div>
  <div style="display:flex;flex-direction:column;gap:8px;margin-top:14px">
    ${R.id && R.dono && R.dono !== eu() ? `<div class="faixa" role="note"><span>Alterando como <b>administrador</b> o lançamento de <b>${esc(R.donoNome || '')}</b>. Ele continua sendo de ${esc(R.donoNome || '')}; o histórico registra a sua alteração.</span></div>` : ''}
    <button type="button" class="btn pri" id="salvar">${R.dre ? 'Salvar e classificar no DRE' : R.id ? 'Salvar alterações' : 'Salvar lançamento'}</button>
    ${R.dre ? `<button type="button" class="btn sec" id="cancelarDre">Cancelar e voltar ao DRE</button>` : R.id ? `<button type="button" class="btn sec" id="cancelarEd">Cancelar edição</button>` : ''}
    <span class="mini" id="erro" role="alert" style="text-align:center;color:var(--neg);font-weight:700"></span>
  </div>`;
  ligarNovo();
}
/** Campo de dinheiro: os dígitos entram pela direita (como na maquininha). Ao tocar no campo, o que se digita começa do zero. */
function dinheiro(el, set) {
  let novo = true, c = centsDe(el.value);
  const pinta = () => { el.value = brl(c); set(c); try { el.setSelectionRange(el.value.length, el.value.length); } catch (e) { } };
  el.onfocus = () => { novo = true; c = centsDe(el.value); setTimeout(() => { if (document.activeElement === el && novo) el.select(); }); };
  el.addEventListener('beforeinput', e => {
    const t = e.inputType;
    if (t === 'insertText' && e.data && /^\d+$/.test(e.data)) { e.preventDefault(); c = Math.min(99999999999, (novo ? 0 : c) * Math.pow(10, e.data.length) + parseInt(e.data, 10)); novo = false; pinta(); }
    else if (t === 'deleteContentBackward' || t === 'deleteContentForward') { e.preventDefault(); c = novo ? 0 : Math.floor(c / 10); novo = false; pinta(); }
    else if (t === 'insertText') e.preventDefault();
  });
  el.oninput = () => { c = centsDe(el.value); novo = false; pinta(); };   // colar, ou teclado que não avisa antes
}
function ligarNovo() {
  const ref = () => { salvaRascunho(); tela(); };
  if (R.dre) { const cd = $('#cancelarDre'); if (cd) cd.onclick = () => sairDaDre(); }
  if (!R.dre) dinheiro($('#valor'), c => { R.valor = c; if (!R.dividir) R.partes[0].valor = c; if (ehPP(R.formaId) && R.pp) { ppGerar(); pintaListaPP(); } salvaRascunho(); atualizarResto(); });
  $('#desc').oninput = e => { R.desc = e.target.value; salvaRascunho(); };
  $('#obs').oninput = e => { R.obs = e.target.value; salvaRascunho(); };
  $('#data').onchange = e => { R.data = e.target.value; salvaRascunho(); };
  document.querySelectorAll('[data-plano]').forEach(b => b.onclick = async () => {
    const i = +b.dataset.plano;
    const v = await escolher('Plano de contas', itensPlanos(), R.partes[i].planoId, { recentes: recentes() });
    if (v == null) return;
    Object.assign(R.partes[i], { planoId: v, viagemId: '', unidadeId: '', verba: false, valorVerba: 0, fazendaId: '' }); ref();
  });
  document.querySelectorAll('[data-pval]').forEach(el => dinheiro(el, c => { R.partes[+el.dataset.pval].valor = c; salvaRascunho(); atualizarResto(); }));
  document.querySelectorAll('[data-x]').forEach(b => b.onclick = () => {
    const [i, k, v] = b.dataset.x.split('|'), p = R.partes[+i];
    if (k === 'verba') { p.verba = v === 'Sim'; if (!p.verba) p.valorVerba = 0; }
    else p[k] = p[k] === v ? '' : v;
    ref();
  });
  document.querySelectorAll('[data-verba]').forEach(el => dinheiro(el, c => { R.partes[+el.dataset.verba].valorVerba = c; salvaRascunho(); checarVerba(); }));
  checarVerba();
  document.querySelectorAll('[data-tirar]').forEach(b => b.onclick = () => { R.partes.splice(+b.dataset.tirar, 1); ref(); });
  const dv = $('#dividir'); if (dv) dv.onclick = () => { R.dividir = true; R.partes[0].valor = R.valor; R.partes.push(parteVazia()); ref(); setTimeout(() => { const ins = document.querySelectorAll('[data-pval]'); if (ins[0]) ins[0].focus(); }, 50); };
  const ad = $('#addParte'); if (ad) ad.onclick = () => { R.partes.push(Object.assign(parteVazia(), { valor: Math.max(0, R.valor - somaPartes()) })); ref(); };
  const ju = $('#juntar'); if (ju) ju.onclick = () => { R.dividir = false; R.partes = [Object.assign(R.partes.find(p => p.planoId) || R.partes[0], { valor: R.valor })]; ref(); };
  const aj = $('#ajusta'); if (aj) aj.onclick = () => { if (R.valor === somaPartes()) return; const ult = R.partes[R.partes.length - 1]; ult.valor = Math.max(0, ult.valor + (R.valor - somaPartes())); ref(); };
  $('#forma').onclick = async () => {
    const v = await escolher('Forma de pagamento', itensForma(R.formaId, !!R.dre), R.formaId, { recentes: formasRecentes().filter(x => !ehPP(x) || (podePP() && !R.dre)), rotuloRecentes: 'Usadas recentemente', rotuloTodos: 'Todas', icone: iconeForma });
    if (v == null) return; R.formaId = v; if (!ehCredito(formaNome(v))) R.parcelas = 1;
    if (ehPixForma(v) && !R.contaPix) R.contaPix = ultimaContaPix();
    if (ehPP(v)) { if (!R.pp) R.pp = ppNovo(); ppGerar(); }
    ref();
  };
  ligarPP();
  ligarContaPix('data-cpx', c => { R.contaPix = c; });
  $('#estab').onclick = async () => { const v = await escolher('Estabelecimento', itensLista('estabelecimento', R.estabId, true), R.estabId, { limpar: 'Sem estabelecimento' }); if (v == null) return; R.estabId = v; ref(); };
  const pm = $('#pmenos'), pM = $('#pmais');
  if (pm) { pm.onclick = () => { R.parcelas = Math.max(1, R.parcelas - 1); ref(); }; pM.onclick = () => { R.parcelas = Math.min(24, R.parcelas + 1); ref(); }; }
  const pegaFoto = async e => { const f = e.target.files[0]; if (!f) return; try { const r = await prepararFoto(f); R.foto = r.foto; R.miniatura = r.mini; R.tirarFoto = false; ref(); } catch (er) { $('#erro').textContent = 'Não consegui abrir essa foto.'; } };
  $('#fotoIn').onchange = pegaFoto; $('#fotoCam').onchange = pegaFoto;
  const tf = $('#tiraFoto'); if (tf) tf.onclick = () => { R.foto = null; R.miniatura = null; R.tirarFoto = !!R.fotoId; ref(); };
  const ce = $('#cancelarEd'); if (ce) ce.onclick = () => { R = novoRascunho(); salvaRascunho(); ST.aba = 'lista'; tela(); };
  $('#salvar').onclick = salvar;
}
/** Foto do comprovante: reduzida no próprio celular (até 1600 px) e uma miniatura para mostrar. */
function prepararFoto(arq) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(arq), img = new Image();
    img.onload = () => {
      const faz = max => { const k = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); return c.toDataURL('image/jpeg', max > 400 ? 0.72 : 0.7); };
      try { res({ foto: faz(1600), mini: faz(320) }); } catch (e) { rej(e); } finally { URL.revokeObjectURL(url); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('foto')); };
    img.src = url;
  });
}
const valorDaParte = i => R.dividir ? (R.partes[i].valor || 0) : R.valor;
/** Verba diretor: o valor não pode passar do que está alocado no plano da Unidade Farid. */
function checarVerba() {
  document.querySelectorAll('[data-verba]').forEach(el => {
    const i = +el.dataset.verba, v = R.partes[i].valorVerba || 0, max = valorDaParte(i), msg = $('#verbaMsg' + i), passou = v > max, nome = planoNome(R.partes[i].planoId);
    el.setAttribute('aria-invalid', passou); msg.className = 'verba-msg' + (passou ? ' erro' : '');
    msg.textContent = passou ? `Passou do valor em ${nome} (${brl(max)}). Diminua para até ${brl(max)}.` : `Até ${brl(max)}: o valor em ${nome}.`;
  });
}
const txtParc = () => R.parcelas === 1 ? 'À vista' : R.parcelas + '× de ' + brl(Math.round(R.valor / R.parcelas));
function atualizarResto() {
  const pt = $('#parcTxt'); if (pt) pt.textContent = txtParc(); checarVerba();
  if (!R.dividir) return; const r = $('.resto'), resto = R.valor - somaPartes(); if (!r) return;
  r.className = 'resto ' + (resto === 0 ? 'ok' : resto < 0 ? 'neg' : '');
  r.querySelector('span').textContent = resto === 0 ? 'Distribuído ✓' : resto > 0 ? 'Falta distribuir ' + brl(resto) : 'Passou do total em ' + brl(-resto);
  const aj = $('#ajusta'); if (aj) aj.hidden = resto === 0;
}
/** As 3 formas de pagamento dos seus lançamentos mais recentes (a mais nova primeiro, sem repetir). */
const formasRecentes = () => { const vistas = []; vista().lanc.filter(l => l.dono === eu() && l.formaId).sort((a, b) => b.data.localeCompare(a.data)).some(l => { if (!vistas.includes(l.formaId) && (lista('forma').find(x => x.id === l.formaId) || {}).ativo) vistas.push(l.formaId); return vistas.length >= 3; }); return vistas; };
const recentes = () => { const c = {}; vista().lanc.filter(l => l.dono === eu()).slice(0, 80).forEach(l => l.partes.forEach(p => { if (planoPorId(p.planoId) && planoPorId(p.planoId).ativo) c[p.planoId] = (c[p.planoId] || 0) + 1; })); return Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, 5).map(x => x[0]); };
function itensPlanos(incluir) {
  return planos().filter(p => p.ativo || p.id === incluir).map(p => ({ v: p.id, t: p.nome, tag: extrasDe(p.id).viagem ? 'reembolsável' : p.tipo === 'receita' ? 'receita' : '' }))
    .sort((a, b) => a.t.localeCompare(b.t, 'pt-BR'));
}
const itensLista = (k, atual, ordenar) => { const l = lista(k).filter(x => x.ativo || x.id === atual).map(x => ({ v: x.id, t: x.valor })); return ordenar ? l.sort((a, b) => a.t.localeCompare(b.t, 'pt-BR')) : l; };

async function salvar() {
  const erro = m => { $('#erro').textContent = m; };
  if (!R.valor) return erro('Informe o valor.');
  if (!R.desc.trim()) return erro('Informe a descrição.');
  if (R.partes.some(p => !p.planoId)) return erro(R.dividir ? 'Escolha o plano de cada parte.' : 'Escolha o plano de contas.');
  if (new Set(R.partes.map(p => p.planoId)).size !== R.partes.length) return erro('Cada parte precisa de um plano diferente.');
  if (R.dividir && R.partes.some(p => !p.valor)) return erro('Informe o valor de cada parte.');
  if (R.dividir && somaPartes() !== R.valor) return erro('A soma das partes precisa fechar o total de ' + brl(R.valor) + '.');
  const vb = R.partes.findIndex((p, i) => extrasDe(p.planoId).farid && p.verba && (!p.valorVerba || p.valorVerba > valorDaParte(i)));
  const semTipo = R.partes.findIndex(p => extrasDe(p.planoId).viagem && !p.viagemId);
  if (semTipo >= 0) return erro(R.dividir ? `Escolha o tipo de despesa de viagem em ${planoNome(R.partes[semTipo].planoId)}.` : 'Escolha o tipo de despesa de viagem.');
  const semUni = R.partes.findIndex(p => extrasDe(p.planoId).farid && !p.unidadeId);
  if (semUni >= 0) return erro('Escolha a Unidade Farid.');
  if (vb >= 0) { const p = R.partes[vb]; return erro(!p.valorVerba ? 'Informe o valor da verba diretor.' : `A verba diretor (${brl(p.valorVerba)}) não pode passar do valor em ${planoNome(p.planoId)} (${brl(valorDaParte(vb))}).`); }
  if (!R.formaId) return erro('Escolha a forma de pagamento.');
  if (ehPixForma(R.formaId) && !nomeContaPix(R.contaPix)) return erro('Escolha a conta de onde saiu o Pix.');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(R.data)) return erro('Informe a data e a hora.');
  const id = R.id || uuid();
  const partes = (R.dividir ? R.partes : [Object.assign({}, R.partes[0], { valor: R.valor })]).map(p => {
    const ex = extrasDe(p.planoId);
    return { planoId: p.planoId, valor: p.valor, viagemId: ex.viagem ? p.viagemId : '', unidadeId: ex.farid ? p.unidadeId : '', verba: ex.farid && p.verba, valorVerba: ex.farid && p.verba ? p.valorVerba : 0, fazendaId: ex.fazenda ? p.fazendaId : '' };
  });
  const dados = { id, data: R.data, valor: R.valor, desc: R.desc.trim(), estabId: R.estabId, formaId: R.formaId, parcelas: ehCredito(formaNome(R.formaId)) ? R.parcelas : 1, obs: R.obs.trim(), partes };
  if (ehPixForma(R.formaId)) { dados.contaPix = R.contaPix; try { localStorage.setItem('hm-conta-pix', R.contaPix); } catch (e) { } }
  if (ehPP(R.formaId)) {   // v23: Pix parcelado — mesmas regras do painel
    const P = R.pp, comEnt = R.formaId === PP_ENT;
    if (!podePP()) return erro('Pix parcelado é só para quem vê o Fluxo de caixa.');
    if (!P || !P.par.length) return erro('Monte as parcelas no Pix.');
    if (comEnt) {
      if (!P.ent.v) return erro('Informe o valor da entrada.');
      if (P.ent.v >= R.valor) return erro('A entrada precisa ser menor que o total da compra.');
      if (!P.ent.f) return erro('Escolha a forma de pagamento da entrada.');
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(P.ent.d)) return erro('Informe a data da entrada.');
      if (ehPixForma(P.ent.f) && !nomeContaPix(P.ent.c)) return erro('Escolha a conta de onde saiu a entrada.');
    }
    if (P.par.some(p => !(p.v > 0))) return erro('Toda parcela precisa ter valor. Ajuste as parcelas.');
    if (P.par.some((p, i) => i && p.d < P.par[i - 1].d)) return erro('As parcelas precisam estar em ordem de data.');
    if (ppSoma() !== R.valor) return erro((comEnt ? 'Entrada + parcelas' : 'As parcelas') + ' (' + brl(ppSoma()) + ') precisam fechar o total de ' + brl(R.valor) + '.');
    dados.parcelas = 1;
    dados.pp = { cart: P.cart, par: P.par.map(p => ({ d: p.d, v: p.v })) };
    if (comEnt) dados.pp.ent = { v: P.ent.v, d: P.ent.d, f: P.ent.f, n: ehCredito(formaNome(P.ent.f)) ? P.ent.n : 1 };
    if (comEnt && ehPixForma(P.ent.f)) { dados.pp.ent.c = P.ent.c; try { localStorage.setItem('hm-conta-pix', P.ent.c); } catch (e) { } }
    try { localStorage.setItem('hm-pp-cart', P.cart); } catch (e) { }
  }
  if (R.foto) dados.foto = R.foto; else if (R.tirarFoto) dados.tirarFoto = true;
  if (R.dre) {   // v22: veio do DRE: primeiro a conta é classificada no painel; só então o lançamento entra no app
    const J = R.dre;
    if (!ST.online) return erro('Sem internet: classificar no DRE precisa de conexão.');
    if (!tokenValido()) return erro('Entre de novo para salvar (Conta › Entrar).');
    let corpo;
    if (partes.length === 1) corpo = { op: 'classificar', desc: dados.desc, plano: planoNome(partes[0].planoId) };
    else { let soma = 0; const ps = partes.map((p, i) => { const v = i === partes.length - 1 ? J.parcela - soma : Math.round(p.valor * J.parcela / dados.valor); soma += v; return { plano: planoNome(p.planoId), v }; });
      if (ps.some(p => !(p.v > 0))) return erro('Uma das partes fica sem valor na conta do DRE. Ajuste a divisão.');
      corpo = { op: 'classificar', desc: dados.desc, partes: ps }; }
    const b = $('#salvar'), txt = b.textContent; b.disabled = true; b.textContent = 'Salvando…'; erro('');
    try { const r = await api('dre_salvar', Object.assign({ k: J.k, id: J.id, versao: J.ver, per: J.per }, corpo)); dreSalvo(r.dre); await guardar('dre'); }
    catch (e) {
      b.disabled = false; b.textContent = txt;
      if (e.conflito) { delete DREC[J.per]; carregarDre(J.per, true); }
      return erro(e.login ? 'Entre de novo para salvar.' : e.message);
    }
    ST.recusados = ST.recusados.filter(x => x.dados.id !== id); await guardar('recusados');
    avisoDre = 'Conta classificada no DRE e lançamento enviado para o painel';
    await enfileirar({ tipo: 'salvar', dados, miniatura: R.miniatura || '' });
    return sairDaDre('Conta classificada no DRE e lançada no app');
  }
  // versão: a que o painel tinha quando a edição começou; se o lançamento ainda está na fila, a que o painel devolver
  const naFila = ST.fila.some(o => o.tipo === 'salvar' && o.dados.id === id);
  const op = { tipo: 'salvar', dados, miniatura: R.miniatura || '' };
  if (R.id && naFila) op.seguir = true; else if (R.id && R.versao) dados.versao = R.versao;
  ST.recusados = ST.recusados.filter(x => x.dados.id !== id);
  const editando = !!R.id, semNet = !ST.online || !tokenValido();
  R = novoRascunho(); await guardar('rascunho', 'recusados');
  animSalvo(semNet, editando);
  await enfileirar(op);
}
function animSalvo(off, ed) {
  const teste = ST.dados && ST.dados.modoTeste;
  const el = document.createElement('div'); el.className = 'salvo'; el.setAttribute('role', 'status');
  el.innerHTML = `<div class="c"><svg viewBox="0 0 120 90" aria-hidden="true">
    <rect x="22" y="34" width="76" height="50" rx="10" fill="${off ? '#FFF3DF' : '#E7F5EC'}" stroke="${off ? '#A86200' : '#1E7F4F'}" stroke-width="2"/>
    <g class="moeda"><rect x="42" y="18" width="36" height="20" rx="4" fill="#E9B23A" stroke="#8A5506"/></g>
    <g class="moeda m2"><rect x="36" y="4" width="36" height="20" rx="4" fill="#F6D06A" stroke="#8A5506"/></g>
    <g class="okc"><circle cx="96" cy="30" r="13" fill="${off ? '#A86200' : '#1E7F4F'}"/>${off ? '<path d="M96 23v8M96 35v1" stroke="#fff" stroke-width="3" stroke-linecap="round"/>' : '<path d="M90 30l4 4 8-8" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/>'}</g></svg>
    <b>${off ? 'Guardado no celular' : ed ? 'Alterações salvas' : 'Lançamento salvo'}</b><span>${off ? 'Será enviado sozinho quando a conexão voltar.' : teste ? 'Enviando para o painel (modo teste: fora da conciliação).' : 'Enviando para o painel.'}</span></div>`;
  $('#app').appendChild(el); setTimeout(() => el.remove(), reduz() ? 900 : 1700);
}

/* ---------- lista e consulta ---------- */
const mesesDe = ls => [...new Set(ls.map(l => l.data.slice(0, 7)).concat([hojeISO().slice(0, 7)]))].sort().reverse();
function filtrados(ls) {
  const F = ST.filtro, q = F.q.trim().toLowerCase();
  return ls.filter(l => l.data.slice(0, 7) === F.mes && ((veTodos() && F.quem === 'todos') || l.dono === eu()) && (!F.plano || l.partes.some(p => p.planoId === F.plano)) && (!F.forma || l.formaId === F.forma)
    && (!q || [l.desc, nomeOpcao('estabelecimento', l.estabId), l.partes.map(p => planoNome(p.planoId) || p.plano).join(' '), l.obs, formaNome(l.formaId)].join(' ').toLowerCase().includes(q)))
    .sort((a, b) => b.data.localeCompare(a.data));
}
const valorFiltrado = l => ST.filtro.plano ? l.partes.filter(p => p.planoId === ST.filtro.plano).reduce((a, p) => a + p.valor, 0) : l.valor;
const etiqueta = l => l.status === 'fila' ? '<span class="st fila">Aguardando envio</span>' : l.status === 'erro' ? '<span class="st erro">Não aceito</span>' : l.status === 'ok' ? '<span class="st ok">Na fatura ✓</span>' : '<span class="st esp">Aguardando fatura</span>';
/* ================================================================== */
/* Exportar lançamentos (v19): Excel (.xlsx) feito no próprio celular, sem internet e sem mexer nos dados */
/* ================================================================== */
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC_T[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
/** Zip sem compressão (é o que o .xlsx precisa por dentro). arqs: [[nome, texto]] */
function zipSimples(arqs) {
  const enc = new TextEncoder(), partes = [], central = []; let pos = 0;
  const u16 = v => [v & 255, (v >>> 8) & 255], u32 = v => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
  const agora = new Date(), dt = ((agora.getHours() << 11) | (agora.getMinutes() << 5) | (agora.getSeconds() >> 1)), dd = (((agora.getFullYear() - 1980) << 9) | ((agora.getMonth() + 1) << 5) | agora.getDate());
  arqs.forEach(([nome, txt]) => {
    const n = enc.encode(nome), d = enc.encode(txt), c = crc32(d);
    const comum = [...u16(20), ...u16(0x0800), ...u16(0), ...u16(dt), ...u16(dd), ...u32(c), ...u32(d.length), ...u32(d.length), ...u16(n.length)];
    const loc = new Uint8Array([...u32(0x04034b50), ...comum, ...u16(0)]);
    partes.push(loc, n, d);
    central.push(new Uint8Array([...u32(0x02014b50), ...u16(20), ...comum, ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(pos)]), n);
    pos += loc.length + n.length + d.length;
  });
  const tamC = central.reduce((a, x) => a + x.length, 0);
  const fim = new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(arqs.length), ...u16(arqs.length), ...u32(tamC), ...u32(pos), ...u16(0)]);
  return new Blob([...partes, ...central, fim], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
/** Planilha .xlsx de uma aba. cols: [{t: título, w: largura, tipo: 'txt'|'data'|'num'|'int'}]; linhas: arrays de valores. */
function xlsxSimples(aba, cols, linhas) {
  const x = v => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const letra = i => { let s = ''; i++; while (i) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); } return s; };
  const serial = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(iso || ''); if (!m) return null;
    return (Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / 864e5 + ((+m[4] || 0) * 60 + (+m[5] || 0)) / 1440; };
  const cel = (v, j, i) => { const r = letra(j) + i, tp = cols[j].tipo;
    if (v == null || v === '') return '';
    if (tp === 'data') { const n = serial(v); return n == null ? '' : `<c r="${r}" s="2"><v>${n}</v></c>`; }
    if (tp === 'num' || tp === 'int') return `<c r="${r}" s="${tp === 'num' ? 3 : 0}"><v>${Number(v)}</v></c>`;
    return `<c r="${r}" t="inlineStr"><is><t xml:space="preserve">${x(v)}</t></is></c>`; };
  const cab = `<row r="1">${cols.map((c, j) => `<c r="${letra(j)}1" s="1" t="inlineStr"><is><t>${x(c.t)}</t></is></c>`).join('')}</row>`;
  const corpo = linhas.map((l, i) => `<row r="${i + 2}">${l.map((v, j) => cel(v, j, i + 2)).join('')}</row>`).join('');
  const ult = letra(cols.length - 1) + (linhas.length + 1);
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols.map((c, j) => `<col min="${j + 1}" max="${j + 1}" width="${c.w}" customWidth="1"/>`).join('')}</cols><sheetData>${cab}${corpo}</sheetData><autoFilter ref="A1:${ult}"/></worksheet>`;
  const estilos = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy hh:mm"/><numFmt numFmtId="165" formatCode="#,##0.00"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF0B1F4D"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  return zipSimples([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${x(aba).slice(0, 31)}" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${x(aba).slice(0, 31)}'!$A$1:$${ult.replace(/\d+$/, '')}$${linhas.length + 1}</definedName></definedNames></workbook>`],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ['xl/worksheets/sheet1.xml', sheet],
    ['xl/styles.xml', estilos]
  ]);
}
const COLS_EXP = [{ t: 'Data', w: 17, tipo: 'data' }, { t: 'Descrição', w: 34 }, { t: 'Plano de contas', w: 28 }, { t: 'Valor (R$)', w: 13, tipo: 'num' }, { t: 'Valor total do lançamento (R$)', w: 15, tipo: 'num' },
  { t: 'Parte', w: 7 }, { t: 'Forma de pagamento', w: 26 }, { t: 'Parcelas', w: 9, tipo: 'int' }, { t: 'Estabelecimento', w: 22 }, { t: 'Detalhes', w: 30 },
  { t: 'Lançado por', w: 18 }, { t: 'Situação', w: 20 }, { t: 'Observação', w: 30 }, { t: 'ID', w: 14 }];
const situacaoTxt = l => l.status === 'fila' ? 'Aguardando envio' : l.status === 'erro' ? 'Não aceito pelo painel' : l.status === 'ok' ? 'Na fatura/extrato' : 'Aguardando fatura/extrato';
/** Uma linha por parte (conta dividida = uma linha por plano). Com o filtro de plano na tela, só a parte desse plano. */
function linhasExport(ls, soPlano) {
  const out = [];
  ls.slice().sort((a, b) => a.data.localeCompare(b.data)).forEach(l => {
    const ps = soPlano ? l.partes.filter(p => p.planoId === soPlano) : l.partes;
    ps.forEach(p => {
      const i = l.partes.indexOf(p) + 1;
      const det = [p.viagemId && 'Viagem: ' + nomeOpcao('tipo_viagem', p.viagemId), p.unidadeId && 'Unidade Farid: ' + nomeOpcao('unidade_farid', p.unidadeId),
        p.unidadeId && p.verba && 'Verba diretor: ' + brl(p.valorVerba), p.fazendaId && 'Fazenda: ' + nomeOpcao('tipo_fazenda', p.fazendaId)].filter(Boolean).join(' · ');
      out.push([l.data, l.desc, planoNome(p.planoId) || p.plano || '', p.valor / 100, l.valor / 100, l.partes.length > 1 ? i + '/' + l.partes.length : '',
        formaNome(l.formaId) + (l.contaPix ? ' · ' + nomeContaPix(l.contaPix) : ''), l.parcelas || 1, l.estabId ? nomeOpcao('estabelecimento', l.estabId) : '', det, l.usuario || '', situacaoTxt(l), l.obs || '', l.id]);
    });
  });
  return out;
}
const nomeArquivoSeguro = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w .()-]/g, '').replace(/\s+/g, ' ').trim();
/** Janela "Exportar lançamentos": o que está na tela (mês e filtros) ou tudo o que a pessoa vê; Baixar Excel ou Compartilhar. */
function folhaExportar() {
  const F = ST.filtro, V = vista();
  const naTela = filtrados(V.lanc), todos = V.lanc.filter(l => veTodos() || l.dono === eu());
  const mesTxt = MES[+F.mes.slice(5) - 1].replace(/^./, c => c.toUpperCase()) + ' ' + F.mes.slice(0, 4);
  const filtrosTxt = [veTodos() ? (F.quem === 'todos' ? 'Todos' : 'Meus') : '', F.plano ? planoNome(F.plano) : '', F.forma ? formaNome(F.forma) : '', F.q.trim() ? '“' + F.q.trim() + '”' : ''].filter(Boolean).join(' · ');
  const prim = todos.reduce((a, l) => !a || l.data < a ? l.data : a, '');
  const desde = prim ? MES[+prim.slice(5, 7) - 1] + ' de ' + prim.slice(0, 4) : '';
  const qt = n => n + ' lançamento' + (n === 1 ? '' : 's');
  const E = { qual: 'tela' };
  const op = (k, t, s) => `<button type="button" class="ex-op" data-exq="${k}" aria-pressed="${E.qual === k}"><i aria-hidden="true"></i><span><b>${t}</b><small>${esc(s)}</small></span></button>`;
  const podeComp = (() => { try { return !!(navigator.canShare && window.File && navigator.canShare({ files: [new File(['x'], 'a.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })] })); } catch (e) { return false; } })();
  const f = abrirFolha(`<div class="folha-cab"><h3>Exportar lançamentos</h3></div><div class="folha-corpo det">
    <span class="rot">O que exportar</span>
    <div class="ex-lista" role="radiogroup" aria-label="O que exportar">${op('tela', 'Só o que está na tela', [mesTxt, filtrosTxt, qt(naTela.length)].filter(Boolean).join(' · '))}${op('todos', 'Todos os lançamentos', (desde ? 'Desde ' + desde + ' · ' : '') + qt(todos.length))}</div>
    <span class="mini">Arquivo Excel (.xlsx) com data, descrição, plano, forma de pagamento, parcelas, valor e quem lançou. Conta dividida: uma linha por plano.</span>
    <span class="mini" id="exErro" role="alert" style="color:var(--neg);font-weight:700"></span>
    <button type="button" class="btn pri" id="exBaixar"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg> Baixar Excel</button>
    ${podeComp ? `<button type="button" class="btn sec" id="exComp"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M8.2 10.8l7.6-4.4M8.2 13.2l7.6 4.4"/></svg> Compartilhar</button>
      <span class="mini" style="text-align:center">“Compartilhar” abre a janela do celular para mandar o arquivo pelo WhatsApp, e-mail ou salvar no Drive.</span>` : ''}</div>`);
  f.querySelectorAll('[data-exq]').forEach(b => b.onclick = () => { E.qual = b.dataset.exq; f.querySelectorAll('[data-exq]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.exq === E.qual))); });
  const gerar = () => {
    const tela = E.qual === 'tela', ls = tela ? naTela : todos;
    if (!ls.length) throw new Error('Nenhum lançamento para exportar.');
    const nome = nomeArquivoSeguro('Lancamentos - ' + (tela ? mesTxt : 'todos') + ' - ' + hojeISO()) + '.xlsx';
    const blob = xlsxSimples('Lançamentos', COLS_EXP, linhasExport(ls, tela ? F.plano : ''));
    return { nome, blob, n: ls.length };
  };
  f.querySelector('#exBaixar').onclick = () => {
    const erro = f.querySelector('#exErro'); erro.textContent = '';
    try { const g = gerar(), url = URL.createObjectURL(g.blob), a = document.createElement('a');
      a.href = url; a.download = g.nome; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
      fecharFolha(); aviso('Excel baixado · ' + g.n + ' lançamento' + (g.n === 1 ? '' : 's')); }
    catch (e) { erro.textContent = e.message || 'Não consegui gerar o arquivo.'; }
  };
  const c = f.querySelector('#exComp');
  if (c) c.onclick = async () => {
    const erro = f.querySelector('#exErro'); erro.textContent = '';
    let g; try { g = gerar(); } catch (e) { return erro.textContent = e.message; }
    try { await navigator.share({ files: [new File([g.blob], g.nome, { type: g.blob.type })], title: 'Lançamentos' }); fecharFolha(); }
    catch (e) { if (e && e.name === 'AbortError') return; erro.textContent = 'Não deu para compartilhar daqui. Use “Baixar Excel”.'; }
  };
}

/* Selo da forma de pagamento no avatar (v20): logo do banco (aba Bancos do painel), ou ícone para Pix e Dinheiro. Sem logo: sem selo. */
const ICO_PIX = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l9 9-9 9-9-9z" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linejoin="round"/></svg>';
const ICO_DIN = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6.5" width="18" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="2.4"/><circle cx="12" cy="12" r="2.4" fill="currentColor"/></svg>';
/* Ícone da forma de pagamento nas janelas de escolha e no campo (v23): logo do banco (aba Bancos), Pix, Dinheiro, Pix parcelado ou cartão neutro. */
const ICO_PP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l9 9-9 9-9-9z" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/><path d="M8.5 12h7" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>';
const ICO_CARTAO = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M3 10h18M7 15h4"/></svg>';
function iconeForma(formaId) {
  if (!formaId) return '';
  if (ehPP(formaId)) return `<span class="lgf ic pix" aria-hidden="true">${ICO_PP}</span>`;
  const B = ST.dados && ST.dados.bancos, nome = formaNome(formaId) || '';
  const banco = B && B.forma && B.forma[formaId], src = banco && B.logos && B.logos[banco];
  if (src && /^data:image\/[a-z+.-]+;base64,[A-Za-z0-9+/=]+$/.test(src)) return `<img class="lgf" src="${src}" alt="">`;
  if (/\bpix\b/i.test(nome)) return `<span class="lgf ic pix" aria-hidden="true">${ICO_PIX}</span>`;
  if (/dinheiro/i.test(nome)) return `<span class="lgf ic din" aria-hidden="true">${ICO_DIN}</span>`;
  return `<span class="lgf ic gen" aria-hidden="true">${ICO_CARTAO}</span>`;
}
function seloForma(formaId) {
  const B = ST.dados && ST.dados.bancos, nome = formaNome(formaId) || '';
  const banco = B && B.forma && B.forma[formaId], src = banco && B.logos && B.logos[banco];
  if (src && /^data:image\/[a-z+.-]+;base64,[A-Za-z0-9+/=]+$/.test(src)) return `<span class="av-selo"><img src="${src}" alt=""></span>`;
  if (/\bpix\b/i.test(nome)) return `<span class="av-selo ic pix">${ICO_PIX}</span>`;
  if (/dinheiro/i.test(nome)) return `<span class="av-selo ic din">${ICO_DIN}</span>`;
  return '';
}

function telaLista() {
  const F = ST.filtro, V = vista(), meses = mesesDe(V.lanc);
  if (!meses.includes(F.mes)) F.mes = meses[0];
  const ls = filtrados(V.lanc), tot = ls.reduce((a, l) => a + valorFiltrado(l), 0), recus = V.lanc.filter(l => l.status === 'erro');
  const porDia = {}; ls.forEach(l => { (porDia[l.data.slice(0, 10)] = porDia[l.data.slice(0, 10)] || []).push(l); });
  const nomeDia = d => new Date(d + 'T12:00').toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' }).replace('.', '');
  const fNome = formaNome(F.forma);
  $('#corpo').innerHTML = `
  ${recus.length ? `<div class="faixa erro" role="alert"><span><b>${recus.length} lançamento${recus.length === 1 ? '' : 's'} não aceito${recus.length === 1 ? '' : 's'} pelo painel.</b> Toque para corrigir.</span><button type="button" data-ver="${esc(recus[0].id)}">Ver</button></div>` : ''}
  <div class="filtros">
    <div class="meses" role="group" aria-label="Mês">${meses.map(m => `<button type="button" class="chip" data-mes="${m}" aria-pressed="${m === F.mes}">${MES[+m.slice(5) - 1].replace(/^./, c => c.toUpperCase())} ${m.slice(0, 4)}</button>`).join('')}</div>
    <input type="search" class="busca" id="q" placeholder="Buscar descrição, plano ou estabelecimento" value="${esc(F.q)}" aria-label="Buscar">
    <div class="chips">
      ${veTodos() ? `<div class="seg" style="flex:1"><button type="button" data-quem="todos" aria-pressed="${F.quem === 'todos'}">Todos</button><button type="button" data-quem="meus" aria-pressed="${F.quem === 'meus'}">Meus</button></div>` : ''}
      <button type="button" class="chip" id="fPlano" aria-pressed="${!!F.plano}">${esc(planoNome(F.plano) || 'Plano')} ▾</button>
      <button type="button" class="chip" id="fForma" aria-pressed="${!!F.forma}">${esc(fNome ? fNome.replace('Cartão de Crédito ', '').replace(/[()]/g, '') : 'Pagamento')} ▾</button>
    </div>
  </div>
  <div class="resumo"><div><small>${ls.length} lançamento${ls.length === 1 ? '' : 's'}${F.plano ? ' · só a parte de ' + esc(planoNome(F.plano)) : ''}</small><b>${brl(tot)}</b></div>${ls.length ? `<div class="acs"><button type="button" class="pp-btn ic" id="exportar" aria-haspopup="dialog" aria-label="Exportar lançamentos" title="Exportar lançamentos"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg></button><button type="button" class="pp-btn" id="porPlano" aria-haspopup="dialog" aria-label="Gastos por plano"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>Plano</button><button type="button" class="pp-btn" id="porForma" aria-haspopup="dialog" aria-label="Gastos por forma de pagamento"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M3 10h18M7 15h4"/></svg>Pagamento</button></div>` : `<small>${ST.online ? (veTodos() ? 'Lançamentos do app' : 'Seus lançamentos') : 'Cópia salva no celular'}</small>`}</div>
  ${Object.keys(porDia).length ? Object.entries(porDia).map(([d, l]) => `<div class="dia"><span>${nomeDia(d)}</span><span>${brl(l.reduce((a, x) => a + valorFiltrado(x), 0))}</span></div>${l.map(x => `
    <button type="button" class="item" data-ver="${esc(x.id)}"><span class="av ${x.dono === eu() ? '' : 'g'}" title="${esc(x.usuario)}">${esc((x.usuario || '?')[0])}${seloForma(x.formaId)}</span>
      <span class="txt"><b>${esc(x.desc)}</b><small>${esc(x.partes.map(p => planoNome(p.planoId) || p.plano).join(' + '))}${x.partes.length > 1 ? ' · dividida' : ''}</small><small>${esc(formaNome(x.formaId))}${x.contaPix ? ' · ' + esc(nomeContaPix(x.contaPix)) : ''}${x.pp ? ' · ' + x.pp.par.length + '×' : x.parcelas > 1 ? ' · ' + x.parcelas + '×' : ''}</small></span>
      <span class="dir"><b>${brl(valorFiltrado(x))}</b><br>${etiqueta(x)}</span></button>`).join('')}`).join('')
    : '<div class="vazio">Nenhum lançamento com esses filtros.</div>'}`;
  document.querySelectorAll('[data-mes]').forEach(b => b.onclick = () => { F.mes = b.dataset.mes; tela(); });
  document.querySelectorAll('[data-quem]').forEach(b => b.onclick = () => { F.quem = b.dataset.quem; tela(); });
  $('#q').oninput = e => { F.q = e.target.value; tela(); const q = $('#q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); };
  $('#fPlano').onclick = async () => { const v = await escolher('Filtrar por plano', itensPlanos(F.plano), F.plano, { limpar: 'Todos os planos' }); if (v == null) return; F.plano = v; tela(); };
  $('#fForma').onclick = async () => { const v = await escolher('Filtrar por pagamento', itensLista('forma', F.forma), F.forma, { limpar: 'Todas as formas', icone: iconeForma }); if (v == null) return; F.forma = v; tela(); };
  document.querySelectorAll('[data-ver]').forEach(b => b.onclick = () => detalhe(vista().lanc.find(l => l.id === b.dataset.ver)));
  const pp = $('#porPlano'); if (pp) pp.onclick = folhaPorPlano;
  const pf = $('#porForma'); if (pf) pf.onclick = folhaPorForma;
  const ex = $('#exportar'); if (ex) ex.onclick = folhaExportar;
}
const fotos = {};   // fotos já baixadas nesta abertura
function detalhe(l) {
  if (!l) return;
  const meu = l.dono === eu(), pode = meu || ehAdmin(), d = new Date(l.data);
  const extras = p => [p.viagemId && ['Despesa de viagem', nomeOpcao('tipo_viagem', p.viagemId)], p.unidadeId && ['Unidade Farid', nomeOpcao('unidade_farid', p.unidadeId)],
    p.unidadeId && ['Verba diretor', p.verba ? 'Sim · ' + brl(p.valorVerba) : 'Não'], p.fazendaId && ['Tipo fazenda', nomeOpcao('tipo_fazenda', p.fazendaId)]].filter(Boolean).map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('');
  const tag = l.status === 'fila' ? '<span class="tag" style="background:var(--warn-bg);color:var(--warn)">Aguardando envio · guardado no celular</span>'
    : l.status === 'erro' ? `<div class="faixa erro" role="alert"><span><b>Não aceito pelo painel:</b> ${esc(l.erro)}</span></div>`
      : l.status === 'ok' ? '<span class="tag" style="background:var(--ok-bg);color:var(--ok)">Encontrado na fatura/extrato</span>' : '<span class="tag" style="background:var(--soft);color:var(--muted)">Aguardando a fatura/extrato chegar no painel</span>';
  const f = abrirFolha(`<div class="folha-cab"><h3>${esc(l.desc)}<span>${brl(l.valor)}</span></h3></div><div class="folha-corpo det">
    ${tag}
    <dl><dt>Data</dt><dd>${d.toLocaleDateString('pt-BR')} ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</dd><dt>Lançado por</dt><dd>${esc(l.usuario)}</dd>${l.alteradoPor ? `<dt>Alterado por</dt><dd>${esc(l.alteradoPor)}</dd>` : ''}
      <dt>Pagamento</dt><dd>${esc(formaNome(l.formaId))}${l.contaPix ? ' · ' + esc(nomeContaPix(l.contaPix)) : ''}${l.parcelas > 1 && !l.pp ? ' · ' + l.parcelas + '×' : ''}</dd>${l.estabId ? `<dt>Estabelecimento</dt><dd>${esc(nomeOpcao('estabelecimento', l.estabId))}</dd>` : ''}${l.obs ? `<dt>Observação</dt><dd>${esc(l.obs)}</dd>` : ''}</dl>
    ${l.pp ? detalhePP(l) : ''}
    <div class="cartao" style="padding:12px"><span class="rot">${l.partes.length > 1 ? 'Dividida em ' + l.partes.length + ' planos' : 'Plano de contas'}</span>
      ${l.partes.map(p => `<dl><dt style="color:var(--navy);font-weight:800">${esc(planoNome(p.planoId) || p.plano)}</dt><dd>${brl(p.valor)}</dd>${extras(p)}</dl>`).join('<hr style="border:0;border-top:1px dashed var(--line);margin:4px 0">')}</div>
    <div id="fotoDet">${l.miniatura ? `<img src="${l.miniatura}" alt="Comprovante" style="max-width:100%;border-radius:12px;border:1px solid var(--line)">` : l.fotoId ? (fotos[l.id] ? `<img src="${fotos[l.id]}" alt="Comprovante" style="max-width:100%;border-radius:12px;border:1px solid var(--line)">` : '<button type="button" class="btn sec" id="verFoto" style="width:100%">Ver comprovante</button>') : ''}</div>
    ${l.status !== 'fila' && l.status !== 'erro' ? `<button type="button" class="btn sec" id="verHist" style="width:100%">Histórico de alterações</button><div id="hist" aria-live="polite"></div>` : ''}
    ${!meu && pode && l.status !== 'erro' ? '<span class="mini" style="text-align:center">Você é administrador: pode alterar este lançamento. Ele continua sendo de ' + esc(l.usuario) + '.</span>' : ''}
    ${pode ? `<div class="acoes"><button type="button" class="btn sec" id="ed">${l.status === 'erro' ? 'Corrigir' : 'Editar'}</button><button type="button" class="btn neg" id="ex">${l.status === 'erro' ? 'Descartar' : 'Excluir'}</button></div>` : `<span class="mini" style="text-align:center">Lançado por ${esc(l.usuario)}: só quem lançou pode alterar.</span>`}
  </div>`);
  const vf = f.querySelector('#verFoto');
  if (vf) vf.onclick = async () => {
    vf.textContent = 'Carregando…'; vf.disabled = true;
    try { const r = await api('foto', { id: l.id }); fotos[l.id] = r.foto; f.querySelector('#fotoDet').innerHTML = `<img src="${r.foto}" alt="Comprovante" style="max-width:100%;border-radius:12px;border:1px solid var(--line)">`; }
    catch (e) { vf.disabled = false; vf.textContent = e.rede ? 'Sem internet: tente depois' : e.login ? 'Entre de novo para ver' : e.message; }
  };
  const vh = f.querySelector('#verHist');
  if (vh) vh.onclick = async () => {
    const box = f.querySelector('#hist'); vh.disabled = true; vh.textContent = 'Carregando o histórico…';
    try {
      const r = await api('historico', { id: l.id });
      vh.remove();
      box.innerHTML = r.historico.length ? `<div class="cartao" style="padding:12px"><span class="rot">Histórico de alterações</span><ol class="hist">${r.historico.map(h => `<li>
        <span class="hq">${esc(dataHoraBR(h.quando))} · <b>${esc(h.quem)}</b></span>
        <span class="hc">${esc(h.campo)}${h.antes !== '' ? `: <s>${esc(h.antes)}</s> → ${esc(h.depois)}` : `: ${esc(h.depois)}`}</span></li>`).join('')}</ol></div>`
        : '<span class="mini">Nenhuma alteração registrada.</span>';
    } catch (e) { vh.disabled = false; vh.textContent = e.rede ? 'Sem internet: tente depois' : e.login ? 'Entre de novo para ver' : e.message; }
  };
  if (!pode) return;
  f.querySelector('#ed').onclick = () => {
    fecharFolha();
    R = { id: l.id, dono: l.dono, donoNome: l.usuario, versao: l.status === 'fila' || l.status === 'erro' ? (ST.dados.lancamentos.find(x => x.id === l.id) || {}).versao || null : l.versao, data: l.data, valor: l.valor, desc: l.desc, estabId: l.estabId, formaId: l.formaId, contaPix: l.contaPix || '', parcelas: l.parcelas, obs: l.obs,
      foto: null, miniatura: l.miniatura || null, fotoId: l.fotoId || '', tirarFoto: false, dividir: l.partes.length > 1, partes: l.partes.map(p => Object.assign(parteVazia(), p)),
      pp: l.pp ? { ent: l.pp.ent ? Object.assign({}, l.pp.ent) : { v: 0, d: l.data, f: '', n: 1 }, cart: l.pp.cart, n: l.pp.par.length, venc1: l.pp.par[0].d, par: l.pp.par.map(p => ({ d: p.d, v: p.v })), pagas: Object.assign({}, l.pp.pagas || {}) } : null };
    // foto nova ainda na fila: continua indo junto
    const op = ST.fila.concat(ST.recusados).filter(o => o.tipo === 'salvar' && o.dados.id === l.id).pop(); if (op && op.dados.foto) R.foto = op.dados.foto;
    salvaRascunho(); ST.aba = 'novo'; tela(); $('#corpo').scrollTop = 0;
  };
  f.querySelector('#ex').onclick = async () => {
    const b = f.querySelector('#ex'); if (!b.dataset.c) { b.dataset.c = 1; b.textContent = l.status === 'erro' ? 'Toque de novo para descartar' : 'Toque de novo para excluir'; return; }
    fecharFolha();
    await excluir(l);
  };
}
/** Detalhe do lançamento: entrada e parcelas (pagas com a data). */
function detalhePP(l) {
  const P = l.pp, pg = P.pagas || {}, nPg = Object.keys(pg).length, cart = { hm: 'Sicoob H Morais', pes: 'Sicoob Pessoal' }[P.cart] || '';
  return `<div class="cartao" style="padding:12px"><span class="rot">${P.ent ? 'Entrada e parcelas no Pix' : 'Parcelas no Pix'} · ${nPg} de ${P.par.length} paga${P.par.length === 1 ? '' : 's'}</span>
    <div class="pp-lista">${P.ent ? `<div class="r ent"><span class="n">Entr.</span><span class="d">${ddmmaaaa(P.ent.d.slice(0, 10))} <small>· ${esc(formaPgCurta(P.ent.f) || formaNome(P.ent.f))}${P.ent.c ? ' · ' + esc(nomeContaPix(P.ent.c)) : ''}${P.ent.n > 1 ? ' · ' + P.ent.n + '×' : ''}</small></span><span class="v">${brl(P.ent.v)}</span></div>` : ''}
      ${P.par.map((p, i) => `<div class="r${pg[i + 1] ? ' paga' : ''}"><span class="n">${i + 1}/${P.par.length}</span><span class="d">${ddmmaaaa(p.d)} <small>· ${pg[i + 1] ? 'paga em ' + ddmm(pg[i + 1]) : semDia(p.d)}</small></span><span class="v">${brl(p.v)}</span>${pg[i + 1] ? '<span class="ed" aria-hidden="true">✓</span>' : ''}</div>`).join('')}</div>
    <span class="mini">Parcelas pagas pela ${esc(cart)} · estão no Contas a pagar e no Fluxo de caixa.</span></div>`;
}
async function excluir(l) {
  const noPainel = ((ST.dados && ST.dados.lancamentos) || []).some(x => x.id === l.id), tentou = ST.fila.some(o => o.tipo === 'salvar' && o.dados.id === l.id && o.tentou);
  ST.recusados = ST.recusados.filter(x => x.dados.id !== l.id);
  // nunca chegou ao painel: só tira do celular
  ST.fila = ST.fila.filter(o => !(o.tipo === 'salvar' && o.dados.id === l.id && !o.tentou));
  await guardar('fila', 'recusados');
  if (noPainel || tentou) { aviso('Lançamento excluído'); await enfileirar({ tipo: 'excluir', dados: { id: l.id } }); }
  else { aviso(l.status === 'erro' ? 'Lançamento descartado' : 'Lançamento excluído'); tela(); }
}

/* ---------- Personal: aulas feitas e compra de aulas ---------- */
function resumoLocal(P, id) {
  const ls = P.lanc.filter(l => l.localId === id && !l.cancelado);
  const comp = ls.filter(l => l.tipo === 'compra').reduce((a, l) => a + l.qtd, 0), feitas = ls.filter(l => l.tipo === 'aula').reduce((a, l) => a + l.qtd, 0);
  const ult = ls.filter(l => l.tipo === 'aula').map(l => l.data).sort().pop() || ''; return { comp, feitas, saldo: comp - feitas, ult };
}
function telaPers() {
  const P = vista().pers, mes = hojeISO().slice(0, 7), ano = mes.slice(0, 4), locais = P.locais.filter(l => l.ativo);
  const ativos = P.lanc.filter(l => !l.cancelado && l.tipo === 'aula');
  const disp = locais.reduce((a, l) => a + resumoLocal(P, l.id).saldo, 0), noMes = ativos.filter(l => l.data.slice(0, 7) === mes).reduce((a, l) => a + l.qtd, 0), noAno = ativos.filter(l => l.data.slice(0, 4) === ano).reduce((a, l) => a + l.qtd, 0);
  const sit = s => s < 0 ? `<span class="st" style="background:var(--neg-bg);color:var(--neg)">Devendo ${-s}</span>` : s === 0 ? '<span class="st fila">Sem saldo</span>' : s <= 2 ? '<span class="st fila">Acabando</span>' : '<span class="st ok">Em dia</span>';
  const hist = P.lanc.slice().sort((a, b) => b.data.localeCompare(a.data) || String(b.criadoEm).localeCompare(String(a.criadoEm))).slice(0, 15);
  $('#corpo').innerHTML = `
  <div class="resumo"><div><small>Aulas disponíveis</small><b>${disp}</b></div><div style="text-align:right"><small>No mês · no ano</small><b style="font-size:17px">${noMes} · ${noAno}</b></div></div>
  ${locais.length ? locais.map(l => { const r = resumoLocal(P, l.id); return `<div class="cartao" style="margin-top:12px">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px"><div><b style="font-size:16px;color:var(--navy)">${esc(l.nome)}</b><div class="mini">${r.comp} compradas · ${r.feitas} feitas${r.ult ? ' · última ' + dataBR(r.ult) : ''}</div></div>
      <div style="text-align:right"><b style="font-family:var(--f-display);font-size:26px;color:${r.saldo < 0 ? 'var(--neg)' : 'var(--navy)'}">${r.saldo}</b><div>${sit(r.saldo)}</div></div></div>
    <div class="linha2"><button type="button" class="btn sec" data-paula="${esc(l.id)}">− Aula feita</button><button type="button" class="btn ouro" data-pcompra="${esc(l.id)}">+ Comprar</button></div></div>`; }).join('')
    : '<div class="vazio">Nenhum local cadastrado. Cadastre os locais no painel (Acompanhamento Personal).</div>'}
  ${hist.length ? '<div class="dia" style="margin-top:18px"><span>Últimos lançamentos</span></div>' : ''}
  ${hist.map(h => { const loc = (P.locais.find(x => x.id === h.localId) || {}).nome || ''; const canc = h.cancelado;
    return `<div class="item" style="cursor:default${canc ? ';opacity:.55' : ''}"><span class="av" style="background:${h.tipo === 'compra' ? 'var(--gold-soft)' : 'var(--soft)'}">${h.tipo === 'compra' ? '+' : '−'}</span>
      <span class="txt"><b style="${canc ? 'text-decoration:line-through' : ''}">${h.tipo === 'compra' ? `Compra de ${h.qtd} aula${h.qtd === 1 ? '' : 's'}` : `${h.qtd} aula${h.qtd === 1 ? '' : 's'} feita${h.qtd === 1 ? '' : 's'}`}</b><small>${esc(loc)} · ${dataBR(h.data)}</small></span>
      <span class="dir">${h.fila ? '<span class="st fila">Aguardando envio</span>' : canc ? '<span class="st esp">Cancelado</span>' : `<button type="button" class="chip" data-pcanc="${esc(h.id)}" style="font-size:12px">Cancelar</button>`}</span></div>`; }).join('')}
  <p class="mini" style="text-align:center;margin-top:10px">Lançamento errado é cancelado: sai do saldo e continua no histórico.</p>`;
  document.querySelectorAll('[data-paula]').forEach(b => b.onclick = () => formPers(b.dataset.paula, 'aula'));
  document.querySelectorAll('[data-pcompra]').forEach(b => b.onclick = () => formPers(b.dataset.pcompra, 'compra'));
  document.querySelectorAll('[data-pcanc]').forEach(b => b.onclick = async () => {
    if (!b.dataset.c) { b.dataset.c = 1; b.textContent = 'Confirmar?'; b.style.background = 'var(--neg-bg)'; b.style.color = 'var(--neg)'; return; }
    const id = b.dataset.pcanc;
    // ainda não enviado: só tira da fila
    const i = ST.fila.findIndex(o => o.tipo === 'personal' && !o.dados.acao && idPers(o.dados.idApp) === id && !o.tentou);
    if (i >= 0) { ST.fila.splice(i, 1); await guardar('fila'); aviso('Lançamento cancelado'); tela(); return; }
    aviso('Lançamento cancelado e mantido no histórico');
    await enfileirar({ tipo: 'personal', dados: { acao: 'cancelar', id } });
  });
}
function formPers(localId, tipo) {
  const P = vista().pers, loc = P.locais.find(l => l.id === localId), r = resumoLocal(P, localId); let qtd = tipo === 'compra' ? 10 : 1;
  const f = abrirFolha(`<div class="folha-cab"><h3>${tipo === 'compra' ? 'Comprar aulas' : 'Aula feita'}<span class="mini">${esc(loc.nome)}</span></h3></div>
    <div class="folha-corpo det">
      <span class="mini">Saldo agora: <b>${r.saldo}</b> aula${Math.abs(r.saldo) === 1 ? '' : 's'}</span>
      <div class="campo"><label class="rot" for="pdata">Data</label><input type="date" id="pdata" class="busca" value="${hojeISO()}" max="${hojeISO()}"></div>
      <div class="campo"><span class="rot">Quantidade</span><div class="passo"><button type="button" id="pqMenos" aria-label="Menos">−</button><b id="pqtd">${qtd}</b><button type="button" id="pqMais" aria-label="Mais">+</button></div>
        ${tipo === 'compra' ? `<div class="chips">${[5, 10, 12, 20].map(n => `<button type="button" class="chip" data-pn="${n}">${n} aulas</button>`).join('')}</div>` : ''}</div>
      <span class="mini" id="pdepois"></span>
      <span class="mini" id="perro" role="alert" style="color:var(--neg);font-weight:700"></span>
      <button type="button" class="btn pri" id="pok">${tipo === 'compra' ? 'Registrar compra' : 'Registrar aula'}</button>
    </div>`);
  const depois = () => { const s = r.saldo + (tipo === 'compra' ? qtd : -qtd); f.querySelector('#pdepois').innerHTML = `Saldo depois: <b style="color:${s < 0 ? 'var(--neg)' : 'var(--navy)'}">${s}</b>${s < 0 ? ' · vai ficar devendo' : ''}`; f.querySelector('#pqtd').textContent = qtd; };
  depois();
  f.querySelector('#pqMenos').onclick = () => { qtd = Math.max(1, qtd - 1); depois(); };
  f.querySelector('#pqMais').onclick = () => { qtd = Math.min(200, qtd + 1); depois(); };
  f.querySelectorAll('[data-pn]').forEach(b => b.onclick = () => { qtd = +b.dataset.pn; depois(); });
  const ok = f.querySelector('#pok');
  ok.onclick = async () => {
    const data = f.querySelector('#pdata').value;
    if (!data || data > hojeISO()) return f.querySelector('#perro').textContent = 'A data não pode ser depois de hoje.';
    if (tipo === 'aula' && r.saldo - qtd < 0 && !ok.dataset.c) { ok.dataset.c = 1; ok.textContent = 'Sem saldo: registrar mesmo assim'; ok.style.background = 'var(--warn)'; f.querySelector('#perro').textContent = `${loc.nome} ficará devendo ${qtd - r.saldo} aula${qtd - r.saldo === 1 ? '' : 's'}.`; return; }
    folhaFim = null; fecharFolha(true);
    animSalvoPers(tipo, qtd, loc.nome, !ST.online || !tokenValido());
    await enfileirar({ tipo: 'personal', dados: { idApp: uuid(), localId, tipo, qtd, data } });
  };
}
function animSalvoPers(tipo, qtd, local, off) {
  const el = document.createElement('div'); el.className = 'salvo'; el.setAttribute('role', 'status');
  el.innerHTML = `<div class="c"><svg viewBox="0 0 120 90" aria-hidden="true">
    <g class="moeda"><rect x="20" y="40" width="14" height="30" rx="3" fill="#0B1F4D"/><rect x="86" y="40" width="14" height="30" rx="3" fill="#0B1F4D"/><rect x="34" y="51" width="52" height="8" rx="4" fill="#C9962E"/><rect x="12" y="46" width="8" height="18" rx="2" fill="#173172"/><rect x="100" y="46" width="8" height="18" rx="2" fill="#173172"/></g>
    <g class="okc"><circle cx="96" cy="24" r="13" fill="${off ? '#A86200' : '#1E7F4F'}"/>${off ? '<path d="M96 17v8M96 29v1" stroke="#fff" stroke-width="3" stroke-linecap="round"/>' : '<path d="M90 24l4 4 8-8" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/>'}</g></svg>
    <b>${tipo === 'compra' ? `${qtd} aula${qtd === 1 ? '' : 's'} comprada${qtd === 1 ? '' : 's'}` : 'Aula registrada'}</b><span>${esc(local)}${off ? ' · guardado no celular, sobe quando a internet voltar' : ' · enviando para o painel'}</span></div>`;
  $('#app').appendChild(el); setTimeout(() => el.remove(), reduz() ? 900 : 1600);
}

/* ---------- Gastos por plano (gráfico de ranking do mês, aba Lançamentos) ---------- */
const PP = { modo: 'brl', todos: false };
/** Soma por plano dos lançamentos que estão na tela (mês, Todos/Meus, busca e forma; o filtro de plano é ignorado). Compra dividida: cada parte no seu plano. */
function gastosPorPlano() {
  const F = ST.filtro, guarda = F.plano; F.plano = '';
  const ls = filtrados(vista().lanc); F.plano = guarda;
  const g = {};
  ls.forEach(l => l.partes.forEach(p => { const k = p.planoId || p.plano; const x = g[k] = g[k] || { id: p.planoId, nome: planoNome(p.planoId) || p.plano || 'Sem plano', valor: 0, ids: new Set() }; x.valor += p.valor || 0; x.ids.add(l.id); }));
  const lista = Object.values(g).map(x => ({ id: x.id, nome: x.nome, valor: x.valor, n: x.ids.size })).sort((a, b) => b.valor - a.valor || a.nome.localeCompare(b.nome, 'pt-BR'));
  return { lista, total: lista.reduce((a, x) => a + x.valor, 0), nLanc: ls.length };
}
const pctTxt = (v, t) => (t ? v / t * 100 : 0).toFixed(1).replace('.', ',') + '%';
const brlInt = c => 'R$ ' + Math.round(c / 100).toLocaleString('pt-BR');
function folhaPorPlano() {
  const D = gastosPorPlano(), F = ST.filtro, mesTxt = MES[+F.mes.slice(5) - 1].replace(/^./, c => c.toUpperCase()) + ' ' + F.mes.slice(0, 4);
  const filtrosTxt = [veTodos() ? (F.quem === 'todos' ? 'Todos' : 'Meus') : 'Seus lançamentos', F.forma ? formaNome(F.forma) : '', F.q.trim() ? '“' + F.q.trim() + '”' : ''].filter(Boolean).join(' · ');
  const f = abrirFolha(`<div class="folha-cab pp-cab"><h3>Gastos por plano<small>${esc(mesTxt)} · ${esc(filtrosTxt)}</small></h3>
      <div class="seg pp-seg" role="group" aria-label="Mostrar valores em"><button type="button" data-ppm="brl" aria-pressed="${PP.modo === 'brl'}">R$</button><button type="button" data-ppm="pct" aria-pressed="${PP.modo === 'pct'}">%</button></div></div>
    <div class="folha-corpo pp-corpo" id="ppCorpo"></div>`);
  const pinta = () => {
    const max = D.lista.length ? D.lista[0].valor : 1, vis = PP.todos ? D.lista : D.lista.slice(0, 8);
    f.querySelector('#ppCorpo').innerHTML = `<div class="pp-hero"><b>${brl(D.total)}</b><span>${D.lista.length} plano${D.lista.length === 1 ? '' : 's'}<br>${D.nLanc} lançamento${D.nLanc === 1 ? '' : 's'}</span></div>
      ${vis.map((x, i) => `<button type="button" class="pp-linha${i < 3 ? ' top' : ''}" aria-expanded="false" data-ppi="${i}">
        <span class="pp-l1"><b>${esc(x.nome)}</b><span>${PP.modo === 'pct' ? pctTxt(x.valor, D.total) : brl(x.valor)}<em>${PP.modo === 'pct' ? brlInt(x.valor) : pctTxt(x.valor, D.total)}</em></span></span>
        <span class="pp-trilho" aria-hidden="true"><i style="width:${Math.max(1.5, x.valor / max * 100)}%;animation-delay:${reduz() ? 0 : i * 40}ms"></i></span>
        <span class="pp-det"><span>${x.n} lançamento${x.n === 1 ? '' : 's'} · média ${brl(Math.round(x.valor / x.n))}</span>${x.id ? `<span class="pp-ver" data-ppver="${esc(x.id)}">Ver lançamentos ›</span>` : ''}</span></button>`).join('')}
      ${!PP.todos && D.lista.length > 8 ? `<button type="button" class="pp-mais" id="ppMais">Ver mais ${D.lista.length - 8} plano${D.lista.length - 8 === 1 ? '' : 's'}</button>` : ''}
      <p class="mini" style="text-align:center;margin:12px 0 0">Compra dividida entra em cada plano só com a sua parte.</p>`;
    f.querySelectorAll('.pp-linha').forEach(b => b.onclick = e => {
      const ver = e.target.closest('[data-ppver]');
      if (ver) { ST.filtro.plano = ver.dataset.ppver; folhaFim = null; fecharFolha(); tela(); $('#corpo').scrollTop = 0; return; }
      const ab = b.getAttribute('aria-expanded') === 'true'; f.querySelectorAll('.pp-linha').forEach(x => x.setAttribute('aria-expanded', 'false')); b.setAttribute('aria-expanded', String(!ab));
    });
    const m = f.querySelector('#ppMais'); if (m) m.onclick = () => { PP.todos = true; pinta(); };
  };
  f.querySelectorAll('[data-ppm]').forEach(b => b.onclick = () => { PP.modo = b.dataset.ppm; f.querySelectorAll('[data-ppm]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); pinta(); });
  PP.todos = false; pinta();
}

/* ---------- Gastos por forma de pagamento (v21): quantidade e valor do mês por forma, mesmo jeito do "Por plano" ---------- */
const PF = { modo: 'brl', todos: false };
const formaPgCurta = id => (formaNome(id) || '').replace('Cartão de Crédito ', '').replace(/[()]/g, '');
/** Soma por forma dos lançamentos que estão na tela (mês, Todos/Meus, busca e plano; o filtro de forma é ignorado). Com filtro de plano, conta só a parte daquele plano. */
function gastosPorForma() {
  const F = ST.filtro, guarda = F.forma; F.forma = '';
  const ls = filtrados(vista().lanc); F.forma = guarda;
  const g = {};
  ls.forEach(l => { const k = l.formaId || ''; const x = g[k] = g[k] || { id: k, nome: k ? (formaPgCurta(k) || 'Forma ' + k) : 'Sem forma de pagamento', valor: 0, n: 0 }; x.valor += valorFiltrado(l); x.n++; });
  const lista = Object.values(g).sort((a, b) => b.valor - a.valor || b.n - a.n || a.nome.localeCompare(b.nome, 'pt-BR'));
  return { lista, total: lista.reduce((a, x) => a + x.valor, 0), nLanc: ls.length };
}
/** Marcador da forma na lista: logo do banco, ícone de Pix/Dinheiro, ou as iniciais. */
function marcaForma(x) {
  const s = x.id ? seloForma(x.id) : '';
  if (s) return s.replace('class="av-selo', 'class="av-selo fp-mk');
  const pal = x.nome.replace(/[^A-Za-zÀ-ú0-9 ]/g, ' ').trim().split(/\s+/).filter(Boolean), ini = ((pal.length > 1 ? pal[0][0] + pal[1][0] : (pal[0] || '?').slice(0, 2)) || '?').toUpperCase();
  return `<span class="av-selo fp-mk fp-ini" aria-hidden="true">${esc(ini)}</span>`;
}
function folhaPorForma() {
  const D = gastosPorForma(), F = ST.filtro, mesTxt = MES[+F.mes.slice(5) - 1].replace(/^./, c => c.toUpperCase()) + ' ' + F.mes.slice(0, 4);
  const filtrosTxt = [veTodos() ? (F.quem === 'todos' ? 'Todos' : 'Meus') : 'Seus lançamentos', F.plano ? planoNome(F.plano) : '', F.q.trim() ? '“' + F.q.trim() + '”' : ''].filter(Boolean).join(' · ');
  const f = abrirFolha(`<div class="folha-cab pp-cab"><h3>Gastos por pagamento<small>${esc(mesTxt)} · ${esc(filtrosTxt)}</small></h3>
      <div class="seg pp-seg" role="group" aria-label="Mostrar valores em"><button type="button" data-pfm="brl" aria-pressed="${PF.modo === 'brl'}">R$</button><button type="button" data-pfm="pct" aria-pressed="${PF.modo === 'pct'}">%</button></div></div>
    <div class="folha-corpo pp-corpo" id="pfCorpo"></div>`);
  const pinta = () => {
    const max = D.lista.length && D.lista[0].valor > 0 ? D.lista[0].valor : 1, vis = PF.todos ? D.lista : D.lista.slice(0, 8);
    f.querySelector('#pfCorpo').innerHTML = `<div class="pp-hero"><b>${brl(D.total)}</b><span>${D.lista.length} forma${D.lista.length === 1 ? '' : 's'}<br>${D.nLanc} lançamento${D.nLanc === 1 ? '' : 's'}</span></div>
      ${vis.map((x, i) => `<button type="button" class="pp-linha${i < 3 ? ' top' : ''}" aria-expanded="false" data-pfi="${i}">
        <span class="pp-l1 fp-l1">${marcaForma(x)}<b>${esc(x.nome)}</b><span class="fp-q" title="${x.n} lançamento${x.n === 1 ? '' : 's'}">${x.n}×</span><span>${PF.modo === 'pct' ? pctTxt(x.valor, D.total) : brl(x.valor)}<em>${PF.modo === 'pct' ? brlInt(x.valor) : pctTxt(x.valor, D.total)}</em></span></span>
        <span class="pp-trilho" aria-hidden="true"><i style="width:${Math.max(1.5, Math.max(0, x.valor) / max * 100)}%;animation-delay:${reduz() ? 0 : i * 40}ms"></i></span>
        <span class="pp-det"><span>${x.n} lançamento${x.n === 1 ? '' : 's'} · média ${brl(Math.round(x.valor / x.n))}</span>${x.id ? `<span class="pp-ver" data-pfver="${esc(x.id)}">Ver lançamentos ›</span>` : ''}</span></button>`).join('')}
      ${!PF.todos && D.lista.length > 8 ? `<button type="button" class="pp-mais" id="pfMais">Ver mais ${D.lista.length - 8} forma${D.lista.length - 8 === 1 ? '' : 's'}</button>` : ''}
      <p class="mini" style="text-align:center;margin:12px 0 0">${F.plano ? 'Com o filtro de plano, conta só a parte desse plano.' : 'Toque numa forma para ver a média e os lançamentos dela.'}</p>`;
    f.querySelectorAll('.pp-linha').forEach(b => b.onclick = e => {
      const ver = e.target.closest('[data-pfver]');
      if (ver) { ST.filtro.forma = ver.dataset.pfver; folhaFim = null; fecharFolha(); tela(); $('#corpo').scrollTop = 0; return; }
      const ab = b.getAttribute('aria-expanded') === 'true'; f.querySelectorAll('.pp-linha').forEach(x => x.setAttribute('aria-expanded', 'false')); b.setAttribute('aria-expanded', String(!ab));
    });
    const m = f.querySelector('#pfMais'); if (m) m.onclick = () => { PF.todos = true; pinta(); };
  };
  f.querySelectorAll('[data-pfm]').forEach(b => b.onclick = () => { PF.modo = b.dataset.pfm; f.querySelectorAll('[data-pfm]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); pinta(); });
  PF.todos = false; pinta();
}

/* ---------- Relatórios Farid (despesas de viagem por unidade e verba diretor) ---------- */
const MESC = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
const temRelatorios = () => !!(ST.dados && ST.dados.relatorios);
const temRdv = () => !!(ST.dados && ST.dados.rdv);
/* ---------- Aba RDV: filtro de ano e mês, um ícone por relatório (Farid, Aneethun ES, Aneethun BH, UniTudo) ---------- */
/* Farid: quem tem relatórios (um PDF e um reembolso por unidade). Aneethun/UniTudo: administradores (modelo clássico). */
const RL = { mes: '', sel: null, tela: null };
const brl0 = c => 'R$ ' + String(Math.round(c / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const ddmm = iso => iso.slice(8, 10) + '/' + iso.slice(5, 7);
const ddmmaaaa = iso => ddmm(iso) + '/' + iso.slice(0, 4);
const nomeMes = m => MES[+m.slice(5) - 1].replace(/^./, c => c.toUpperCase()) + ' ' + m.slice(0, 4);
const plural = (n, s, p) => n + ' ' + (n === 1 ? s : p);
function unidadesDoMes(mes) {
  const g = {};
  ST.dados.relatorios.despesas.filter(x => x.data.slice(0, 7) === mes).forEach(x => { const k = x.unidadeId || ''; (g[k] = g[k] || { id: k, nome: x.unidade || 'Sem unidade', l: [] }).l.push(x); });
  return Object.values(g).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
}
const ICONES_RDV = { farid: ['F', '#E8EEFB', '#173172'], aneethun_es: ['ES', 'var(--gold-soft)', '#7A5410'], aneethun_bh: ['BH', 'var(--gold-soft)', '#7A5410'], unitudo: ['U', 'var(--ok-bg)', 'var(--ok)'] };
/** Relatórios que esta pessoa vê, na ordem da tela. */
function gruposRdvApp() {
  const out = [];
  if (temRelatorios()) out.push({ chave: 'farid', titulo: 'Farid', achado: true });
  if (temRdv()) ST.dados.rdv.grupos.forEach(g => out.push(g));
  return out;
}
const despesasGrupo = ch => ch === 'farid' ? ST.dados.relatorios.despesas : ST.dados.rdv.despesas.filter(x => x.grupo === ch);
const reembolsoDe = (ch, mes, uid) => (ST.dados.reembolsos || []).find(r => r.grupo === ch && r.mes === mes && (ch !== 'farid' || r.unidadeId === uid)) || null;
/** O que se reembolsa no mês: Farid = cada unidade; os outros = um só. {id, nome, l, total, rec} */
function itensRdv(g, mes) {
  const its = g.chave === 'farid' ? unidadesDoMes(mes) : (() => { const l = despesasGrupo(g.chave).filter(x => x.data.slice(0, 7) === mes); return l.length ? [{ id: '', nome: g.titulo, l }] : []; })();
  its.forEach(u => { u.total = u.l.reduce((a, x) => a + x.valor, 0); u.rec = g.chave === 'farid' && !u.id ? null : reembolsoDe(g.chave, mes, u.id); });
  return its;
}
const aReceber = its => its.filter(u => !u.rec).reduce((a, u) => a + u.total, 0);
function mesesComDespesa() { const s = new Set(); gruposRdvApp().forEach(g => despesasGrupo(g.chave).forEach(x => s.add(x.data.slice(0, 7)))); return s; }

function telaRel() {
  const hoje = hojeISO().slice(0, 7), comD = mesesComDespesa();
  if (!/^\d{4}-\d{2}$/.test(RL.mes) || RL.mes > hoje) RL.mes = comD.has(hoje) || !comD.size ? hoje : [...comD].filter(m => m <= hoje).sort().pop() || hoje;
  const g = RL.tela && gruposRdvApp().find(x => x.chave === RL.tela);
  if (g) return g.chave === 'farid' ? telaRdvFarid(g) : telaRdvGrupo(g);
  RL.tela = null; telaRdvInicio(hoje, comD);
}
function telaRdvInicio(hoje, comD) {
  const gs = gruposRdvApp(), ano = RL.mes.slice(0, 4);
  const anos = [...new Set([...comD].map(m => m.slice(0, 4)).concat([hoje.slice(0, 4), ano]))].filter(a => a <= hoje.slice(0, 4)).sort();
  const tudoRecebido = m => { const its = gs.flatMap(x => itensRdv(x, m)); return its.length && its.every(u => u.rec); };
  let todos = 0; [...comD].forEach(m => gs.forEach(x => { todos += aReceber(itensRdv(x, m)); }));
  const doMes = gs.map(x => ({ g: x, its: itensRdv(x, RL.mes) })), pend = doMes.reduce((a, x) => a + aReceber(x.its), 0);
  const naFila = ST.fila.filter(o => o.tipo === 'salvar').length;
  $('#corpo').innerHTML = `
  ${naFila ? `<div class="faixa" role="note"><span><b>${plural(naFila, 'lançamento', 'lançamentos')} ainda no celular.</b> Só entram no RDV depois de enviados.</span></div>` : ''}
  <p class="rdv-rot">Ano</p>
  <div class="rdv-anos" role="group" aria-label="Ano">${anos.map(a => `<button type="button" class="chip" data-rano="${a}" aria-pressed="${a === ano}">${a}</button>`).join('')}</div>
  <p class="rdv-rot">Mês</p>
  <div class="rdv-meses" role="group" aria-label="Mês">${MESC.map((n, i) => { const m = ano + '-' + String(i + 1).padStart(2, '0'), fut = m > hoje, ok = !fut && tudoRecebido(m);
    return `<button type="button" data-rmes="${m}" aria-pressed="${m === RL.mes}" ${fut ? 'disabled' : ''} ${ok ? 'title="Tudo recebido"' : ''}>${n}${ok ? '<i aria-label="tudo recebido"></i>' : ''}</button>`; }).join('')}</div>
  <div class="rdv-grade">${doMes.map(({ g, its }) => { const ic = ICONES_RDV[g.chave] || ['•', 'var(--soft)', 'var(--navy)'], tot = its.reduce((a, u) => a + u.total, 0), rec = its.filter(u => u.rec);
    const info = !g.achado ? `<span style="color:var(--warn)">Plano “${esc(g.plano)}” não existe no painel</span>`
      : !its.length ? 'Nenhuma despesa<br>neste mês'
      : g.chave === 'farid' ? `${plural(its.length, 'unidade', 'unidades')} · ${brl(tot)}<br>${rec.length} de ${its.length} recebida${its.length === 1 ? '' : 's'}`
      : `${plural(its[0].l.length, 'despesa', 'despesas')}<br>${brl(tot)}`;
    const pill = !its.length ? '' : rec.length === its.length ? `<span class="pill ok">Recebido${its.length === 1 ? ' ' + ddmm(its[0].rec.data) : ''}</span>` : '<span class="pill warn">A receber</span>';
    return `<button type="button" class="rdv-tile" data-rvg="${esc(g.chave)}"><span class="rdv-ic" style="background:${ic[1]};color:${ic[2]}" aria-hidden="true">${ic[0]}</span><b>${esc(g.titulo)}</b><small>${info}</small>${pill}</button>`; }).join('')}</div>
  <div class="cartao" style="margin-top:12px"><div class="rdv-total"><span><b>A receber em ${MESC[+RL.mes.slice(5) - 1]}/${ano}</b><small>Todos os meses: ${brl(todos)}</small></span><b class="${pend ? 'warn' : 'ok'}">${brl(pend)}</b></div></div>
  <p class="mini" style="text-align:center">Gerar PDF e marcar recebido precisam de internet.</p>`;
  document.querySelectorAll('[data-rano]').forEach(b => b.onclick = () => { const m = b.dataset.rano + RL.mes.slice(4); RL.mes = m > hoje ? hoje : m; tela(); });
  document.querySelectorAll('[data-rmes]').forEach(b => b.onclick = () => { RL.mes = b.dataset.rmes; tela(); });
  document.querySelectorAll('[data-rvg]').forEach(b => b.onclick = () => { RL.tela = b.dataset.rvg; tela(); $('#corpo').scrollTop = 0; });
}
/** Cabeçalho das telas de cada relatório: título no topo, voltar para os ícones. */
function topoRdv(g) {
  $('#titulo').firstChild.textContent = g.titulo; $('#quem').textContent = 'RDV · ' + nomeMes(RL.mes);
  return `<button type="button" class="rdv-volta" id="rVolta"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>RDV · ${esc(nomeMes(RL.mes))}</button>`;
}
const ligarVolta = () => { $('#rVolta').onclick = () => { RL.tela = null; tela(); $('#corpo').scrollTop = 0; }; };
function cartaoItem(u, gerar, receber, extra) {
  const r = u.rec, dif = r ? r.valor - u.total : 0;
  return `<div class="rdv-un">
    <div class="l1"><b>${esc(u.nome)}</b>${r ? `<span class="pill ok">Recebido ${ddmm(r.data)}${formaCurta(r) ? ' · ' + formaCurta(r) : ''}</span>` : receber ? '<span class="pill warn">A receber</span>' : ''}</div>
    <small>${plural(u.l.length, 'despesa', 'despesas')} · ${brl(u.total)}${r ? ` · caiu ${brl(r.valor)}${dif ? ` <span style="color:var(--warn)">(${dif < 0 ? 'faltaram' : 'sobraram'} ${brl(Math.abs(dif))})</span>` : ''}` : ''}${r && r.forma === 'dinheiro' ? '<br>Lançado na Carteira' : r && r.forma === 'deposito' ? `<br>${esc(nomeContaReemb(r.conta))} · o painel confere no extrato` : ''}${extra || ''}</small>
    <div class="bt"><button type="button" class="btn sec" data-rpdf="${gerar}">Gerar PDF</button>${receber ? `<button type="button" class="btn ${r ? 'sec' : 'pri verde'}" data-rrec="${receber}">${r ? 'Alterar' : '✓ Recebi'}</button>` : ''}</div>
  </div>`;
}
function telaRdvFarid(g) {
  const R0 = ST.dados.relatorios, us = itensRdv(g, RL.mes), ano = RL.mes.slice(0, 4);
  const tot = us.reduce((a, u) => a + u.total, 0), rec = us.filter(u => u.rec), recV = rec.reduce((a, u) => a + u.rec.valor, 0);
  const daVerba = R0.despesas.filter(x => x.verba > 0 && x.data.slice(0, 4) === ano), deb = daVerba.reduce((a, x) => a + x.verba, 0), cred = R0.cfg.credito * 12, noMes = daVerba.filter(x => x.data.slice(0, 7) === RL.mes);
  $('#corpo').innerHTML = `${topoRdv(g)}
  ${us.length ? `<div class="cartao rdv-res"><span><b>Resumo do mês</b><small>${plural(us.length, 'unidade', 'unidades')} · ${rec.length} recebida${rec.length === 1 ? '' : 's'}</small></span><span class="v">Total <b>${brl(tot)}</b>${rec.length ? `<em>Recebido ${brl(recV)}</em>` : ''}</span></div>
    ${us.map((u, i) => { const sem = u.l.filter(x => !x.tipo).length;
      return cartaoItem(u, i, u.id ? String(i) : '', `${sem ? `<br><span style="color:var(--warn)">${sem} sem tipo (vai em “Outro”)</span>` : ''}${!u.id ? '<br><span style="color:var(--warn)">Corrija a unidade destes lançamentos para marcar o recebimento</span>' : ''}`); }).join('')}
    ${us.length > 1 ? `<button type="button" class="btn sec" id="rTodos" style="width:100%;margin-top:10px">Gerar todos (${us.length} PDFs)</button>` : ''}`
    : '<div class="cartao"><div class="mini" style="text-align:center;padding:10px">Nenhuma despesa Farid neste mês.</div></div>'}
  <div class="cartao" style="margin-top:12px">
    <div class="tit"><span class="ico"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M7 15h4"/></svg></span><span><b>Verba diretor ${ano}</b><small>Investimentos c/ Time · acumulado do ano</small></span></div>
    <div class="saldo3"><div><small>Crédito</small><b>${brl0(cred)}</b></div><div><small>Débito</small><b>${brl0(deb)}</b></div><div class="${cred - deb >= 0 ? 'ok' : 'neg'}"><small>Saldo</small><b>${brl0(cred - deb)}</b></div></div>
    <span class="mini">${MESC[+RL.mes.slice(5) - 1]}/${ano}: ${noMes.length} despesa${noMes.length === 1 ? '' : 's'} com verba · ${brl(noMes.reduce((a, x) => a + x.verba, 0))}</span>
    <button type="button" class="btn pri" id="rVerba"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>Gerar PDF da verba ${ano}</button>
  </div>
  <button type="button" class="btn sec" id="rDados" style="width:100%;margin-top:12px">Dados do relatório</button>
  <p class="mini" style="text-align:center">O PDF fica guardado no Drive (8.1.5 - Relatórios Farid).</p>`;
  ligarVolta();
  document.querySelectorAll('[data-rpdf]').forEach(b => b.onclick = () => folhaGerar(us[+b.dataset.rpdf]));
  document.querySelectorAll('[data-rrec]').forEach(b => b.onclick = () => { const u = us[+b.dataset.rrec]; folhaRecebi(g, u, 'Farid · ' + u.nome); });
  const t = $('#rTodos'); if (t) t.onclick = () => gerarTodos(us);
  $('#rVerba').onclick = () => gerarPdf({ tipo: 'verba', ano }, $('#rVerba'));
  $('#rDados').onclick = folhaDadosRel;
}
function telaRdvGrupo(g) {
  const its = itensRdv(g, RL.mes), u = its[0];
  $('#corpo').innerHTML = `${topoRdv(g)}
  ${!g.achado ? `<div class="faixa" role="note"><span><b>O plano “${esc(g.plano)}” não existe no painel.</b> Crie com esse nome no painel para os lançamentos entrarem aqui.</span></div>` : ''}
  ${u ? `${cartaoItem(u, 0, '0', '')}
    <div class="cartao" style="margin-top:12px;gap:0">${u.l.map(x => `<div class="rdv-lin"><span>${esc(x.desc) || '—'}<small>${ddmm(x.data)}${x.estab ? ' · ' + esc(x.estab) : ''}</small></span><b>${brl(x.valor)}</b></div>`).join('')}
      <div class="rdv-lin tot"><span>Total do mês</span><b>${brl(u.total)}</b></div></div>`
    : '<div class="cartao"><div class="mini" style="text-align:center;padding:10px">Nenhuma despesa neste mês.</div></div>'}
  <p class="mini" style="text-align:center">${esc(g.empresa || '')} · o PDF fica guardado no Drive (8.1.6 - RDV Aneethun e UniTudo).</p>`;
  ligarVolta();
  const p = document.querySelector('[data-rpdf]'); if (p) p.onclick = () => folhaRdvSimples(g, u);
  const r = document.querySelector('[data-rrec]'); if (r) r.onclick = () => folhaRecebi(g, u, g.titulo);
}
function folhaRdvSimples(g, u) {
  const f = abrirFolha(`<div class="folha-cab"><h3>RDV ${esc(g.titulo)}<span class="mini">${MES[+RL.mes.slice(5) - 1]}/${RL.mes.slice(0, 4)}</span></h3></div><div class="folha-corpo det">
    <span class="mini">${plural(u.l.length, 'despesa', 'despesas')} · total ${brl(u.total)} · ${esc(g.empresa)}</span>
    <div class="campo"><label class="rot" for="rvAd">Adiantamento recebido</label><input class="busca" id="rvAd" inputmode="numeric" value="${brl(0)}"></div>
    <span class="mini" id="rvErro" role="alert" style="color:var(--neg);font-weight:700"></span>
    <button type="button" class="btn pri" id="rvOk">Gerar PDF</button></div>`);
  let ad = 0; dinheiro(f.querySelector('#rvAd'), c => { ad = c; });
  f.querySelector('#rvOk').onclick = () => gerarPdf({ tipo: 'simples', grupo: g.chave, mes: RL.mes, adiantamento: ad }, f.querySelector('#rvOk'), f.querySelector('#rvErro'));
}
/* Como o reembolso chegou (v16): Dinheiro (quem tem a Carteira) entra sozinho na Carteira; Depósito em conta (administradores)
   ajuda o painel a reconhecer o crédito no extrato. Sem nenhuma das duas, só data e valor. */
const PLANO_REEMB = { farid: ['PR017', 'Farid · Reembolsos'], aneethun_es: ['PR018', 'Aneethun ES · Reembolsos'], aneethun_bh: ['PR016', 'Aneethun BH · Reembolsos'], unitudo: ['PR009', 'UniTudo · Reembolso'] };
const CONTAS_REEMB = [['hm', 'Sicoob H Morais'], ['pes', 'Sicoob Pessoal'], ['itau', 'Itaú'], ['caixa', 'Caixa']];
const CARTEIRA_INICIO = '2026-12-01';
const nomeContaReemb = c => (CONTAS_REEMB.find(x => x[0] === c) || [])[1] || '';
const planoReemb = ch => { const p = PLANO_REEMB[ch]; if (!p) return ''; const x = planos().find(y => y.id === p[0]); return x ? x.nome : p[1]; };
const formaCurta = r => r.forma === 'dinheiro' ? 'Dinheiro' : r.forma === 'deposito' ? 'Depósito' : '';
const temCarteiraUsuario = () => !!(ST.dados && ST.dados.usuario && ST.dados.usuario.carteira && ST.dados.carteira);
/** "Recebi o dinheiro": como recebeu, data e valor que caiu (começa no total do RDV). Alterar ou desfazer depois. */
function folhaRecebi(g, u, rotulo) {
  const r = u.rec, mes = RL.mes, podeDin = temCarteiraUsuario(), podeDep = ehAdmin();
  const atual = r ? r.forma || '' : '';
  // forma que esta pessoa não pode escolher (ex.: depósito marcado por um administrador): fica como está
  const fixa = r && atual && !(atual === 'dinheiro' ? podeDin : podeDep);
  const escolhe = !fixa && (podeDin || podeDep);
  const E = { forma: fixa ? null : atual, conta: r && r.conta || '' };
  const ch = (k, t, sel, attr) => `<button type="button" class="chip" ${attr}="${k}" aria-pressed="${sel}">${t}</button>`;
  const pl = planoReemb(g.chave);
  const f = abrirFolha(`<div class="folha-cab"><h3>Recebi o dinheiro</h3></div><div class="folha-corpo det">
    <span class="mini">${esc(rotulo)} · ${esc(nomeMes(mes))}<br>Total do RDV: ${brl(u.total)}</span>
    ${escolhe ? `<div class="campo"><span class="rot">Como recebeu?</span><div class="chips" role="group" aria-label="Como recebeu">${podeDin ? ch('dinheiro', 'Dinheiro', atual === 'dinheiro', 'data-rbf') : ''}${podeDep ? ch('deposito', 'Depósito em conta', atual === 'deposito', 'data-rbf') : ''}</div>${!podeDep ? '<span class="mini">Sem marcar: guarda só a data e o valor.</span>' : ''}</div>
      <div class="campo" id="rbContas" ${atual === 'deposito' ? '' : 'hidden'}><span class="rot">Em qual conta caiu?</span><div class="chips" role="group" aria-label="Conta">${CONTAS_REEMB.map(([k, t]) => ch(k, t, E.conta === k, 'data-rbc')).join('')}</div></div>`
      : fixa ? `<div class="campo"><span class="rot">Como recebeu</span><b style="color:var(--navy);font-size:14px">${atual === 'dinheiro' ? 'Dinheiro (na Carteira)' : 'Depósito em conta' + (r.conta ? ' · ' + esc(nomeContaReemb(r.conta)) : '')}</b><span class="mini">Marcado por um administrador. Você pode mudar a data e o valor.</span></div>` : ''}
    <div class="campo"><label class="rot" for="rbData">Data do recebimento</label><input class="busca" id="rbData" type="date" max="${hojeISO()}" value="${r ? r.data : hojeISO()}"></div>
    <div class="campo"><label class="rot" for="rbValor">Valor que caiu na conta</label><input class="busca rdv-valor" id="rbValor" inputmode="numeric" value="${brl(r ? r.valor : u.total)}"></div>
    <div class="resto" id="rbDif" hidden></div>
    ${pl ? `<div class="campo"><span class="rot">Plano de receita</span><b style="color:var(--navy);font-size:14px">${esc(pl)}</b></div>` : ''}
    <div class="resto" id="rbNota" hidden></div>
    <span class="mini" id="rbErro" role="alert" style="color:var(--neg);font-weight:700"></span>
    <button type="button" class="btn pri verde" id="rbOk">${r ? 'Salvar alteração' : 'Confirmar recebimento'}</button>
    ${r ? '<button type="button" class="btn sec" id="rbDesf">Desfazer recebimento</button>' : ''}</div>`);
  let valor = r ? r.valor : u.total;
  const dif = () => { const d = valor - u.total, el = f.querySelector('#rbDif'); el.hidden = !d || !valor; el.textContent = d < 0 ? `Faltaram ${brl(-d)} em relação ao total do RDV` : `Veio ${brl(d)} a mais que o total do RDV`; };
  dinheiro(f.querySelector('#rbValor'), c => { valor = c; dif(); }); dif();
  const nota = () => { const el = f.querySelector('#rbNota'), fm = E.forma;
    el.hidden = !(escolhe && (fm || (r && podeDep)));
    el.className = 'resto' + (fm ? ' ok' : '');
    el.textContent = fm === 'dinheiro' ? 'Vai para a Carteira como recebimento em dinheiro e entra no DRE.'
      : fm === 'deposito' ? 'Não mexe na Carteira. Fica guardado para o painel reconhecer este depósito no extrato.'
      : 'Marcado antes desta opção: escolha como recebeu (Dinheiro lança na Carteira).'; };
  nota();
  f.querySelectorAll('[data-rbf]').forEach(b => b.onclick = () => {
    E.forma = E.forma === b.dataset.rbf && !podeDep ? '' : b.dataset.rbf;   // sem o depósito, Dinheiro liga e desliga
    f.querySelectorAll('[data-rbf]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.rbf === E.forma)));
    f.querySelector('#rbContas').hidden = E.forma !== 'deposito'; f.querySelector('#rbErro').textContent = ''; nota(); });
  f.querySelectorAll('[data-rbc]').forEach(b => b.onclick = () => { E.conta = b.dataset.rbc;
    f.querySelectorAll('[data-rbc]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.rbc === E.conta))); f.querySelector('#rbErro').textContent = ''; });
  const enviar = async (dados, botao) => {
    const erro = f.querySelector('#rbErro');
    if (!ST.online) return erro.textContent = 'Sem internet: marcar o recebimento precisa de conexão.';
    if (!tokenValido()) { fecharFolha(true); return folhaLogin(); }
    const txt = botao.textContent; botao.disabled = true; botao.textContent = 'Salvando…'; erro.textContent = '';
    try { const res = await api('reembolso', Object.assign({ grupo: g.chave, mes, unidadeId: u.id }, dados)); ST.dados.reembolsos = res.reembolsos; if (res.carteira) ST.dados.carteira = res.carteira;
      await guardar('dados'); fecharFolha(); aviso(dados.desfazer ? 'Recebimento desfeito' : dados.forma === 'dinheiro' ? 'Recebimento guardado na Carteira' : 'Recebimento guardado'); tela(); }
    catch (e) { erro.textContent = e.login ? 'Entre de novo para salvar.' : e.message; botao.disabled = false; botao.textContent = txt; }
  };
  f.querySelector('#rbOk').onclick = () => {
    const data = f.querySelector('#rbData').value, erro = f.querySelector('#rbErro');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) return erro.textContent = 'Informe a data do recebimento.';
    if (data > hojeISO()) return erro.textContent = 'A data não pode ser depois de hoje.';
    if (!(valor > 0)) return erro.textContent = 'Informe o valor que caiu na conta.';
    const dados = { data, valor };
    if (escolhe) {
      if (podeDep && !E.forma) return erro.textContent = 'Escolha como recebeu: Dinheiro ou Depósito em conta.';
      if (E.forma === 'deposito' && !E.conta) return erro.textContent = 'Escolha em qual conta caiu.';
      if (E.forma === 'dinheiro' && data < CARTEIRA_INICIO) return erro.textContent = 'Dinheiro vai para a Carteira, que começa em 01/12/2026. Use outra data ou Depósito em conta.';
      dados.forma = E.forma; if (E.forma === 'deposito') dados.conta = E.conta;
    } else if (!fixa && !r) dados.forma = '';
    else if (fixa && atual === 'dinheiro' && data < CARTEIRA_INICIO) return erro.textContent = 'Recebido em dinheiro: a data não pode ser antes de 01/12/2026.';
    enviar(dados, f.querySelector('#rbOk'));
  };
  const d = f.querySelector('#rbDesf'); if (d) d.onclick = () => enviar({ desfazer: true }, d);
}
function folhaGerar(u) {
  const f = abrirFolha(`<div class="folha-cab"><h3>Gerar PDF<span class="mini">${esc(u.nome)} · ${MES[+RL.mes.slice(5) - 1]}/${RL.mes.slice(0, 4)}</span></h3></div><div class="folha-corpo det">
    <span class="mini">${u.l.length} despesa${u.l.length === 1 ? '' : 's'} · total ${brl(u.l.reduce((a, x) => a + x.valor, 0))}</span>
    <div class="campo"><label class="rot" for="rAd">Adiantamento recebido</label><input class="busca" id="rAd" inputmode="numeric" value="${brl(0)}"></div>
    <span class="mini" id="rErro" role="alert" style="color:var(--neg);font-weight:700"></span>
    <button type="button" class="btn pri" id="rOk">Gerar PDF</button></div>`);
  let ad = 0; dinheiro(f.querySelector('#rAd'), c => { ad = c; });
  f.querySelector('#rOk').onclick = () => gerarPdf({ tipo: 'viagem', mes: RL.mes, unidadeId: u.id, adiantamento: ad }, f.querySelector('#rOk'), f.querySelector('#rErro'));
}
async function gerarTodos(us) {
  const b = $('#rTodos'); if (!ST.online) return aviso('Sem internet: gerar o PDF precisa de conexão.', true);
  const prontos = [];
  for (let i = 0; i < us.length; i++) {
    b.disabled = true; b.textContent = `Gerando ${i + 1} de ${us.length}…`;
    try { prontos.push(await api('relatorio', { tipo: 'viagem', mes: RL.mes, unidadeId: us[i].id, adiantamento: 0 })); }
    catch (e) { b.disabled = false; b.textContent = `Gerar todos (${us.length} PDFs)`; return aviso(e.login ? 'Entre de novo para gerar.' : e.message, true); }
  }
  b.disabled = false; b.textContent = `Gerar todos (${us.length} PDFs)`;
  folhaPdfs(prontos);
}
async function gerarPdf(dados, botao, erroEl) {
  if (!ST.online) { const m = 'Sem internet: gerar o PDF precisa de conexão.'; return erroEl ? erroEl.textContent = m : aviso(m, true); }
  if (!tokenValido()) { fecharFolha(true); return folhaLogin(); }
  const txt = botao.textContent; botao.disabled = true; botao.textContent = 'Gerando o PDF…';
  try { const r = await api('relatorio', dados); folhaFim = null; fecharFolha(true); folhaPdfs([r]); }
  catch (e) { if (erroEl) erroEl.textContent = e.message; else aviso(e.message, true); }
  finally { botao.disabled = false; botao.textContent = txt; }
}
const pdfArquivo = r => { const bin = atob(r.pdf), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return new File([u8], r.nome, { type: 'application/pdf' }); };
/** PDF pronto: compartilhar (WhatsApp, e-mail…) ou abrir/baixar. */
function folhaPdfs(lista) {
  const arqs = lista.map(pdfArquivo), urls = arqs.map(a => URL.createObjectURL(a));
  const podeComp = !!(navigator.canShare && navigator.canShare({ files: arqs }));
  const f = abrirFolha(`<div class="folha-cab"><h3>${lista.length === 1 ? 'PDF pronto' : lista.length + ' PDFs prontos'}</h3></div><div class="folha-corpo det">
    <span class="tag" style="background:var(--ok-bg);color:var(--ok)">Cópia guardada no Drive</span>
    ${lista.map((r, i) => `<div class="unid" style="cursor:default"><span class="t"><b style="font-size:13.5px">${esc(r.nome)}</b></span><a class="btn sec" style="min-height:36px;padding:0 12px" href="${urls[i]}" download="${esc(r.nome)}" target="_blank" rel="noopener">Abrir</a></div>`).join('')}
    ${podeComp ? `<button type="button" class="btn pri" id="rComp"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>Compartilhar</button>` : ''}
  </div>`);
  const c = f.querySelector('#rComp'); if (c) c.onclick = () => navigator.share({ files: arqs, title: lista.length === 1 ? lista[0].nome : 'Relatórios Farid' }).catch(() => { });
}
function folhaDadosRel() {
  const c = ST.dados.relatorios.cfg, campo = (k, r) => `<div class="campo"><label class="rot" for="rc_${k}">${r}</label><input class="busca" id="rc_${k}" value="${esc(c[k])}" maxlength="120"></div>`;
  const f = abrirFolha(`<div class="folha-cab"><h3>Dados do relatório</h3></div><div class="folha-corpo det">
    <span class="mini">Valem para todos que geram os relatórios. Ficam guardados no painel.</span>
    ${campo('nome', 'Nome')}${campo('cargo', 'Cargo')}${campo('depto', 'Departamento')}${campo('origem', 'Origem/Destino')}${campo('motivo', 'Motivo')}${campo('cidade', 'Cidade (assinatura)')}
    <div class="campo"><label class="rot" for="rc_credito">Crédito mensal da verba</label><input class="busca" id="rc_credito" inputmode="numeric" value="${brl(c.credito)}"></div>
    <span class="mini" id="rbErro" role="alert" style="color:var(--neg);font-weight:700"></span>
    <button type="button" class="btn pri" id="rcOk">Salvar</button></div>`);
  let cred = c.credito; dinheiro(f.querySelector('#rc_credito'), v => { cred = v; });
  f.querySelector('#rcOk').onclick = async () => {
    const b = f.querySelector('#rcOk'), d = { credito: cred }; ['nome', 'cargo', 'depto', 'origem', 'motivo', 'cidade'].forEach(k => { d[k] = f.querySelector('#rc_' + k).value.trim(); });
    if (Object.values(d).some(v => v === '')) return f.querySelector('#rbErro').textContent = 'Preencha todos os campos.';
    if (!ST.online || !tokenValido()) return f.querySelector('#rbErro').textContent = !ST.online ? 'Sem internet: salvar precisa de conexão.' : 'Entre de novo para salvar.';
    b.disabled = true; b.textContent = 'Salvando…';
    try { const r = await api('relatorio_cfg', d); ST.dados.relatorios.cfg = r.cfg; await guardar('dados'); fecharFolha(); aviso('Dados do relatório salvos'); tela(); }
    catch (e) { f.querySelector('#rbErro').textContent = e.message; b.disabled = false; b.textContent = 'Salvar'; }
  };
}

/* ---------- conta ---------- */
function telaConta() {
  const n = ST.fila.length, u = ST.dados.usuario || {};
  $('#corpo').innerHTML = `${faixaTeste()}<div class="cartao"><span class="rot">Conectado como</span><b style="font-size:17px;color:var(--navy)">${esc(u.nome)}</b><span class="mini">${esc(eu())}</span>${ST.sessao && ST.sessao.tipo === 'app' ? `<span class="mini">Conectado neste aparelho. Só pede o login de novo se ficar 30 dias sem usar o app (até ${new Date(ST.sessao.exp * 1000).toLocaleDateString('pt-BR')}, renova a cada uso).</span>` : ''}</div>
  <div class="cartao"><span class="rot">Sincronização</span><span>${n ? `<b>${n}</b> envio${n === 1 ? '' : 's'} guardado${n === 1 ? '' : 's'} no celular${ST.online ? '' : ', aguardando internet'}.` : 'Tudo enviado para o painel.'}</span>
    ${ST.recusados.length ? `<span style="color:var(--neg);font-weight:700">${ST.recusados.length} não aceito${ST.recusados.length === 1 ? '' : 's'} pelo painel: veja em Lançamentos.</span>` : ''}
    <span class="mini">Atualizado em ${esc(String(ST.dados.agora || '').replace(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}:\d{2}).*/, '$3/$2/$1 às $4'))}. Planos de contas e listas vêm do painel: o que mudar lá aparece aqui na próxima atualização.</span>
    <button type="button" class="btn sec" id="atualizarJa" ${ST.online ? '' : 'disabled'}>Atualizar agora</button></div>
  <div class="cartao"><span class="rot">Instalar no celular</span><span class="mini">No Android: menu do Chrome → Instalar app. No iPhone (Safari): Compartilhar → Adicionar à Tela de Início.</span></div>
  <button type="button" class="btn sec" id="sair" style="width:100%;margin-top:12px">Sair</button>
  <p class="mini" style="text-align:center">App versão ${APP_VERSAO}</p>`;
  $('#atualizarJa').onclick = async () => { if (!tokenValido()) return folhaLogin(); await enviarFila(); await atualizar(); aviso('Atualizado'); };
  $('#sair').onclick = async () => {
    const b = $('#sair');
    if (ST.fila.length) { aviso(`Ainda há ${ST.fila.length} envio(s) guardado(s) no celular. Conecte à internet para enviar antes de sair.`, true); return; }
    if (!b.dataset.c) { b.dataset.c = 1; b.textContent = 'Toque de novo para sair'; return; }
    if (ST.online && tokenValido()) { b.textContent = 'Saindo…'; try { await api('sair'); } catch (e) { } }
    await sairDeVez('');
  };
}

/* ================================================================== */
/* Menu "Mais": RDV, DRE, Personal e Conta (janela que sobe)            */
const ABAS_MAIS = ['rel', 'dre', 'cart', 'fluxo', 'pers', 'docs', 'inv', 'conta'];
const temDre = () => ehAdmin();
const IC_MAIS = {
  rel: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h6"/>',
  dre: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  pers: '<path d="M3 10v4M6 8v8M18 8v8M21 10v4M6 12h12"/>',
  conta: '<circle cx="12" cy="8" r="4"/><path d="M4 20a8 8 0 0 1 16 0"/>',
  cart: '<rect x="3" y="6" width="18" height="13" rx="2.5"/><path d="M3 10h18"/><circle cx="16.5" cy="14.5" r="1.3"/>',
  fluxo: '<path d="M3 17l5-5 4 3 8-8"/><path d="M15 7h5v5"/>',
  docs: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M8 13h8M8 16h5"/>',
  inv: '<path d="M3 20h18"/><path d="M6 16v-4M11 16V8M16 16v-6"/><path d="M5 9l5-4 4 3 5-4"/>'
};
const milCurto = c => { const v = c / 100, a = Math.abs(v); return a >= 1000 ? (v / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' mil' : v.toLocaleString('pt-BR', { maximumFractionDigits: 0 }); };
/** O que aparece no "Mais" para esta pessoa, com um número de cada. */
function itensMais() {
  const out = [];
  if (temRelatorios() || temRdv()) {
    let t = 0; try { [...mesesComDespesa()].forEach(m => gruposRdvApp().forEach(g => { t += aReceber(itensRdv(g, m)); })); } catch (e) { }
    out.push({ aba: 'rel', t: 'RDV', s: t ? 'R$ ' + milCurto(t) + ' a receber' : 'Nada a receber', cor: 'c1' });
  }
  if (temDre()) {
    const D = ST.dre; let s = 'Resultado';
    if (D && D.totais) { const r = totalPer(D.totais, D.per); s = (r.rec - r.desp >= 0 ? '+' : '−') + ' R$ ' + milCurto(Math.abs(r.rec - r.desp)); }
    out.push({ aba: 'dre', t: 'DRE', s, cor: 'c2' });
  }
  if (temCarteira()) { const c = ST.dados.carteira.saldo; out.push({ aba: 'cart', t: 'Carteira', s: 'R$ ' + (c < 0 ? '−' : '') + milCurto(Math.abs(c)) + ' na mão', cor: 'c5' }); }
  if (temFluxo()) {
    let s = 'Saldo do mês'; try { const H = hojeISO(), R = diasDoFluxo(ST.dados.fluxo, H.slice(0, 7), '', H); s = 'Fim do mês R$ ' + (R.fim < 0 ? '−' : '') + milCurto(Math.abs(R.fim)); } catch (e) { }
    out.push({ aba: 'fluxo', t: 'Fluxo', s, cor: 'c6' });
  }
  if (temPersonal()) {
    let n = 0; try { const P = vista().pers; n = P.locais.filter(l => l.ativo).reduce((a, l) => a + resumoLocal(P, l.id).saldo, 0); } catch (e) { }
    out.push({ aba: 'pers', t: 'Personal', s: plural(n, 'aula', 'aulas'), cor: 'c3' });
  }
  if (temDocs()) {
    const n = DC.lista ? DC.lista.length : 0;
    out.push({ aba: 'docs', t: 'Documentos', s: DC.lista ? plural(n, 'documento', 'documentos') : 'Pessoais e seguros', cor: 'c7' });
    out.push({ aba: 'inv', t: 'Investimentos', s: '', breve: true, cor: 'c8' });
  }
  out.push({ aba: 'conta', t: 'Conta', s: ((ST.dados.usuario || {}).nome || '').split(' ')[0] || 'Sessão', cor: 'c4' });
  return out;
}
function folhaMais() {
  if (!ST.dados) return;
  const its = itensMais();
  const g4 = its.length > 5;   // v24: com Documentos e Investimentos, grade de 4 colunas
  const f = abrirFolha(`<div class="folha-cab"><h3>Mais</h3></div><div class="folha-corpo mais-folha${g4 ? ' g4' : ''}" style="grid-template-columns:repeat(${g4 ? 4 : Math.max(its.length, 2)},1fr)">
    ${its.map(x => `<button type="button" class="mais-it" data-aba="${x.aba}" aria-current="${ST.aba === x.aba ? 'page' : 'false'}"><span class="mais-ic ${x.cor}"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${IC_MAIS[x.aba]}</svg></span><b>${x.t}</b><small>${x.breve ? '<span class="breve">em breve</span>' : esc(x.s)}</small></button>`).join('')}</div>`);
  f.querySelectorAll('[data-aba]').forEach(b => b.onclick = () => irAba(b.dataset.aba));
}
function irAba(aba) {
  if (aba === 'rel') RL.tela = null;
  if (aba === 'docs') { DC.seg = null; DC.q = ''; if (!DC.lista || Date.now() - DC.buscadoEm > 2 * 60e3) setTimeout(() => carregarDocs(), 0); }
  if (aba === 'dre') { DV.plano = null; const p = DV.per || (ST.dre && ST.dre.per); if (p && !DREC[p] && ST.dre && ST.dre.per === p) DREC[p] = ST.dre; if (p && DREC[p]) confereDre(p); }
  ST.aba = aba; fecharFolha(true); tela(); $('#corpo').scrollTop = 0;
}

/* ================================================================== */
/* Carteira: dinheiro em espécie (administradores)                      */
/* Recebimentos lançados aqui; gastos do app pagos em "Dinheiro" entram sozinhos (a partir de dez/2026). Precisa de internet para gravar. */
const CV = { mes: '' };
const temCarteira = () => !!(ST.dados && ST.dados.carteira);   // o servidor só manda a Carteira para quem tem a tela marcada em Usuários do App
const sinalCart = m => (m.tipo === 'app' || m.tipo === 'ajuste_saida') ? -1 : 1;
const ICCART = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="6" width="18" height="13" rx="2.5"/><path d="M3 10h18"/><circle cx="16.5" cy="14.5" r="1.3"/></svg>';
/* ================================================================== */
/* Fluxo de caixa (só consulta): as carteiras do Contas a pagar do painel, dia a dia, com a mesma conta do painel */
/* ================================================================== */
const FV = { mes: '', cart: '', ant: false };
const temFluxo = () => !!(ST.dados && ST.dados.fluxo && ST.dados.fluxo.carteiras);
const SEMC = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const semDia = iso => SEMC[new Date(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)).getDay()];
const diasNoMes = m => new Date(+m.slice(0, 4), +m.slice(5, 7), 0).getDate();
const somaMes = (m, n) => { const d = new Date(+m.slice(0, 4), +m.slice(5, 7) - 1 + n, 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
/** Movimentos de uma carteira (igual ao painel): o que não foi pago/recebido/feito conta na data prevista, ou hoje se já passou. */
function movFluxo(F, k, H) {
  const ef = d => !d || d < H ? H : d, nome = id => ((F.carteiras.find(c => c.id === id) || {}).nome || '').replace('Sicoob ', ''), l = [];
  F.contas.forEach(c => { if (c.cart === k) l.push({ data: c.pago || ef(c.venc), valor: -c.valor, desc: c.desc + (c.pp ? ' · parcela ' + c.pp : ''), real: !!c.pago, atras: !c.pago && c.venc < H, quando: c.venc, cart: k, tipo: 'conta', pp: !!c.pp }); });
  F.entradas.forEach(e => { if (e.cart === k) l.push({ data: e.rec || ef(e.data), valor: e.valor, desc: e.desc, real: !!e.rec, atras: !e.rec && e.data < H, quando: e.data, cart: k, tipo: 'entrada' }); });
  F.transf.forEach(t => { const d = t.feita ? t.data : ef(t.data);
    if (t.de === k) l.push({ data: d, valor: -t.valor, desc: 'Transferência para ' + nome(t.para), real: t.feita, cart: k, tipo: 'transf' });
    if (t.para === k) l.push({ data: d, valor: t.valor, desc: 'Transferência de ' + nome(t.de), real: t.feita, cart: k, tipo: 'transf' }); });
  return l;
}
/** Dias do mês: saldo inicial, entradas, saídas e saldo no fim do dia (o fim de um dia é o início do seguinte). */
function diasDoFluxo(F, mes, cart, H) {
  const ks = cart ? [cart] : F.carteiras.map(c => c.id), ini1 = mes + '-01';
  const todos = ks.map(k => ({ w: F.carteiras.find(c => c.id === k), mv: movFluxo(F, k, H) }));
  let saldo = todos.reduce((a, x) => { let s = x.w.saldo; x.mv.forEach(m => { if (m.data >= x.w.data && m.data < ini1) s += m.valor; else if (m.data >= ini1 && m.data < x.w.data) s -= m.valor; }); return a + s; }, 0);
  // com as duas carteiras juntas, a transferência entre elas se anula: não aparece
  const itens = [].concat(...todos.map(x => x.mv)).filter(m => m.data.slice(0, 7) === mes && !(m.tipo === 'transf' && !cart));
  const r = { dias: [], ini: saldo, menor: null };
  for (let i = 1; i <= diasNoMes(mes); i++) {
    const d = mes + '-' + String(i).padStart(2, '0'), doDia = itens.filter(m => m.data === d).sort((a, b) => b.valor - a.valor || a.desc.localeCompare(b.desc, 'pt-BR'));
    const ent = doDia.filter(m => m.valor > 0).reduce((a, m) => a + m.valor, 0), sai = doDia.filter(m => m.valor < 0).reduce((a, m) => a - m.valor, 0);
    const dia = { d, itens: doDia, ent, sai, ini: saldo, fim: saldo + ent - sai };
    saldo = dia.fim; r.dias.push(dia);
    if (d >= H && (r.menor == null || dia.fim < r.menor.fim)) r.menor = dia;
  }
  r.fim = saldo; return r;
}
function telaFluxo() {
  const F = ST.dados.fluxo, H = hojeISO(), mesH = H.slice(0, 7), ini = (F.desde || H).slice(0, 7);
  let ult = somaMes(mesH, 1); [...F.contas.map(c => c.venc), ...F.entradas.map(e => e.data), ...F.transf.map(t => t.data)].forEach(d => { if (d && d.slice(0, 7) > ult) ult = d.slice(0, 7); });
  const meses = []; for (let m = ini < mesH ? ini : mesH; m <= ult && meses.length < 36; m = somaMes(m, 1)) meses.push(m);
  if (!meses.includes(FV.mes)) FV.mes = mesH;
  if (FV.cart && !F.carteiras.some(c => c.id === FV.cart)) FV.cart = '';
  const R = diasDoFluxo(F, FV.mes, FV.cart, H), passado = FV.mes < mesH, atual = FV.mes === mesH;
  const hojeD = R.dias.find(x => x.d === H);
  const depois = R.dias.filter(x => passado ? false : atual ? x.d > H : true);
  const aEntrar = depois.reduce((a, x) => a + x.ent, 0), aSair = depois.reduce((a, x) => a + x.sai, 0);
  const tE = R.dias.reduce((a, x) => a + x.ent, 0), tS = R.dias.reduce((a, x) => a + x.sai, 0);
  const cls = v => v < 0 ? ' class="s"' : '';
  const card = passado
    ? `<div class="fx-res"><small>Saldo no fim de ${esc(nomeMes(FV.mes).toLowerCase())}</small><span class="v">${brl(R.fim)}</span>
        <div class="lin"><div><small>Entrou</small><b class="e">+ ${brl(tE)}</b></div><div><small>Saiu</small><b class="s">− ${brl(tS)}</b></div></div></div>`
    : `<div class="fx-res"><small>${atual ? 'Saldo hoje · ' + ddmm(H) : 'Saldo no início do mês'}</small><span class="v">${brl(atual ? hojeD.fim : R.ini)}</span>
        <div class="lin"><div><small>Ainda entra</small><b class="e">+ ${brl(aEntrar)}</b></div><div><small>Ainda sai</small><b class="s">− ${brl(aSair)}</b></div></div>
        <div class="lin"><div><small>Fim do mês</small><b${cls(R.fim)}>${brl(R.fim)}</b></div><div><small>Menor saldo</small><b${cls(R.menor.fim)}>${brl(R.menor.fim)}</b></div></div></div>
      ${R.menor.fim < 0 ? `<div class="fx-alerta" role="note">⚠ Em ${ddmm(R.menor.d)} o saldo previsto fica em ${brl(R.menor.fim)}.</div>` : ''}`;
  // atrasado: mostra a data em que venceu (conta) ou em que era previsto (entrada), com o dia da semana abreviado
  const tag = m => m.real ? '' : m.atras ? `<span class="fx-tag a">atrasado${m.quando ? ` · ${m.tipo === 'entrada' ? 'prev.' : 'venc.'} ${ddmm(m.quando)} ${semDia(m.quando)}` : ''}</span>` : m.pp ? '<span class="fx-tag pp">Pix parcelado</span>' : '<span class="fx-tag p">previsto</span>';
  const nomeCart = id => ((F.carteiras.find(c => c.id === id) || {}).nome || '').replace('Sicoob ', '');
  const dia = x => `<div class="fx-dia${x.d === H ? ' hoje' : ''}"><div class="c"><b>${ddmm(x.d)} · ${x.d === H ? 'hoje' : semDia(x.d)}</b><span class="sd${x.fim < 0 ? ' neg' : ''}">${brl(x.fim)}</span></div>
    ${x.itens.length ? x.itens.map(m => `<div class="it"><span>${esc(m.desc)}${tag(m)}${FV.cart ? '' : `<small>${esc(nomeCart(m.cart))}</small>`}</span><span class="v ${m.valor > 0 ? 've' : 'vs'}">${m.valor > 0 ? '+' : '−'} ${brl(Math.abs(m.valor))}</span></div>`).join('') : '<div class="it"><span class="mini">Sem movimento</span></div>'}</div>`;
  const vis = passado ? R.dias.filter(x => x.itens.length) : R.dias.filter(x => x.itens.length || x.d === H).filter(x => !atual || x.d >= H);
  const ant = atual ? R.dias.filter(x => x.itens.length && x.d < H) : [];
  const segs = [['', 'Duas carteiras']].concat(F.carteiras.map(c => [c.id, c.nome.replace('Sicoob ', '')]));
  $('#corpo').innerHTML = `<div class="fx-top">
      <div class="seg" role="group" aria-label="Carteira">${segs.map(([k, t]) => `<button type="button" data-fxc="${esc(k)}" aria-pressed="${FV.cart === k}">${esc(t)}</button>`).join('')}</div>
      <div class="meses" id="fxMeses">${meses.map(m => `<button type="button" class="chip" data-fxm="${m}" aria-pressed="${m === FV.mes}">${MESC[+m.slice(5) - 1]}${m === FV.mes || m.slice(0, 4) !== mesH.slice(0, 4) ? ' ' + m.slice(0, 4) : ''}</button>`).join('')}</div></div>
    ${card}
    ${ant.length ? `<button type="button" class="btn sec fx-ant" id="fxAnt" aria-expanded="${FV.ant}">${FV.ant ? 'Esconder' : 'Ver'} dias anteriores (${ant.length})</button>${FV.ant ? ant.map(dia).join('') : ''}` : ''}
    <p class="fx-sec">${passado ? 'Dias do mês' : atual ? 'Próximos dias' : 'Dias do mês'} · saldo no fim do dia</p>
    ${vis.length ? vis.map(dia).join('') : '<div class="vazio">Nenhum movimento neste mês.</div>'}
    <p class="mini fx-nota">Só para consulta: vem do Contas a pagar do painel. Do dia de hoje em diante é previsão; o que venceu e não foi pago conta como hoje.</p>`;
  document.querySelectorAll('[data-fxc]').forEach(b => b.onclick = () => { FV.cart = b.dataset.fxc; telaFluxo(); });
  document.querySelectorAll('[data-fxm]').forEach(b => b.onclick = () => { FV.mes = b.dataset.fxm; FV.ant = false; telaFluxo(); $('#corpo').scrollTop = 0; });
  const a = $('#fxAnt'); if (a) a.onclick = () => { FV.ant = !FV.ant; telaFluxo(); };
  const sel = $('#fxMeses [aria-pressed="true"]'); if (sel) sel.scrollIntoView({ block: 'nearest', inline: 'center' });
}

function telaCarteira() {
  const C = ST.dados.carteira, hoje = hojeISO(), mesH = hoje.slice(0, 7), ini = C.desde.slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(CV.mes) || CV.mes > mesH || CV.mes < ini) CV.mes = mesH;
  const ano = CV.mes.slice(0, 4), anos = []; for (let a = +ini.slice(0, 4); a <= +mesH.slice(0, 4); a++) anos.push(String(a));
  const doMes = C.movs.filter(m => m.data.slice(0, 7) === CV.mes), confMes = C.conferencias.filter(c => c.data.slice(0, 7) === CV.mes);
  const entrou = doMes.filter(m => sinalCart(m) > 0 && m.tipo !== 'inicial').reduce((a, m) => a + m.valor, 0), saiu = doMes.filter(m => sinalCart(m) < 0).reduce((a, m) => a + m.valor, 0);
  const uc = C.conferencias[0], difUc = uc ? uc.valor - uc.saldoApp : 0;
  const itens = doMes.map(m => ({ m, data: m.data, ord: 1 })).concat(confMes.map(c => ({ c, data: c.data, ord: 0 }))).sort((a, b) => a.data < b.data ? 1 : a.data > b.data ? -1 : a.ord - b.ord);
  const dias = []; itens.forEach(x => { const u = dias[dias.length - 1]; if (u && u.data === x.data) u.l.push(x); else dias.push({ data: x.data, l: [x] }); });
  const linha = x => { if (x.c) { const c = x.c, d = c.valor - c.saldoApp;
      return `<div class="cart-mov conf"><span><b>Conferência</b><small>Contei ${brl(c.valor)} · ${d ? (d < 0 ? 'faltavam ' : 'sobravam ') + brl(Math.abs(d)) : 'batia certinho ✓'}${c.obs ? ' · ' + esc(c.obs) : ''}</small></span><span class="v">${brl(c.valor)}</span></div>`; }
    const m = x.m, s = sinalCart(m), tag = m.tipo === 'app' ? '<span class="tg tg-app">do app</span>' : m.tipo === 'rdv' ? '<span class="tg tg-app">do RDV</span>' : m.tipo === 'inicial' ? '<span class="tg">saldo inicial</span>' : m.tipo !== 'entrada' ? '<span class="tg">ajuste</span>' : '';
    const sub = m.tipo === 'rdv' ? `RDV de ${esc(MESC[+m.mesRdv.slice(5) - 1].toLowerCase())}/${m.mesRdv.slice(0, 4)} · ${esc(m.plano)}` : m.tipo === 'app' ? `Lançado no app · ${esc(m.plano)}${m.quem ? ' · ' + esc(m.quem) : ''}` : m.tipo === 'inicial' ? 'Não entra no DRE' : m.tipo === 'entrada' ? `Recebi em dinheiro · ${esc(m.plano)}${m.deQuem ? ' · de ' + esc(m.deQuem) : ''}` : `Diferença na conferência · ${esc(m.plano)}`;
    return `<button type="button" class="cart-mov" data-cmov="${esc(m.id)}"><span><b>${esc(m.desc)}</b>${tag}<small>${sub}</small></span><span class="v ${m.tipo === 'inicial' ? '' : s > 0 ? 'e' : 's'}">${s > 0 ? '+' : '−'} ${brl(m.valor)}</span></button>`; };
  $('#corpo').innerHTML = `
  ${!ST.online ? '<div class="faixa" role="note"><span><b>Sem internet.</b> Só consulta: lançar e conferir precisam de conexão.</span></div>' : ''}
  <div class="rdv-anos" role="group" aria-label="Ano">${anos.map(a => `<button type="button" class="chip" data-cano="${a}" aria-pressed="${a === ano}">${a}</button>`).join('')}</div>
  <div class="rdv-meses" role="group" aria-label="Mês">${MESC.map((n, i) => { const m = ano + '-' + String(i + 1).padStart(2, '0'); return `<button type="button" data-cmes="${m}" aria-pressed="${m === CV.mes}" ${m > mesH || m < ini ? 'disabled' : ''}>${n}</button>`; }).join('')}</div>
  <div class="cart-saldo"><small>Saldo na carteira</small><span class="v">${C.saldo < 0 ? '−' : ''}${brl(Math.abs(C.saldo))}</span>
    <div class="lin"><div><small>Entrou em ${MESC[+CV.mes.slice(5) - 1].toLowerCase()}</small><b class="e">+ ${brl(entrou)}</b></div><div><small>Saiu em ${MESC[+CV.mes.slice(5) - 1].toLowerCase()}</small><b class="s">− ${brl(saiu)}</b></div></div>
    <span class="conf">${uc ? `Última conferência: ${ddmm(uc.data)} · ${difUc ? (difUc < 0 ? 'faltavam ' : 'sobravam ') + brl(Math.abs(difUc)) : 'batia certinho ✓'}` : 'Nenhuma conferência ainda'}</span></div>
  <div class="cart-acoes"><button type="button" class="btn pri verde" id="cRecebi" ${ST.online ? '' : 'disabled'}>+ Recebi em dinheiro</button><button type="button" class="btn sec" id="cConferir" ${ST.online ? '' : 'disabled'}>Conferir saldo</button></div>
  ${dias.length ? dias.map(d => `<p class="cart-dia">${d.data === hoje ? 'Hoje' : ddmm(d.data)}</p><div class="cartao cart-lista">${d.l.map(linha).join('')}</div>`).join('')
    : `<div class="vazio">Nenhum movimento em ${esc(nomeMes(CV.mes).toLowerCase())}.${CV.mes === mesH ? '<br>Gastos lançados no app com a forma “Dinheiro” aparecem aqui sozinhos.' : ''}</div>`}
  <p class="mini" style="text-align:center">Começa em ${ddmmaaaa(C.desde)}. Recebimentos e gastos em dinheiro entram no DRE (origem “Dinheiro”).</p>`;
  document.querySelectorAll('[data-cano]').forEach(b => b.onclick = () => { let m = b.dataset.cano + CV.mes.slice(4); if (m > mesH) m = mesH; if (m < ini) m = ini; CV.mes = m; tela(); });
  document.querySelectorAll('[data-cmes]').forEach(b => b.onclick = () => { CV.mes = b.dataset.cmes; tela(); });
  $('#cRecebi').onclick = () => folhaRecebiCart();
  $('#cConferir').onclick = () => folhaConferirCart();
  document.querySelectorAll('[data-cmov]').forEach(b => b.onclick = () => { const m = C.movs.find(x => x.id === b.dataset.cmov); if (!m) return;
    if (m.tipo === 'app') { const f = abrirFolha(`<div class="folha-cab"><h3>${esc(m.desc)}<span class="mini">${ddmmaaaa(m.data)}</span></h3></div><div class="folha-corpo det">
        <span class="mini">${esc(m.plano)} · <b style="color:var(--navy)">${brl(m.valor)}</b>${m.quem ? ' · ' + esc(m.quem) : ''}</span>
        <div class="faixa" role="note"><span>Gasto lançado no app com a forma <b>Dinheiro</b>. Para mudar, edite o lançamento em Lançamentos.</span></div>
        <button type="button" class="btn pri" id="cIrLanc">Abrir Lançamentos</button></div>`); f.querySelector('#cIrLanc').onclick = () => irAba('lista'); return; }
    if (m.tipo === 'rdv') { const temIr = gruposRdvApp().some(x => x.chave === m.grupo);
      const f = abrirFolha(`<div class="folha-cab"><h3>${esc(m.desc)}<span class="mini">${ddmmaaaa(m.data)}</span></h3></div><div class="folha-corpo det">
        <span class="mini">${esc(m.plano)} · <b style="color:var(--navy)">${brl(m.valor)}</b></span>
        <div class="faixa" role="note"><span>Reembolso do RDV recebido em <b>Dinheiro</b>. Para mudar a data, o valor ou a forma, use o “Alterar” no RDV.</span></div>
        ${temIr ? '<button type="button" class="btn pri" id="cIrRdv">Abrir o RDV</button>' : ''}</div>`);
      const b = f.querySelector('#cIrRdv'); if (b) b.onclick = () => { irAba('rel'); RL.mes = m.mesRdv; RL.tela = m.grupo; tela(); }; return; }
    folhaRecebiCart(m); });
}
/** Envia uma gravação da Carteira e atualiza a tela. */
async function enviarCart(dados, botao, erroEl, msg) {
  const erro = t => { if (erroEl) erroEl.textContent = t; else aviso(t, true); };
  if (!ST.online) return erro('Sem internet: a Carteira precisa de conexão para gravar.');
  if (!tokenValido()) { fecharFolha(true); return folhaLogin(); }
  const txt = botao ? botao.textContent : ''; if (botao) { botao.disabled = true; botao.textContent = 'Salvando…'; } erro('');
  try { const r = await api('carteira_salvar', dados); ST.dados.carteira = r.carteira; await guardar('dados'); fecharFolha(); aviso(msg); tela(); }
  catch (e) {
    if (e.conflito) { fecharFolha(); aviso(e.message, true); atualizar(true); return; }
    erro(e.login ? 'Entre de novo para salvar.' : e.message); if (botao) { botao.disabled = false; botao.textContent = txt; }
  }
}
/** "Recebi em dinheiro" (novo) ou editar um movimento da Carteira (recebimento, ajuste ou saldo inicial). */
function folhaRecebiCart(m, E) {
  const C = ST.dados.carteira, hoje = hojeISO(), lado = !m || m.tipo === 'entrada' || m.tipo === 'ajuste_entrada' ? 'rec' : m.tipo === 'ajuste_saida' ? 'desp' : '';
  E = E || { valor: m ? m.valor : 0, data: m ? m.data : hoje, deQuem: m ? m.deQuem : '', desc: m ? m.desc : '', planoId: m ? m.planoId : '', obs: m ? m.obs : '', envio: uuid(), apagar: false, erro: '' };
  const pls = planos().filter(p => p.ativo !== false && (lado === 'rec' ? p.tipo !== 'despesa' : p.tipo !== 'receita')).map(p => ({ v: p.id, t: p.nome })).sort((a, b) => a.t.localeCompare(b.t, 'pt-BR'));
  const nomePl = id => (pls.find(p => p.v === id) || {}).t || '';
  const titulo = !m ? 'Recebi em dinheiro' : m.tipo === 'inicial' ? 'Saldo inicial' : m.tipo === 'entrada' ? 'Recebimento em dinheiro' : 'Ajuste da conferência';
  const f = abrirFolha(`<div class="folha-cab"><h3>${titulo}</h3></div><div class="folha-corpo det cart-folha">
    <div class="campo"><label class="rot" for="cValor">Valor</label><input class="busca cart-valor" id="cValor" inputmode="numeric" value="${brl(E.valor)}"></div>
    <div class="cart-g2"><div class="campo"><label class="rot" for="cData">Data</label><input class="busca" id="cData" type="date" min="${C.desde}" max="${hoje}" value="${E.data}"></div>
      <div class="campo"><label class="rot" for="cQuem">De quem</label><input class="busca" id="cQuem" maxlength="80" value="${esc(E.deQuem)}" placeholder="Opcional" autocomplete="off"></div></div>
    <div class="campo"><label class="rot" for="cDesc">Descrição</label><input class="busca" id="cDesc" maxlength="120" value="${esc(E.desc)}" placeholder="Ex.: Aluguel garagem – dezembro" autocomplete="off"></div>
    ${lado ? `<div class="campo"><span class="rot">Plano de ${lado === 'rec' ? 'receita' : 'despesa'}</span><button type="button" class="sel" id="cPlano"><span class="${E.planoId ? '' : 'vazio'}">${esc(nomePl(E.planoId) || 'Escolher plano de contas')}</span>${CHEV}</button></div>` : '<span class="mini">O saldo inicial não entra no DRE.</span>'}
    <div class="campo"><label class="rot" for="cObs">Observação</label><input class="busca" id="cObs" maxlength="300" value="${esc(E.obs)}" placeholder="Opcional" autocomplete="off"></div>
    <span class="mini" id="cErro" role="alert" style="color:var(--neg);font-weight:700">${esc(E.erro)}</span>
    <button type="button" class="btn pri verde" id="cOk" ${ST.online ? '' : 'disabled'}>${m ? 'Salvar alteração' : 'Guardar recebimento'}</button>
    ${m ? `<button type="button" class="btn sec" id="cDel" ${ST.online ? '' : 'disabled'}>${E.apagar ? 'Toque de novo para excluir' : 'Excluir'}</button>` : ''}</div>`);
  const le = () => { E.data = f.querySelector('#cData').value; E.deQuem = f.querySelector('#cQuem').value; E.desc = f.querySelector('#cDesc').value; E.obs = f.querySelector('#cObs').value; };
  dinheiro(f.querySelector('#cValor'), c => { E.valor = c; });
  const pb = f.querySelector('#cPlano'); if (pb) pb.onclick = async () => { le(); const v = await escolher('Plano de ' + (lado === 'rec' ? 'receita' : 'despesa'), pls, E.planoId); if (v) E.planoId = v; E.erro = ''; folhaRecebiCart(m, E); };
  const erroEl = f.querySelector('#cErro');
  f.querySelector('#cOk').onclick = () => { le();
    if (!(E.valor > 0)) return erroEl.textContent = 'Informe o valor.';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(E.data) || E.data < C.desde || E.data > hoje) return erroEl.textContent = 'A data precisa ser entre ' + ddmmaaaa(C.desde) + ' e hoje.';
    if (!E.desc.trim()) return erroEl.textContent = 'Informe a descrição.';
    if (lado && !E.planoId) return erroEl.textContent = 'Escolha o plano de contas.';
    const base = { data: E.data, valor: E.valor, desc: E.desc, deQuem: E.deQuem, planoId: E.planoId, obs: E.obs };
    enviarCart(m ? Object.assign({ op: 'editar', id: m.id, versao: m.versao }, base) : Object.assign({ op: 'novo', envio: E.envio }, base), f.querySelector('#cOk'), erroEl, m ? 'Alteração guardada' : 'Recebimento guardado');
  };
  const del = f.querySelector('#cDel'); if (del) del.onclick = () => { if (!E.apagar) { E.apagar = true; del.textContent = 'Toque de novo para excluir'; del.classList.add('perigo'); return; }
    enviarCart({ op: 'excluir', id: m.id, versao: m.versao }, del, erroEl, 'Movimento excluído'); };
}
/** Conferir saldo: conta o dinheiro; se não bater, lança a diferença, usa como saldo inicial ou só anota. */
function folhaConferirCart(E) {
  const C = ST.dados.carteira; E = E || { contado: C.saldo, envio: uuid() };
  const f = abrirFolha(`<div class="folha-cab"><h3>Conferir saldo</h3></div><div class="folha-corpo det cart-folha">
    <span class="mini">Conte o dinheiro e informe quanto tem na carteira agora.</span>
    <div class="campo"><span class="rot">Saldo pelo app</span><div class="cart-fixo">${C.saldo < 0 ? '−' : ''}${brl(Math.abs(C.saldo))}</div></div>
    <div class="campo"><label class="rot" for="cfVal">Contei na mão</label><input class="busca cart-valor navy" id="cfVal" inputmode="numeric" value="${brl(E.contado)}"></div>
    <div id="cfDif"></div><span class="mini" id="cfErro" role="alert" style="color:var(--neg);font-weight:700"></span><div class="cart-cfbt" id="cfBt"></div></div>`);
  const erroEl = f.querySelector('#cfErro');
  const pinta = () => { const d = E.contado - C.saldo, box = f.querySelector('#cfDif'), bt = f.querySelector('#cfBt'), dis = ST.online ? '' : 'disabled';
    box.className = d ? 'resto neg' : 'resto ok'; box.innerHTML = `<span>${d === 0 ? 'Bate certinho ✓' : d < 0 ? `Faltam ${brl(-d)}. Algum gasto em dinheiro não foi lançado?` : `Sobram ${brl(d)}. Algum recebimento não foi lançado?`}</span>`;
    bt.innerHTML = d === 0 ? `<button type="button" class="btn pri" data-cf="anotar" ${dis}>Confirmar: está certo</button>`
      : (d < 0 ? `<button type="button" class="btn pri" data-cf="despesa" ${dis}>Lançar a diferença como despesa…</button>`
        : `${!C.temInicial ? `<button type="button" class="btn pri" data-cf="inicial" ${dis}>Usar como saldo inicial (não entra no DRE)</button>` : ''}<button type="button" class="btn ${C.temInicial ? 'pri' : 'sec'}" data-cf="receita" ${dis}>Lançar a diferença como receita…</button>`)
        + `<button type="button" class="btn sec" data-cf="anotar" ${dis}>Só anotar a conferência</button>`;
    bt.querySelectorAll('[data-cf]').forEach(b => b.onclick = async () => { const acao = b.dataset.cf, dados = { op: 'conferir', envio: E.envio, data: hojeISO(), contado: E.contado, acao };
      if (acao === 'despesa' || acao === 'receita') {
        const lado = acao === 'receita' ? 'rec' : 'desp', pls = planos().filter(p => p.ativo !== false && (lado === 'rec' ? p.tipo !== 'despesa' : p.tipo !== 'receita')).map(p => ({ v: p.id, t: p.nome })).sort((a, b) => a.t.localeCompare(b.t, 'pt-BR'));
        const v = await escolher('Plano da diferença (' + (lado === 'rec' ? 'receita' : 'despesa') + ')', pls, '');
        if (!v) return folhaConferirCart(E);
        dados.planoId = v; aviso('Salvando…'); return enviarCart(dados, null, null, 'Conferência guardada');
      }
      enviarCart(dados, b, erroEl, acao === 'inicial' ? 'Saldo inicial guardado' : 'Conferência guardada'); }); };
  dinheiro(f.querySelector('#cfVal'), c => { E.contado = c; pinta(); });
  pinta();
}

/* ================================================================== */
/* DRE (administradores): o mesmo DRE do painel, numa versão para o celular */
/* Os números vêm calculados do painel; sem internet, fica o último DRE carregado (só consulta). */
const DV = { per: '', lado: 'desp', plano: null, abertos: new Set(), carregando: false, erro: '', buscadoEm: 0 };
const DREC = {};            // DRE já buscados nesta abertura do app (por período)
const SEM_DRE = 'Sem classificação';
const ehAnoPer = p => p.length === 4;
const mesSoma = (ym, n) => { let [y, m] = ym.split('-').map(Number); m += n; while (m > 12) { m -= 12; y++; } while (m < 1) { m += 12; y--; } return y + '-' + String(m).padStart(2, '0'); };
const nomePer = p => ehAnoPer(p) ? 'Ano ' + p : MESC[+p.slice(5) - 1] + '/' + p.slice(2, 4);
function totalPer(tot, p) { let rec = 0, desp = 0, tem = false; Object.keys(tot).forEach(m => { if (ehAnoPer(p) ? m.slice(0, 4) === p : m === p) { rec += tot[m][0]; desp += tot[m][1]; tem = true; } }); return { rec, desp, tem }; }
const pctBr = (v, d = 1) => (v * 100).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d }) + '%';
/** Uma entrada por conta (dividida: uma por parte, cada uma no seu plano), como no painel. */
const movsDre = D => D.linhas.flatMap(l => l.dv ? l.dv.map((p, i) => ({ l, pl: p.plano, v: (l.v < 0 ? -1 : 1) * p.v, parte: i + 1 })) : [{ l, pl: l.pl || '', v: l.v }]);
const planoDoLadoDre = (D, nome, lado) => D.planos.find(p => p.nome === nome && (lado === 'rec' ? p.tipo !== 'despesa' : p.tipo !== 'receita'));

/* Cache do DRE (v22): cada período já visto fica guardado no celular e aparece na hora. Em seguida o app pergunta ao painel,
   em segundo plano, se algo mudou (carimbo = última alteração da planilha do sistema + versão do código): sem mudança, o painel
   responde na hora, sem recalcular; com mudança, o período é trocado pelo novo. Guarda os 15 períodos vistos por último. */
const DRE_MAX = 15, DRE_CONFERE = 2 * 60e3, DRE_BUSCA = {};
async function guardarDreCache() {
  const ks = Object.keys(DREC).sort((a, b) => (DREC[b].visto || 0) - (DREC[a].visto || 0));
  ks.slice(DRE_MAX).forEach(k => delete DREC[k]);
  await BD.set('drecache', Object.assign({}, DREC));
}
const limparDreCache = () => { Object.keys(DREC).forEach(k => delete DREC[k]); return BD.del('drecache'); };
/** Busca o DRE de um período. fundo = já está na tela (do cache): sem a tela de "Calculando", só o aviso "Atualizando…". */
async function carregarDre(per, fundo) {
  const k = per || '';
  if (DRE_BUSCA[k]) return DRE_BUSCA[k];
  if (!ST.online) { if (!fundo) { DV.erro = ''; if (ST.aba === 'dre') tela(); } return; }
  if (!tokenValido()) { if (!fundo) { DV.erro = 'Entre de novo para atualizar o DRE.'; if (ST.aba === 'dre') tela(); } return; }
  const cache = per ? DREC[per] : null;
  DV.carregando = true; if (!fundo) DV.erro = ''; if (ST.aba === 'dre') telaDreNoLugar();
  DRE_BUSCA[k] = (async () => {
    try {
      const d = await api('dre', { per: k, carimbo: cache && cache.carimbo || '' });
      if (d.igual && cache) cache.conferido = Date.now();
      else { d.conferido = Date.now(); d.visto = (cache && cache.visto) || Date.now(); DREC[d.per] = d; if (!ST.dre || ST.dre.per === d.per || !fundo) ST.dre = d; if (!k) DV.per = d.per; }
      DV.buscadoEm = Date.now(); await guardarDreCache(); await guardar('dre');
    } catch (e) { if (!fundo) DV.erro = e.login ? 'Entre de novo para atualizar o DRE.' : e.message; }
    finally { delete DRE_BUSCA[k]; DV.carregando = Object.keys(DRE_BUSCA).length > 0; if (ST.aba === 'dre') telaDreNoLugar(); }
  })();
  return DRE_BUSCA[k];
}
/** Redesenha o DRE sem pular para o topo (a atualização em segundo plano não pode tirar a pessoa do lugar). */
function telaDreNoLugar() { const c = $('#corpo'), y = c ? c.scrollTop : 0; tela(); const c2 = $('#corpo'); if (c2) c2.scrollTop = y; }
/** Confere o período em segundo plano, se faz mais de 2 min que não confere. */
function confereDre(per) { const d = DREC[per]; if (d && ST.online && tokenValido() && Date.now() - (d.conferido || 0) > DRE_CONFERE) carregarDre(per, true); }
/** Depois de uma alteração no DRE: o período devolvido entra no cache; os outros períodos passam a ser conferidos na próxima vez. */
function dreSalvo(d) { d.conferido = Date.now(); d.visto = Date.now(); Object.keys(DREC).forEach(k => { DREC[k].conferido = 0; }); DREC[d.per] = d; ST.dre = d; DV.per = d.per; DV.buscadoEm = Date.now(); guardarDreCache(); }
const dreAtual = () => DV.per ? (DREC[DV.per] || (ST.dre && ST.dre.per === DV.per ? ST.dre : null)) : ST.dre;

/* ---------- Filtros do DRE: origem (faturas, extratos, dinheiro), banco e responsável pelo cartão ----------
   Valem na tela do DRE e nas telas de dentro (plano, contas sem plano). Ficam guardados no celular até "Limpar".
   Extrato e dinheiro não têm responsável; dinheiro também não tem banco: esses filtros somem. */
const ORIG_DRE = [['tudo', 'Tudo'], ['fat', 'Faturas'], ['ext', 'Extratos'], ['din', 'Dinheiro']];
const COR_BANCO = { 'Itaú': '#EC7000', 'BRB': '#0A3D91', 'Sicoob': '#00A091', 'Porto Bank': '#1E5BC6', 'Caixa': '#005CA9' };
const COR_PESSOA = ['#173172', '#B0457A', '#2E7D5B', '#8A5A10', '#5B3FA0', '#0E7490'];
const filtroDre = () => (ST.drefiltro = ST.drefiltro || { o: 'tudo', b: [], r: [] });
function arrumaFiltro(f) { if (f.o === 'ext' || f.o === 'din') f.r = []; if (f.o === 'din') f.b = []; return f; }
const nFiltros = f => (f.o !== 'tudo' ? 1 : 0) + f.b.length + f.r.length;
function passaDre(o, b, r, f) { f = f || filtroDre();
  if (f.o !== 'tudo' && o !== f.o) return false;
  if (f.b.length && !f.b.includes(b || '')) return false;
  if (f.r.length && !(o === 'fat' && f.r.includes(r || ''))) return false;
  return true; }
const passaLinha = (l, f) => passaDre(l.k, l.b, l.r, f);
/** Totais por mês só do que passa nos filtros (o painel manda os totais por origem|banco|responsável). */
function totaisFiltro(D, f) { f = f || filtroDre(); if (!nFiltros(f) || !D.tg) return D.totais;
  const t = {}; Object.keys(D.tg).forEach(m => Object.keys(D.tg[m]).forEach(k => { const i = k.indexOf('|'), j = k.indexOf('|', i + 1), v = D.tg[m][k];
    if (!passaDre(k.slice(0, i), k.slice(i + 1, j), k.slice(j + 1), f)) return; const x = t[m] = t[m] || [0, 0]; x[0] += v[0]; x[1] += v[1]; })); return t; }
/** Bancos e responsáveis que existem nos dados (para as opções da janela de filtros). */
function opcoesFiltro(D, o) { const bs = new Set(), rs = new Set();
  Object.values(D.tg || {}).forEach(g => Object.keys(g).forEach(k => { const [ko, kb, ...kr] = k.split('|'), kr2 = kr.join('|');
    if ((o === 'tudo' || ko === o) && kb) bs.add(kb); if (ko === 'fat' && (o === 'tudo' || o === 'fat')) rs.add(kr2); }));
  const ord = a => [...a].sort((x, y) => x === '' ? 1 : y === '' ? -1 : x.localeCompare(y, 'pt-BR'));
  return { bancos: ord(bs), pessoas: ord(rs) }; }
const ICFILTRO = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16l-6 8v5l-4 2v-7z"/></svg>';
function barraFiltros() { const f = filtroDre(), n = nFiltros(f), pills = [];
  if (f.o !== 'tudo') pills.push(['o', ORIG_DRE.find(x => x[0] === f.o)[1]]);
  f.b.forEach(b => pills.push(['b' + b, b])); f.r.forEach(r => pills.push(['r' + r, r || 'Sem responsável']));
  return `<div class="dre-fbar"><button type="button" class="dre-fbt" id="dreFiltros" aria-haspopup="dialog">${ICFILTRO}Filtros${n ? `<i>${n}</i>` : ''}</button>
    ${pills.map(([k, t]) => `<button type="button" class="dre-pil" data-dfx="${esc(k)}" aria-label="Tirar o filtro ${esc(t)}">${esc(t)}<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`).join('')}</div>`; }
function ligarFiltros(D) {
  $('#dreFiltros').onclick = () => folhaFiltros(D);
  document.querySelectorAll('[data-dfx]').forEach(b => b.onclick = () => { const f = filtroDre(), k = b.dataset.dfx;
    if (k === 'o') f.o = 'tudo'; else if (k[0] === 'b') f.b = f.b.filter(x => x !== k.slice(1)); else f.r = f.r.filter(x => x !== k.slice(1));
    arrumaFiltro(f); guardar('drefiltro'); tela(); });
}
function folhaFiltros(D) {
  const E = JSON.parse(JSON.stringify(filtroDre()));
  const f = abrirFolha(`<div class="folha-cab"><h3>Filtros do DRE<button type="button" class="lnk" id="fLimpa" style="font-size:13.5px">Limpar</button></h3></div><div class="folha-corpo det dre-ffolha"></div>`);
  const corpo = f.querySelector('.folha-corpo');
  const pinta = () => { arrumaFiltro(E); const op = opcoesFiltro(D, E.o), TT = totaisFiltro(D, E), T = totalPer(TT, D.per);
    E.b = E.b.filter(b => op.bancos.includes(b)); E.r = E.r.filter(r => op.pessoas.includes(r));
    const chip = (attr, on, ic, t) => `<button type="button" class="dre-ch" ${attr} aria-pressed="${on}">${ic}${esc(t)}</button>`;
    corpo.innerHTML = `<span class="rot">Origem</span>
      <div class="seg dre-seg4" role="group" aria-label="Origem">${ORIG_DRE.map(([k, t]) => `<button type="button" data-fo="${k}" aria-pressed="${E.o === k}">${t}</button>`).join('')}</div>
      ${E.o !== 'din' ? `<span class="rot">Banco</span><div class="dre-chs">${op.bancos.map(b => chip(`data-fb="${esc(b)}"`, E.b.includes(b), (D.logos && /^data:image\//.test(D.logos[b] || '') ? `<img class="lgimg" src="${D.logos[b]}" alt="">` : `<span class="lg" style="background:${COR_BANCO[b] || 'var(--navy)'}">${esc(b.slice(0, 2).toUpperCase())}</span>`), b)).join('') || '<span class="mini">Nenhum banco.</span>'}</div>` : ''}
      ${E.o === 'tudo' || E.o === 'fat' ? `<span class="rot">Responsável pelo cartão</span><div class="dre-chs">${op.pessoas.map((r, i) => chip(`data-fr="${esc(r)}"`, E.r.includes(r), `<span class="av" style="background:${r ? COR_PESSOA[i % COR_PESSOA.length] : 'var(--muted)'}">${esc((r || '?')[0].toUpperCase())}</span>`, r || 'Sem responsável')).join('') || '<span class="mini">Nenhum responsável.</span>'}</div>
        ${E.o === 'tudo' && E.r.length ? '<span class="mini">Com responsável escolhido, só entram faturas de cartão.</span>' : ''}`
        : `<div class="faixa" role="note"><span>${E.o === 'ext' ? 'Extrato bancário não tem responsável pelo cartão: esse filtro some.' : 'Dinheiro em espécie (Carteira): recebimentos e gastos do app pagos em “Dinheiro”. Não tem banco nem responsável: esses filtros somem.'}</span></div>`}
      <button type="button" class="btn pri" id="fOk">${E.o === 'fat' || (E.r.length) ? 'Ver resultado · despesas ' + brl(T.desp) : 'Ver resultado · ' + (T.rec - T.desp < 0 ? '−' : '') + brl(Math.abs(T.rec - T.desp))}</button>`;
    corpo.querySelectorAll('[data-fo]').forEach(b => b.onclick = () => { E.o = b.dataset.fo; pinta(); });
    corpo.querySelectorAll('[data-fb]').forEach(b => b.onclick = () => { const v = b.dataset.fb; E.b = E.b.includes(v) ? E.b.filter(x => x !== v) : E.b.concat([v]); pinta(); });
    corpo.querySelectorAll('[data-fr]').forEach(b => b.onclick = () => { const v = b.dataset.fr; E.r = E.r.includes(v) ? E.r.filter(x => x !== v) : E.r.concat([v]); pinta(); });
    corpo.querySelector('#fOk').onclick = () => { ST.drefiltro = E; if (E.o === 'fat' || E.r.length) DV.lado = 'desp'; guardar('drefiltro'); fecharFolha(); tela(); };
  };
  f.querySelector('#fLimpa').onclick = () => { E.o = 'tudo'; E.b = []; E.r = []; pinta(); };
  pinta();
}
const tipoContaDre = l => l.k === 'fat' ? 'fatura' : l.k === 'ext' ? 'extrato' : l.ori === 'app' ? 'gasto do app' : l.ori === 'rdv' ? 'reembolso de RDV em dinheiro' : 'recebido em dinheiro';

function telaDre() {
  if (!DV.per && ST.dre) DV.per = ST.dre.per;
  const D = dreAtual();
  if (!D) {
    if (!DV.carregando && !DV.erro && ST.online) { carregarDre(DV.per); return; }
    $('#corpo').innerHTML = DV.carregando ? '<div class="dre-carrega"><div class="carregando"><i></i></div><b>Calculando o DRE…</b><span class="mini">Faturas, extratos e classificações do painel. Leva alguns segundos.</span></div>'
      : `<div class="vazio">${DV.erro ? esc(DV.erro) : !ST.online ? (ST.dre ? `Sem internet: o período ${esc(nomePer(DV.per))} ainda não foi carregado. O último guardado é ${esc(nomePer(ST.dre.per))}.` : 'Sem internet e sem DRE guardado no celular. Conecte para carregar.') : ''}</div>
        ${ST.dre && DV.per !== ST.dre.per ? `<button type="button" class="btn sec" id="dreVoltaPer" style="width:100%">Ver ${esc(nomePer(ST.dre.per))}</button>` : ''}
        ${ST.online ? '<button type="button" class="btn pri" id="dreTenta" style="width:100%;margin-top:10px">Tentar de novo</button>' : ''}`;
    const v = $('#dreVoltaPer'); if (v) v.onclick = () => { DV.per = ST.dre.per; tela(); };
    const t = $('#dreTenta'); if (t) t.onclick = () => carregarDre(DV.per);
    return;
  }
  if (DV.plano) return telaDrePlano(D);
  const per = D.per, ehAno = ehAnoPer(per), hoje = hojeISO().slice(0, 7), ano = per.slice(0, 4);
  const FL = filtroDre(), soDesp = FL.o === 'fat' || FL.r.length > 0, TT = totaisFiltro(D), T = totalPer(TT, per), res = T.rec - T.desp;
  if (soDesp) DV.lado = 'desp';
  const ant = ehAno ? String(+per - 1) : mesSoma(per, -1), TA = totalPer(TT, ant), rotAnt = ehAno ? ant : MESC[+ant.slice(5) - 1].toLowerCase();
  const varia = (a, b, subirBom) => { if (!TA.tem) return { t: ehAno ? 'sem ano anterior' : 'sem mês anterior', c: 'mut' }; if (!b) return { t: a ? 'novo no período' : 'sem variação', c: 'mut' };
    const d = (a - b) / Math.abs(b); if (Math.abs(d) < 0.005) return { t: '= ' + rotAnt, c: 'mut' }; return { t: (d > 0 ? '▲ ' : '▼ ') + pctBr(Math.abs(d)) + ' vs ' + rotAnt, c: (subirBom ? d > 0 : d < 0) ? 'ok' : 'neg' }; };
  const difR = res - (TA.rec - TA.desp), vRes = !TA.tem ? varia(0, 0) : Math.abs(difR) < 1 ? { t: '= ' + rotAnt, c: 'mut' } : { t: (difR > 0 ? '▲ ' : '▼ ') + brl(Math.abs(difR)) + ' vs ' + rotAnt, c: difR > 0 ? 'ok' : 'neg' };
  const marg = T.rec ? res / T.rec : null, margA = TA.tem && TA.rec ? (TA.rec - TA.desp) / TA.rec : null;
  const vM = marg === null ? { t: 'sem receitas', c: 'mut' } : margA === null ? { t: ehAno ? 'sem ano anterior' : 'sem mês anterior', c: 'mut' } : { t: (marg >= margA ? '▲ ' : '▼ ') + (Math.abs(marg - margA) * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' p.p.', c: marg >= margA ? 'ok' : 'neg' };
  // filtro: ano + mês (ou o ano inteiro)
  const mesesD = Object.keys(D.totais).sort(), anos = [...new Set(mesesD.map(m => m.slice(0, 4)).concat([hoje.slice(0, 4), ano]))].filter(a => a <= hoje.slice(0, 4)).sort();
  // gráfico: 6 meses até o período (ou os meses do ano)
  const serie = ehAno ? mesesD.filter(m => m.startsWith(per)) : mesesD.filter(m => m <= per).slice(-6);
  const tm = m => TT[m] || [0, 0], maxV = Math.max(1, ...serie.map(m => Math.max(tm(m)[0], tm(m)[1])));
  const M = movsDre(D).filter(x => passaLinha(x.l)), lado = DV.lado, doLado = M.filter(x => x.l.lado === lado), totLado = doLado.reduce((a, x) => a + x.v, 0);
  const grupos = {}; doLado.forEach(x => { (grupos[x.pl] = grupos[x.pl] || []).push(x); });
  const linhaPlano = (nome, l, max, sub) => { const v = l.reduce((a, x) => a + x.v, 0), sem = !nome;
    return `<button type="button" class="dre-pl${sem ? ' sem' : ''}${sub ? ' sub' : ''}" data-dpl="${esc(nome)}"><span class="a"><span>${sem ? '⚠ ' + SEM_DRE : esc(nome)}</span><b>${brl(v)}</b></span>
      <small>${plural(l.length, 'conta', 'contas')} · ${pctBr(totLado ? v / totLado : 0)} ${lado === 'rec' ? 'das receitas' : 'das despesas'}${sem ? ' · toque para classificar' : ''}</small>
      <span class="barra"><i style="width:${Math.max(1, Math.round(Math.max(0, v) / max * 100))}%"></i></span></button>`; };
  let lista = '';
  const nomes = Object.keys(grupos).filter(n => n), valor = n => grupos[n].reduce((a, x) => a + x.v, 0);
  if (lado === 'desp' || !D.fontes.length) {
    const ord = nomes.sort((a, b) => valor(b) - valor(a)), max = Math.max(1, ...ord.map(valor), grupos[''] ? valor('') : 0);
    lista = ord.map(n => linhaPlano(n, grupos[n], max)).join('');
  } else {          // receitas por fonte de receita ▸ planos
    const fonteDe = n => { const p = planoDoLadoDre(D, n, 'rec'), id = p && p.fonte; return id && D.fontes.some(f => f.id === id) ? id : ''; };
    const fs = D.fontes.map(f => ({ id: f.id, nome: f.nome, pls: nomes.filter(n => fonteDe(n) === f.id) })).filter(f => f.pls.length).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    const semF = nomes.filter(n => !fonteDe(n)); if (semF.length) fs.push({ id: '', nome: 'Sem fonte de receita', pls: semF });
    const vf = f => f.pls.reduce((a, n) => a + valor(n), 0), maxF = Math.max(1, ...fs.map(vf));
    lista = fs.map(f => { const ab = DV.abertos.has(f.id), v = vf(f), maxP = Math.max(1, ...f.pls.map(valor));
      return `<button type="button" class="dre-pl fonte" data-dfonte="${esc(f.id)}" aria-expanded="${ab}"><span class="a"><span><i class="chev">${ab ? '▾' : '▸'}</i>${f.id ? esc(f.nome) : `<em>${esc(f.nome)}</em>`}</span><b>${brl(v)}</b></span>
        <small>${plural(f.pls.length, 'plano', 'planos')} · ${pctBr(totLado ? v / totLado : 0)} das receitas</small><span class="barra"><i style="width:${Math.max(1, Math.round(v / maxF * 100))}%"></i></span></button>
        ${ab ? f.pls.sort((a, b) => valor(b) - valor(a)).map(n => linhaPlano(n, grupos[n], maxP, true)).join('') : ''}`; }).join('');
  }
  if (grupos['']) lista = linhaPlano('', grupos[''], Math.max(1, totLado)) + lista;     // sem plano sempre em cima: para classificar logo
  const semL = ['desp', 'rec'].map(ld => { const l = M.filter(x => x.l.lado === ld && !x.pl); return { ld, n: new Set(l.map(x => x.l.k + x.l.id)).size, v: l.reduce((a, x) => a + x.v, 0) }; }).filter(x => x.n);
  const alerta = semL.length ? `<div class="dre-alerta" role="note"><div class="cab"><b>⚠ Contas sem plano de contas</b><small>Classifique para o DRE ficar completo.</small></div>
    ${semL.map(x => `<button type="button" class="dre-alerta-it" data-dsem="${x.ld}"><span><b>${x.ld === 'rec' ? 'Receitas' : 'Despesas'}</b> · ${plural(x.n, 'conta', 'contas')}</span><b>${brl(x.v)}</b><span class="seta" aria-hidden="true">›</span></button>`).join('')}</div>` : '';
  const kpi = (rot, val, v, cls) => `<div class="dre-k${cls ? ' ' + cls : ''}"><span>${rot}</span><b>${val}</b><em class="${v.c}">${esc(v.t)}</em></div>`;
  $('#corpo').innerHTML = `
  ${!ST.online ? `<div class="faixa" role="note"><span><b>Sem internet.</b> DRE guardado em ${esc(String(D.em || '').slice(8, 10) + '/' + String(D.em || '').slice(5, 7) + ' ' + String(D.em || '').slice(11, 16))}, só para consulta.</span></div>` : ''}
  ${DV.erro ? `<div class="faixa erro" role="alert"><span>${esc(DV.erro)}</span></div>` : ''}
  <div class="dre-filtro">
    <div class="rdv-anos" role="group" aria-label="Ano">${anos.map(a => `<button type="button" class="chip" data-dano="${a}" aria-pressed="${a === ano}">${a}</button>`).join('')}
      <button type="button" class="chip dre-anoint" data-dper="${ano}" aria-pressed="${ehAno}">Ano inteiro</button></div>
    <div class="rdv-meses" role="group" aria-label="Mês">${MESC.map((n, i) => { const m = ano + '-' + String(i + 1).padStart(2, '0'); return `<button type="button" data-dper="${m}" aria-pressed="${m === per}" ${m > hoje ? 'disabled' : ''}>${n}</button>`; }).join('')}</div>
  </div>
  ${barraFiltros()}
  ${DV.carregando ? '<div class="dre-atualiza" role="status"><i></i>Atualizando…</div>' : ''}
  ${alerta}
  <div class="dre-kpis">
    ${soDesp ? kpi('Receitas', '—', { t: 'só em extratos e dinheiro', c: 'mut' }) : kpi('Receitas', brl(T.rec), varia(T.rec, TA.rec, true))}${kpi('Despesas', brl(T.desp), varia(T.desp, TA.desp, false))}
    ${soDesp ? kpi('Resultado', '—', { t: 'precisa das receitas', c: 'mut' }, 'res') + kpi('Margem', '—', { t: 'precisa das receitas', c: 'mut' }) : kpi('Resultado', (res < 0 ? '−' : '') + brl(Math.abs(res)), vRes, 'res') + kpi('Margem', marg === null ? '—' : pctBr(marg), vM)}
  </div>
  ${serie.length ? `<div class="dre-graf" style="grid-template-columns:repeat(${Math.max(6, serie.length)},minmax(0,1fr))" aria-label="Receitas e despesas por mês">${serie.map(m => { const [r, d] = tm(m), rr = r - d;
    return `<button type="button" class="dre-col${m === per ? ' sel' : ''}" data-dper="${m}" aria-label="${nomePer(m)}: receitas ${brl(r)}, despesas ${brl(d)}"><span class="res ${rr >= 0 ? 'ok' : 'neg'}">${rr >= 0 ? '+' : '−'}${milCurto(Math.abs(rr))}</span>
      <span class="par"><i class="r" style="height:${Math.round(Math.max(0, r) / maxV * 74)}px"></i><i class="d" style="height:${Math.round(Math.max(0, d) / maxV * 74)}px"></i></span><span class="m">${MESC[+m.slice(5) - 1]}</span></button>`; }).join('')}</div>
    <div class="dre-leg"><span><i class="r"></i>Receitas</span><span><i class="d"></i>Despesas</span></div>` : ''}
  <div class="seg dre-seg" role="group" aria-label="Lado"><button type="button" data-dlado="rec" aria-pressed="${lado === 'rec'}" ${soDesp ? 'disabled title="Faturas não têm receitas"' : ''}>Receitas</button><button type="button" data-dlado="desp" aria-pressed="${lado === 'desp'}">Despesas</button></div>
  <div class="dre-lista">${lista || `<div class="vazio">Nenhuma ${lado === 'rec' ? 'receita' : 'despesa'} em ${esc(nomePer(per))}.</div>`}</div>
  <div class="dre-tot"><span>Total de ${lado === 'rec' ? 'receitas' : 'despesas'}</span><b>${brl(totLado)}</b></div>
  <p class="mini" style="text-align:center">Mesmos números do DRE do painel. Toque num plano para ver as contas.</p>`;
  document.querySelectorAll('[data-dano]').forEach(b => b.onclick = () => { const a = b.dataset.dano; let m = ehAno ? a : a + per.slice(4); if (!ehAno && m > hoje) m = hoje; trocarPerDre(m); });
  document.querySelectorAll('[data-dper]').forEach(b => b.onclick = () => trocarPerDre(b.dataset.dper));
  document.querySelectorAll('[data-dlado]').forEach(b => b.onclick = () => { DV.lado = b.dataset.dlado; tela(); });
  document.querySelectorAll('[data-dfonte]').forEach(b => b.onclick = () => { const id = b.dataset.dfonte; DV.abertos.has(id) ? DV.abertos.delete(id) : DV.abertos.add(id); tela(); });
  document.querySelectorAll('[data-dpl]').forEach(b => b.onclick = () => { DV.plano = { lado, pl: b.dataset.dpl }; tela(); $('#corpo').scrollTop = 0; });
  ligarFiltros(D);
  document.querySelectorAll('[data-dsem]').forEach(b => b.onclick = () => { DV.lado = b.dataset.dsem; DV.plano = { lado: DV.lado, pl: '' }; tela(); $('#corpo').scrollTop = 0; });
}
function trocarPerDre(p) {
  if (p === DV.per) return;
  DV.per = p; DV.plano = null; DV.erro = '';
  if (!DREC[p] && ST.dre && ST.dre.per === p) DREC[p] = ST.dre;
  if (DREC[p]) { DREC[p].visto = Date.now(); tela(); confereDre(p); } else carregarDre(p);
}
/** Contas de um plano no período. */
function telaDrePlano(D) {
  const { lado, pl } = DV.plano, todosM = movsDre(D).filter(x => x.l.lado === lado && x.pl === pl), M = todosM.filter(x => passaLinha(x.l)).sort((a, b) => b.v - a.v), fora = todosM.length - M.length;
  const totLado = movsDre(D).filter(x => x.l.lado === lado && passaLinha(x.l)).reduce((a, x) => a + x.v, 0), tot = M.reduce((a, x) => a + x.v, 0);
  $('#titulo').firstChild.textContent = pl || SEM_DRE; $('#quem').textContent = 'DRE · ' + nomePer(D.per);
  $('#corpo').innerHTML = `<button type="button" class="rdv-volta" id="dreVolta"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>DRE · ${esc(nomePer(D.per))}</button>
    ${barraFiltros()}
    ${!ST.online ? '<div class="faixa" role="note"><span><b>Sem internet.</b> Só consulta: transferir, dividir e classificar precisam de conexão.</span></div>' : ''}
    <div class="cartao rdv-res"><span><b>${plural(M.length, 'conta', 'contas')}</b><small>${fora ? 'com os filtros · ' : ''}${pctBr(totLado ? tot / totLado : 0)} ${lado === 'rec' ? 'das receitas' : 'das despesas'}</small></span><span class="v"><b style="font-family:var(--f-display);font-size:18px">${brl(tot)}</b></span></div>
    ${fora ? `<div class="dre-fora">${plural(fora, 'conta', 'contas')} ${pl ? 'deste plano' : 'sem plano'} ${fora === 1 ? 'fica' : 'ficam'} fora pelos filtros. <button type="button" class="lnk" id="dreVerTodas">Ver todas</button></div>` : ''}
    ${!pl ? `<p class="mini" style="margin:0 4px 8px">Estas contas ainda não têm plano. ${lado === 'desp' ? 'Toque numa delas para lançar no app: a conta recebe a descrição e o plano no DRE.' : 'Toque numa delas para dar a descrição e o plano.'}</p>` : ''}
    <div class="cartao dre-contas">${M.map((x, i) => { const l = x.l;
      return `<button type="button" class="dre-conta" data-dconta="${i}"><span class="t"><b>${esc(l.ds || l.l)}${x.parte ? `<span class="tg">÷ ${x.parte}/${l.dv.length}</span>` : ''}${l.n > 1 ? `<span class="tg">${esc((l.p.match(/(\d+) de (\d+)/) || []).slice(1).join('/') || 'parcela')}</span>` : ''}</b>
        <small>${ddmm(l.d)} · ${esc(l.c)} · ${tipoContaDre(l)}${l.r ? ' · ' + esc(l.r) : ''}${l.ds && l.ds !== l.l ? ' · ' + esc(l.l) : ''}</small></span><b class="v">${(x.v < 0 ? '−' : '') + brl(Math.abs(x.v))}</b></button>`; }).join('') || '<div class="vazio">Nenhuma conta.</div>'}</div>
    <p class="mini" style="text-align:center">${pl ? 'Toque numa conta para transferir ou dividir.' : ''}</p>`;
  $('#dreVolta').onclick = () => { DV.plano = null; tela(); $('#corpo').scrollTop = 0; };
  ligarFiltros(D);
  const vt = $('#dreVerTodas'); if (vt) vt.onclick = () => { ST.drefiltro = { o: 'tudo', b: [], r: [] }; guardar('drefiltro'); tela(); };
  document.querySelectorAll('[data-dconta]').forEach(b => b.onclick = () => { const l = M[+b.dataset.dconta].l; l.k === 'din' ? folhaDinDre(l) : (!l.pl && !l.dv && l.lado === 'desp') ? lancarPelaDre(D, l) : folhaContaDre(D, l); });
}

/* ---------- Classificar uma despesa sem plano pela tela de Lançar (v22) ----------
   A conta do DRE abre o formulário de lançamento já com a data, o valor (o total da compra; parcelada = parcela × nº de parcelas),
   as parcelas e, quando dá para saber pelo banco da fatura, a forma de pagamento. Ao salvar: 1) a conta recebe a descrição e o plano
   no DRE (mesmo caminho do "Salvar" antigo, precisa de internet); 2) o lançamento entra no app (fila normal). Se o DRE recusar,
   nada é lançado. Um rascunho que estava no formulário fica guardado e volta depois. */
const normTxt = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
function formaDoBanco(l) {
  if (l.k !== 'fat' || !l.b) return '';
  // o nome do banco da fatura dentro do nome da forma de crédito ("Itaú" → "Cartão de Crédito (Itaú)"); com mais de uma (Sicoob), a pessoa escolhe
  const pal = t => ' ' + normTxt(t).replace(/[^a-z0-9]+/g, ' ').trim() + ' ', b = pal(l.b);
  const c = lista('forma').filter(x => x.ativo && ehCredito(x.valor) && b.trim() && pal(x.valor).includes(b));
  return c.length === 1 ? c[0].id : '';
}
function lancarPelaDre(D, l) {
  if (!ST.online) return aviso('Sem internet: classificar no DRE precisa de conexão.', true);
  const m = String(l.p || '').match(/(\d+) de (\d+)/), n = m ? Math.max(1, +m[2]) : 1, parcela = Math.abs(l.v), total = parcela * n;
  const anterior = R && !R.dre && (R.valor || (R.desc || '').trim() || R.id) ? R : null;
  R = novoRascunho(); R.data = l.d + 'T12:00'; R.valor = total; R.partes[0].valor = total; R.formaId = formaDoBanco(l); R.parcelas = n;
  R.dre = { k: l.k, id: l.id, ver: l.ver, per: D.per, parcela, n, total, lanc: l.l, conta: l.c, data: l.d, anterior, volta: DV.plano };
  guardar('rascunho'); ST.aba = 'novo'; fecharFolha(true); tela(); $('#corpo').scrollTop = 0;
}
let avisoDre = '';   // mensagem do DRE que fica no lugar do "Enviado para o painel" quando o lançamento termina de subir
function sairDaDre(msg) {
  const J = R && R.dre; if (!J) return;
  R = J.anterior || null; guardar('rascunho');
  ST.aba = 'dre'; DV.plano = J.volta || null; tela(); $('#corpo').scrollTop = 0; if (msg) aviso(msg);
}
/** Faixa do formulário quando ele veio do DRE. */
const faixaDre = J => `<div class="faixa dre-just" role="note"><span><b>Classificando conta do DRE</b> · ${esc(J.lanc)} · ${esc(J.conta)} · ${ddmmaaaa(J.data)} · <b>${brl(J.parcela)}</b>${J.n > 1 ? ` (parcela de ${J.n}× · total ${brl(J.total)})` : ''}.<br>Ao salvar, a conta recebe a descrição e o plano no DRE e o lançamento entra no app.</span></div>`;

/** Movimento da Carteira no DRE: só consulta; muda-se na Carteira (recebimento) ou em Lançamentos (gasto do app). */
function folhaDinDre(l) {
  const app = l.ori === 'app', rdv = l.ori === 'rdv';
  const f = abrirFolha(`<div class="folha-cab"><h3>${esc(l.ds || l.l)}<span class="mini">${ddmmaaaa(l.d)}</span></h3></div><div class="folha-corpo det">
    <span class="mini">Carteira (dinheiro) · ${tipoContaDre(l)}${l.dq ? ' · de ' + esc(l.dq) : ''} · <b style="color:var(--navy)">${brl(Math.abs(l.v))}</b> · ${esc(l.pl || '')}</span>
    <div class="faixa" role="note"><span>${app ? 'Gasto lançado no app com a forma <b>Dinheiro</b>. Para mudar o plano ou o valor, edite o lançamento.' : rdv ? 'Reembolso do RDV recebido em <b>Dinheiro</b>. Para mudar, use o “Alterar” no RDV.' : 'Movimento da <b>Carteira</b>. Para mudar o plano, o valor ou a data, edite na Carteira.'}</span></div>
    ${!app && !temCarteira() ? '' : `<button type="button" class="btn pri" id="dinIr">${app ? 'Abrir Lançamentos' : 'Abrir a Carteira'}</button>`}</div>`);
  const ir = f.querySelector('#dinIr'); if (ir) ir.onclick = () => { if (!app) CV.mes = l.d.slice(0, 7); irAba(app ? 'lista' : 'cart'); };
}

/**
 * Janela de uma conta do DRE.
 *  Com plano: Transferir (outro plano) ou Dividir (partes que fecham o valor; dividida: editar ou desfazer).
 *  Sem plano: descrição da conta + plano (ou dividir).
 *  Numa compra parcelada, vale para todas as parcelas que estão no painel (como no painel).
 */
function folhaContaDre(D, l, E) {
  const sem = !l.pl && !l.dv, total = Math.abs(l.v), lado = l.lado;
  E = E || { modo: sem ? 'class' : l.dv ? 'div' : 'transf', desc: l.ds || '', plano: '', dividir: false,
    partes: l.dv ? l.dv.map(p => ({ plano: p.plano, v: p.v })) : [{ plano: sem ? '' : l.pl, v: total }, { plano: '', v: 0 }], erro: '' };
  const itens = D.planos.filter(p => p.ativo && (lado === 'rec' ? p.tipo !== 'despesa' : p.tipo !== 'receita')).map(p => ({ v: p.nome, t: p.nome, tag: p.subirAo === 'Não' ? 'sai do DRE' : '' })).sort((a, b) => a.t.localeCompare(b.t, 'pt-BR'));
  const resto = () => total - E.partes.reduce((a, p) => a + (p.v || 0), 0);
  const subirNao = n => { const p = D.planos.find(x => x.nome === n); return p && p.subirAo === 'Não'; };
  const usaPartes = E.modo === 'div' || (E.modo === 'class' && E.dividir);
  const btnPlano = (attr, nome, vazio) => `<button type="button" class="sel" ${attr}><span class="${nome ? '' : 'vazio'}">${esc(nome || vazio)}</span>${CHEV}</button>`;
  const partesHtml = () => `<div class="dre-partes">${E.partes.map((p, i) => `<div class="dre-parte">${btnPlano(`data-dpp="${i}" aria-label="Plano da parte ${i + 1}"`, p.plano, 'Escolher plano')}
      <input class="busca dre-pv" inputmode="numeric" data-dpv="${i}" value="${brl(p.v || 0)}" aria-label="Valor da parte ${i + 1}">
      <button type="button" class="ic" data-dpt="${i}" ${E.partes.length <= 2 ? 'disabled' : ''} aria-label="Tirar a parte ${i + 1}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>`).join('')}
    <button type="button" class="lnk" id="dpAdd" ${E.partes.length >= 10 ? 'disabled' : ''}>+ Adicionar plano</button>
    <div class="resto" id="dpResto" role="status"><span></span><button type="button" class="lnk" id="dpAjusta">Ajustar última parte</button></div></div>`;
  const f = abrirFolha(`<div class="folha-cab"><h3>${esc(l.ds || l.l)}<span class="mini">${ddmmaaaa(l.d)}</span></h3></div><div class="folha-corpo det dre-folha">
    <span class="mini">${esc(l.c)} · ${l.k === 'fat' ? 'fatura' : 'extrato'}${l.p ? ' · ' + esc(l.p) : ''}${l.ds && l.ds !== l.l ? ' · ' + esc(l.l) : ''} · <b style="color:var(--navy)">${brl(total)}</b></span>
    ${l.n > 1 ? `<div class="faixa" role="note"><span>Compra em parcelas: a alteração vale para as <b>${l.n} parcelas</b> que estão no painel.</span></div>` : ''}
    ${!ST.online ? '<div class="faixa erro" role="alert"><span>Sem internet: alterar o DRE precisa de conexão.</span></div>' : ''}
    ${E.modo === 'class' ? `<div class="faixa" role="note"><span>Esta conta ainda não tem plano. Coloque uma descrição e escolha o plano.</span></div>
      <div class="campo"><label class="rot" for="dDesc">Descrição da conta</label><input class="busca" id="dDesc" maxlength="120" value="${esc(E.desc)}" placeholder="Ex.: Aluguel garagem – João" autocomplete="off"></div>
      ${E.dividir ? `<span class="rot">Planos de contas</span>${partesHtml()}<button type="button" class="lnk" id="dUm">Usar um plano só</button>`
        : `<div class="campo"><span class="rot">Plano de contas</span>${btnPlano('id="dPlano"', E.plano, 'Escolher plano de contas')}</div><button type="button" class="lnk" id="dDiv">÷ Dividir em mais de um plano</button>`}`
    : `<div class="seg" role="group" aria-label="O que fazer"><button type="button" data-dmodo="transf" aria-pressed="${E.modo === 'transf'}">⇄ Transferir</button><button type="button" data-dmodo="div" aria-pressed="${E.modo === 'div'}">÷ Dividir</button></div>
      ${E.modo === 'transf' ? `${l.dv ? '<span class="mini">Esta conta está dividida. Transferir junta tudo num plano só.</span>' : `<span class="mini">Plano atual: <b>${esc(l.pl)}</b></span>`}
        <div class="campo"><span class="rot">Transferir para</span>${btnPlano('id="dPlano"', E.plano, 'Escolher plano de contas')}</div>
        ${E.plano && subirNao(E.plano) ? '<div class="faixa" role="note"><span>Pelo cadastro deste plano, a conta passa para Subir? = Não e <b>sai do DRE</b>.</span></div>' : ''}`
      : partesHtml()}`}
    <span class="mini" id="dErro" role="alert" style="color:var(--neg);font-weight:700">${esc(E.erro)}</span>
    <button type="button" class="btn pri" id="dOk" ${ST.online ? '' : 'disabled'}>${E.modo === 'class' ? 'Salvar' : E.modo === 'transf' ? 'Transferir' : l.dv ? 'Salvar divisão' : 'Dividir'}</button>
    ${E.modo === 'div' && l.dv ? `<button type="button" class="btn sec" id="dDesf" ${ST.online ? '' : 'disabled'}>Desfazer divisão</button>` : ''}</div>`);
  const reabre = () => folhaContaDre(D, l, E);
  const dsc = f.querySelector('#dDesc'); if (dsc) dsc.oninput = () => { E.desc = dsc.value; };
  f.querySelectorAll('[data-dmodo]').forEach(b => b.onclick = () => { E.modo = b.dataset.dmodo; E.erro = ''; reabre(); });
  const dv = f.querySelector('#dDiv'); if (dv) dv.onclick = () => { E.dividir = true; if (E.plano) E.partes[0].plano = E.plano; reabre(); };
  const um = f.querySelector('#dUm'); if (um) um.onclick = () => { E.dividir = false; reabre(); };
  const pb = f.querySelector('#dPlano'); if (pb) pb.onclick = async () => { const v = await escolher('Plano de contas', itens, E.plano); if (v) E.plano = v; E.erro = ''; reabre(); };
  if (usaPartes) {
    const pinta = () => { const r = resto(), box = f.querySelector('#dpResto'); box.className = 'resto ' + (r === 0 ? 'ok' : r < 0 ? 'neg' : '');
      box.querySelector('span').textContent = r === 0 ? 'Distribuído ✓' : r > 0 ? 'Falta distribuir ' + brl(r) : 'Passou do total em ' + brl(-r); f.querySelector('#dpAjusta').hidden = r === 0; };
    f.querySelectorAll('[data-dpp]').forEach(b => b.onclick = async () => { const i = +b.dataset.dpp, v = await escolher('Plano da parte ' + (i + 1), itens, E.partes[i].plano); if (v) E.partes[i].plano = v; E.erro = ''; reabre(); });
    f.querySelectorAll('[data-dpv]').forEach(inp => { const i = +inp.dataset.dpv; dinheiro(inp, c => { E.partes[i].v = c; pinta(); }); });
    f.querySelectorAll('[data-dpt]').forEach(b => b.onclick = () => { E.partes.splice(+b.dataset.dpt, 1); reabre(); });
    f.querySelector('#dpAdd').onclick = () => { E.partes.push({ plano: '', v: Math.max(0, resto()) }); reabre(); };
    f.querySelector('#dpAjusta').onclick = () => { const u = E.partes[E.partes.length - 1]; u.v = Math.max(0, u.v + resto()); reabre(); };
    pinta();
  }
  const erro = m => { E.erro = m; f.querySelector('#dErro').textContent = m; };
  const checaPartes = () => {
    if (E.partes.some(p => !p.plano)) return 'Escolha o plano de cada parte.';
    if (new Set(E.partes.map(p => p.plano)).size !== E.partes.length) return 'Cada parte precisa de um plano diferente.';
    if (E.partes.some(p => !(p.v > 0))) return 'Informe o valor de cada parte.';
    if (resto() !== 0) return 'A soma das partes precisa fechar ' + brl(total) + '.';
    return '';
  };
  const enviar = async (dados, botao, msg) => {
    if (!ST.online) return erro('Sem internet: alterar o DRE precisa de conexão.');
    if (!tokenValido()) { fecharFolha(true); return folhaLogin(); }
    const txt = botao.textContent; botao.disabled = true; botao.textContent = 'Salvando…'; erro('');
    try {
      const r = await api('dre_salvar', Object.assign({ k: l.k, id: l.id, versao: l.ver, per: D.per }, dados));
      dreSalvo(r.dre); await guardar('dre');
      fecharFolha(); aviso(msg + (r.alteradas > 1 ? ` · ${r.alteradas} parcelas` : '')); tela();
    } catch (e) {
      if (e.conflito) { fecharFolha(); aviso(e.message, true); delete DREC[D.per]; carregarDre(D.per); return; }
      erro(e.login ? 'Entre de novo para salvar.' : e.message); botao.disabled = false; botao.textContent = txt;
    }
  };
  f.querySelector('#dOk').onclick = () => {
    const b = f.querySelector('#dOk');
    if (E.modo === 'class') {
      const desc = (E.desc || '').trim(); if (!desc) return erro('Informe a descrição da conta.');
      if (E.dividir) { const m = checaPartes(); if (m) return erro(m); return enviar({ op: 'classificar', desc, partes: E.partes }, b, 'Conta classificada'); }
      if (!E.plano) return erro('Escolha o plano de contas.');
      return enviar({ op: 'classificar', desc, plano: E.plano }, b, 'Conta classificada');
    }
    if (E.modo === 'transf') {
      if (!E.plano) return erro('Escolha para qual plano transferir.');
      if (E.plano === l.pl && !l.dv) return erro('A conta já está neste plano.');
      return enviar({ op: 'transferir', plano: E.plano }, b, 'Transferida para ' + E.plano);
    }
    const m = checaPartes(); if (m) return erro(m);
    enviar({ op: 'dividir', partes: E.partes }, b, 'Dividida em ' + E.partes.length + ' planos');
  };
  const df = f.querySelector('#dDesf'); if (df) df.onclick = () => enviar({ op: 'desfazer' }, df, 'Divisão desfeita');
}

/* ================================================================== */
/* Documentos (v24): documentos pessoais e seguros                      */
/* Só para quem tem a "Tela Documentos" (Usuários do App). A lista fica guardada no celular para ver sem internet; os arquivos,
   só dos documentos com "Guardar no celular" ligado. Alterar e anexar precisam de internet.
   Números marcados como escondidos (CPF, registro…) aparecem só ao tocar em "Mostrar" e voltam a esconder sozinhos.
   Arquivos: PDF, JPG ou PNG até 10 MB (fotos são reduzidas no celular antes de subir). */
const DC = { pasta: 'pes', q: '', seg: null, lista: null, carregando: false, erro: '', off: {}, buscadoEm: 0 };
const ARQ_MEM = {};                       // arquivos já baixados nesta abertura do app
const DOC_MAX = 10 * 1024 * 1024;
const temDocs = () => !!(ST.dados && ST.dados.usuario && ST.dados.usuario.docs);
const docPorId = id => (DC.lista || []).find(d => d.id === id);
const svI = (p, w = 22) => `<svg viewBox="0 0 24 24" width="${w}" height="${w}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const IC_DOC = {
  pes: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>', seg: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
  auto: '<path d="M5 16V11l2-5h10l2 5v5"/><path d="M3 16h18v3H3z"/><circle cx="7.5" cy="16" r="1.5"/><circle cx="16.5" cy="16" r="1.5"/>',
  residencial: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/>',
  vida: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
  tel: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
  wa: '<path d="M3 21l1.7-5A8.5 8.5 0 1 1 8 19.3z"/><path d="M9 9.5c.5 2 2 3.6 4 4.3l1.3-1.2 2 .9-.5 1.8c-3.5.2-7.4-3.6-7.2-7.1L10.4 8l1 2z"/>',
  volta: '<path d="M15 6l-6 6 6 6"/>', seta: '<path d="M9 6l6 6-6 6"/>', alerta: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18h.01"/>',
  cam: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>', gal: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/>',
  pdf: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>', x: '<path d="M6 6l12 12M18 6L6 18"/>', cad: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'
};
const COR_SEG = { auto: 'background:#E8EEFB;color:var(--navy-2)', residencial: 'background:#FFF1D6;color:#8A5A10', vida: 'background:#FDE8EF;color:#A3245A', outro: 'background:#EDE7FB;color:#5B3FA8' };
const TIPOS_SEG = [['auto', 'Auto'], ['residencial', 'Residencial'], ['vida', 'Vida'], ['outro', 'Outro']];
const diasAte = iso => Math.round((Date.parse(iso + 'T12:00:00') - Date.parse(hojeISO() + 'T12:00:00')) / 864e5);
const tamTxt = b => b >= 1048576 ? (b / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
const ehImg = m => /^image\//.test(m || '');
const soDig = n => String(n || '').replace(/[^\d+]/g, '');
const linkTel = n => 'tel:' + soDig(n);
const linkWa = n => { let d = String(n || '').replace(/\D/g, ''); if (!/^\+/.test(String(n).trim()) && !/^55\d{10,11}$/.test(d)) d = '55' + d; return 'https://wa.me/' + d; };
const offDe = id => DC.off[id];
const guardarOff = () => BD.set('docoff', DC.off);

/** Etiqueta do documento pessoal: validade, idade do comprovante e "no celular". */
function etiquetasDoc(d) {
  const t = [];
  if (d.vence) { const n = diasAte(d.vence); t.push(n < 0 ? `<span class="dc-tag v">vencido em ${ddmmaaaa(d.vence)}</span>` : n <= 60 ? `<span class="dc-tag w">vence em ${plural(n, 'dia', 'dias')}</span>` : '<span class="dc-tag ok">válido</span>'); }
  if (d.emitido) { const n = -diasAte(d.emitido); t.push(`<span class="dc-tag ${n > 90 ? 'w' : 'ok'}">${n <= 0 ? 'emitido hoje' : 'emitido há ' + plural(n, 'dia', 'dias')}</span>`); }
  if (!d.arqs.length) t.push('<span class="dc-tag w">sem arquivo</span>');
  if (offDe(d.id)) t.push('<span class="dc-tag off">no celular</span>');
  return t.join('');
}
function etiquetaSeg(d) {
  const f = d.seg && d.seg.fim; if (!f) return '';
  const n = diasAte(f);
  return n < 0 ? `<span class="sg-tag v">vencido em ${ddmmaaaa(f)}</span>` : n <= 30 ? `<span class="sg-tag w">vence em ${plural(n, 'dia', 'dias')}</span>` : `<span class="sg-tag ok">válido até ${ddmmaaaa(f)}</span>`;
}
const resumoDoc = d => d.resumo || d.info.filter(i => !i.s && i.v).slice(0, 2).map(i => i.v).join(' · ');
const miniaturaDoc = d => { const a = d.arqs[0]; return !a ? '<span class="dc-th vz">+</span>' : a.mime === 'application/pdf' ? '<span class="dc-th pdf">PDF</span>' : '<span class="dc-th">FOTO</span>'; };
function avisoVigencia(d) {
  const f = d.seg && d.seg.fim; if (!f) return '';
  const n = diasAte(f);
  if (n < 0) return `<div class="aviso-v" role="note">${svI(IC_DOC.alerta, 18)}<span>Apólice vencida em ${ddmmaaaa(f)}. Se já renovou, toque em Editar e troque a vigência (e anexe a apólice nova).</span></div>`;
  if (n <= 30) return `<div class="aviso-v w" role="note">${svI(IC_DOC.alerta, 18)}<span>A apólice vence em ${plural(n, 'dia', 'dias')} (${ddmmaaaa(f)}).</span></div>`;
  return '';
}
/** Informações do documento: as escondidas mostram só "••••" até tocar em "Mostrar". */
function infoBox(d) {
  if (!d.info.length) return '<p class="mini">Nenhuma informação. Toque em Editar para incluir.</p>';
  return `<div class="inf">${d.info.map((x, i) => `<div class="l"><span>${esc(x.r)}</span><b data-iv="${i}" class="${x.s ? 'esc' : ''}">${x.s ? (x.v ? '••••••••' : '<i>não preenchido</i>') : esc(x.v) || '—'}</b>${x.s && x.v ? `<button type="button" data-mostra="${i}" aria-label="Mostrar ${esc(x.r)}">Mostrar</button>` : ''}</div>`).join('')}</div>`;
}
function ligarInfo(raiz, d) {
  raiz.querySelectorAll('[data-mostra]').forEach(b => {
    const i = +b.dataset.mostra, alvo = raiz.querySelector(`[data-iv="${i}"]`);
    b.onclick = async () => {
      if (b.dataset.on) {
        try { await navigator.clipboard.writeText(d.info[i].v); aviso(d.info[i].r + ' copiado'); } catch (e) { aviso('Não consegui copiar. Toque e segure o número para copiar.', true); }
        return;
      }
      alvo.textContent = d.info[i].v; b.dataset.on = 1; b.textContent = 'Copiar'; b.setAttribute('aria-label', 'Copiar ' + d.info[i].r);
      clearTimeout(b._t); b._t = setTimeout(() => { if (!alvo.isConnected) return; alvo.textContent = '••••••••'; delete b.dataset.on; b.textContent = 'Mostrar'; b.setAttribute('aria-label', 'Mostrar ' + d.info[i].r); }, 15000);
    };
  });
}

/* ---------- busca no painel e guarda no celular ---------- */
function telaDocsNoLugar() { if (ST.aba !== 'docs' || $('.folha')) { if (ST.aba === 'docs' && !$('.folha')) tela(); return; } const c = $('#corpo'), y = c ? c.scrollTop : 0; tela(); const c2 = $('#corpo'); if (c2) c2.scrollTop = y; }
async function carregarDocs() {
  if (DC.carregando) return;
  if (!ST.online || !tokenValido()) { if (!DC.lista) DC.erro = !ST.online ? 'Sem internet. Conecte para buscar os seus documentos pela primeira vez.' : 'Entre de novo para buscar os documentos.'; telaDocsNoLugar(); return; }
  DC.carregando = true; DC.erro = ''; telaDocsNoLugar();
  try { const r = await api('docs'); DC.lista = r.docs; DC.buscadoEm = Date.now(); await BD.set('docs', DC.lista); await limparArqsOrfaos(); }
  catch (e) { DC.erro = e.rede ? 'Sem conexão com o painel.' : e.message; if (e.login) pedirLogin(); }
  finally { DC.carregando = false; telaDocsNoLugar(); }
}
/** Documento alterado no painel: troca na lista (e no celular). */
async function docAtualizado(doc) {
  const i = DC.lista.findIndex(x => x.id === doc.id); if (i >= 0) DC.lista[i] = doc; else DC.lista.push(doc);
  await BD.set('docs', DC.lista); await limparArqsOrfaos();
}
/** Arquivos guardados no celular de documentos que não existem mais (ou arquivos tirados): saem do celular. */
async function limparArqsOrfaos() {
  let mudou = false;
  for (const id of Object.keys(DC.off)) {
    const d = docPorId(id), ids = d ? d.arqs.map(a => a.id) : [];
    for (const a of DC.off[id]) if (!ids.includes(a)) await BD.del('docarq:' + a);
    if (!d) { delete DC.off[id]; mudou = true; }
    else { const n = DC.off[id].filter(a => ids.includes(a)); if (n.length !== DC.off[id].length) { DC.off[id] = n; mudou = true; } }
  }
  if (mudou) await guardarOff();
}
async function apagarDocsDoCelular() {
  const off = DC.off; DC.off = {}; DC.lista = null; DC.seg = null; Object.keys(ARQ_MEM).forEach(k => delete ARQ_MEM[k]);
  for (const id of Object.keys(off)) for (const a of off[id] || []) await BD.del('docarq:' + a);
  await Promise.all([BD.del('docs'), BD.del('docoff')]);
}
/** Conteúdo de um arquivo: do celular, da memória ou do painel. */
async function pegaArq(d, a) {
  if (ARQ_MEM[a.id]) return ARQ_MEM[a.id];
  const g = await BD.get('docarq:' + a.id); if (g) return ARQ_MEM[a.id] = g;
  if (!ST.online) throw erroDe('Sem internet: este arquivo não está guardado no celular.');
  if (!tokenValido()) throw erroDe('Entre de novo para abrir o arquivo.', { login: true });
  const r = await api('doc_arq', { id: d.id, arqId: a.id }, 180000);
  const x = { nome: r.nome, mime: r.mime, b64: r.b64 }; ARQ_MEM[a.id] = x;
  if (offDe(d.id)) { await BD.set('docarq:' + a.id, x); if (!DC.off[d.id].includes(a.id)) { DC.off[d.id].push(a.id); await guardarOff(); } }
  return x;
}
const arqParaFile = x => { const bin = atob(x.b64), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return new File([u8], x.nome, { type: x.mime }); };
async function compartilharArqs(xs, titulo) {
  const fs = xs.map(arqParaFile);
  try { if (navigator.canShare && navigator.canShare({ files: fs })) { await navigator.share({ files: fs, title: titulo }); return; } } catch (e) { if (e && e.name === 'AbortError') return; }
  fs.forEach(f => { const u = URL.createObjectURL(f), a = document.createElement('a'); a.href = u; a.download = f.name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000); });
}
/** Abre um arquivo: foto na própria tela; PDF com o botão "Abrir PDF" (o celular abre no leitor dele). */
async function abrirArq(d, a, voltar) {
  let x;
  const f = abrirFolha(`<div class="folha-cab"><h3 class="dc-h">${esc(a.nome)}<small>${esc(d.nome)} · ${tamTxt(a.tam)}</small></h3></div><div class="folha-corpo dc-ver"><div class="carregando"><i></i></div></div>`);
  try { x = await pegaArq(d, a); }
  catch (e) { if (!f.isConnected) return; f.querySelector('.dc-ver').innerHTML = `<p class="mini" role="alert" style="color:var(--neg);font-weight:700">${esc(e.message)}</p><button type="button" class="btn sec" id="dvVolta">Voltar</button>`; f.querySelector('#dvVolta').onclick = () => voltar ? voltar() : fecharFolha(); return; }
  if (!f.isConnected) return;
  const url = URL.createObjectURL(arqParaFile(x));
  f.querySelector('.dc-ver').innerHTML = `${ehImg(x.mime) ? `<img src="${url}" alt="${esc(a.nome)}" class="dc-img">` : `<div class="dc-pdf">${svI(IC_DOC.pdf, 40)}<b>${esc(a.nome)}</b><span class="mini">PDF · ${tamTxt(a.tam)}</span></div>`}
    <div class="dc-acoes">${ehImg(x.mime) ? '' : `<a class="btn pri" href="${url}" target="_blank" rel="noopener" download="${esc(x.nome)}">Abrir PDF</a>`}<button type="button" class="btn sec" id="dvComp">Compartilhar</button>${ehImg(x.mime) ? '<button type="button" class="btn sec" id="dvVolta">Voltar</button>' : ''}</div>
    ${ehImg(x.mime) ? '' : '<button type="button" class="btn" id="dvVolta" style="color:var(--muted);min-height:36px">Voltar</button>'}`;
  f.querySelector('#dvComp').onclick = () => compartilharArqs([x], d.nome);
  f.querySelector('#dvVolta').onclick = () => { URL.revokeObjectURL(url); voltar ? voltar() : fecharFolha(); };
}
/** "Guardar no celular": baixa todos os arquivos do documento (para abrir sem internet) ou tira do celular. */
async function guardarNoCelular(d, ligar, sw) {
  if (!ligar) {
    for (const a of (DC.off[d.id] || [])) await BD.del('docarq:' + a);
    delete DC.off[d.id]; await guardarOff(); aviso('Arquivos tirados do celular'); return true;
  }
  if (!d.arqs.length) { DC.off[d.id] = []; await guardarOff(); aviso('Quando anexar um arquivo, ele já fica no celular'); return true; }
  DC.off[d.id] = DC.off[d.id] || [];
  try {
    for (const [i, a] of d.arqs.entries()) {
      if (sw) sw.closest('.dc-sw').querySelector('small').textContent = `Baixando ${i + 1} de ${d.arqs.length}…`;
      const x = await pegaArq(d, a); await BD.set('docarq:' + a.id, x); if (!DC.off[d.id].includes(a.id)) DC.off[d.id].push(a.id);
    }
    await guardarOff(); aviso('Guardado no celular: abre mesmo sem internet'); return true;
  } catch (e) {
    for (const a of DC.off[d.id]) await BD.del('docarq:' + a);
    delete DC.off[d.id]; await guardarOff(); aviso(e.message, true); return false;
  }
}
const swCelular = d => `<div class="dc-sw"><span>Guardar no celular<small>${offDe(d.id) ? 'Abre mesmo sem internet' : 'Baixa os arquivos para abrir sem internet'}</small></span><button type="button" class="sw" role="switch" id="dcOff" aria-checked="${!!offDe(d.id)}" aria-label="Guardar no celular"></button></div>`;
function ligarSwCelular(raiz, d, depois) {
  const sw = raiz.querySelector('#dcOff'); if (!sw) return;
  sw.onclick = async () => {
    const ligar = sw.getAttribute('aria-checked') !== 'true'; sw.disabled = true; sw.setAttribute('aria-checked', String(ligar));
    const ok = await guardarNoCelular(d, ligar, sw); sw.disabled = false;
    if (!ok) sw.setAttribute('aria-checked', 'false');
    sw.closest('.dc-sw').querySelector('small').textContent = offDe(d.id) ? 'Abre mesmo sem internet' : 'Baixa os arquivos para abrir sem internet';
    if (depois) depois();
  };
}
const podeAlterarDocs = () => { if (!ST.online) { aviso('Sem internet: alterar documentos precisa de conexão.', true); return false; } if (!tokenValido()) { folhaLogin(); return false; } return true; };
async function trataErroDoc(e) {
  aviso(e.rede ? 'Sem conexão com o painel. Tente de novo.' : e.message, true);
  if (e.login) pedirLogin();
  if (e.conflito) { fecharFolha(true); await carregarDocs(); }
}

/* ---------- tela ---------- */
function telaDocs() {
  if (!DC.lista) {
    $('#corpo').innerHTML = DC.erro ? `<div class="cartao" style="text-align:center;gap:12px"><b style="color:var(--navy)">Documentos</b><span class="mini" role="alert">${esc(DC.erro)}</span><button type="button" class="btn pri" id="dcTenta">Tentar de novo</button></div>`
      : '<div class="carregando" style="gap:14px;display:grid;justify-items:center"><i></i><span class="mini">Buscando os seus documentos…</span></div>';
    const t = $('#dcTenta'); if (t) t.onclick = () => carregarDocs();
    return;
  }
  if (DC.seg) { const d = docPorId(DC.seg); if (d) return telaSeguro(d); DC.seg = null; }
  const pes = DC.lista.filter(d => d.pasta === 'pes'), seg = DC.lista.filter(d => d.pasta === 'seg');
  const q = normTxt(DC.q), passa = d => !q || normTxt([d.nome, d.resumo, d.seg && d.seg.seguradora, ...d.info.filter(i => !i.s).map(i => i.r + ' ' + i.v)].join(' ')).includes(q);
  const vis = (DC.pasta === 'pes' ? pes : seg).filter(passa);
  const item = d => `<button type="button" class="dc-item" data-doc="${esc(d.id)}">${miniaturaDoc(d)}<span class="dc-txt"><b>${esc(d.nome)}</b><small>${esc(resumoDoc(d))}</small><span class="dc-tags">${etiquetasDoc(d)}</span></span>${svI(IC_DOC.seta, 18)}</button>`;
  const cartaoSeg = d => { const t = (d.seg && d.seg.tels || [])[0];
    return `<div class="sg-card"><button type="button" class="sg-top" data-seg="${esc(d.id)}"><span class="sg-ic" style="${COR_SEG[d.tipo] || COR_SEG.outro}">${svI(IC_DOC[d.tipo] || IC_DOC.seg)}</span><span class="sg-tx"><b>${esc(d.nome)}</b><small>${esc([d.seg && d.seg.seguradora, d.resumo].filter(Boolean).join(' · '))}</small>${etiquetaSeg(d)}${offDe(d.id) ? '<span class="sg-tag off">no celular</span>' : ''}</span>${svI(IC_DOC.seta, 18)}</button>
      ${t ? `<a class="ligar mini" href="${esc(linkTel(t.n))}"><span class="li-ic">${svI(IC_DOC.tel, 18)}</span><span><b>Ligar · ${esc(t.r)}</b><small>${esc(t.n)}</small></span></a>` : ''}</div>`; };
  $('#corpo').innerHTML = `<div class="dc-busca"><input type="search" class="busca" id="dcQ" placeholder="Buscar em ${DC.pasta === 'pes' ? 'Pessoais' : 'Seguros'}" value="${esc(DC.q)}" aria-label="Buscar documento"></div>
    <div class="dc-pastas">
      <button type="button" class="dc-pasta" data-pasta="pes" aria-pressed="${DC.pasta === 'pes'}"><span class="dp-ic" style="background:#E8EEFB;color:var(--navy-2)">${svI(IC_DOC.pes)}</span><b>Pessoais</b><small>${plural(pes.length, 'documento', 'documentos')}</small></button>
      <button type="button" class="dc-pasta" data-pasta="seg" aria-pressed="${DC.pasta === 'seg'}"><span class="dp-ic" style="background:#EDE7FB;color:#5B3FA8">${svI(IC_DOC.seg)}</span><b>Seguros</b><small>${plural(seg.length, 'seguro', 'seguros')}</small></button></div>
    <div class="dc-sec"><span>${DC.pasta === 'pes' ? 'Pessoais' : 'Seguros'}</span><button type="button" id="dcNovo">${DC.pasta === 'pes' ? '+ Adicionar' : '+ Novo seguro'}</button></div>
    ${vis.length ? vis.map(DC.pasta === 'pes' ? item : cartaoSeg).join('')
      : `<div class="dc-vazia"><div class="dv-ic">${svI(IC_DOC[DC.pasta], 26)}</div>${q ? `Nada com “${esc(DC.q)}”.` : DC.pasta === 'pes' ? '<b>Nenhum documento ainda</b><br>CNH, identidade, comprovante de endereço… Toque em “+ Adicionar”.' : '<b>Nenhum seguro ainda</b><br>Apólices do carro, da casa, de vida… Toque em “+ Novo seguro”.'}</div>`}
    ${DC.carregando ? '<p class="mini" style="text-align:center">Atualizando…</p>' : DC.erro ? `<p class="mini" style="text-align:center;color:var(--warn)">${esc(DC.erro)} Mostrando o que está guardado no celular.</p>` : ''}`;
  const qi = $('#dcQ'); qi.oninput = () => { DC.q = qi.value; const p = qi.selectionStart; telaDocs(); const n = $('#dcQ'); n.focus(); try { n.setSelectionRange(p, p); } catch (e) { } };
  document.querySelectorAll('[data-pasta]').forEach(b => b.onclick = () => { DC.pasta = b.dataset.pasta; DC.q = ''; telaDocs(); });
  document.querySelectorAll('[data-doc]').forEach(b => b.onclick = () => detalheDoc(docPorId(b.dataset.doc)));
  document.querySelectorAll('[data-seg]').forEach(b => b.onclick = () => { DC.seg = b.dataset.seg; tela(); $('#corpo').scrollTop = 0; });
  $('#dcNovo').onclick = () => formDoc(null, DC.pasta);
}
/** Arquivos do documento: miniaturas (foto guardada aparece) com "tirar". */
function blocoArqs(d) {
  const tile = (a, i) => { const x = ARQ_MEM[a.id], img = x && ehImg(x.mime) ? `data:${x.mime};base64,${x.b64}` : '';
    return `<div class="dc-arq-t"><button type="button" class="dc-arq-b" data-arq="${i}" aria-label="Abrir ${esc(a.nome)}">${img ? `<img src="${img}" alt="">` : `<span class="dc-th ${a.mime === 'application/pdf' ? 'pdf' : ''}">${a.mime === 'application/pdf' ? 'PDF' : 'FOTO'}</span>`}<span class="nm">${esc(a.nome)}</span><small>${tamTxt(a.tam)}</small></button>
      <button type="button" class="dc-arq-x" data-tira="${i}" aria-label="Tirar ${esc(a.nome)} do documento">${svI(IC_DOC.x, 14)}</button></div>`; };
  return `<div class="dc-arqs">${d.arqs.map(tile).join('')}<button type="button" class="dc-arq-add" id="dcAnexa">${svI('<path d="M12 5v14M5 12h14"/>', 20)}<span>Anexar arquivo</span><small>PDF, JPG ou PNG · até 10 MB</small></button></div>`;
}
/** Fotos guardadas no celular aparecem na miniatura sem precisar abrir. */
async function miniaturasDoCelular(raiz, d, voltar) {
  if (!offDe(d.id)) return;
  let mudou = false;
  for (const a of d.arqs) if (!ARQ_MEM[a.id] && ehImg(a.mime)) { const g = await BD.get('docarq:' + a.id); if (g) { ARQ_MEM[a.id] = g; mudou = true; } }
  const box = raiz.querySelector('.dc-arqs'); if (!mudou || !box || !box.isConnected) return;
  box.outerHTML = blocoArqs(d); ligarArqs(raiz, d, voltar);
}
function ligarArqs(raiz, d, voltar) {
  raiz.querySelectorAll('[data-arq]').forEach(b => b.onclick = () => abrirArq(d, d.arqs[+b.dataset.arq], voltar));
  raiz.querySelectorAll('[data-tira]').forEach(b => b.onclick = async () => {
    const a = d.arqs[+b.dataset.tira];
    if (!b.dataset.c) { b.dataset.c = 1; b.classList.add('conf'); b.innerHTML = 'Tirar?'; setTimeout(() => { if (b.isConnected) { delete b.dataset.c; b.classList.remove('conf'); b.innerHTML = svI(IC_DOC.x, 14); } }, 4000); return; }
    if (!podeAlterarDocs()) return;
    b.disabled = true; b.textContent = '…';
    try { const r = await api('doc_arq_tirar', { id: d.id, versao: d.versao, arqId: a.id }); await docAtualizado(r.doc); aviso('Arquivo tirado do documento (continua guardado no Drive, em Removidos)'); voltar(); }
    catch (e) { b.disabled = false; await trataErroDoc(e); }
  });
  const ad = raiz.querySelector('#dcAnexa'); if (ad) ad.onclick = () => folhaAnexar(d, voltar);
}
/** Detalhe de um documento pessoal (janela que sobe). */
function detalheDoc(d) {
  if (!d) return;
  const f = abrirFolha(`<div class="folha-cab"><h3 class="dc-h">${esc(d.nome)}<small>Pessoais · ${plural(d.arqs.length, 'arquivo', 'arquivos')}</small></h3></div><div class="folha-corpo dc-det">
    ${etiquetasDoc(d) ? `<div class="dc-tags" style="margin-bottom:10px">${etiquetasDoc(d)}</div>` : ''}
    ${blocoArqs(d)}
    <div class="dc-sub">Informações</div>${infoBox(d)}
    ${d.tipo === 'endereco' ? '<p class="dica">A maioria dos lugares aceita comprovante de até 90 dias. Quando chegar a conta nova, anexe o arquivo novo, tire o antigo e atualize a data de emissão em Editar.</p>' : ''}
    ${swCelular(d)}
    <div class="dc-acoes"><button type="button" class="btn sec" id="dcComp" ${d.arqs.length ? '' : 'disabled'}>Compartilhar</button><button type="button" class="btn sec" id="dcEd">Editar</button></div></div>`);
  const volta = () => detalheDoc(docPorId(d.id));
  ligarInfo(f, d); ligarArqs(f, d, volta); miniaturasDoCelular(f, d, volta); ligarSwCelular(f, d, () => { if (ST.aba === 'docs') telaDocsNoLugar(); });
  f.querySelector('#dcEd').onclick = () => formDoc(d);
  ligarCompartilhar(f.querySelector('#dcComp'), d);
}
/** Compartilhar todos os arquivos: se ainda não estão no celular, baixa e pede um 2º toque (o celular exige o toque para compartilhar). */
function ligarCompartilhar(b, d) {
  if (!b) return;
  b.onclick = async () => {
    const prontos = d.arqs.every(a => ARQ_MEM[a.id]);
    if (prontos) return compartilharArqs(d.arqs.map(a => ARQ_MEM[a.id]), d.nome);
    const t = b.textContent; b.disabled = true; b.textContent = 'Preparando…';
    try { for (const a of d.arqs) await pegaArq(d, a); b.textContent = 'Compartilhar agora'; }
    catch (e) { b.textContent = t; aviso(e.message, true); }
    b.disabled = false;
  };
}
/** Página de um seguro (dentro da tela, com "Voltar"). */
function telaSeguro(d) {
  const s = d.seg || {}, tels = s.tels || [], t = tels[0];
  $('#corpo').innerHTML = `<button type="button" class="voltar" id="sgVolta">${svI(IC_DOC.volta, 18)} Seguros</button>
    <div class="sg-card"><div class="sg-top"><span class="sg-ic" style="${COR_SEG[d.tipo] || COR_SEG.outro}">${svI(IC_DOC[d.tipo] || IC_DOC.seg)}</span><span class="sg-tx"><b>${esc(d.nome)}</b><small>${esc([s.seguradora, d.resumo].filter(Boolean).join(' · '))}</small>${etiquetaSeg(d)}</span></div>
      ${avisoVigencia(d)}
      ${t ? `<a class="ligar" href="${esc(linkTel(t.n))}"><span class="li-ic">${svI(IC_DOC.tel, 20)}</span><span><b>Ligar para ${/assist|24h|central/i.test(t.r) ? 'a assistência 24h' : esc(t.r)}</b><small>${esc(t.n)}${s.uso ? ' · ' + esc(s.uso) : ''}</small></span></a>` : '<p class="mini">Sem telefone cadastrado. Toque em Editar para incluir.</p>'}</div>
    ${tels.length ? `<div class="sg-sec">Telefones</div><div class="tels">${tels.map(x => `<a class="tel" href="${esc(x.wa ? linkWa(x.n) : linkTel(x.n))}" ${x.wa ? 'target="_blank" rel="noopener"' : ''}><span class="t"><b>${esc(x.n)}</b><small>${esc(x.r)}</small></span><span class="bt ${x.wa ? 'wa' : ''}" aria-hidden="true">${svI(x.wa ? IC_DOC.wa : IC_DOC.tel, 18)}</span></a>`).join('')}</div>` : ''}
    <div class="sg-sec">Dados da apólice</div>
    ${s.ini || s.fim ? `<div class="inf" style="margin-bottom:8px"><div class="l"><span>Vigência</span><b>${s.ini ? ddmmaaaa(s.ini) : '?'} a ${s.fim ? ddmmaaaa(s.fim) : '?'}</b></div></div>` : ''}
    <div id="sgInfo">${infoBox(d)}</div>
    ${(s.cob || []).length ? `<div class="sg-sec">Coberturas</div><div class="cob">${s.cob.map(c => `<span>${esc(c)}</span>`).join('')}</div>` : ''}
    <div class="sg-sec">Arquivos</div><div id="sgArqs">${blocoArqs(d)}</div>
    <div style="margin-top:12px">${swCelular(d)}</div>
    <div class="dc-acoes"><button type="button" class="btn sec" id="dcComp" ${d.arqs.length ? '' : 'disabled'}>Compartilhar arquivos</button><button type="button" class="btn sec" id="dcEd">Editar</button></div>`;
  $('#sgVolta').onclick = () => { DC.seg = null; tela(); $('#corpo').scrollTop = 0; };
  const c = $('#corpo'), volta = () => { fecharFolha(true); telaDocsNoLugar(); };
  ligarInfo(c, d); ligarArqs(c, d, volta); miniaturasDoCelular(c, d, volta); ligarSwCelular(c, d);
  $('#dcEd').onclick = () => formDoc(d);
  ligarCompartilhar($('#dcComp'), d);
}

/* ---------- anexar ---------- */
function folhaAnexar(d, voltar) {
  const f = abrirFolha(`<div class="folha-cab"><h3 class="dc-h">Anexar arquivo<small>${esc(d.nome)}</small></h3></div><div class="folha-corpo" style="display:flex;flex-direction:column;gap:12px;padding:12px 14px 26px">
    <div class="dc-arq3"><label class="btn sec" for="anCam">${svI(IC_DOC.cam)}Câmera</label><label class="btn sec" for="anGal">${svI(IC_DOC.gal)}Galeria</label><label class="btn sec" for="anPdf">${svI(IC_DOC.pdf)}PDF</label></div>
    <input type="file" id="anCam" accept="image/*" capture="environment" hidden><input type="file" id="anGal" accept="image/jpeg,image/png,image/*" hidden><input type="file" id="anPdf" accept="application/pdf,.pdf" hidden>
    <span class="mini">Foto da câmera ou da galeria (JPG/PNG) ou PDF, até 10 MB. Fotos são reduzidas no celular antes de enviar, sem perder a leitura.</span>
    <div id="anSt" class="mini" role="status" aria-live="polite"></div>
    <button type="button" class="btn" id="anVolta" style="color:var(--muted);min-height:36px">Voltar</button></div>`);
  f.querySelector('#anVolta').onclick = () => voltar();
  const st = f.querySelector('#anSt');
  const pega = async e => {
    const arq = e.target.files[0]; e.target.value = ''; if (!arq) return;
    if (!podeAlterarDocs()) return;
    f.querySelectorAll('label.btn').forEach(l => l.classList.add('off'));
    try {
      st.textContent = 'Preparando…';
      const x = await prepararArqDoc(arq, d);
      st.textContent = `Enviando ${tamTxt(x.tam)}… (pode levar alguns segundos)`;
      const r = await api('doc_arq_add', { id: d.id, versao: d.versao, nome: x.nome, mime: x.mime, b64: x.b64 }, 240000);
      const novo = r.doc.arqs.find(a => !d.arqs.some(b => b.id === a.id));
      if (novo) { ARQ_MEM[novo.id] = { nome: novo.nome, mime: novo.mime, b64: x.b64 }; if (offDe(d.id)) { await BD.set('docarq:' + novo.id, ARQ_MEM[novo.id]); DC.off[d.id].push(novo.id); await guardarOff(); } }
      await docAtualizado(r.doc); aviso('Arquivo anexado'); voltar();
    } catch (er) { f.querySelectorAll('label.btn').forEach(l => l.classList.remove('off')); st.textContent = ''; if (er.rede || er.login || er.conflito) await trataErroDoc(er); else st.innerHTML = `<span style="color:var(--neg);font-weight:700">${esc(er.message)}</span>`; }
  };
  ['anCam', 'anGal', 'anPdf'].forEach(k => f.querySelector('#' + k).onchange = pega);
}
/** Lê o arquivo escolhido: PDF como está (até 10 MB); foto reduzida para até 2400 px em JPEG. */
function prepararArqDoc(arq, d) {
  const base = (arq.name || '').replace(/\.[a-z0-9]{2,5}$/i, '').trim(), n = d.arqs.length + 1;
  if (arq.type === 'application/pdf' || /\.pdf$/i.test(arq.name || '')) {
    if (arq.size > DOC_MAX) return Promise.reject(new Error('O PDF passa de 10 MB.'));
    return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res({ nome: base || d.nome, mime: 'application/pdf', b64: String(r.result).split(',')[1], tam: arq.size }); r.onerror = () => rej(new Error('Não consegui ler o PDF.')); r.readAsDataURL(arq); });
  }
  if (!/^image\//.test(arq.type || '') && !/\.(jpe?g|png|heic)$/i.test(arq.name || '')) return Promise.reject(new Error('Só PDF, JPG ou PNG.'));
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(arq), img = new Image();
    img.onload = () => {
      try {
        const k = Math.min(1, 2400 / Math.max(img.width, img.height)), c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        const b64 = c.toDataURL('image/jpeg', 0.85).split(',')[1], tam = Math.floor(b64.length * 3 / 4);
        if (tam > DOC_MAX) throw new Error('A foto passa de 10 MB.');
        res({ nome: /^(image|img|photo|foto)[\s_-]*\d*$/i.test(base) || !base ? d.nome + ' ' + n : base, mime: 'image/jpeg', b64, tam });
      } catch (e) { rej(e); } finally { URL.revokeObjectURL(url); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Não consegui abrir essa foto.')); };
    img.src = url;
  });
}

/* ---------- formulário (novo / editar) ---------- */
function formDoc(d, pasta) {
  pasta = d ? d.pasta : pasta;
  const F = d ? JSON.parse(JSON.stringify(d)) : { id: '', versao: null, pasta, tipo: pasta === 'seg' ? 'auto' : 'outro', nome: '', resumo: '', vence: '', emitido: '', info: [{ r: '', v: '', s: 0 }], seg: pasta === 'seg' ? { seguradora: '', ini: '', fim: '', uso: '', tels: [{ r: 'Assistência 24h', n: '', wa: 0 }], cob: [] } : null, arqs: [] };
  if (F.seg) F.cobTxt = (F.seg.cob || []).join('\n');
  const ehSeg = pasta === 'seg';
  const corpo = () => `<div class="folha-corpo dc-form">
    ${ehSeg ? `<div class="campo"><span class="rot">Tipo</span><div class="seg" role="group" aria-label="Tipo de seguro">${TIPOS_SEG.map(([k, t]) => `<button type="button" data-tipo="${k}" aria-pressed="${F.tipo === k}">${t}</button>`).join('')}</div></div>` : ''}
    <div class="campo"><label class="rot" for="fdNome">${ehSeg ? 'Nome do seguro' : 'Nome do documento'}</label><input type="text" id="fdNome" maxlength="60" value="${esc(F.nome)}" placeholder="${ehSeg ? 'Ex.: Auto · Haval H6' : 'Ex.: Passaporte'}"></div>
    ${ehSeg ? `<div class="pp-dois"><div class="campo"><label class="rot" for="fdSgd">Seguradora</label><input type="text" id="fdSgd" maxlength="60" value="${esc(F.seg.seguradora)}"></div><div class="campo"><label class="rot" for="fdRes">Do quê</label><input type="text" id="fdRes" maxlength="120" value="${esc(F.resumo)}" placeholder="Ex.: casa em BH"></div></div>
      <div class="pp-dois"><div class="campo"><label class="rot" for="fdIni">Início</label><input type="date" class="pp-in" id="fdIni" value="${esc(F.seg.ini)}"></div><div class="campo"><label class="rot" for="fdFim">Vence em</label><input type="date" class="pp-in" id="fdFim" value="${esc(F.seg.fim)}"></div></div>
      <div class="campo"><span class="rot">Telefones · o 1º vira o botão “Ligar”</span><div id="fdTels">${F.seg.tels.map((t, i) => `<div class="tl-row"><input type="text" data-tr="${i}" maxlength="60" value="${esc(t.r)}" placeholder="Nome" aria-label="Nome do telefone ${i + 1}"><input type="tel" data-tn="${i}" maxlength="25" value="${esc(t.n)}" placeholder="Número" aria-label="Número ${i + 1}"><button type="button" class="tl-wa" data-tw="${i}" aria-pressed="${!!t.wa}" aria-label="WhatsApp">${svI(IC_DOC.wa, 16)}</button><button type="button" class="tl-x" data-tx="${i}" aria-label="Tirar o telefone ${i + 1}">${svI(IC_DOC.x, 16)}</button></div>`).join('')}</div>
        <button type="button" class="btn sec" id="fdAddTel" style="min-height:40px">+ Telefone</button><span class="mini">Marque ${svI(IC_DOC.wa, 12)} nos números de WhatsApp.</span></div>
      <div class="campo"><label class="rot" for="fdUso">O que a assistência faz (aparece no botão)</label><input type="text" id="fdUso" maxlength="80" value="${esc(F.seg.uso)}" placeholder="Ex.: guincho, pane, acidente"></div>
      <div class="campo"><label class="rot" for="fdCob">Coberturas · uma por linha</label><textarea id="fdCob" rows="4">${esc(F.cobTxt)}</textarea></div>`
    : `<div class="campo"><label class="rot" for="fdRes">Linha da lista (opcional)</label><input type="text" id="fdRes" maxlength="120" value="${esc(F.resumo)}" placeholder="Ex.: Categoria AB · vence em 14/06/2032"></div>
      <div class="pp-dois"><div class="campo"><label class="rot" for="fdVen">Validade (opcional)</label><input type="date" class="pp-in" id="fdVen" value="${esc(F.vence)}"></div><div class="campo"><label class="rot" for="fdEmi">Emitido em (opcional)</label><input type="date" class="pp-in" id="fdEmi" value="${esc(F.emitido)}"></div></div>`}
    <div class="campo"><span class="rot">${ehSeg ? 'Dados da apólice' : 'Informações'} · ${svI(IC_DOC.cad, 12)} = número escondido</span><div id="fdInfo">${F.info.map((x, i) => `<div class="if-row"><input type="text" data-ir="${i}" maxlength="40" value="${esc(x.r)}" placeholder="Ex.: Validade" aria-label="Nome da informação ${i + 1}"><input type="${x.s ? 'password' : 'text'}" data-iv2="${i}" maxlength="120" value="${esc(x.v)}" placeholder="Valor" aria-label="Valor ${i + 1}" autocomplete="off"><button type="button" class="tl-wa" data-is="${i}" aria-pressed="${!!x.s}" aria-label="Escondido (CPF, registro…)">${svI(IC_DOC.cad, 16)}</button><button type="button" class="tl-x" data-ix="${i}" aria-label="Tirar a informação ${i + 1}">${svI(IC_DOC.x, 16)}</button></div>`).join('')}</div>
      <button type="button" class="btn sec" id="fdAddInfo" style="min-height:40px">+ Informação</button></div>
    <span class="mini" id="fdErro" role="alert" style="color:var(--neg);font-weight:700"></span>
    <button type="button" class="btn pri" id="fdSalvar">${d ? 'Salvar alterações' : ehSeg ? 'Salvar seguro' : 'Salvar documento'}</button>
    ${d ? `<button type="button" class="btn neg" id="fdExcluir">${ehSeg ? 'Excluir seguro' : 'Excluir documento'}</button>` : ''}
    <button type="button" class="btn" id="fdCanc" style="color:var(--muted);min-height:36px">Cancelar</button></div>`;
  const f = abrirFolha(`<div class="folha-cab"><h3 class="dc-h">${d ? 'Editar' : ehSeg ? 'Novo seguro' : 'Novo documento'}${d ? `<small>${esc(d.nome)}</small>` : ''}</h3></div>${corpo()}`);
  const lerCampos = () => {
    const v = id => { const e = f.querySelector('#' + id); return e ? e.value : ''; };
    F.nome = v('fdNome'); F.resumo = v('fdRes');
    if (ehSeg) { F.seg.seguradora = v('fdSgd'); F.seg.ini = v('fdIni'); F.seg.fim = v('fdFim'); F.seg.uso = v('fdUso'); F.cobTxt = v('fdCob'); }
    else { F.vence = v('fdVen'); F.emitido = v('fdEmi'); }
    f.querySelectorAll('[data-ir]').forEach(e => { F.info[+e.dataset.ir].r = e.value; });
    f.querySelectorAll('[data-iv2]').forEach(e => { F.info[+e.dataset.iv2].v = e.value; });
    f.querySelectorAll('[data-tr]').forEach(e => { F.seg.tels[+e.dataset.tr].r = e.value; });
    f.querySelectorAll('[data-tn]').forEach(e => { F.seg.tels[+e.dataset.tn].n = e.value; });
  };
  const refaz = foco => { lerCampos(); const y = f.querySelector('.folha-corpo').scrollTop; f.querySelector('.folha-corpo').outerHTML = corpo(); f.querySelector('.folha-corpo').scrollTop = y; ligar(); if (foco) { const e = f.querySelector(foco); if (e) e.focus(); } };
  const ligar = () => {
    f.querySelectorAll('[data-tipo]').forEach(b => b.onclick = () => { F.tipo = b.dataset.tipo; refaz(); });
    f.querySelectorAll('[data-tw]').forEach(b => b.onclick = () => { const t = F.seg.tels[+b.dataset.tw]; t.wa = t.wa ? 0 : 1; b.setAttribute('aria-pressed', String(!!t.wa)); });
    f.querySelectorAll('[data-tx]').forEach(b => b.onclick = () => { lerCampos(); F.seg.tels.splice(+b.dataset.tx, 1); refaz(); });
    f.querySelectorAll('[data-is]').forEach(b => b.onclick = () => { lerCampos(); const x = F.info[+b.dataset.is]; x.s = x.s ? 0 : 1; refaz(); });
    f.querySelectorAll('[data-ix]').forEach(b => b.onclick = () => { lerCampos(); F.info.splice(+b.dataset.ix, 1); refaz(); });
    const at = f.querySelector('#fdAddTel'); if (at) at.onclick = () => { lerCampos(); F.seg.tels.push({ r: '', n: '', wa: 0 }); refaz(`[data-tr="${F.seg.tels.length - 1}"]`); };
    f.querySelector('#fdAddInfo').onclick = () => { lerCampos(); F.info.push({ r: '', v: '', s: 0 }); refaz(`[data-ir="${F.info.length - 1}"]`); };
    f.querySelector('#fdCanc').onclick = () => d ? (d.pasta === 'pes' ? detalheDoc(d) : fecharFolha()) : fecharFolha();
    f.querySelector('#fdSalvar').onclick = salvarF;
    const ex = f.querySelector('#fdExcluir');
    if (ex) ex.onclick = async () => {
      if (!ex.dataset.c) { ex.dataset.c = 1; ex.textContent = 'Toque de novo para excluir'; return; }
      if (!podeAlterarDocs()) return;
      ex.disabled = true; ex.textContent = 'Excluindo…';
      try { await api('doc_excluir', { id: d.id, versao: d.versao }); DC.lista = DC.lista.filter(x => x.id !== d.id); await BD.set('docs', DC.lista); await limparArqsOrfaos(); DC.seg = null; fecharFolha(true); tela(); aviso(ehSeg ? 'Seguro excluído' : 'Documento excluído'); }
      catch (e) { ex.disabled = false; ex.textContent = ehSeg ? 'Excluir seguro' : 'Excluir documento'; await trataErroDoc(e); }
    };
  };
  const salvarF = async () => {
    lerCampos();
    const er = m => { f.querySelector('#fdErro').textContent = m; };
    if (!F.nome.trim()) return er(ehSeg ? 'Informe o nome do seguro.' : 'Informe o nome do documento.');
    if (F.info.some(x => !x.r.trim() && x.v.trim())) return er('Toda informação precisa de um nome (ex.: "Validade").');
    if (ehSeg) {
      if (F.seg.tels.some(t => (t.r.trim() || t.n.trim()) && !/\d{3}/.test(t.n))) return er('Confira os números de telefone.');
      if (F.seg.ini && F.seg.fim && F.seg.fim < F.seg.ini) return er('O vencimento precisa ser depois do início.');
    }
    if (!podeAlterarDocs()) return;
    const b = f.querySelector('#fdSalvar'), t = b.textContent; b.disabled = true; b.textContent = 'Salvando…'; er('');
    const dados = { id: F.id || '', versao: F.versao, pasta, tipo: F.tipo, nome: F.nome.trim(), resumo: F.resumo.trim(), vence: F.vence || '', emitido: F.emitido || '',
      info: F.info.filter(x => x.r.trim() || x.v.trim()).map(x => ({ r: x.r.trim(), v: x.v.trim(), s: x.s ? 1 : 0 })) };
    if (ehSeg) dados.seg = { seguradora: F.seg.seguradora.trim(), ini: F.seg.ini, fim: F.seg.fim, uso: F.seg.uso.trim(), tels: F.seg.tels.filter(x => x.r.trim() || x.n.trim()).map(x => ({ r: x.r.trim(), n: x.n.trim(), wa: x.wa ? 1 : 0 })), cob: F.cobTxt.split('\n').map(x => x.trim()).filter(Boolean) };
    try {
      const r = await api('doc_salvar', dados); await docAtualizado(r.doc);
      aviso(d ? 'Alterações salvas' : ehSeg ? 'Seguro salvo' : 'Documento salvo');
      if (ehSeg) { DC.pasta = 'seg'; DC.seg = r.doc.id; fecharFolha(true); tela(); $('#corpo').scrollTop = 0; }
      else { DC.pasta = 'pes'; if (ST.aba === 'docs') telaDocsNoLugar(); detalheDoc(r.doc); }
    } catch (e) { b.disabled = false; b.textContent = t; if (e.rede || e.login || e.conflito) await trataErroDoc(e); else er(e.message); }
  };
  ligar();
}

/* ---------- Investimentos (em breve) ---------- */
function telaInv() {
  $('#corpo').innerHTML = `<div class="inv"><div class="inv-ic">${svI(IC_MAIS.inv, 30)}</div><b>Investimentos e consórcios</b><span>Em breve: aplicações, consórcios e o quanto cada um rende, num lugar só.</span></div>`;
}

/* ---------- listas de escolha (folha que sobe de baixo) ---------- */
let folhaFim = null;
function abrirFolha(html) {
  fecharFolha(true);
  const v = document.createElement('div'); v.className = 'veu'; const f = document.createElement('div'); f.className = 'folha'; f.setAttribute('role', 'dialog'); f.setAttribute('aria-modal', 'true'); f.innerHTML = html;
  $('#app').append(v, f); requestAnimationFrame(() => { v.classList.add('on'); f.classList.add('on'); }); v.onclick = () => fecharFolha();
  f.tabIndex = -1; setTimeout(() => { if (!f.contains(document.activeElement)) f.focus({ preventScroll: true }); }, 280);
  return f;
}
document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('.folha')) { e.preventDefault(); fecharFolha(); } });
function fecharFolha(ja) {
  const f = $('.folha'), v = $('.veu'); if (!f) return; if (folhaFim) { const r = folhaFim; folhaFim = null; r(null); }
  if (ja || reduz()) { f.remove(); v && v.remove(); return; } f.classList.remove('on'); v && v.classList.remove('on'); setTimeout(() => { f.remove(); v && v.remove(); }, 260);
}
/** itens: [{v: id, t: texto, tag}] · devolve o id escolhido ('' = limpar; null = fechou sem escolher). */
function escolher(titulo, itens, atual, op = {}) {
  return new Promise(res => {
    const f = abrirFolha(`<div class="folha-cab"><h3>${esc(titulo)}</h3>${itens.length > 8 ? '<input type="search" class="busca" id="fq" placeholder="Pesquisar" aria-label="Pesquisar">' : ''}</div><div class="folha-corpo" role="listbox" aria-label="${esc(titulo)}"></div>`);
    folhaFim = res;
    const corpo = f.querySelector('.folha-corpo'), q = f.querySelector('#fq'), porId = {}; itens.forEach(x => porId[x.v] = x);
    const linha = x => `<button type="button" class="opc" data-v="${esc(x.v)}" role="option" aria-selected="${x.v === atual}">${op.icone ? op.icone(x.v) : ''}${op.icone ? `<span class="opc-t">${esc(x.t)}</span>` : esc(x.t)}${x.tag ? `<small>${esc(x.tag)}</small>` : ''}</button>`;
    const pinta = () => {
      const t = (q && q.value || '').trim().toLowerCase(), vis = itens.filter(x => !t || x.t.toLowerCase().includes(t)), rec = (op.recentes || []).filter(v => !t && porId[v]).map(v => porId[v]);
      corpo.innerHTML = (op.limpar && !t ? `<button type="button" class="opc" data-v="" role="option" aria-selected="${!atual}"><i style="font-style:normal;color:var(--muted)">${esc(op.limpar)}</i></button>` : '')
        + (rec.length ? `<div class="grupo">${esc(op.rotuloRecentes || 'Mais usados por você')}</div>${rec.map(linha).join('')}<div class="grupo">${op.rotuloTodos || 'Todos'}</div>` : '')
        + (vis.map(linha).join('') || `<div class="vazio">Nada com “${esc(t)}”.</div>`);
      corpo.querySelectorAll('[data-v]').forEach(b => b.onclick = () => { folhaFim = null; res(b.dataset.v); fecharFolha(); });
    };
    pinta();
    if (q) { q.oninput = pinta; setTimeout(() => q.focus({ preventScroll: true }), 280); }
    else { const a = corpo.querySelector('[aria-selected="true"]') || corpo.querySelector('[data-v]'); a && setTimeout(() => a.focus(), 280); }
  });
}
function aviso(msg, alerta) {
  const a = $('#aviso'); a.className = 'aviso on' + (alerta ? ' off' : '');
  a.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true">${alerta ? '<path d="M12 8v5M12 16v1"/><circle cx="12" cy="12" r="9"/>' : '<path d="M5 12l5 5 9-10"/>'}</svg><span>${esc(msg)}</span>`;
  clearTimeout(aviso.t); aviso.t = setTimeout(() => a.classList.remove('on'), alerta ? 4500 : 2600);
}

/* ---------- área visível (v22): teclado, barra do navegador e zoom ----------
   O app ocupa só o que está visível (visualViewport): com o teclado aberto, as janelas de escolha e a busca ficam acima dele
   e a barra de baixo some; ao fechar, tudo volta. Não mexe quando a pessoa está dando zoom com os dedos. */
function ajustaTela() {
  const vv = window.visualViewport, raiz = document.documentElement;
  if (!vv || Math.abs(vv.scale - 1) > 0.01) { raiz.style.removeProperty('--vvh'); raiz.style.removeProperty('--vvt'); raiz.classList.remove('kb'); return; }
  raiz.style.setProperty('--vvh', Math.round(vv.height) + 'px'); raiz.style.setProperty('--vvt', Math.round(vv.offsetTop) + 'px');
  const kb = window.innerHeight - vv.height > 140, ativo = document.activeElement;
  raiz.classList.toggle('kb', kb && !!ativo && /^(INPUT|TEXTAREA|SELECT)$/.test(ativo.tagName));
  if (kb && ativo && ativo.closest && ativo.closest('#corpo')) setTimeout(() => { try { ativo.scrollIntoView({ block: 'center' }); } catch (e) { } }, 60);
}
if (window.visualViewport) { visualViewport.addEventListener('resize', ajustaTela); visualViewport.addEventListener('scroll', ajustaTela); }
window.addEventListener('focusout', () => setTimeout(ajustaTela, 120));
window.addEventListener('orientationchange', () => setTimeout(ajustaTela, 300));
ajustaTela();

/* ================================================================== */
/* Início                                                               */
document.querySelectorAll('.abas [data-aba]').forEach(b => b.onclick = () => irAba(b.dataset.aba));
{ const m = $('#abaMais'); if (m) m.onclick = () => ($('.folha .mais-folha') ? fecharFolha() : folhaMais()); }
window.addEventListener('online', () => { ST.online = true; tela(); if (!tokenValido()) renovarLogin(); enviarFila(); atualizar(true); });
window.addEventListener('offline', () => { ST.online = false; tela(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && ST.sessao) { if (ST.online && !tokenValido()) renovarLogin(); enviarFila(); atualizar(true); } });
setInterval(() => { if (ST.fila.length && ST.online && !enviando) enviarFila(); }, 30000);

(async function iniciar() {
  const [sessao, dados, fila, recusados, rascunho, dre, drefiltro, drecache, docs, docoff] = await Promise.all(['sessao', 'dados', 'fila', 'recusados', 'rascunho', 'dre', 'drefiltro', 'drecache', 'docs', 'docoff'].map(k => BD.get(k)));
  DC.lista = Array.isArray(docs) ? docs : null; DC.off = docoff && typeof docoff === 'object' ? docoff : {};
  if (drecache && typeof drecache === 'object') Object.keys(drecache).forEach(k => { if (drecache[k] && drecache[k].per === k) DREC[k] = drecache[k]; });
  ST.sessao = sessao || null; ST.dados = dados || null; ST.dre = dre || null; ST.drefiltro = drefiltro || null; ST.fila = fila || []; ST.recusados = recusados || []; R = rascunho || null;
  ST.fila.forEach(o => { if (o.tentou === undefined) o.tentou = false; });
  if (ST.sessao && !ST.dados && ST.online && tokenValido()) $('#corpo').innerHTML = '<div class="carregando"><i></i></div>';
  tela();
  if (gis && ST.sessao && !tokenValido()) renovarLogin();
  if (tokenValido()) { await enviarFila(); if (!ST.fila.length) atualizar(true); }
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    // versão nova do app publicada: o celular troca sozinho (o rascunho e a fila ficam guardados)
    const tinha = !!navigator.serviceWorker.controller; let recarregou = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (!tinha || recarregou) return; recarregou = true; if (!$('.folha') && !enviando) location.reload(); });
    navigator.serviceWorker.register('sw.js').catch(() => { });
  }
})();
