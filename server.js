'use strict';
/*
 * Reinos de Brisa — servidor do online básico (para rodar no PC/celular do Oliver)
 * O servidor entrega o jogo como site em / e /jogo (jogo.html ao lado deste
 * arquivo): quem abre o link joga direto no navegador, sem baixar arquivo.
 * Presença, movimento, chat global, painel de moderador em /painel (com token),
 * Editor de Jogo em /editor (mesmo token: drops, preços, spawns e chefes
 * publicados em dados-editados.json e entregues ao jogo sem trocar o HTML)
 * e whitelist do Desenvolvedor. Inventário/equipamentos/moedas chegam no campo
 * "admin" e ficam SÓ no painel — nunca são repassados aos outros jogadores.
 * HTTP + WebSocket (RFC 6455) da biblioteca padrão do Node; única
 * dependência opcional é o driver "pg" do banco (reserva: API HTTP do Neon).
 * Não publica nada sozinho: só escuta na porta escolhida, onde você ligar.
 *
 * Contas de jogadores (usuário+senha com scrypt, captcha próprio,
 * personagem salvo no servidor), painel /painel e editor /editor
 * (mapa, monstros, itens, sprites, drops, preços, spawns, chefes).
 * Pronto para Render free: PORT do ambiente, bind 0.0.0.0,
 * /healthz, render.yaml. Persistência: com DATABASE_URL (Postgres
 * grátis do Neon, login com GitHub), contas/personagens, sessões,
 * config do editor, whitelist e histórico ficam no banco e sobrevivem
 * a redeploy/reinício do Render free (disco temporário). Sem
 * DATABASE_URL, continua em arquivo JSON local (dev/offline).
 *
 * Rodar: node server.js
 * Variáveis opcionais: PORT (padrão 8787), ADMIN_TOKEN (senha do painel;
 * sem ela, nasce um token novo a cada vez que liga, mostrado no terminal),
 * MAX_PLAYERS (padrão 100), DATABASE_URL (Postgres/Neon; nunca é
 * mostrada em log nem em resposta).
 */
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { criarSistemaMonstros } = require('./monstros.js');

const PORT = Number(process.env.PORT) || 8787;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || crypto.randomBytes(18).toString('hex');
const MAX_PLAYERS = Math.max(1, Number(process.env.MAX_PLAYERS) || 100);
const TURNSTILE_SECRET = process.env.TURNSTILE_SECRET || '';
const TURNSTILE_SITE_KEY = process.env.TURNSTILE_SITE_KEY || '';
const STARTED_AT = Date.now();
const DATABASE_URL = process.env.DATABASE_URL || '';

// ------------------------------------------------- banco (Postgres/Neon)
// Com DATABASE_URL: contas, sessões, config do editor, whitelist e
// histórico vão para o Postgres (tabelas criadas sozinhas na primeira
// subida; dados do arquivo local são migrados se o banco estiver
// vazio). Sem DATABASE_URL — ou se o banco não responder — o servidor
// continua em arquivo JSON, sem quebrar. A URL do banco nunca aparece
// em log nem em resposta. Driver: pacote "pg" quando instalado; sem
// ele, usa a API SQL-over-HTTP do próprio Neon (zero dependência),
// para o Render não depender do build instalar pacotes.
let db = null;        // { tipo: 'pg', pool } | { tipo: 'neon-http', endpoint }
let dbPronto = false; // true depois de conectar, criar tabelas e carregar
let dbFila = Promise.resolve();
function erroSemSegredo(err) {
  let msg = String((err && err.message) || err || 'erro desconhecido');
  if (DATABASE_URL) msg = msg.split(DATABASE_URL).join('[DATABASE_URL]');
  try {
    const u = new URL(DATABASE_URL);
    if (u.password) msg = msg.split(decodeURIComponent(u.password)).join('[senha]');
  } catch (_) {}
  return msg.slice(0, 300);
}
function criarDb() {
  let host = '';
  try { host = new URL(DATABASE_URL).hostname; } catch (_) {}
  try {
    const { Pool } = require('pg');
    const local = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    return { tipo: 'pg', pool: new Pool({
      connectionString: DATABASE_URL, max: 3,
      connectionTimeoutMillis: 10000, idleTimeoutMillis: 30000,
      ssl: local ? false : { rejectUnauthorized: false },
    }) };
  } catch (_) { /* sem o pacote pg: tenta a API HTTP do Neon */ }
  const endpoint = process.env.NEON_SQL_ENDPOINT ||
    (host.endsWith('.neon.tech') ? 'https://api.' + host.split('.').slice(1).join('.') + '/sql' : '');
  if (!endpoint) throw new Error('driver pg não instalado e DATABASE_URL não é do Neon');
  return { tipo: 'neon-http', endpoint };
}
async function dbQuery(text, params = []) {
  if (db.tipo === 'pg') return (await db.pool.query(text, params)).rows;
  const r = await fetch(db.endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Neon-Connection-String': DATABASE_URL },
    body: JSON.stringify({ query: text, params }),
    signal: AbortSignal.timeout(20000),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error('Neon HTTP ' + r.status + (j && j.message ? ': ' + j.message : ''));
  return (j && j.rows) || [];
}
// Lote transacional: ou grava tudo, ou nada (concorrência básica:
// escritas passam por uma fila, uma de cada vez, nesta instância).
async function dbBatch(queries) {
  if (!queries.length) return;
  if (db.tipo === 'pg') {
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      for (const q of queries) await client.query(q.text, q.params);
      await client.query('COMMIT');
    } catch (e) {
      try { await client.query('ROLLBACK'); } catch (_) {}
      throw e;
    } finally { client.release(); }
    return;
  }
  const r = await fetch(db.endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Neon-Connection-String': DATABASE_URL },
    body: JSON.stringify({ queries: queries.map((q) => ({ query: q.text, params: q.params })) }),
    signal: AbortSignal.timeout(30000),
  });
  if (!r.ok) {
    const j = await r.json().catch(() => null);
    throw new Error('Neon HTTP ' + r.status + (j && j.message ? ': ' + j.message : ''));
  }
}
function dbEnfileirar(montarQueries, rotulo) {
  if (!db || !dbPronto) return;
  dbFila = dbFila
    .then(() => dbBatch(montarQueries()))
    .catch((e) => console.log('banco: erro ao gravar ' + rotulo + ':', erroSemSegredo(e)));
}
const jsonbParam = (v) => (v == null ? null : JSON.stringify(v));
const jsonbValor = (v) => {
  if (v == null) return null;
  if (typeof v === 'string') { try { return JSON.parse(v); } catch (_) { return null; } }
  return v;
};
function queriesDados() {
  const qs = [
    { text: 'DELETE FROM reinos_sessoes', params: [] },
    { text: 'DELETE FROM reinos_contas', params: [] },
    { text: 'DELETE FROM reinos_historico', params: [] },
  ];
  for (const [u, c] of Object.entries(dados.contas))
    qs.push({ text: 'INSERT INTO reinos_contas (usuario, usuario_exibicao, salt, hash, personagem_nome, save, criado_em, ultimo_login, atualizado_em) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9)',
      params: [u, c.usuario || u, c.salt || '', c.hash || '', c.personagemNome || u,
        jsonbParam(c.save), c.criadoEm || null, c.ultimoLogin || null, c.atualizadoEm || null] });
  for (const [h, s] of Object.entries(dados.sessoes))
    qs.push({ text: 'INSERT INTO reinos_sessoes (hash, usuario, criada_em, expira) VALUES ($1,$2,$3,$4)',
      params: [h, s.usuario, s.criadaEm || null, s.expira || null] });
  for (const h of [...dados.historico].reverse())
    qs.push({ text: 'INSERT INTO reinos_historico (em, acao, detalhe) VALUES ($1,$2,$3)',
      params: [h.em || '', h.acao || '', h.detalhe || ''] });
  return qs;
}
function queriesConfig() {
  if (!configPublicada) return [{ text: 'DELETE FROM reinos_config', params: [] }];
  return [{ text: 'INSERT INTO reinos_config (id, valor) VALUES (1, $1::jsonb) ON CONFLICT (id) DO UPDATE SET valor = EXCLUDED.valor',
    params: [JSON.stringify(configPublicada)] }];
}
function queriesWhitelist() {
  const qs = [{ text: 'DELETE FROM reinos_whitelist', params: [] }];
  whitelist.forEach((nome, i) =>
    qs.push({ text: 'INSERT INTO reinos_whitelist (pos, nome) VALUES ($1,$2)', params: [i, nome] }));
  return qs;
}
async function iniciarBanco() {
  if (!DATABASE_URL) {
    console.log('Persistência: arquivo JSON local (sem DATABASE_URL).');
    return;
  }
  try {
    db = criarDb();
    await dbBatch([
      { text: 'CREATE TABLE IF NOT EXISTS reinos_contas (usuario TEXT PRIMARY KEY, usuario_exibicao TEXT, salt TEXT, hash TEXT, personagem_nome TEXT, save JSONB, criado_em BIGINT, ultimo_login BIGINT, atualizado_em BIGINT)', params: [] },
      { text: 'CREATE TABLE IF NOT EXISTS reinos_sessoes (hash TEXT PRIMARY KEY, usuario TEXT, criada_em BIGINT, expira BIGINT)', params: [] },
      { text: 'CREATE TABLE IF NOT EXISTS reinos_historico (id BIGSERIAL PRIMARY KEY, em TEXT, acao TEXT, detalhe TEXT)', params: [] },
      { text: 'CREATE TABLE IF NOT EXISTS reinos_config (id INT PRIMARY KEY, valor JSONB)', params: [] },
      { text: 'CREATE TABLE IF NOT EXISTS reinos_whitelist (pos INT PRIMARY KEY, nome TEXT)', params: [] },
    ]);
    const [contas, sessoes, historico, config, wl] = await Promise.all([
      dbQuery('SELECT usuario, usuario_exibicao, salt, hash, personagem_nome, save, criado_em, ultimo_login, atualizado_em FROM reinos_contas'),
      dbQuery('SELECT hash, usuario, criada_em, expira FROM reinos_sessoes'),
      dbQuery('SELECT em, acao, detalhe FROM reinos_historico ORDER BY id DESC LIMIT 200'),
      dbQuery('SELECT valor FROM reinos_config WHERE id = 1'),
      dbQuery('SELECT nome FROM reinos_whitelist ORDER BY pos'),
    ]);
    const bancoVazio = !contas.length && !config.length && !wl.length;
    if (bancoVazio) {
      // Primeira vez: migra o que houver nos arquivos locais.
      dbPronto = true;
      await dbBatch([...queriesDados(), ...queriesConfig(), ...queriesWhitelist()]);
      console.log('Persistência: Postgres conectado (' + db.tipo + '), tabelas criadas e dados do arquivo migrados.');
      return;
    }
    dados = { contas: {}, sessoes: {}, historico: historico.map((h) => ({ em: h.em, acao: h.acao, detalhe: h.detalhe })) };
    for (const c of contas)
      dados.contas[c.usuario] = { usuario: c.usuario_exibicao || c.usuario, salt: c.salt, hash: c.hash,
        personagemNome: c.personagem_nome, save: jsonbValor(c.save),
        criadoEm: c.criado_em == null ? null : Number(c.criado_em),
        ultimoLogin: c.ultimo_login == null ? null : Number(c.ultimo_login),
        atualizadoEm: c.atualizado_em == null ? null : Number(c.atualizado_em) };
    for (const s of sessoes)
      dados.sessoes[s.hash] = { usuario: s.usuario,
        criadaEm: s.criada_em == null ? null : Number(s.criada_em),
        expira: s.expira == null ? null : Number(s.expira) };
    configPublicada = config.length ? jsonbValor(config[0].valor) : null;
    if (wl.length) whitelist = wl.map((r) => String(r.nome));
    garantirDonoWhitelist();
    dbPronto = true;
    console.log('Persistência: Postgres conectado (' + db.tipo + '), ' +
      Object.keys(dados.contas).length + ' conta(s) carregada(s) do banco.');
  } catch (e) {
    db = null; dbPronto = false;
    console.log('Persistência: banco não respondeu (' + erroSemSegredo(e) +
      '); seguindo em arquivo JSON local nesta subida.');
  }
}

const LIMITS = {
  nameMax: 24,
  areaMax: 60,
  chatMax: 240,
  announceMax: 300,
  levelMin: 1,
  levelMax: 999999,
  hpMax: 999999999,
  floorMin: -4,
  floorMax: 0,
  coordMin: -5000,
  coordMax: 60000,
  payloadMax: 256 * 1024, // maior mensagem WebSocket aceita (inventário do painel)
  movePerSecond: 25, // cliente envia ~10/s; acima disso é descartado
  chatMinIntervalMs: 700,
  chatPerMinute: 20,
  messagesPerSecond: 60,
  pingTimeoutMs: 45000, // sem ping/mensagem por esse tempo = desconecta
  updateThrottleMs: 100, // agrupa player_update (máx. 10/s por jogador)
};

const CLASSES = { guerreiro: 'Guerreiro', arqueiro: 'Arqueiro', mago: 'Mago' };
function classeId(v) {
  const k = String(v || '').toLowerCase();
  return CLASSES[k] ? k : 'guerreiro';
}
// Whitelist do Desenvolvedor: gerenciável no painel, salva em whitelist.json
const WL_FILE = path.join(__dirname, 'whitelist.json');
let whitelist = ['Oliver'];
try { const w = JSON.parse(fs.readFileSync(WL_FILE, 'utf8')); if (Array.isArray(w.names)) whitelist = w.names.map(String); } catch (_) {}
const saveWhitelist = () => {
  if (db && dbPronto) { dbEnfileirar(queriesWhitelist, 'whitelist'); return; }
  try { fs.writeFileSync(WL_FILE, JSON.stringify({ names: whitelist }, null, 2)); } catch (_) {}
};
// Conta do dono: login "Oliver" (maiúsculas/espaços não importam).
// O nome de personagem Oliver é reservado só para essa conta, e ela
// tem ADM/Desenvolvedor sempre — o servidor decide, não o cliente.
const DONO_USUARIO = 'oliver';
const normalizarNome = (n) => String(n || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .trim().replace(/\s+/g, ' ').toLowerCase();
const nomeReservadoDono = (n) => normalizarNome(n) === DONO_USUARIO;
const ehDono = (usuario) => normalizarNome(usuario) === DONO_USUARIO;
function garantirDonoWhitelist() {
  if (!whitelist.some((n) => nomeReservadoDono(n))) whitelist.unshift('Oliver');
}
garantirDonoWhitelist();
// Desenvolvedor: dono sempre; demais só se o personagem estiver na
// whitelist E a conexão estiver logada na conta dona daquele personagem
// (sem login, ninguém ganha Desenvolvedor só usando um nome).
const devAllowed = (name, usuario) => ehDono(usuario) ||
  (!!usuario && whitelist.some((n) => normalizarNome(n) === normalizarNome(name)));

// Configuração do Editor de Jogo: publicada em /editor, guardada em
// dados-editados.json e entregue ao jogo (GET /api/config + welcome +
// broadcast ao publicar). Sem arquivo, valem os padrões do jogo.
const CONFIG_FILE = path.join(__dirname, 'dados-editados.json');
let configPublicada = null;
try {
  const c = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  if (c && typeof c === 'object' && c.ajustes && typeof c.ajustes === 'object')
    configPublicada = c;
} catch (_) {}
function validarConfig(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
  const a = c.ajustes;
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
  if (a.drops != null && (typeof a.drops !== 'object' || Array.isArray(a.drops))) return null;
  if (a.precos != null && (typeof a.precos !== 'object' || Array.isArray(a.precos))) return null;
  if (a.spawns != null && !Array.isArray(a.spawns)) return null;
  if (a.chefes != null && !Array.isArray(a.chefes)) return null;
  for (const k of ['monstros', 'itens', 'sprites'])
    if (a[k] != null && (typeof a[k] !== 'object' || Array.isArray(a[k]))) return null;
  if (a.itensNovos != null && !Array.isArray(a.itensNovos)) return null;
  if (a.mapa != null && !Array.isArray(a.mapa)) return null;
  // sprites: só PNG em data URL, com teto de tamanho (valida a assinatura)
  const spritesLimpos = {};
  for (const [chave, valor] of Object.entries(a.sprites || {}).slice(0, 200)) {
    if (typeof valor !== 'string') continue;
    const m = valor.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
    if (!m || m[1].length > 700000) return null;
    const buf = Buffer.from(m[1].slice(0, 64), 'base64');
    if (buf.length < 8 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return null;
    spritesLimpos[sanitizeText(chave, 90)] = valor;
  }
  // Biblioteca de sprites do editor (folha do Oliver + recortes): fica
  // guardada na config/banco/backup, mas NÃO vai para o jogo/jogadores
  // (configParaJogo tira) — só o recorte atribuído entra em sprites.
  const pngDataUrlOk = (valor, max) => {
    if (typeof valor !== 'string') return false;
    const m = valor.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
    if (!m || m[1].length > max) return false;
    const buf = Buffer.from(m[1].slice(0, 64), 'base64');
    return buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  };
  const bib = (a.bibliotecaSprites && typeof a.bibliotecaSprites === 'object' && !Array.isArray(a.bibliotecaSprites))
    ? a.bibliotecaSprites : {};
  const folhasLimpas = [];
  for (const f of (Array.isArray(bib.folhas) ? bib.folhas : []).slice(0, 6)) {
    if (!f || typeof f !== 'object') continue;
    const origem = f.origem === 'padrao' ? 'padrao' : 'envio';
    if (origem === 'envio' && !pngDataUrlOk(f.dataUrl, 3200000)) return null;
    folhasLimpas.push({ id: sanitizeText(String(f.id || ''), 60) || 'folha',
      nome: sanitizeText(String(f.nome || 'Folha'), 80), origem,
      ...(origem === 'envio' ? { dataUrl: f.dataUrl } : {}),
      largura: Math.min(8192, Math.max(0, Math.round(Number(f.largura) || 0))),
      altura: Math.min(8192, Math.max(0, Math.round(Number(f.altura) || 0))) });
  }
  const recortesLimpos = [];
  for (const r of (Array.isArray(bib.recortes) ? bib.recortes : []).slice(0, 300)) {
    if (!r || typeof r !== 'object' || !pngDataUrlOk(r.dataUrl, 700000)) return null;
    recortesLimpos.push({ id: sanitizeText(String(r.id || ''), 60) || 'recorte',
      nome: sanitizeText(String(r.nome || 'Recorte'), 80), dataUrl: r.dataUrl,
      folhaId: sanitizeText(String(r.folhaId || ''), 60),
      x: Math.min(8192, Math.max(0, Math.round(Number(r.x) || 0))),
      y: Math.min(8192, Math.max(0, Math.round(Number(r.y) || 0))),
      w: Math.min(2048, Math.max(1, Math.round(Number(r.w) || 1))),
      h: Math.min(2048, Math.max(1, Math.round(Number(r.h) || 1))) });
  }
  const bibliotecaLimpa = { folhas: folhasLimpas, recortes: recortesLimpos };
  // HUD do jogo (aba 🎛️ HUD do editor): só números/faixas e
  // mostrar/ocultar — vai para os jogadores via configParaJogo.
  const hudBruto = (a.hud && typeof a.hud === 'object' && !Array.isArray(a.hud)) ? a.hud : null;
  const numFaixa = (v, min, max, padrao) => {
    const n = Number(v);
    return isFinite(n) ? Math.min(max, Math.max(min, n)) : padrao;
  };
  const hudLimpa = hudBruto ? {
    escala: Math.round(numFaixa(hudBruto.escala, 50, 150, 100)),
    painelPos: ['esquerda', 'centro', 'direita'].includes(hudBruto.painelPos) ? hudBruto.painelPos : 'esquerda',
    painelLargura: Math.round(numFaixa(hudBruto.painelLargura, 130, 340, 198)),
    mostrarNome: hudBruto.mostrarNome !== false,
    mostrarLevel: hudBruto.mostrarLevel !== false,
    mostrarMoedas: hudBruto.mostrarMoedas !== false,
    mostrarArea: hudBruto.mostrarArea !== false,
    mostrarMinimapa: hudBruto.mostrarMinimapa !== false,
    mostrarLog: hudBruto.mostrarLog !== false,
    mostrarSlots: hudBruto.mostrarSlots !== false,
    minimapaTam: Math.round(numFaixa(hudBruto.minimapaTam, 40, 180, 64)),
    slotsTam: Math.round(numFaixa(hudBruto.slotsTam, 50, 150, 100)),
    opacidade: Math.round(numFaixa(hudBruto.opacidade, 20, 100, 78)),
    areaSeg: Math.round(numFaixa(hudBruto.areaSeg, 0, 60, 4.5) * 2) / 2,
    logSeg: Math.round(numFaixa(hudBruto.logSeg, 1, 30, 3.8) * 2) / 2,
    fonteNum: Math.round(numFaixa(hudBruto.fonteNum, 60, 180, 100)),
  } : null;

  // Mapas importados do Tiled (.tmx) pelo editor: um por andar, já
  // encaixados em 1000x1000, camadas em RLE base64 (pares varint
  // quantidade/valor, mesmo formato do MAPAS_DADOS do jogo).
  const rleMapaOk = (valor, maxValor) => {
    if (typeof valor !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(valor) || valor.length > 2800000) return false;
    try {
      const bruto = Buffer.from(valor, 'base64');
      let i = 0, pos = 0;
      const lerVarint = () => { let v = 0, d = 0, b;
        do { if (i >= bruto.length || d > 28) throw 0; b = bruto[i++]; v |= (b & 127) << d; d += 7; } while (b & 128);
        return v >>> 0; };
      while (pos < 1000000) {
        const qtd = lerVarint(), v = lerVarint();
        if (!qtd || v > maxValor) return false;
        pos += qtd;
      }
      return pos === 1000000 && i === bruto.length;
    } catch (_) { return false; }
  };
  const limparPinturas = (lista) => (Array.isArray(lista) ? lista : []).slice(0, 60000).map((c) => {
    if (!c || typeof c !== 'object') return null;
    const x = Math.round(Number(c.x)), y = Math.round(Number(c.y));
    if (!(x >= 0 && x < 1000 && y >= 0 && y < 1000)) return null;
    return { mapa: ['superficie','andar1','andar2','andar3','andar4'].includes(c.mapa) ? c.mapa : 'superficie',
      x, y, terreno: Math.min(112, Math.max(0, Math.round(Number(c.terreno) || 0))),
      detalhe: Math.min(112, Math.max(0, Math.round(Number(c.detalhe) || 0))),
      colisao: Math.min(2, Math.max(0, Math.round(Number(c.colisao) || 0))) };
  }).filter(Boolean);
  const limparMapaTiled = (m, comPinturas) => {
    if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
    if (!rleMapaOk(m.terreno, 112) || !rleMapaOk(m.detalhe, 112) || !rleMapaOk(m.colisao, 2)) return null;
    const marcadores = (Array.isArray(m.marcadores) ? m.marcadores : []).slice(0, 5000).map((o) => {
      if (!o || typeof o !== 'object') return null;
      const x = Math.round(Number(o.x)), y = Math.round(Number(o.y));
      if (!(x >= 0 && x < 1000 && y >= 0 && y < 1000)) return null;
      return { x, y, gid: Math.min(100000, Math.max(0, Math.round(Number(o.gid) || 0))),
        nome: sanitizeText(String(o.nome || ''), 60) };
    }).filter(Boolean);
    const areas = (Array.isArray(m.areas) ? m.areas : []).slice(0, 500).map((o) => {
      if (!o || typeof o !== 'object') return null;
      return { nome: sanitizeText(String(o.nome || ''), 80), tipo: sanitizeText(String(o.tipo || ''), 60),
        x: Math.min(1000, Math.max(0, Math.round(Number(o.x) || 0))),
        y: Math.min(1000, Math.max(0, Math.round(Number(o.y) || 0))),
        largura: Math.min(1000, Math.max(0, Math.round(Number(o.largura) || 0))),
        altura: Math.min(1000, Math.max(0, Math.round(Number(o.altura) || 0))) };
    }).filter(Boolean);
    return { nome: sanitizeText(String(m.nome || 'mapa.tmx'), 100),
      largura: Math.min(10000, Math.max(1, Math.round(Number(m.largura) || 1000))),
      altura: Math.min(10000, Math.max(1, Math.round(Number(m.altura) || 1000))),
      origemX: Math.min(1000, Math.max(-1000, Math.round(Number(m.origemX) || 0))),
      origemY: Math.min(1000, Math.max(-1000, Math.round(Number(m.origemY) || 0))),
      encaixeX: Math.min(1000, Math.max(-1000, Math.round(Number(m.encaixeX ?? m.origemX) || 0))),
      encaixeY: Math.min(1000, Math.max(-1000, Math.round(Number(m.encaixeY ?? m.origemY) || 0))),
      modo: m.modo === 'colar' ? 'colar' : 'substituir',
      ...(comPinturas ? { pinturasAnterior: limparPinturas(m.pinturasAnterior) } : {}),
      importadoEm: sanitizeText(String(m.importadoEm || ''), 40),
      terreno: m.terreno, detalhe: m.detalhe, colisao: m.colisao, marcadores, areas };
  };
  const limparMapasTiled = (obj) => {
    const out = {};
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
    for (const id of ['superficie','andar1','andar2','andar3','andar4']) {
      if (obj[id] == null) continue;
      const m = limparMapaTiled(obj[id]);
      if (!m) return null;
      out[id] = m;
    }
    return out;
  };
  const mapasTiledLimpos = limparMapasTiled(a.mapasTiled);
  if (!mapasTiledLimpos) return null;
  // Anterior de cada andar (para desfazer no editor): fica na config/
  // banco/backup, mas NÃO vai para os jogadores (configParaJogo tira).
  const mapasTiledAnteriorLimpos = {};
  if (a.mapasTiledAnterior && typeof a.mapasTiledAnterior === 'object' && !Array.isArray(a.mapasTiledAnterior)) {
    for (const id of ['superficie','andar1','andar2','andar3','andar4']) {
      const v = a.mapasTiledAnterior[id];
      if (v == null) continue;
      if (v === 'original') { mapasTiledAnteriorLimpos[id] = 'original'; continue; }
      if (v && v.original) {
        mapasTiledAnteriorLimpos[id] = { original: true,
          pinturasAnterior: limparPinturas(v.pinturasAnterior) };
        continue;
      }
      const m = limparMapaTiled(v, true);
      if (!m) return null;
      mapasTiledAnteriorLimpos[id] = m;
    }
  }
  const mapaLimpo = (Array.isArray(a.mapa) ? a.mapa : []).slice(0, 60000).map((c) => {
    if (!c || typeof c !== 'object') return null;
    const mapa = ['superficie','andar1','andar2','andar3','andar4'].includes(c.mapa) ? c.mapa : null;
    const x = Math.round(Number(c.x)), y = Math.round(Number(c.y));
    if (!mapa || !(x >= 0 && x < 1000 && y >= 0 && y < 1000)) return null;
    return { mapa, x, y,
      terreno: Math.min(112, Math.max(0, Math.round(Number(c.terreno) || 0))),
      detalhe: Math.min(112, Math.max(0, Math.round(Number(c.detalhe) || 0))),
      colisao: Math.min(2, Math.max(0, Math.round(Number(c.colisao) || 0))) };
  }).filter(Boolean);
  const limpa = {
    formato: 'editor-jogo-config', versao: 1,
    projeto: sanitizeText(c.projeto || 'reinos-de-brisa', 60),
    nomeProjeto: sanitizeText(c.nomeProjeto || 'Reinos de Brisa', 80),
    atualizadoEm: new Date().toISOString(),
    ajustes: {
      drops: a.drops || {}, precos: a.precos || {},
      spawns: Array.isArray(a.spawns) ? a.spawns.slice(0, 600) : null,
      chefes: Array.isArray(a.chefes) ? a.chefes.slice(0, 200) : null,
      monstros: a.monstros || {}, itens: a.itens || {},
      itensNovos: Array.isArray(a.itensNovos) ? a.itensNovos.slice(0, 300) : [],
      mapa: mapaLimpo, mapasTiled: mapasTiledLimpos, mapasTiledAnterior: mapasTiledAnteriorLimpos,
      sprites: spritesLimpos, bibliotecaSprites: bibliotecaLimpa,
      ...(hudLimpa ? { hud: hudLimpa } : {}),
    },
  };
  if (JSON.stringify(limpa).length > 40000000) return null;
  return limpa;
}
// O que o jogo e os jogadores recebem: sem a biblioteca de sprites
// (folha/recortes são só do editor do dono).
function configParaJogo() {
  if (!configPublicada) return null;
  const copia = JSON.parse(JSON.stringify(configPublicada));
  if (copia.ajustes) { delete copia.ajustes.bibliotecaSprites; delete copia.ajustes.mapasTiledAnterior; }
  return copia;
}
function salvarConfig() {
  if (db && dbPronto) { dbEnfileirar(queriesConfig, 'config do editor'); return true; }
  try {
    if (configPublicada) {
      const tmp = CONFIG_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(configPublicada, null, 2));
      fs.renameSync(tmp, CONFIG_FILE);
    } else if (fs.existsSync(CONFIG_FILE)) fs.unlinkSync(CONFIG_FILE);
    return true;
  } catch (_) { return false; }
}

/** @type {Map<string, object>} id -> conexão/jogador */
const players = new Map();
let nextId = 1;

// ---------------------------------------------------------------- utilidades
function sanitizeText(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001F\u007F]/g, ' ') // caracteres de controle
    .replace(/[<>]/g, '') // evita injeção de HTML nos painéis
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// Inventário/equipamentos/moedas: guardados só para o painel do dono.
function cleanAdmin(a) {
  a = a && typeof a === 'object' ? a : {};
  const arr = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);
  return {
    coins: Math.max(0, Math.floor(clampNumber(a.coins, 0, 1e12, 0))),
    mana: Math.round(clampNumber(a.mana, 0, LIMITS.hpMax, 0)),
    maxMana: Math.max(1, Math.round(clampNumber(a.maxMana, 1, LIMITS.hpMax, 1))),
    equipment: arr(a.equipment, 30).map((i) => sanitizeText(i, 90)).filter(Boolean),
    inventory: arr(a.inventory, 300).map((i) =>
      i && typeof i === 'object'
        ? { name: sanitizeText(i.name, 90), qty: Math.max(1, Math.floor(clampNumber(i.qty, 1, 1e9, 1))) }
        : { name: sanitizeText(i, 90), qty: 1 }).filter((i) => i.name),
    // Monstros do andar do jogador (simulação local dele): só para o
    // mapa ao vivo do painel, nunca repassados aos outros jogadores.
    monstros: arr(a.monstros, 250).map((m) => (m && typeof m === 'object' ? {
      tipo: sanitizeText(m.tipo, 40),
      nivel: Math.round(clampNumber(m.nivel, 1, 999999, 1)),
      x: Math.round(clampNumber(m.x, 0, 10000, 0)),
      y: Math.round(clampNumber(m.y, 0, 10000, 0)),
      hp: Math.round(clampNumber(m.hp, 0, LIMITS.hpMax, 0)),
      maxHp: Math.max(1, Math.round(clampNumber(m.maxHp, 1, LIMITS.hpMax, 1))),
      chefe: m.chefe === true,
    } : null)).filter((m) => m && m.tipo),
  };
}
function publicPlayer(p) {
  return {
    id: p.id,
    name: p.name,
    class: p.class,
    level: p.level,
    floor: p.floor,
    area: p.area,
    x: Math.round(p.x),
    y: Math.round(p.y),
    hp: Math.round(p.hp),
    maxHp: Math.round(p.maxHp),
    dir: p.dir,
    moving: p.moving,
    admin: !!p.adminConta,
    onlineSince: p.onlineSince,
  };
}

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

// ------------------------------------------------------------- WebSocket
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function wsAcceptKey(key) {
  return crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
}

function encodeFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | opcode; // FIN + opcode
  return Buffer.concat([header, data]);
}

function sendRaw(conn, opcode, payload) {
  if (conn.closed) return;
  try {
    conn.socket.write(encodeFrame(opcode, payload));
  } catch {
    closeConnection(conn);
  }
}

function sendJson(conn, obj) {
  sendRaw(conn, 0x1, JSON.stringify(obj));
}

function broadcast(obj, exceptId) {
  const frame = encodeFrame(0x1, JSON.stringify(obj));
  for (const p of players.values()) {
    if (p.id === exceptId || p.closed) continue;
    try {
      p.socket.write(frame);
    } catch {
      closeConnection(p);
    }
  }
}

// Monstros compartilhados: o servidor é o dono dos spawns/IA/combate;
// todos os jogadores veem os mesmos monstros (ver monstros.js).
const sistemaMonstros = criarSistemaMonstros({
  players, sendJson,
  getConfig: () => configPublicada,
  log,
  jogoHtml: path.join(__dirname, 'jogo.html'),
});

function closeConnection(conn, code = 1000, reason = '') {
  if (conn.closed) return;
  conn.closed = true;
  if (conn.updateTimer) clearTimeout(conn.updateTimer);
  try {
    const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
    payload.writeUInt16BE(code, 0);
    payload.write(reason, 2, 'utf8');
    conn.socket.write(encodeFrame(0x8, payload));
  } catch { /* socket já morto */ }
  try { conn.socket.end(); } catch { /* idem */ }
  if (conn.joined && players.get(conn.id) === conn) {
    players.delete(conn.id);
    log(`saiu: ${conn.name} (${players.size} online)`);
    broadcast({ type: 'player_leave', id: conn.id });
  }
}

// Parser incremental de frames (cliente sempre mascara, RFC 6455 §5.3)
function handleSocketData(conn, chunk) {
  conn.buffer = conn.buffer.length ? Buffer.concat([conn.buffer, chunk]) : chunk;
  for (;;) {
    const buf = conn.buffer;
    if (buf.length < 2) return;
    const fin = (buf[0] & 0x80) !== 0;
    const opcode = buf[0] & 0x0f;
    const masked = (buf[1] & 0x80) !== 0;
    let len = buf[1] & 0x7f;
    let offset = 2;
    if (len === 126) {
      if (buf.length < offset + 2) return;
      len = buf.readUInt16BE(offset);
      offset += 2;
    } else if (len === 127) {
      if (buf.length < offset + 8) return;
      const big = buf.readBigUInt64BE(offset);
      offset += 8;
      if (big > BigInt(LIMITS.payloadMax)) return closeConnection(conn, 1009, 'mensagem grande demais');
      len = Number(big);
    }
    if (len > LIMITS.payloadMax) return closeConnection(conn, 1009, 'mensagem grande demais');
    let mask = null;
    if (masked) {
      if (buf.length < offset + 4) return;
      mask = buf.subarray(offset, offset + 4);
      offset += 4;
    }
    if (buf.length < offset + len) return; // frame incompleto, espera mais
    let payload = buf.subarray(offset, offset + len);
    conn.buffer = buf.subarray(offset + len);
    if (mask) {
      payload = Buffer.from(payload);
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
    }

    if (opcode === 0x8) return closeConnection(conn); // close
    if (opcode === 0x9) { sendRaw(conn, 0xa, payload); continue; } // ping -> pong
    if (opcode === 0xa) { conn.lastSeen = Date.now(); continue; } // pong
    if (opcode === 0x1 || opcode === 0x0) {
      // texto (com suporte a fragmentação)
      conn.fragments.push(payload);
      if (!fin) continue;
      const full = Buffer.concat(conn.fragments);
      conn.fragments = [];
      if (full.length > LIMITS.payloadMax) return closeConnection(conn, 1009, 'mensagem grande demais');
      onTextMessage(conn, full.toString('utf8'));
      if (conn.closed) return;
      continue;
    }
    // opcode binário/desconhecido: ignora
  }
}

// ------------------------------------------------------- regras do jogo
function rateOk(conn, kind) {
  const now = Date.now();
  if (kind === 'move') {
    conn.moveTimes = conn.moveTimes.filter((t) => now - t < 1000);
    if (conn.moveTimes.length >= LIMITS.movePerSecond) return false;
    conn.moveTimes.push(now);
    return true;
  }
  if (kind === 'chat') {
    if (now - conn.lastChatAt < LIMITS.chatMinIntervalMs) return false;
    conn.chatTimes = conn.chatTimes.filter((t) => now - t < 60000);
    if (conn.chatTimes.length >= LIMITS.chatPerMinute) return false;
    conn.chatTimes.push(now);
    conn.lastChatAt = now;
    return true;
  }
  conn.msgTimes = conn.msgTimes.filter((t) => now - t < 1000);
  if (conn.msgTimes.length >= LIMITS.messagesPerSecond) return false;
  conn.msgTimes.push(now);
  return true;
}

function scheduleUpdateBroadcast(conn) {
  if (conn.updateTimer) return; // já tem um agendado; ele leva o estado mais novo
  conn.updateTimer = setTimeout(() => {
    conn.updateTimer = null;
    if (!conn.closed && conn.joined) {
      broadcast({ type: 'player_update', player: publicPlayer(conn) }, conn.id);
    }
  }, LIMITS.updateThrottleMs);
}

function onTextMessage(conn, text) {
  conn.lastSeen = Date.now();
  if (!rateOk(conn, 'msg')) return;
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    return; // JSON inválido: ignora
  }
  if (!msg || typeof msg.type !== 'string') return;

  if (msg.type === 'ping') return; // lastSeen já atualizado

  if (msg.type === 'join') {
    if (conn.joined) return;
    if (players.size >= MAX_PLAYERS) {
      sendJson(conn, { type: 'announce', text: 'Servidor cheio no momento. Tente de novo em instantes.' });
      return closeConnection(conn, 1013, 'servidor cheio');
    }
    let name = sanitizeText(msg.name, LIMITS.nameMax) || 'Jogador';
    conn.usuario = null;
    if (msg.token) {
      const hash = crypto.createHash('sha256').update(String(msg.token)).digest('hex');
      const sessao = dados.sessoes[hash];
      const conta = sessao && sessao.expira >= Date.now() ? dados.contas[sessao.usuario] : null;
      if (conta) { conn.usuario = sessao.usuario; name = conta.personagemNome; }
    }
    if (nomeReservadoDono(name) && !ehDono(conn.usuario)) {
      sendJson(conn, { type: 'announce', text: 'O nome Oliver é reservado para o dono do servidor. Entre com outra conta/personagem.' });
      return closeConnection(conn, 1008, 'nome reservado');
    }
    conn.name = name;
    conn.adminConta = ehDono(conn.usuario);
    // Logado com save: a classe exibida é a do save da conta (a troca
    // de classe é só ADM e já foi validada ao salvar).
    const saveConta = conn.usuario && dados.contas[conn.usuario]
      ? dados.contas[conn.usuario].save : null;
    conn.class = saveConta && saveConta.classe
      ? classeId(saveConta.classe) : classeId(msg.class);
    conn.level = Math.round(clampNumber(msg.level, LIMITS.levelMin, LIMITS.levelMax, 1));
    conn.floor = Math.round(clampNumber(msg.floor, LIMITS.floorMin, LIMITS.floorMax, 0));
    conn.area = sanitizeText(msg.area, LIMITS.areaMax) || 'Reinos de Brisa';
    conn.x = clampNumber(msg.x, LIMITS.coordMin, LIMITS.coordMax, 0);
    conn.y = clampNumber(msg.y, LIMITS.coordMin, LIMITS.coordMax, 0);
    conn.maxHp = clampNumber(msg.maxHp, 1, LIMITS.hpMax, 100);
    conn.hp = clampNumber(msg.hp, 0, conn.maxHp, conn.maxHp);
    conn.dir = clampNumber(msg.dir, -7, 7, 0);
    conn.admin = cleanAdmin(msg.admin);
    conn.moving = false;
    conn.onlineSince = Date.now();
    conn.joined = true;
    players.set(conn.id, conn);
    sendJson(conn, {
      type: 'welcome',
      id: conn.id,
      devAllowed: devAllowed(conn.name, conn.usuario),
      admin: ehDono(conn.usuario),
      config: configParaJogo(),
      monstrosCompartilhados: sistemaMonstros.ativo,
      players: [...players.values()].map(publicPlayer),
    });
    sistemaMonstros.enviarSnapshot(conn);
    broadcast({ type: 'player_join', player: publicPlayer(conn) }, conn.id);
    log(`entrou: ${conn.name} (${CLASSES[conn.class]} Lv.${conn.level}) em ${conn.area} (${players.size} online)`);
    return;
  }

  if (!conn.joined) return; // move/chat só depois do join

  if (msg.type === 'move') {
    // O estado é sempre atualizado (para a posição final nunca ficar velha);
    // a retransmissão é agrupada por scheduleUpdateBroadcast (máx. 10/s),
    // e o limite geral de mensagens/segundo segura floods.
    const andarAntes = conn.floor;
    conn.x = clampNumber(msg.x, LIMITS.coordMin, LIMITS.coordMax, conn.x);
    conn.y = clampNumber(msg.y, LIMITS.coordMin, LIMITS.coordMax, conn.y);
    conn.floor = Math.round(clampNumber(msg.floor, LIMITS.floorMin, LIMITS.floorMax, conn.floor));
    if (conn.floor !== andarAntes) sistemaMonstros.enviarSnapshot(conn);
    const area = sanitizeText(msg.area, LIMITS.areaMax);
    if (area) conn.area = area;
    if (msg.dir !== undefined) conn.dir = clampNumber(msg.dir, -7, 7, conn.dir);
    conn.moving = msg.moving === true;
    if (msg.hp !== undefined) conn.hp = clampNumber(msg.hp, 0, conn.maxHp, conn.hp);
    if (msg.maxHp !== undefined) {
      conn.maxHp = clampNumber(msg.maxHp, 1, LIMITS.hpMax, conn.maxHp);
      conn.hp = Math.min(conn.hp, conn.maxHp);
    }
    if (msg.level !== undefined) {
      conn.level = Math.round(clampNumber(msg.level, LIMITS.levelMin, LIMITS.levelMax, conn.level));
    }
    scheduleUpdateBroadcast(conn);
    return;
  }

  if (msg.type === 'save') { // personagem da conta, salvo no servidor
    if (conn.usuario && dados.contas[conn.usuario] && saveValido(msg.save) &&
        !(nomeReservadoDono(msg.save.nome) && !ehDono(conn.usuario))) {
      const agora = Date.now();
      if (!conn.ultimoSaveEm || agora - conn.ultimoSaveEm > 3000) {
        conn.ultimoSaveEm = agora;
        dados.contas[conn.usuario].save =
          sanitizarSaveConta(conn.usuario, dados.contas[conn.usuario], msg.save);
        dados.contas[conn.usuario].atualizadoEm = agora;
        salvarDados();
      }
    }
    return;
  }

  if (msg.type === 'admin') { // inventário etc.: só painel, sem broadcast
    conn.admin = cleanAdmin(msg.admin);
    return;
  }

  if (msg.type === 'monstro_dano') { // golpe num monstro do servidor
    sistemaMonstros.receberDano(conn, msg);
    return;
  }
  if (msg.type === 'monstros_pedir') { // cliente trocou de mapa/andar
    sistemaMonstros.enviarSnapshot(conn);
    return;
  }
  if (msg.type === 'chat') {
    const chatText = sanitizeText(msg.text, LIMITS.chatMax);
    if (!chatText) return;
    if (!rateOk(conn, 'chat')) {
      sendJson(conn, { type: 'announce', text: 'Calma! Você está enviando mensagens rápido demais.' });
      return;
    }
    broadcast({ type: 'chat', from: conn.name, text: chatText, at: Date.now() });
  }
}

// Timeout: quem parar de mandar ping/mensagem é desconectado
setInterval(() => {
  const now = Date.now();
  for (const conn of [...players.values()]) {
    if (now - conn.lastSeen > LIMITS.pingTimeoutMs) {
      log(`timeout: ${conn.name}`);
      closeConnection(conn, 1001, 'timeout');
    }
  }
}, 10000).unref();


// ------------------------------------------------- contas de jogadores
// Persistência em dados.json (contas, sessões, histórico) quando não
// há DATABASE_URL; com banco, salvarDados() grava no Postgres (fila
// serializada) e o arquivo vira só a fonte da migração inicial.
const DADOS_FILE = path.join(__dirname, 'dados.json');
let dados = { contas: {}, sessoes: {}, historico: [] };
try {
  const d = JSON.parse(fs.readFileSync(DADOS_FILE, 'utf8'));
  if (d && typeof d === 'object') dados = { contas: d.contas || {}, sessoes: d.sessoes || {}, historico: Array.isArray(d.historico) ? d.historico : [] };
} catch (_) {}
let dadosTimer = null;
function salvarDados() {
  if (dadosTimer) return;
  dadosTimer = setTimeout(() => {
    dadosTimer = null;
    if (db && dbPronto) { dbEnfileirar(queriesDados, 'contas/sessões/histórico'); return; }
    try {
      const tmp = DADOS_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(dados));
      fs.renameSync(tmp, DADOS_FILE);
    } catch (_) {}
  }, 250);
  if (dadosTimer.unref) dadosTimer.unref();
}
function registrarHistorico(acao, detalhe) {
  dados.historico.unshift({ em: new Date().toISOString(), acao, detalhe: sanitizeText(String(detalhe || ''), 200) });
  dados.historico = dados.historico.slice(0, 200);
  salvarDados();
}
function hashSenha(senha, salt) {
  return crypto.scryptSync(String(senha), salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
}
function senhaConfere(senha, conta) {
  try {
    const h = Buffer.from(hashSenha(senha, conta.salt), 'hex');
    const g = Buffer.from(conta.hash, 'hex');
    return h.length === g.length && crypto.timingSafeEqual(h, g);
  } catch (_) { return false; }
}
const usuarioValido = (u) => /^[A-Za-z0-9_.-]{3,24}$/.test(String(u || ''));
function nomePersonagemValido(n) {
  const t = sanitizeText(String(n || ''), 24);
  return t.length >= 2 && !/[<>{}]/.test(t) ? t : '';
}
function nomeEmUso(nome, excetoUsuario) {
  const alvo = nome.toLowerCase();
  return Object.entries(dados.contas).some(([u, c]) =>
    u !== excetoUsuario && String(c.personagemNome || '').toLowerCase() === alvo);
}
// Captcha próprio: conta simples gerada pelo servidor, expira em
// 5 min, uso único. Turnstile opcional via TURNSTILE_SECRET/SITE_KEY.
const captchas = new Map();
function novoCaptcha() {
  const a = 2 + Math.floor(Math.random() * 8), b = 2 + Math.floor(Math.random() * 8);
  const soma = Math.random() < 0.6;
  const id = crypto.randomBytes(12).toString('hex');
  captchas.set(id, { resposta: soma ? a + b : a * b, expira: Date.now() + 5 * 60000 });
  if (captchas.size > 500) for (const [k, v] of captchas) if (v.expira < Date.now()) captchas.delete(k);
  return { id, pergunta: soma ? `Quanto é ${a} + ${b}?` : `Quanto é ${a} × ${b}?` };
}
async function captchaOk(body, ip) {
  if (TURNSTILE_SECRET && body && body.turnstileToken) {
    try {
      const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret: TURNSTILE_SECRET, response: String(body.turnstileToken), remoteip: ip || '' }),
      });
      const j = await r.json();
      return !!(j && j.success);
    } catch (_) { return false; }
  }
  const c = body && captchas.get(String(body.captchaId || ''));
  if (!c) return false;
  captchas.delete(String(body.captchaId)); // uso único, certo ou errado
  return c.expira >= Date.now() && Number(body.captchaResposta) === c.resposta;
}
// Limite de tentativas por IP+usuário (login/cadastro)
const tentativas = new Map();
function tentativasDe(chave) {
  const t = tentativas.get(chave);
  if (!t || Date.now() - t.desde > 15 * 60000) return { falhas: 0, desde: Date.now() };
  return t;
}
function registrarFalha(chave) {
  const t = tentativasDe(chave); t.falhas++; tentativas.set(chave, t); return t.falhas;
}
function limparFalhas(chave) { tentativas.delete(chave); }
function ipDe(req) {
  return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
}
function novaSessao(usuario) {
  const token = crypto.randomBytes(32).toString('hex');
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  dados.sessoes[hash] = { usuario, criadaEm: Date.now(), expira: Date.now() + 30 * 86400000 };
  salvarDados();
  return token;
}
function contaDaSessao(req) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const sessao = dados.sessoes[hash];
  if (!sessao || sessao.expira < Date.now()) return null;
  const conta = dados.contas[sessao.usuario];
  return conta ? { usuario: sessao.usuario, conta, hash } : null;
}
function contaPublica(usuario, conta) {
  return { usuario, personagemNome: conta.personagemNome, admin: ehDono(usuario),
    devAllowed: devAllowed(conta.personagemNome, usuario), criadoEm: conta.criadoEm,
    ultimoLogin: conta.ultimoLogin || null, temSave: !!conta.save,
    nivel: conta.save && conta.save.nivel || null, classe: conta.save && conta.save.classe || null };
}
function saveValido(save) {
  return save && typeof save === 'object' && !Array.isArray(save) &&
    typeof save.classe === 'string' && JSON.stringify(save).length <= 900000;
}
// Save da conta com validação do servidor: o nome é sempre o do
// personagem da conta e a CLASSE só muda em relação ao save anterior
// se a conta for ADM/whitelist (troca de classe é poder de ADM).
// Não-ADM tentando mudar a classe tem só a classe revertida para a
// anterior — o resto do progresso é salvo normalmente. O primeiro
// save (escolha inicial de classe) é livre para qualquer conta.
// Missões de liberação (espelho do cliente): id -> [pré-requisito,
// cidade que entrega, tipo liberado, id liberado, nível mínimo do
// objetivo quando há]. Cidade/zone só entra no save de não-ADM se a
// missão correspondente estiver completa em cadeia válida ou se já
// constava do save anterior (migração: cidades já visitadas).
const MISSOES_LIB = {
  q_zona_porto: [null, 'praia', 'zona', 'porto', 0],
  q_zona_floresta: ['q_zona_porto', 'praia', 'zona', 'floresta', 0],
  q_zona_labirinto: ['q_zona_floresta', 'praia', 'zona', 'labirinto', 0],
  q_zona_campos: ['q_zona_labirinto', 'praia', 'zona', 'campos', 0],
  q_zona_deserto: ['q_zona_campos', 'praia', 'zona', 'deserto', 0],
  q_cidade_refugio: ['q_zona_deserto', 'praia', 'cidade', 'refugio', 25],
  q_zona_andar1: [null, 'refugio', 'zona', 'andar1', 0],
  q_zona_pantano: ['q_zona_deserto', 'refugio', 'zona', 'pantano', 0],
  q_zona_outono: ['q_zona_pantano', 'refugio', 'zona', 'outono', 0],
  q_zona_montanhas: ['q_zona_outono', 'refugio', 'zona', 'montanhas', 0],
  q_cidade_midgard: ['q_zona_andar1', 'refugio', 'cidade', 'midgard', 90],
  q_zona_andar2: [null, 'midgard', 'zona', 'andar2', 0],
  q_zona_vulcao: ['q_zona_montanhas', 'midgard', 'zona', 'vulcao', 0],
  q_zona_ruinas: ['q_zona_vulcao', 'midgard', 'zona', 'ruinas', 0],
  q_cidade_fortaleza: ['q_zona_andar2', 'midgard', 'cidade', 'fortaleza', 240],
  q_zona_andar3: [null, 'fortaleza', 'zona', 'andar3', 0],
  q_zona_sombrias: ['q_zona_ruinas', 'fortaleza', 'zona', 'sombrias', 0],
  q_zona_andar4: ['q_zona_andar3', 'fortaleza', 'zona', 'andar4', 0],
  q_cidade_asgard: ['q_zona_andar4', 'fortaleza', 'cidade', 'asgard', 500],
  q_zona_geladas: [null, 'asgard', 'zona', 'geladas', 0],
  q_zona_demonio: ['q_zona_geladas', 'asgard', 'zona', 'demonio', 0],
};
const CIDADES_LIB = ['praia', 'refugio', 'midgard', 'fortaleza', 'asgard'];
function sanitizarMissoesSave(conta, save) {
  const ant = conta.save && typeof conta.save === 'object' ? conta.save : {};
  const antM = ant.missoes && typeof ant.missoes === 'object' ? ant.missoes : {};
  const lista = (v) => Array.isArray(v) ? v.map(String) : [];
  const antCompletas = new Set(lista(antM.completas).filter((id) => MISSOES_LIB[id]));
  const antCidades = new Set([...lista(antM.cidades), ...lista(ant.cidadesVisitadas)]
    .filter((id) => CIDADES_LIB.includes(id)));
  // Migração: primeiro save vindo de versão antiga (sem missoes) traz
  // cidadesVisitadas; aceita as plausíveis para o nível do personagem.
  if (!conta.save && !save.missoes) {
    const nivelLegado = { refugio: 10, midgard: 25, fortaleza: 60, asgard: 150 };
    lista(save.cidadesVisitadas).forEach((id) => {
      if (CIDADES_LIB.includes(id) &&
          (Number(save.nivel) || 1) >= (nivelLegado[id] || 0)) antCidades.add(id);
    });
  }
  const antZonas = new Set(lista(antM.zonas));
  const nivel = Math.max(Number(save.nivel) || 1, Number(ant.nivel) || 1);
  const m = save.missoes && typeof save.missoes === 'object' ? save.missoes : {};
  // Completas válidas: já estavam, ou pré-requisito válido, cidade que
  // entrega liberada (praia, anterior ou missão de cidade válida) e
  // nível mínimo do objetivo atingido. Itera até estabilizar a cadeia.
  const completas = new Set(antCompletas);
  const pedidas = lista(m.completas).filter((id) => MISSOES_LIB[id]);
  let mudou = true;
  while (mudou) {
    mudou = false;
    const cidadesOk = new Set(['praia', ...antCidades]);
    completas.forEach((id) => {
      const q = MISSOES_LIB[id];
      if (q[2] === 'cidade') cidadesOk.add(q[3]);
    });
    for (const id of pedidas) {
      if (completas.has(id)) continue;
      const [pre, entrega, , , nivelMin] = MISSOES_LIB[id];
      if (pre && !completas.has(pre)) continue;
      if (!cidadesOk.has(entrega)) continue;
      if (nivel < nivelMin) continue;
      completas.add(id); mudou = true;
    }
  }
  const cidades = new Set(['praia', ...antCidades]);
  const zonas = new Set(['praia', ...antZonas]);
  completas.forEach((id) => {
    const q = MISSOES_LIB[id];
    (q[2] === 'cidade' ? cidades : zonas).add(q[3]);
  });
  const ativas = {};
  if (m.ativas && typeof m.ativas === 'object' && !Array.isArray(m.ativas)) {
    for (const [id, prog] of Object.entries(m.ativas))
      if (MISSOES_LIB[id] && !completas.has(id) && prog && typeof prog === 'object')
        ativas[id] = prog;
  }
  save.missoes = { ativas, completas: [...completas],
    cidades: [...cidades], zonas: [...zonas] };
  save.cidadesVisitadas = lista(save.cidadesVisitadas)
    .filter((id) => cidades.has(id));
  if (!save.cidadesVisitadas.includes('praia')) save.cidadesVisitadas.unshift('praia');
  if (save.cidadeNatal && !cidades.has(String(save.cidadeNatal)))
    save.cidadeNatal = 'praia';
}
function sanitizarSaveConta(usuario, conta, saveNovo) {
  const save = { ...saveNovo };
  save.nome = conta.personagemNome;
  save.classe = classeId(save.classe);
  const anterior = conta.save && CLASSES[String(conta.save.classe || '').toLowerCase()]
    ? String(conta.save.classe).toLowerCase() : null;
  if (!devAllowed(conta.personagemNome, usuario)) {
    if (anterior && save.classe !== anterior) save.classe = anterior;
    sanitizarMissoesSave(conta, save);
  }
  return save;
}

// ------------------------------------------------------------------- HTTP
function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Admin-Token');
}

function sendHttpJson(res, status, obj) {
  cors(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function isAdmin(req, url) {
  const provided =
    url.searchParams.get('token') ||
    req.headers['x-admin-token'] ||
    (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!provided) return false;
  const a = Buffer.from(String(provided));
  const b = Buffer.from(ADMIN_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function readBody(req, max = 16384) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > max) req.destroy();
    });
    req.on('end', () => resolve(data));
    req.on('error', () => resolve(''));
  });
}

// O próprio servidor entrega o jogo: jogo.html ao lado do server.js é servido
// em / e /jogo — jogador abre o link e joga, sem baixar arquivo. A marca
// __REINOS_SERVIDOR__ faz o jogo já vir com este endereço no painel Online.
// Trocar o jogo.html por uma versão nova atualiza todo mundo no próximo F5.
const GAME_FILE = path.join(__dirname, 'jogo.html');
let gameCache = { mtime: 0, html: null };
function gameHtml() {
  try {
    const st = fs.statSync(GAME_FILE);
    if (st.mtimeMs !== gameCache.mtime) {
      let html = fs.readFileSync(GAME_FILE, 'utf8');
      const marca = '<script>window.__REINOS_SERVIDOR__=true;</' + 'script>';
      html = html.includes('</body>') ? html.replace('</body>', marca + '</body>') : html + marca;
      gameCache = { mtime: st.mtimeMs, html };
    }
    return gameCache.html;
  } catch (_) { return null; }
}

const EDITOR_FILE = path.join(__dirname, 'editor.html');
let editorCache = { mtime: 0, html: null };
function editorHtml() {
  try {
    const st = fs.statSync(EDITOR_FILE);
    if (st.mtimeMs !== editorCache.mtime)
      editorCache = { mtime: st.mtimeMs, html: fs.readFileSync(EDITOR_FILE, 'utf8') };
    return editorCache.html;
  } catch (_) { return null; }
}
function editorLoginHtml() {
  return '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Editor de Jogo — token</title><style>' +
    'body{margin:0;min-height:100vh;display:grid;place-items:center;background:#14110d;color:#f3e9d2;font-family:system-ui,sans-serif;padding:18px}' +
    'main{max-width:440px;width:100%;background:#211b14;border:2px solid #57432a;border-radius:10px;padding:24px}' +
    'h1{color:#ffd977;margin:0 0 8px;font-size:30px}p{color:#cbbd9d;line-height:1.55;font-weight:650}' +
    'label{display:block;font-weight:850;margin:16px 0 6px}input{width:100%;box-sizing:border-box;padding:13px;border:2px solid #57432a;border-radius:6px;background:#120f0b;color:#fff;font:inherit}' +
    'button{width:100%;margin-top:14px;padding:14px;border:2px solid #7ed957;border-radius:6px;background:#2e5d23;color:#fff;font:inherit;font-weight:900;cursor:pointer}' +
    '</style></head><body><main><h1>🛠️ Editor de Jogo</h1>' +
    '<p>Digite o <b>token do servidor</b> — o mesmo do painel de moderador (/painel), mostrado na janela onde o servidor está ligado. ' +
    'Aqui você edita drops, preços dos NPCs, spawn de monstros e onde os chefes nascem, sem baixar um jogo novo.</p>' +
    '<form method="get" action="/editor"><label for="token">Token</label>' +
    '<input id="token" name="token" type="password" autocomplete="off" autofocus>' +
    '<button type="submit">Abrir o editor</button></form></main></body></html>';
}


// Mapa original (para o editor pintar por cima): lê MAPAS_DADOS do
// jogo.html (categorias + RLE em base64) e entrega só a região pedida.
let mapaBaseCache = null;
function carregarMapaBase() {
  if (mapaBaseCache) return mapaBaseCache;
  try {
    const html = fs.readFileSync(GAME_FILE, 'utf8');
    const mapas = {};
    for (const id of ['superficie', 'andar1', 'andar2', 'andar3', 'andar4']) {
      const ini = html.indexOf('\n  ' + id + ':{ cats:');
      if (ini < 0) continue;
      const trecho = html.slice(ini, ini + 4000000);
      const mCats = trecho.match(/cats:(\[\[[\s\S]*?\]\]),/);
      const mDados = trecho.match(/dados:((?:"[A-Za-z0-9+/=]+"\s*\+?\s*)+)\}/);
      if (!mCats || !mDados) continue;
      const cats = JSON.parse(mCats[1]);
      const b64 = [...mDados[1].matchAll(/"([A-Za-z0-9+/=]+)"/g)].map((m) => m[1]).join('');
      const bruto = Buffer.from(b64, 'base64');
      const celulas = new Uint16Array(1000000);
      let i = 0, pos = 0;
      while (i < bruto.length && pos < 1000000) {
        let qtd = 0, desloc = 0, b;
        do { b = bruto[i++]; qtd |= (b & 127) << desloc; desloc += 7; } while (b & 128);
        let categoria = 0; desloc = 0;
        do { b = bruto[i++]; categoria |= (b & 127) << desloc; desloc += 7; } while (b & 128);
        celulas.fill(categoria, pos, Math.min(1000000, pos + qtd));
        pos += qtd;
      }
      mapas[id] = { cats, celulas };
    }
    mapaBaseCache = mapas;
  } catch (_) { mapaBaseCache = {}; }
  return mapaBaseCache;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;

  if (req.method === 'OPTIONS') {
    cors(res);
    res.writeHead(204);
    return res.end();
  }

  if ((path === '/' || path === '/jogo' || path === '/index.html') && req.method === 'GET') {
    const html = gameHtml();
    if (html) {
      cors(res);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(html);
    }
    return sendHttpJson(res, 200, { ok: true, jogo: 'Reinos de Brisa', online: players.size,
      aviso: 'Coloque o jogo.html ao lado do server.js para servir o jogo neste endereço.' });
  }

  if ((path === '/painel' || path === '/admin') && req.method === 'GET') {
    cors(res);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(require('./painel').html);
  }

  if (path === '/editor' && req.method === 'GET') {
    cors(res);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    if (!isAdmin(req, url)) return res.end(editorLoginHtml());
    const html = editorHtml();
    return res.end(html || editorLoginHtml());
  }

  // Configuração publicada pelo editor: o jogo lê sem token (são só
  // drops/preços/spawns/chefes); publicar/restaurar exige o token.
  if (path === '/api/config' && req.method === 'GET')
    return sendHttpJson(res, 200, { ok: true, config: configParaJogo() });
  if (path === '/api/config' && req.method === 'POST') {
    if (!isAdmin(req, url)) return sendHttpJson(res, 401, { erro: 'token do painel inválido' });
    let body = {};
    try { body = JSON.parse(await readBody(req, 42000000)) || {}; }
    catch { return sendHttpJson(res, 400, { erro: 'JSON inválido ou grande demais' }); }
    const cfg = validarConfig(body.config || body);
    if (!cfg) return sendHttpJson(res, 400, { erro: 'configuração inválida' });
    configPublicada = cfg;
    if (!salvarConfig())
      return sendHttpJson(res, 500, { erro: 'não consegui gravar dados-editados.json no servidor' });
    sistemaMonstros.reconstruir('config do editor publicada');
    broadcast({ type: 'config', config: configParaJogo() });
    registrarHistorico('config-publicada', Object.keys(cfg.ajustes.mapa ? { mapa: 1 } : {}).length ? (cfg.ajustes.mapa.length + ' blocos de mapa, ' + Object.keys(cfg.ajustes.sprites).length + ' sprites') : '');
    log('editor: configuração publicada (' +
      Object.keys(cfg.ajustes.drops).length + ' drops, ' +
      Object.keys(cfg.ajustes.precos).length + ' preços, ' +
      (cfg.ajustes.spawns ? cfg.ajustes.spawns.length : 0) + ' spawns, ' +
      (cfg.ajustes.chefes ? cfg.ajustes.chefes.filter((c) => c.ativo).length : 0) + ' chefes ativos)');
    return sendHttpJson(res, 200, { ok: true, atualizadoEm: cfg.atualizadoEm });
  }
  if (path === '/api/config' && req.method === 'DELETE') {
    if (!isAdmin(req, url)) return sendHttpJson(res, 401, { erro: 'token do painel inválido' });
    configPublicada = null;
    salvarConfig();
    sistemaMonstros.reconstruir('config do editor removida');
    broadcast({ type: 'config', config: null });
    log('editor: padrões restaurados');
    return sendHttpJson(res, 200, { ok: true });
  }

  if (path === '/favicon.ico' && req.method === 'GET') {
    res.writeHead(204);
    return res.end();
  }

  if (path === '/api/status' && req.method === 'GET')
    return sendHttpJson(res, 200, { ok: true, jogo: 'Reinos de Brisa', online: players.size });

  // Estado completo (com inventário) só para o painel autenticado
  if (path === '/api/players' && req.method === 'GET') {
    if (!isAdmin(req, url)) return sendHttpJson(res, 401, { erro: 'token do painel inválido' });
    const now = Date.now();
    const monstrosServidor = sistemaMonstros.listaPainel();
    return sendHttpJson(res, 200, {
      online: players.size,
      monstrosServidor,
      players: [...players.values()].map((p) => ({
        ...publicPlayer(p),
        className: CLASSES[p.class],
        floorLabel: p.floor === 0 ? 'Superfície' : 'Subsolo ' + p.floor,
        activity: p.moving ? 'Andando em ' + p.area : 'Em ' + p.area,
        coins: p.admin.coins, mana: p.admin.mana, maxMana: p.admin.maxMana,
        equipment: p.admin.equipment, inventory: p.admin.inventory,
        monstros: monstrosServidor.filter((m) => m.andar === p.floor),
        lastSeen: p.lastSeen,
        onlineSeconds: Math.floor((now - p.onlineSince) / 1000),
      })),
    });
  }

  if (path === '/api/whitelist' && req.method === 'GET') {
    if (!isAdmin(req, url)) return sendHttpJson(res, 401, { erro: 'token do painel inválido' });
    return sendHttpJson(res, 200, { names: whitelist });
  }
  if (path === '/api/whitelist' && req.method === 'POST') {
    if (!isAdmin(req, url)) return sendHttpJson(res, 401, { erro: 'token do painel inválido' });
    let body = {};
    try { body = JSON.parse(await readBody(req)) || {}; } catch { /* corpo inválido */ }
    if (body.add && !whitelist.some((n) => normalizarNome(n) === normalizarNome(body.add)))
      whitelist.push(sanitizeText(body.add, 40));
    if (body.remove && !nomeReservadoDono(body.remove))
      whitelist = whitelist.filter((n) => normalizarNome(n) !== normalizarNome(body.remove));
    garantirDonoWhitelist();
    saveWhitelist();
    return sendHttpJson(res, 200, { names: whitelist });
  }

  if ((path === '/health' || path === '/healthz') && req.method === 'GET') {
    return sendHttpJson(res, 200, {
      ok: true,
      game: 'Reinos de Brisa',
      phase: 1,
      playersOnline: players.size,
      maxPlayers: MAX_PLAYERS,
      banco: dbPronto ? 'postgres' : 'arquivo',
      monstrosCompartilhados: sistemaMonstros.ativo,
      monstrosVivos: sistemaMonstros.vivos(),
      uptimeSeconds: Math.floor((Date.now() - STARTED_AT) / 1000),
    });
  }

  if (path === '/players' && req.method === 'GET') {
    const now = Date.now();
    return sendHttpJson(res, 200, {
      ok: true,
      playersOnline: players.size,
      players: [...players.values()].map((p) => ({
        name: p.name,
        class: p.class,
        level: p.level,
        floor: p.floor,
        area: p.area,
        onlineSince: p.onlineSince,
        onlineSeconds: Math.floor((now - p.onlineSince) / 1000),
      })),
    });
  }

  if ((path === '/admin/kick' || path === '/api/kick') && req.method === 'POST') {
    if (!isAdmin(req, url)) return sendHttpJson(res, 401, { ok: false, error: 'token inválido' });
    const id = url.searchParams.get('id') || '';
    const target = players.get(id);
    if (!target) return sendHttpJson(res, 404, { ok: false, error: 'jogador não encontrado' });
    sendJson(target, { type: 'announce', text: 'Você foi desconectado pelo administrador.' });
    log(`admin expulsou: ${target.name}`);
    closeConnection(target, 1000, 'expulso pelo admin');
    return sendHttpJson(res, 200, { ok: true });
  }

  if ((path === '/admin/announce' || path === '/api/announce') && req.method === 'POST') {
    if (!isAdmin(req, url)) return sendHttpJson(res, 401, { ok: false, error: 'token inválido' });
    let text = url.searchParams.get('text') || '';
    if (!text) {
      try { text = JSON.parse(await readBody(req)).text || ''; } catch { /* corpo inválido */ }
    }
    text = sanitizeText(text, LIMITS.announceMax);
    if (!text) return sendHttpJson(res, 400, { ok: false, error: 'texto vazio' });
    broadcast({ type: 'announce', text });
    log(`anúncio do admin: ${text}`);
    return sendHttpJson(res, 200, { ok: true });
  }


  // ---- contas: captcha, cadastro, login, sessão, save ----
  if (path === '/api/captcha' && req.method === 'GET')
    return sendHttpJson(res, 200, { ok: true, ...novoCaptcha(), turnstileSiteKey: TURNSTILE_SITE_KEY || null });

  if (path === '/api/conta/criar' && req.method === 'POST') {
    let body = {};
    try { body = JSON.parse(await readBody(req, 65536)) || {}; } catch { return sendHttpJson(res, 400, { erro: 'dados inválidos' }); }
    const usuario = String(body.usuario || '').trim();
    const chave = ipDe(req) + '|' + usuario.toLowerCase();
    if (tentativasDe(chave).falhas >= 10)
      return sendHttpJson(res, 429, { erro: 'muitas tentativas; espere alguns minutos' });
    if (!usuarioValido(usuario)) { registrarFalha(chave); return sendHttpJson(res, 400, { erro: 'usuário deve ter 3–24 letras/números (sem espaço)' }); }
    if (String(body.senha || '').length < 6) { registrarFalha(chave); return sendHttpJson(res, 400, { erro: 'senha deve ter pelo menos 6 caracteres' }); }
    const personagemNome = nomePersonagemValido(body.personagemNome || usuario);
    if (!personagemNome) { registrarFalha(chave); return sendHttpJson(res, 400, { erro: 'nome do personagem inválido' }); }
    if (!(await captchaOk(body, ipDe(req)))) { registrarFalha(chave); return sendHttpJson(res, 400, { erro: 'captcha errado ou vencido; tente o novo', captcha: novoCaptcha() }); }
    const uKey = usuario.toLowerCase();
    if (dados.contas[uKey]) { registrarFalha(chave); return sendHttpJson(res, 409, { erro: 'esse usuário já existe; entre com sua senha ou escolha outro' }); }
    if (nomeReservadoDono(personagemNome) && !ehDono(uKey)) { registrarFalha(chave); return sendHttpJson(res, 403, { erro: 'O nome Oliver é reservado para o dono do servidor. Escolha outro nome para o personagem.' }); }
    if (nomeEmUso(personagemNome, uKey)) { registrarFalha(chave); return sendHttpJson(res, 409, { erro: 'já existe um personagem com esse nome' }); }
    const salt = crypto.randomBytes(16).toString('hex');
    dados.contas[uKey] = { usuario, salt, hash: hashSenha(body.senha, salt), personagemNome,
      save: null, criadoEm: Date.now(), ultimoLogin: Date.now() };
    if (saveValido(body.save))
      dados.contas[uKey].save = sanitizarSaveConta(uKey, dados.contas[uKey], body.save);
    limparFalhas(chave);
    registrarHistorico('conta-criada', personagemNome);
    salvarDados();
    return sendHttpJson(res, 200, { ok: true, token: novaSessao(uKey), conta: contaPublica(uKey, dados.contas[uKey]), save: dados.contas[uKey].save });
  }

  if (path === '/api/conta/entrar' && req.method === 'POST') {
    let body = {};
    try { body = JSON.parse(await readBody(req, 65536)) || {}; } catch { return sendHttpJson(res, 400, { erro: 'dados inválidos' }); }
    const usuario = String(body.usuario || '').trim();
    const uKey = usuario.toLowerCase();
    const chave = ipDe(req) + '|' + uKey;
    const falhas = tentativasDe(chave).falhas;
    if (falhas >= 10) return sendHttpJson(res, 429, { erro: 'muitas tentativas; espere alguns minutos' });
    if (falhas >= 2 && !(await captchaOk(body, ipDe(req))))
      return sendHttpJson(res, 400, { erro: 'resolva o captcha para continuar', precisaCaptcha: true, captcha: novoCaptcha() });
    const conta = dados.contas[uKey];
    if (!conta || !senhaConfere(body.senha || '', conta)) {
      const f = registrarFalha(chave);
      return sendHttpJson(res, 401, { erro: 'usuário ou senha errados', precisaCaptcha: f >= 2, captcha: f >= 2 ? novoCaptcha() : null });
    }
    limparFalhas(chave);
    conta.ultimoLogin = Date.now(); salvarDados();
    return sendHttpJson(res, 200, { ok: true, token: novaSessao(uKey), conta: contaPublica(uKey, conta), save: conta.save || null });
  }

  if (path === '/api/conta/eu' && req.method === 'GET') {
    const sessao = contaDaSessao(req);
    if (!sessao) return sendHttpJson(res, 401, { erro: 'sessão inválida ou vencida' });
    return sendHttpJson(res, 200, { ok: true, conta: contaPublica(sessao.usuario, sessao.conta), save: sessao.conta.save || null });
  }
  if (path === '/api/conta/sair' && req.method === 'POST') {
    const sessao = contaDaSessao(req);
    if (sessao) { delete dados.sessoes[sessao.hash]; salvarDados(); }
    return sendHttpJson(res, 200, { ok: true });
  }
  if (path === '/api/conta/save' && req.method === 'POST') {
    const sessao = contaDaSessao(req);
    if (!sessao) return sendHttpJson(res, 401, { erro: 'sessão inválida ou vencida' });
    let body = {};
    try { body = JSON.parse(await readBody(req, 1200000)) || {}; } catch { return sendHttpJson(res, 400, { erro: 'save inválido' }); }
    if (!saveValido(body.save)) return sendHttpJson(res, 400, { erro: 'save inválido ou grande demais' });
    sessao.conta.save = sanitizarSaveConta(sessao.usuario, sessao.conta, body.save);
    sessao.conta.atualizadoEm = Date.now();
    salvarDados();
    return sendHttpJson(res, 200, { ok: true });
  }

  // ---- painel: contas, histórico, backup ----
  if (path === '/api/admin/contas' && req.method === 'GET') {
    if (!isAdmin(req, url)) return sendHttpJson(res, 401, { erro: 'token do painel inválido' });
    const onlineNomes = new Set([...players.values()].map((p) => p.usuario).filter(Boolean));
    return sendHttpJson(res, 200, { ok: true,
      contas: Object.entries(dados.contas).map(([u, c]) => ({ ...contaPublica(u, c), online: onlineNomes.has(u) })),
      historico: dados.historico.slice(0, 60),
      banco: dbPronto ? 'postgres' : 'arquivo',
      avisoDisco: dbPronto
        ? 'Banco Postgres ligado: contas e edições ficam guardadas fora do Render e sobrevivem a redeploy/reinício. O backup JSON continua disponível por segurança.'
        : 'Sem banco ligado: no Render free o disco é temporário e contas/edições podem se perder em redeploy/reinício. Ligue o Neon (DATABASE_URL) ou exporte o backup JSON regularmente.' });
  }
  if (path === '/api/admin/backup' && req.method === 'GET') {
    if (!isAdmin(req, url)) return sendHttpJson(res, 401, { erro: 'token do painel inválido' });
    cors(res);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="reinos-de-brisa-backup.json"' });
    return res.end(JSON.stringify({ formato: 'reinos-de-brisa-backup', versao: 1,
      exportadoEm: new Date().toISOString(), dados, config: configPublicada, whitelist }, null, 2));
  }
  if (path === '/api/admin/backup' && req.method === 'POST') {
    if (!isAdmin(req, url)) return sendHttpJson(res, 401, { erro: 'token do painel inválido' });
    let body = {};
    try { body = JSON.parse(await readBody(req, 42000000)) || {}; } catch { return sendHttpJson(res, 400, { erro: 'backup inválido' }); }
    if (body.formato !== 'reinos-de-brisa-backup' || !body.dados || typeof body.dados.contas !== 'object')
      return sendHttpJson(res, 400, { erro: 'esse arquivo não é um backup do Reinos de Brisa' });
    dados = { contas: body.dados.contas || {}, sessoes: {}, historico: Array.isArray(body.dados.historico) ? body.dados.historico : [] };
    if (Array.isArray(body.whitelist)) { whitelist = body.whitelist.map(String); garantirDonoWhitelist(); saveWhitelist(); }
    configPublicada = body.config ? validarConfig(body.config) : null;
    salvarConfig();
    registrarHistorico('backup-importado', Object.keys(dados.contas).length + ' contas');
    salvarDados();
    sistemaMonstros.reconstruir('backup importado');
    broadcast({ type: 'config', config: configParaJogo() });
    return sendHttpJson(res, 200, { ok: true, contas: Object.keys(dados.contas).length });
  }


  // Folha de sprites do Oliver (guardada, só o dono baixa pelo editor)
  if (path === '/api/admin/folha-padrao' && req.method === 'GET') {
    if (!isAdmin(req, url)) return sendHttpJson(res, 401, { erro: 'token do painel inválido' });
    try {
      let buf;
      try { buf = fs.readFileSync(__dirname + '/assets/folha-oliver-v1.png'); }
      catch (_) {
        if (!global.__assetsB64) {
          try { global.__assetsB64 = JSON.parse(fs.readFileSync(__dirname + '/assets-b64.json', 'utf8')); }
          catch (e) { global.__assetsB64 = {}; }
        }
        if (!global.__assetsB64['folha-oliver-v1.png']) throw new Error('sem folha');
        buf = Buffer.from(global.__assetsB64['folha-oliver-v1.png'], 'base64');
      }
      cors(res);
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store',
        'Content-Disposition': 'attachment; filename="folha-monstros-personagens-itens.png"' });
      return res.end(buf);
    } catch (_) { return sendHttpJson(res, 404, { ok: false, error: 'folha não encontrada' }); }
  }
  // Biblioteca de sprites (folhas/recortes) só para o editor autenticado
  if (path === '/api/admin/biblioteca-sprites' && req.method === 'GET') {
    if (!isAdmin(req, url)) return sendHttpJson(res, 401, { erro: 'token do painel inválido' });
    const bib = configPublicada && configPublicada.ajustes
      ? configPublicada.ajustes.bibliotecaSprites : null;
    return sendHttpJson(res, 200, { ok: true,
      bibliotecaSprites: bib || { folhas: [], recortes: [] } });
  }

  if (path === '/api/admin/mapas-tiled-anterior' && req.method === 'GET') {
    if (!isAdmin(req, url)) return sendHttpJson(res, 401, { erro: 'token inválido' });
    const anterior = configPublicada && configPublicada.ajustes
      ? (configPublicada.ajustes.mapasTiledAnterior || {}) : {};
    return sendHttpJson(res, 200, { ok: true, mapasTiledAnterior: anterior });
  }
  // Andar atual inteiro (original + importado + pinturas) em RLE,
  // para o editor colar um pedaço .tmx pequeno na posição escolhida
  // sem apagar o resto do andar.
  if (path === '/api/admin/mapa-atual' && req.method === 'GET') {
    if (!isAdmin(req, url)) return sendHttpJson(res, 401, { erro: 'token do painel inválido' });
    const mapa = url.searchParams.get('mapa') || 'superficie';
    const base = carregarMapaBase()[mapa];
    if (!base) return sendHttpJson(res, 404, { erro: 'mapa não encontrado no jogo.html' });
    const terreno = new Uint8Array(1000000), detalhe = new Uint8Array(1000000),
          colisao = new Uint8Array(1000000);
    for (let i = 0; i < 1000000; i++) {
      const cel = base.cats[base.celulas[i]] || [23, 0, 1];
      terreno[i] = cel[0]; detalhe[i] = cel[1]; colisao[i] = cel[2];
    }
    const ajustesCfg = (configPublicada && configPublicada.ajustes) || {};
    const decodificar = (b64, maximo) => {
      try {
        const bruto = Buffer.from(String(b64 || ''), 'base64');
        const arr = new Uint8Array(1000000); let i = 0, pos = 0;
        const ler = () => { let v = 0, d = 0, b;
          do { if (i >= bruto.length || d > 28) throw 0;
            b = bruto[i++]; v |= (b & 127) << d; d += 7; } while (b & 128);
          return v >>> 0; };
        while (pos < 1000000) { const qtd = ler(), v = ler();
          if (!qtd || v > maximo) return null;
          arr.fill(v, pos, Math.min(1000000, pos + qtd)); pos += qtd; }
        return pos === 1000000 ? arr : null;
      } catch (_) { return null; }
    };
    const importado = (ajustesCfg.mapasTiled || {})[mapa];
    if (importado) {
      const t = decodificar(importado.terreno, 112),
            d = decodificar(importado.detalhe, 112),
            c = decodificar(importado.colisao, 2);
      if (t && d && c) { terreno.set(t); detalhe.set(d); colisao.set(c); }
    }
    for (const cel of (ajustesCfg.mapa || [])) {
      if (!cel || cel.mapa !== mapa) continue;
      const pos = cel.y * 1000 + cel.x;
      if (pos < 0 || pos >= 1000000) continue;
      terreno[pos] = cel.terreno; detalhe[pos] = cel.detalhe; colisao[pos] = cel.colisao;
    }
    const codificar = (arr) => {
      const bytes = [];
      const varint = (v) => { do { let b = v & 127; v >>>= 7; if (v) b |= 128; bytes.push(b); } while (v); };
      let i = 0;
      while (i < arr.length) { let j = i + 1;
        while (j < arr.length && arr[j] === arr[i]) j++;
        varint(j - i); varint(arr[i]); i = j; }
      return Buffer.from(bytes).toString('base64');
    };
    return sendHttpJson(res, 200, { ok: true, mapa,
      terreno: codificar(terreno), detalhe: codificar(detalhe),
      colisao: codificar(colisao) });
  }
  if (path === '/api/admin/mapa-base' && req.method === 'GET') {
    if (!isAdmin(req, url)) return sendHttpJson(res, 401, { erro: 'token do painel inválido' });
    const mapa = url.searchParams.get('mapa') || 'superficie';
    const base = carregarMapaBase()[mapa];
    if (!base) return sendHttpJson(res, 404, { erro: 'mapa não encontrado no jogo.html' });
    const x0 = Math.min(999, Math.max(0, Math.round(Number(url.searchParams.get('x')) || 0)));
    const y0 = Math.min(999, Math.max(0, Math.round(Number(url.searchParams.get('y')) || 0)));
    const w = Math.min(80, Math.max(1, Math.round(Number(url.searchParams.get('w')) || 40)));
    const h = Math.min(80, Math.max(1, Math.round(Number(url.searchParams.get('h')) || 40)));
    const celulas = [];
    for (let y = y0; y < Math.min(1000, y0 + h); y++)
      for (let x = x0; x < Math.min(1000, x0 + w); x++)
        celulas.push(base.cats[base.celulas[y * 1000 + x]] || [23, 0, 1]);
    return sendHttpJson(res, 200, { ok: true, mapa, x: x0, y: y0, w, h, celulas });
  }

  // sprites/tiles do jogo (assets ao lado do server.js)
  if (path.startsWith('/assets/') && req.method === 'GET') {
    const nome = decodeURIComponent(path).split('/').pop();
    if (!/^[A-Za-z0-9._-]+\.(png|jpg|jpeg|webp|gif)$/.test(nome))
      return sendHttpJson(res, 404, { ok: false, error: 'não encontrado' });
    try {
      let buf;
      try { buf = fs.readFileSync(__dirname + '/assets/' + nome); }
      catch (_) {
        // GitHub via conector só aceita texto: assets também vão em
        // assets-b64.json (base64) e são decodificados aqui.
        if (!global.__assetsB64) {
          try { global.__assetsB64 = JSON.parse(fs.readFileSync(__dirname + '/assets-b64.json', 'utf8')); }
          catch (e) { global.__assetsB64 = {}; }
        }
        if (!global.__assetsB64[nome]) throw new Error('sem asset');
        buf = Buffer.from(global.__assetsB64[nome], 'base64');
      }
      cors(res);
      res.writeHead(200, { 'Content-Type': nome.endsWith('.png') ? 'image/png' : 'image/jpeg',
        'Cache-Control': 'public, max-age=86400' });
      return res.end(buf);
    } catch (_) { return sendHttpJson(res, 404, { ok: false, error: 'não encontrado' }); }
  }

  return sendHttpJson(res, 404, { ok: false, error: 'não encontrado' });
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    return socket.destroy();
  }
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${wsAcceptKey(key)}\r\n\r\n`
  );
  socket.setNoDelay(true);
  const conn = {
    id: 'p' + (nextId++).toString(36) + crypto.randomBytes(3).toString('hex'),
    socket,
    buffer: Buffer.alloc(0),
    fragments: [],
    closed: false,
    joined: false,
    name: '',
    class: 'guerreiro',
    admin: cleanAdmin(null),
    level: 1,
    floor: 0,
    area: '',
    x: 0,
    y: 0,
    hp: 100,
    maxHp: 100,
    dir: 0,
    moving: false,
    onlineSince: Date.now(),
    lastSeen: Date.now(),
    msgTimes: [],
    moveTimes: [],
    chatTimes: [],
    lastChatAt: 0,
    updateTimer: null,
  };
  socket.on('data', (chunk) => {
    try {
      handleSocketData(conn, chunk);
    } catch (err) {
      log('erro de conexão:', err.message);
      closeConnection(conn, 1011, 'erro');
    }
  });
  socket.on('close', () => closeConnection(conn));
  socket.on('error', () => closeConnection(conn));
});

// Ao desligar (redeploy do Render manda SIGTERM), espera a fila do
// banco terminar para não perder a última gravação.
process.on('SIGTERM', () => {
  dbFila.finally(() => process.exit(0));
  setTimeout(() => process.exit(0), 8000).unref();
});

// Carrega o banco (se houver) antes de aceitar jogadores, para ninguém
// entrar com dados velhos enquanto a leitura não termina.
iniciarBanco().finally(() => { sistemaMonstros.iniciar(); server.listen(PORT, '0.0.0.0', () => {
  console.log(`Reinos de Brisa — online básico na porta ${PORT}`);
  console.log(`Jogo:   http://localhost:${PORT}/  (abra no navegador para jogar)`);
  console.log(`Painel: http://localhost:${PORT}/painel`);
  console.log(`Editor: http://localhost:${PORT}/editor  (mapa, monstros, itens, sprites, drops, preços, spawns e chefes — mesmo token do painel)`);
  if (!process.env.ADMIN_TOKEN) console.log(`Token do painel (guarde, não compartilhe): ${ADMIN_TOKEN}`);
  });
});
