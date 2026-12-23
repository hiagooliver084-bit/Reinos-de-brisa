'use strict';
/*
 * Monstros compartilhados do Reinos de Brisa.
 *
 * O servidor é o dono dos monstros: os mesmos spawns (id, tipo, level,
 * posição, andar e vida) valem para todos os jogadores online. Quem
 * entra depois recebe o estado atual, inclusive vida já tirada.
 * Movimento/IA rodam aqui, só perto de jogadores (por andar/raio),
 * para caber no Render free. Combate é compartilhado: dois jogadores
 * batendo no mesmo monstro tiram da mesma vida; a morte some para
 * todos, o respawn volta no tempo do spawn para todos, XP é dividido
 * proporcional ao dano entre quem participou, missão de matar conta
 * para os participantes e o drop cai uma vez só, para quem deu o
 * golpe final (ou maior dano, se ele tiver saído).
 *
 * As definições (espécies, zonas, áreas, colisão do mapa-base) são
 * lidas do próprio jogo.html que o servidor entrega — nada duplicado
 * à mão. A configuração do editor (spawns, chefes, ajustes de
 * monstro e colisão pintada) é aplicada por cima, como no cliente.
 * Chefes começam desligados e só entram se o Oliver ligar no editor.
 */
const fs = require('fs');
const path = require('path');

const TILE = 48; // px internos por bloco (igual ao cliente)
const MAPA_POR_ANDAR = { 0: 'superficie', '-1': 'andar1', '-2': 'andar2', '-3': 'andar3', '-4': 'andar4' };
const ANDAR_POR_MAPA = { superficie: 0, andar1: -1, andar2: -2, andar3: -3, andar4: -4 };
const RAIO_SNAPSHOT = 2200;   // px: o que cada jogador recebe
const RAIO_SIMULACAO = 1700;  // px: IA só perto de jogador
const MAX_SNAPSHOT = 130;
const MAX_SIMULADOS = 420;
const TICK_MS = 200;

// Praças das cidades (blocos) — área segura: monstro não nasce nem
// entra, e não persegue jogador lá dentro. Mesmos pontos do cliente.
const PRACAS = [
  { mapa: 'superficie', x: 295, y: 800, raio: 13 },  // Praia (nascimento)
  { mapa: 'superficie', x: 661, y: 402, raio: 13 },  // Asgard
  { mapa: 'andar1', x: 363, y: 508, raio: 13 },      // Refúgio
  { mapa: 'andar2', x: 300, y: 706, raio: 13 },      // Midgard
  { mapa: 'andar3', x: 250, y: 306, raio: 13 },      // Fortaleza
];
// Refúgio do nascimento na superfície (retângulo em blocos + respiro)
const REFUGIO = { x: 258, y: 763, w: 74, h: 74, respiro: 6 };

function clamp(v, min, max) { return Math.min(max, Math.max(min, v)); }
function num(v, padrao) { const n = Number(v); return Number.isFinite(n) ? n : padrao; }

// RNG determinístico por slot/respawn: posição e level estáveis
function rngDe(semente) {
  let s = 2166136261 >>> 0;
  const txt = String(semente);
  for (let i = 0; i < txt.length; i++) { s ^= txt.charCodeAt(i); s = Math.imul(s, 16777619); }
  return function () {
    s = Math.imul(s ^ (s >>> 15), 2246822519);
    s ^= s >>> 13;
    s = Math.imul(s, 3266489917);
    s ^= s >>> 16;
    return (s >>> 0) / 4294967296;
  };
}

/* ---------------- leitura das definições do jogo.html ---------------- */

function extrairColisaoECaca(html) {
  const mapas = {};
  const re = /(superficie|andar1|andar2|andar3|andar4):\{ cats:(\[.*?\]),\s*caca:(\[.*?\]),\s*dados:"([A-Za-z0-9+/=]+)"/gs;
  let m;
  while ((m = re.exec(html)) !== null) {
    const cats = JSON.parse(m[2]);
    const caca = JSON.parse(m[3]);
    const bruto = Buffer.from(m[4], 'base64');
    const colisao = new Uint8Array(1000000);
    let i = 0, pos = 0;
    while (i < bruto.length && pos < 1000000) {
      let qtd = 0, desloc = 0, b;
      do { b = bruto[i++]; qtd |= (b & 127) << desloc; desloc += 7; } while (b & 128);
      let categoria = 0; desloc = 0;
      do { b = bruto[i++]; categoria |= (b & 127) << desloc; desloc += 7; } while (b & 128);
      const cat = cats[categoria] || [0, 0, 1];
      colisao.fill(cat[2] || 0, pos, Math.min(1000000, pos + qtd));
      pos += qtd;
    }
    mapas[m[1]] = { colisao, caca };
  }
  return mapas;
}

function extrairAreas(html) {
  const areas = {};
  const re = /areaNova\("([^"]+)","[^"]*","[^"]*","[^"]*","[^"]*",(\d+),(\d+),(\d+),(\d+)\)/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const cx = +m[2], cy = +m[3], tw = +m[4], th = +m[5];
    areas[m[1]] = { tx: cx - tw / 2, ty: cy - th / 2, tw, th };
  }
  return areas;
}

function extrairZonasSuperficie(html) {
  const ini = html.indexOf('var ZONAS = [');
  const fim = html.indexOf('];', ini);
  const trecho = html.slice(ini, fim);
  const zonas = [];
  const re = /zonaArea\("([^"]+)","([^"]+)",(\d+),\[(\d+),(\d+)\]\)/g;
  let m;
  while ((m = re.exec(trecho)) !== null)
    zonas.push({ area: m[1], tipo: m[2], qtd: +m[3], nivel: [+m[4], +m[5]] });
  return zonas;
}

function numeroDe(trecho, chave, padrao) {
  const m = trecho.match(new RegExp(chave + ':(-?[\\d.]+)'));
  return m ? Number(m[1]) : padrao;
}
function extrairMonstros(html) {
  const ini = html.indexOf('var MONSTROS = {');
  const fim = html.indexOf('\n};', ini);
  const trecho = html.slice(ini, fim);
  const defs = {};
  for (const linha of trecho.split('\n')) {
    const m = linha.match(/^\s*([A-Za-z][A-Za-z0-9]*)\s*:\s*\{(.*)\},?\s*$/);
    if (!m) continue;
    const corpo = m[2];
    const nivel = corpo.match(/nivel:\[(\d+),(\d+)\]/);
    defs[m[1]] = {
      nome: (corpo.match(/nome:"([^"]*)"/) || [])[1] || m[1],
      nivel: nivel ? [+nivel[1], +nivel[2]] : [1, 1],
      raio: numeroDe(corpo, 'raio', 20),
      vel: numeroDe(corpo, 'vel', 90),
      aggro: numeroDe(corpo, 'aggro', 300),
      atkCd: numeroDe(corpo, 'atkCd', 1),
      hpMult: numeroDe(corpo, 'hpMult', 1),
      danoMult: numeroDe(corpo, 'danoMult', 1),
      xpMult: numeroDe(corpo, 'xpMult', 1),
      ouroMult: numeroDe(corpo, 'ouroMult', 1),
      alcance: numeroDe(corpo, 'alcance', 0) || null,
      chefe: /chefe:true/.test(corpo),
      tanque: /tanque:true/.test(corpo),
      veneno: /veneno:true/.test(corpo),
      investida: /investida:true/.test(corpo),
      voa: /voa:true/.test(corpo),
      fantasma: /fantasma:true/.test(corpo),
      respawnSeg: numeroDe(corpo, 'respawnSeg', 0) || null,
    };
  }
  // Espelhados dos subsolos: mesma família, stats um pouco acima
  const iniE = html.indexOf('var ESPELHADOS=[');
  const fimE = html.indexOf('];', iniE);
  const trechoE = html.slice(iniE, fimE);
  const espelhados = [];
  const reE = /\["([^"]+)","([^"]+)","([^"]+)","[^"]+",\[(\d+),(\d+)\],(\d+)\]/g;
  let me;
  while ((me = reE.exec(trechoE)) !== null) {
    const base = defs[me[2]];
    if (!base) continue;
    const andar = +me[6];
    const def = { ...base, nome: me[3], nivel: [+me[4], +me[5]], chefe: false, respawnSeg: null,
      hpMult: (base.hpMult || 1) * (1 + 0.08 * andar),
      danoMult: (base.danoMult || 1) * (1 + 0.04 * andar),
      xpMult: (base.xpMult || 1) * (1 + 0.15 * andar),
      ouroMult: (base.ouroMult || 1) * (1 + 0.15 * andar) };
    defs[me[1]] = def;
    espelhados.push({ tipo: me[1], nivel: def.nivel, andar });
  }
  return { defs, espelhados };
}

function statsMonstro(def, nivel) {
  const L = Math.max(1, nivel);
  const hp = Math.round((24 + 9 * L + 0.045 * L * L) * (def.hpMult || 1));
  const dano = Math.max(1, Math.round((5 + 1.9 * L + 0.0045 * L * L) * (def.danoMult || 1)));
  const xp = Math.round((16 + 4 * L + 0.09 * L * L) * (def.xpMult || 1));
  const ouroBase = (3 + 1.2 * L + 0.02 * L * L) * (def.ouroMult || 1);
  return { hp, dano, xp,
    ouro: [Math.max(1, Math.round(ouroBase * 0.7)), Math.max(2, Math.round(ouroBase * 1.4))] };
}

// Chefes sugeridos começam DESLIGADOS (Oliver organiza), como no cliente
const CHEFES_PADRAO = [
  { monstroId: 'reiEsqueleto', mapa: 'superficie', x: 565, y: 614, nivel: 95, nivelMax: 95, respawnSeg: 420, raio: 8, ativo: false },
  { monstroId: 'principeVampiro', mapa: 'superficie', x: 465, y: 726, nivel: 116, nivelMax: 116, respawnSeg: 480, raio: 8, ativo: false },
  { monstroId: 'gargulaRainha', mapa: 'superficie', x: 591, y: 766, nivel: 190, nivelMax: 190, respawnSeg: 600, raio: 8, ativo: false },
  { monstroId: 'minotauroRei', mapa: 'superficie', x: 295, y: 590, nivel: 278, nivelMax: 278, respawnSeg: 540, raio: 8, ativo: false },
  { monstroId: 'dragaoGuardiao', mapa: 'superficie', x: 695, y: 766, nivel: 284, nivelMax: 284, respawnSeg: 600, raio: 8, ativo: false },
  { monstroId: 'demonio', mapa: 'superficie', x: 695, y: 514, nivel: 450, nivelMax: 450, respawnSeg: 900, raio: 8, ativo: false },
];

/* ---------------- sistema compartilhado ---------------- */

function criarSistemaMonstros(opcoes) {
  const players = opcoes.players;
  const sendJson = opcoes.sendJson;
  const getConfig = opcoes.getConfig;
  const log = opcoes.log || function () {};
  const jogoHtml = opcoes.jogoHtml || path.join(__dirname, 'jogo.html');

  let base = null; // definições lidas do jogo.html
  try {
    const html = fs.readFileSync(jogoHtml, 'utf8');
    const mapas = extrairColisaoECaca(html);
    const areas = extrairAreas(html);
    const zonasSup = extrairZonasSuperficie(html);
    const { defs, espelhados } = extrairMonstros(html);
    if (Object.keys(mapas).length >= 5 && Object.keys(defs).length > 50 && zonasSup.length > 20)
      base = { mapas, areas, zonasSup, defs, espelhados };
    else log('monstros: definições incompletas no jogo.html — compartilhado desligado');
  } catch (e) {
    log('monstros: não consegui ler o jogo.html (' + e.message + ') — compartilhado desligado');
  }

  let defs = {};            // espécies com ajustes do editor
  let colisaoExtra = {};    // mapa -> Map "x,y" -> colisão pintada no editor
  let colisaoImportada = {}; // mapa -> Uint8Array da colisão do .tmx importado
  let monstros = new Map(); // id -> instância (viva ou aguardando respawn)
  let geracao = 0;

  function jogadorPx(p) { return { x: p.x * TILE, y: p.y * TILE, mapa: MAPA_POR_ANDAR[p.floor] || 'superficie' }; }

  function colide(mapa, x, y, r) {
    const dados = base && base.mapas[mapa];
    if (!dados) return true;
    const pontos = [[x, y], [x - r * 0.6, y], [x + r * 0.6, y], [x, y - r * 0.6], [x, y + r * 0.6]];
    for (const [px, py] of pontos) {
      const tx = Math.floor(px / TILE), ty = Math.floor(py / TILE);
      if (tx < 0 || ty < 0 || tx >= 1000 || ty >= 1000) return true;
      const extra = colisaoExtra[mapa] && colisaoExtra[mapa].get(tx + ',' + ty);
      const imp = colisaoImportada[mapa];
      const c = extra != null ? extra : (imp ? imp[ty * 1000 + tx] : dados.colisao[ty * 1000 + tx]);
      if (c !== 0) return true;
    }
    return false;
  }
  function emAreaSegura(mapa, x, y) {
    const bx = x / TILE, by = y / TILE;
    if (mapa === 'superficie' &&
        bx > REFUGIO.x - REFUGIO.respiro && bx < REFUGIO.x + REFUGIO.w + REFUGIO.respiro &&
        by > REFUGIO.y - REFUGIO.respiro && by < REFUGIO.y + REFUGIO.h + REFUGIO.respiro)
      return true;
    for (const p of PRACAS) {
      if (p.mapa !== mapa) continue;
      if (Math.hypot(bx - p.x, by - p.y) < p.raio) return true;
    }
    return false;
  }
  function pontoValido(mapa, x, y, r, def) {
    if (emAreaSegura(mapa, x, y)) return false;
    if (def && (def.voa || def.fantasma)) {
      const tx = Math.floor(x / TILE), ty = Math.floor(y / TILE);
      return tx >= 1 && ty >= 1 && tx < 999 && ty < 999;
    }
    return !colide(mapa, x, y, r);
  }

  /* Entradas de spawn padrão: iguais às do cliente (spawnsPadraoEditor) */
  function spawnsPadrao() {
    const lista = base.zonasSup.map((z, i) => ({
      id: 'sup-' + z.area + '-' + z.tipo + '-' + i, monstroId: z.tipo, mapa: 'superficie',
      area: z.area, x: null, y: null, raio: 20, quantidade: z.qtd,
      nivelMin: z.nivel[0], nivelMax: z.nivel[1], respawnSeg: 9, ativo: true, retangulos: null,
    }));
    for (const mapa of ['andar1', 'andar2', 'andar3', 'andar4']) {
      const andar = -ANDAR_POR_MAPA[mapa];
      const familias = base.espelhados.filter((e) => e.andar === andar);
      const grupos = {};
      (base.mapas[mapa].caca || []).forEach((r, i) => {
        for (let k = 0; k < 3; k++) {
          const fam = familias[(i * 3 + k) % familias.length];
          if (!fam) continue;
          let g = grupos[fam.tipo];
          if (!g) g = grupos[fam.tipo] = { id: mapa + '-' + fam.tipo, monstroId: fam.tipo, mapa,
            area: mapa, x: null, y: null, raio: 20, quantidade: 0,
            nivelMin: fam.nivel[0], nivelMax: fam.nivel[1], respawnSeg: 9, ativo: true, retangulos: [] };
          g.quantidade += 1;
          g.retangulos.push([r[0], r[1], r[2], r[3]]);
        }
      });
      for (const tipo of Object.keys(grupos)) lista.push(grupos[tipo]);
    }
    return lista;
  }

  /* Zonas (retângulos em px) de uma entrada de spawn, como no cliente */
  function zonasDaEntrada(sp) {
    const zonas = [];
    const qtdTotal = Math.max(0, Math.min(700, Math.round(num(sp.quantidade, 0))));
    if (!sp.ativo || qtdTotal <= 0 || !defs[sp.monstroId]) return zonas;
    const mapa = ANDAR_POR_MAPA[sp.mapa] != null ? sp.mapa : 'superficie';
    function baseZona(zona, q) {
      zona.mapa = mapa; zona.tipo = sp.monstroId; zona.qtd = q;
      zona.nivel = [Math.max(1, Math.round(num(sp.nivelMin, 1))),
                    Math.max(1, Math.round(num(sp.nivelMax, sp.nivelMin || 1)))];
      if (zona.nivel[1] < zona.nivel[0]) zona.nivel[1] = zona.nivel[0];
      zona.respawnSeg = clamp(num(sp.respawnSeg, 9), 1, 86400);
      zona.spawnId = String(sp.id || (mapa + '-' + sp.monstroId)).slice(0, 80);
      zonas.push(zona);
    }
    let rets = Array.isArray(sp.retangulos) && sp.retangulos.length ? sp.retangulos : null;
    if (!rets && sp.area === mapa && mapa !== 'superficie' && base.mapas[mapa])
      rets = base.mapas[mapa].caca;
    if (rets && rets.length) {
      const cont = {};
      for (let i = 0; i < qtdTotal; i++) cont[i % rets.length] = (cont[i % rets.length] || 0) + 1;
      for (const k of Object.keys(cont)) {
        const r = rets[Number(k)];
        if (!Array.isArray(r) || r.length < 4) continue;
        baseZona({ area: sp.area || mapa,
          x: [(r[0] + 1) * TILE, (r[0] + r[2] - 1) * TILE],
          y: [(r[1] + 1) * TILE, (r[1] + r[3] - 1) * TILE] }, cont[k]);
      }
    } else if (sp.area && mapa === 'superficie' && base.areas[sp.area]) {
      const a = base.areas[sp.area];
      baseZona({ area: sp.area,
        x: [(a.tx + 5) * TILE, (a.tx + a.tw - 5) * TILE],
        y: [(a.ty + 5) * TILE, (a.ty + a.th - 5) * TILE] }, qtdTotal);
    } else if (sp.x != null && sp.y != null) {
      const cx = (num(sp.x, 500) + 0.5) * TILE, cy = (num(sp.y, 500) + 0.5) * TILE;
      const rr = clamp(num(sp.raio, 20), 1, 200) * TILE;
      baseZona({ area: sp.area || null, cx, cy,
        x: [Math.max(0, cx - rr), Math.min(1000 * TILE, cx + rr)],
        y: [Math.max(0, cy - rr), Math.min(1000 * TILE, cy + rr)] }, qtdTotal);
    } else {
      baseZona({ area: sp.area || null, x: [10 * TILE, 990 * TILE], y: [10 * TILE, 990 * TILE] }, qtdTotal);
    }
    return zonas;
  }

  function aplicarAjustesEditor() {
    defs = {};
    for (const k of Object.keys(base.defs)) defs[k] = { ...base.defs[k] };
    colisaoExtra = {};
    const cfg = getConfig();
    const ajustes = cfg && cfg.ajustes ? cfg.ajustes : {};
    const cfgMonstros = ajustes.monstros && typeof ajustes.monstros === 'object' ? ajustes.monstros : {};
    for (const mid of Object.keys(cfgMonstros)) {
      const o = cfgMonstros[mid];
      if (!o || typeof o !== 'object') continue;
      if (!defs[mid]) {
        if (!o.novo) continue;
        defs[mid] = { nome: o.nome || mid, nivel: [o.nivelMin || 1, o.nivelMax || o.nivelMin || 1],
          raio: clamp(num(o.raio, 20), 6, 80), vel: clamp(num(o.vel, 90), 10, 400),
          aggro: 300, atkCd: 1, hpMult: 1, danoMult: 1, xpMult: 1, ouroMult: 1,
          alcance: null, chefe: false, tanque: false, veneno: false, investida: false,
          voa: false, fantasma: false, respawnSeg: null };
      }
      const def = defs[mid], original = base.defs[mid] || def;
      if (o.nome) def.nome = String(o.nome).slice(0, 60);
      if (o.nivelMin != null || o.nivelMax != null)
        def.nivel = [o.nivelMin != null ? Math.max(1, Math.round(num(o.nivelMin, 1))) : def.nivel[0],
                     o.nivelMax != null ? Math.max(1, Math.round(num(o.nivelMax, 1))) : def.nivel[1]];
      if (o.vidaMult != null) def.hpMult = (original.hpMult || 1) * clamp(num(o.vidaMult, 1), 0.05, 50);
      if (o.danoMult != null) def.danoMult = (original.danoMult || 1) * clamp(num(o.danoMult, 1), 0.05, 50);
      if (o.xpMult != null) def.xpMult = clamp(num(o.xpMult, 1), 0, 50);
      if (o.ouroMult != null) def.ouroMult = clamp(num(o.ouroMult, 1), 0, 50);
      if (o.chefe != null) def.chefe = o.chefe === true;
    }
    // Mapa importado do Tiled: a colisão dele vale por cima da base
    // (pinturas do editor, logo abaixo, valem por cima dos dois).
    colisaoImportada = {};
    const mt = ajustes.mapasTiled && typeof ajustes.mapasTiled === 'object' ? ajustes.mapasTiled : {};
    for (const id of Object.keys(mt)) {
      if (ANDAR_POR_MAPA[id] == null || !mt[id] || typeof mt[id].colisao !== 'string') continue;
      try {
        const bruto = Buffer.from(mt[id].colisao, 'base64');
        const arr = new Uint8Array(1000000);
        let i = 0, pos = 0;
        const ler = () => { let v = 0, d = 0, b;
          do { b = bruto[i++]; v |= (b & 127) << d; d += 7; } while (b & 128); return v >>> 0; };
        while (pos < 1000000 && i < bruto.length) {
          const qtd = ler(), v = ler();
          arr.fill(Math.min(2, v), pos, Math.min(1000000, pos + qtd)); pos += qtd;
        }
        if (pos >= 1000000) colisaoImportada[id] = arr;
      } catch (_) {}
    }
    for (const c of (Array.isArray(ajustes.mapa) ? ajustes.mapa : [])) {
      if (!c || ANDAR_POR_MAPA[c.mapa] == null) continue;
      if (!colisaoExtra[c.mapa]) colisaoExtra[c.mapa] = new Map();
      colisaoExtra[c.mapa].set(c.x + ',' + c.y, clamp(Math.round(num(c.colisao, 0)), 0, 2));
    }
    return ajustes;
  }

  function nascer(m, primeiraVez) {
    const def = defs[m.tipo];
    const rng = rngDe(m.id + ':' + m.vezes);
    const nivel = m.zona.nivel[0] + Math.floor(rng() * (m.zona.nivel[1] - m.zona.nivel[0] + 1));
    const st = statsMonstro(def, nivel);
    let x = m.casaX, y = m.casaY, achou = false;
    if (m.zona.exatoX != null && primeiraVez) {
      x = m.zona.exatoX; y = m.zona.exatoY;
      achou = pontoValido(m.mapa, x, y, def.raio, def);
    }
    for (let tentativa = 0; tentativa < 240 && !achou; tentativa++) {
      x = m.zona.x[0] + def.raio + rng() * Math.max(1, (m.zona.x[1] - m.zona.x[0]) - def.raio * 2);
      y = m.zona.y[0] + def.raio + rng() * Math.max(1, (m.zona.y[1] - m.zona.y[0]) - def.raio * 2);
      if (!pontoValido(m.mapa, x, y, def.raio, def)) continue;
      let pertoDemais = false;
      for (const o of monstros.values()) {
        if (o === m || !o.vivo || o.mapa !== m.mapa) continue;
        const dx = x - o.x, dy = y - o.y;
        if (dx * dx + dy * dy < 180 * 180) { pertoDemais = true; break; }
      }
      if (pertoDemais && tentativa < 120) continue;
      achou = true;
    }
    if (!achou) {
      // varredura da zona: acha qualquer chão válido (zona apertada
      // entre área segura/água não fica vazia à toa)
      const passo = TILE * 2;
      const inicioX = m.zona.x[0] + (m.vezes % 7) * TILE;
      for (let gy = m.zona.y[0] + def.raio; gy < m.zona.y[1] && !achou; gy += passo)
        for (let gx = inicioX + def.raio; gx < m.zona.x[1]; gx += passo)
          if (pontoValido(m.mapa, gx, gy, def.raio, def)) { x = gx; y = gy; achou = true; break; }
    }
    if (!achou) { // zona sem chão válido agora: tenta de novo em 30s
      m.vivo = false; m.respawnEm = Date.now() + 30000; return false;
    }
    m.nivel = nivel; m.x = x; m.y = y; m.casaX = x; m.casaY = y;
    m.tx = x; m.ty = y; m.hp = st.hp; m.hpMax = st.hp;
    m.dano = st.dano; m.xp = st.xp; m.ouro = st.ouro;
    m.dir = rng() * 6.28; m.aggro = false; m.alvoId = null;
    m.atkTimer = 0.2 + rng() * 0.6; m.wt = rng() * 2;
    m.semDanoT = 99; m.participantes = new Map();
    m.vivo = true; m.respawnEm = 0;
    return true;
  }

  function reconstruir(motivo) {
    if (!base) return;
    const ajustes = aplicarAjustesEditor();
    const antigos = monstros;
    monstros = new Map();
    geracao++;
    const entradas = Array.isArray(ajustes.spawns) ? ajustes.spawns.slice(0, 600) : spawnsPadrao();
    const chefes = Array.isArray(ajustes.chefes) ? ajustes.chefes.slice(0, 200) : CHEFES_PADRAO;
    let total = 0;
    function adicionarZona(zona, indiceBase) {
      for (let i = 0; i < zona.qtd && total < 1400; i++) {
        const id = zona.spawnId + '#' + (indiceBase + i);
        const def = defs[zona.tipo];
        const m = { id, tipo: zona.tipo, mapa: zona.mapa, andar: ANDAR_POR_MAPA[zona.mapa],
          zona, area: zona.area || zona.mapa, chefe: !!(def && def.chefe) || !!zona.chefeEditor,
          respawnSeg: zona.respawnSeg, vezes: 0, vivo: false, respawnEm: 0,
          x: 0, y: 0, casaX: 0, casaY: 0, tx: 0, ty: 0, nivel: zona.nivel[0],
          hp: 1, hpMax: 1, dano: 1, xp: 0, ouro: [1, 2], dir: 0, aggro: false,
          alvoId: null, atkTimer: 0.5, wt: 0, semDanoT: 99, participantes: new Map() };
        monstros.set(id, m);
        total++;
        const antigo = antigos.get(id);
        if (antigo && antigo.tipo === m.tipo && antigo.mapa === m.mapa) {
          // config republicada: mantém posição/vida de quem já estava vivo
          Object.assign(m, { x: antigo.x, y: antigo.y, casaX: antigo.casaX, casaY: antigo.casaY,
            tx: antigo.tx, ty: antigo.ty, nivel: antigo.nivel, vezes: antigo.vezes,
            vivo: antigo.vivo, respawnEm: antigo.respawnEm, dir: antigo.dir,
            participantes: antigo.participantes, semDanoT: antigo.semDanoT });
          const st = statsMonstro(def, m.nivel);
          const fracao = antigo.hpMax > 0 ? antigo.hp / antigo.hpMax : 1;
          m.hpMax = st.hp; m.hp = Math.max(m.vivo ? 1 : 0, Math.round(st.hp * fracao));
          m.dano = st.dano; m.xp = st.xp; m.ouro = st.ouro;
          if (!m.vivo && !m.respawnEm) nascer(m, true);
        } else {
          nascer(m, true);
        }
      }
    }
    for (const sp of entradas) {
      if (!sp || typeof sp !== 'object') continue;
      let indice = 0;
      for (const zona of zonasDaEntrada(sp)) { adicionarZona(zona, indice); indice += zona.qtd; }
    }
    for (const ch of chefes) {
      if (!ch || !ch.ativo || !defs[ch.monstroId]) continue; // chefe só se Oliver ligar
      const mapa = ANDAR_POR_MAPA[ch.mapa] != null ? ch.mapa : 'superficie';
      const cx = (num(ch.x, 500) + 0.5) * TILE, cy = (num(ch.y, 500) + 0.5) * TILE;
      const rr = clamp(num(ch.raio, 8), 1, 60) * TILE;
      adicionarZona({ tipo: ch.monstroId, qtd: 1, mapa, area: mapa, chefeEditor: true,
        exatoX: cx, exatoY: cy,
        nivel: [Math.max(1, Math.round(num(ch.nivel, 1))),
                Math.max(1, Math.round(num(ch.nivelMax, ch.nivel || 1)))],
        respawnSeg: clamp(num(ch.respawnSeg, 300), 1, 86400),
        spawnId: 'chefe-' + ch.monstroId + '-' + mapa,
        x: [Math.max(0, cx - rr), Math.min(1000 * TILE, cx + rr)],
        y: [Math.max(0, cy - rr), Math.min(1000 * TILE, cy + rr)] }, 0);
    }
    const vivos = [...monstros.values()].filter((m) => m.vivo).length;
    log('monstros compartilhados: ' + vivos + ' vivos de ' + monstros.size +
        ' spawns (' + (motivo || 'início') + ')');
    // quem está online recebe o estado novo na hora
    for (const p of players.values()) if (p.joined && !p.closed) enviarSnapshot(p);
  }

  function publico(m) {
    return { id: m.id, tipo: m.tipo, nivel: m.nivel, mapa: m.mapa, andar: m.andar,
      area: m.area, x: Math.round(m.x), y: Math.round(m.y),
      hp: Math.max(0, Math.round(m.hp)), hpMax: m.hpMax,
      dir: Math.round(m.dir * 100) / 100, aggro: !!m.aggro, chefe: !!m.chefe };
  }

  function pertoDeJogador(m, raio) {
    for (const p of players.values()) {
      if (!p.joined || p.closed || p.floor !== m.andar) continue;
      const jp = jogadorPx(p);
      const dx = m.x - jp.x, dy = m.y - jp.y;
      if (dx * dx + dy * dy <= raio * raio) return true;
    }
    return false;
  }
  function enviarPerto(m, obj, raio) {
    const limite = (raio || RAIO_SNAPSHOT) * (raio || RAIO_SNAPSHOT);
    for (const p of players.values()) {
      if (!p.joined || p.closed || p.floor !== m.andar) continue;
      const jp = jogadorPx(p);
      const dx = m.x - jp.x, dy = m.y - jp.y;
      if (dx * dx + dy * dy <= limite) sendJson(p, obj);
    }
  }
  function enviarSnapshot(p) {
    if (!base || !p.joined) return;
    const jp = jogadorPx(p);
    const lista = [];
    for (const m of monstros.values()) {
      if (!m.vivo || m.andar !== p.floor) continue;
      const dx = m.x - jp.x, dy = m.y - jp.y, d2 = dx * dx + dy * dy;
      if (d2 <= RAIO_SNAPSHOT * RAIO_SNAPSHOT) lista.push([d2, m]);
    }
    lista.sort((a, b) => a[0] - b[0]);
    // formato compacto: [id,tipo,nivel,x,y,hp,hpMax,dir,aggro,area,chefe]
    sendJson(p, { type: 'monstros', andar: p.floor, geracao,
      monstros: lista.slice(0, MAX_SNAPSHOT).map(([, m]) =>
        [m.id, m.tipo, m.nivel, Math.round(m.x), Math.round(m.y),
         Math.max(0, Math.round(m.hp)), m.hpMax,
         Math.round(m.dir * 100) / 100, m.aggro ? 1 : 0, m.area, m.chefe ? 1 : 0]) });
  }

  function mover(m, dx, dy) {
    const def = defs[m.tipo];
    const livre = (x, y) => {
      if (x < m.zona.x[0] + def.raio || x > m.zona.x[1] - def.raio ||
          y < m.zona.y[0] + def.raio || y > m.zona.y[1] - def.raio) return false;
      if (emAreaSegura(m.mapa, x, y)) return false;
      if (def.voa || def.fantasma) return true;
      return !colide(m.mapa, x, y, def.raio);
    };
    if (livre(m.x + dx, m.y + dy)) { m.x += dx; m.y += dy; return; }
    if (livre(m.x + dx, m.y)) { m.x += dx; return; }
    if (livre(m.x, m.y + dy)) { m.y += dy; }
  }

  function tick() {
    if (!base || players.size === 0) return;
    const agora = Date.now();
    const dt = TICK_MS / 1000;
    // respawns vencidos voltam para todos (mesmo sem ninguém perto,
    // o próximo snapshot já mostra o monstro novo)
    for (const m of monstros.values()) {
      if (!m.vivo && m.respawnEm && agora >= m.respawnEm) {
        m.vezes++;
        if (nascer(m, false)) enviarPerto(m, { type: 'monstro_nasceu', monstro: publico(m) });
      }
    }
    // candidatos à simulação: vivos perto de algum jogador do andar
    const jogadoresPorAndar = {};
    for (const p of players.values()) {
      if (!p.joined || p.closed) continue;
      (jogadoresPorAndar[p.floor] = jogadoresPorAndar[p.floor] || []).push(p);
    }
    const ativos = [];
    for (const m of monstros.values()) {
      if (!m.vivo) continue;
      const lista = jogadoresPorAndar[m.andar];
      if (!lista) continue;
      let perto = false;
      for (const p of lista) {
        const jp = jogadorPx(p);
        const dx = m.x - jp.x, dy = m.y - jp.y;
        if (dx * dx + dy * dy <= RAIO_SIMULACAO * RAIO_SIMULACAO) { perto = true; break; }
      }
      if (perto) ativos.push(m);
      if (ativos.length >= MAX_SIMULADOS) break;
    }
    // teto de perseguidores por jogador (como no cliente: 6)
    const perseguidores = new Map();
    for (const m of ativos) {
      const def = defs[m.tipo];
      m.semDanoT += dt;
      m.atkTimer -= dt;
      // regeneração Lv.50+ igual ao cliente
      if (m.nivel >= 50 && m.hp > 0 && m.hp < m.hpMax) {
        let taxa = Math.min(0.008, 0.0025 + (m.nivel - 50) * 0.000011);
        if (def.chefe) taxa *= 0.5;
        if (m.semDanoT < 3) taxa *= 0.15;
        else if (!m.aggro) taxa *= 2.2;
        m.hp = Math.min(m.hpMax, m.hp + m.hpMax * taxa * dt);
      }
      // alvo: jogador mais perto dentro do aggro, fora de área segura
      let alvo = null, alvoD = Infinity;
      for (const p of (jogadoresPorAndar[m.andar] || [])) {
        if (p.hp <= 0) continue;
        const jp = jogadorPx(p);
        const d = Math.hypot(jp.x - m.x, jp.y - m.y);
        const jaPersegue = m.aggro && m.alvoId === p.id;
        if (d < (jaPersegue ? def.aggro * 1.9 : def.aggro) && d < alvoD &&
            !emAreaSegura(m.mapa, jp.x, jp.y)) { alvo = p; alvoD = d; }
      }
      const casaD = Math.hypot(m.x - m.casaX, m.y - m.casaY);
      if (!alvo || casaD > 1050) { m.aggro = false; m.alvoId = null; alvo = null; }
      if (alvo) {
        if (!m.aggro || m.alvoId !== alvo.id) { m.aggro = true; m.alvoId = alvo.id; }
        if (!perseguidores.has(alvo.id)) perseguidores.set(alvo.id, []);
        perseguidores.get(alvo.id).push([alvoD, m]);
      }
      m._alvo = alvo; m._alvoD = alvoD;
    }
    for (const [, lista] of perseguidores) {
      if (lista.length <= 6) continue;
      lista.sort((a, b) => a[0] - b[0]);
      for (let i = 6; i < lista.length; i++) {
        lista[i][1].aggro = false; lista[i][1].alvoId = null; lista[i][1]._alvo = null;
      }
    }
    for (const m of ativos) {
      const def = defs[m.tipo];
      const alvo = m._alvo, d = m._alvoD;
      delete m._alvo; delete m._alvoD;
      if (alvo && m.aggro) {
        const jp = jogadorPx(alvo);
        const ang = Math.atan2(jp.y - m.y, jp.x - m.x);
        m.dir = ang;
        if (def.alcance && d <= def.alcance && d > 125) {
          if (m.atkTimer <= 0) {
            m.atkTimer = def.atkCd * 1.45;
            sendJson(alvo, { type: 'monstro_ataque', id: m.id, dano: m.dano, ang,
              veneno: def.veneno ? Math.max(2, Math.round(m.dano * 0.16)) : 0,
              projetil: true, x: Math.round(m.x), y: Math.round(m.y) });
          }
        } else if (d > def.raio + 26) {
          const vel = def.vel * (def.investida && d > 150 ? 1.55 : 1);
          mover(m, Math.cos(ang) * vel * dt, Math.sin(ang) * vel * dt);
        } else if (m.atkTimer <= 0) {
          m.atkTimer = def.atkCd;
          sendJson(alvo, { type: 'monstro_ataque', id: m.id, dano: m.dano, ang,
            veneno: def.veneno ? Math.max(2, Math.round(m.dano * 0.16)) : 0,
            projetil: false, x: Math.round(m.x), y: Math.round(m.y) });
        }
      } else {
        m.wt -= dt;
        if (m.wt <= 0) {
          m.wt = 1.6 + Math.random() * 2.4;
          m.tx = clamp(m.casaX + (Math.random() * 300 - 150), m.zona.x[0], m.zona.x[1]);
          m.ty = clamp(m.casaY + (Math.random() * 300 - 150), m.zona.y[0], m.zona.y[1]);
          if (!pontoValido(m.mapa, m.tx, m.ty, def.raio, def)) { m.tx = m.casaX; m.ty = m.casaY; }
        }
        const dx = m.tx - m.x, dy = m.ty - m.y, dd = Math.hypot(dx, dy);
        if (dd > 10) {
          m.dir = Math.atan2(dy, dx);
          mover(m, dx / dd * def.vel * 0.42 * dt, dy / dd * def.vel * 0.42 * dt);
        }
      }
    }
    // snapshot periódico (400ms): posição/vida iguais para quem
    // está perto; dano/morte/respawn vão na hora como evento
    tick.contador = (tick.contador || 0) + 1;
    if (tick.contador % 2 === 0)
      for (const p of players.values()) if (p.joined && !p.closed) enviarSnapshot(p);
  }

  function morrer(m, matador) {
    m.vivo = false;
    m.hp = 0;
    m.aggro = false; m.alvoId = null;
    m.respawnEm = Date.now() + m.respawnSeg * 1000;
    const agora = Date.now();
    const participantes = [...m.participantes.values()]
      .filter((pt) => agora - pt.ultimoEm < 90000 && pt.dano > 0);
    const danoTotal = participantes.reduce((s, pt) => s + pt.dano, 0) || 1;
    // drop uma vez só: golpe final; se ele saiu, maior dano online
    let donoDrop = matador && participantes.some((pt) => pt.id === matador.id) ? matador : null;
    if (!donoDrop) {
      const ordenados = participantes.slice().sort((a, b) => b.dano - a.dano);
      for (const pt of ordenados) {
        const conn = players.get(pt.id);
        if (conn && conn.joined && !conn.closed) { donoDrop = conn; break; }
      }
    }
    enviarPerto(m, { type: 'monstro_morreu', id: m.id, tipo: m.tipo, nivel: m.nivel,
      area: m.area, mapa: m.mapa, x: Math.round(m.x), y: Math.round(m.y),
      matadorId: matador ? matador.id : null, chefe: !!m.chefe });
    for (const pt of participantes) {
      const conn = players.get(pt.id);
      if (!conn || !conn.joined || conn.closed) continue;
      const fracao = pt.dano / danoTotal;
      sendJson(conn, { type: 'monstro_recompensa', id: m.id, tipo: m.tipo,
        nivel: m.nivel, area: m.area, mapa: m.mapa,
        x: Math.round(m.x), y: Math.round(m.y),
        xp: Math.max(1, Math.round(m.xp * fracao)),
        fracao: Math.round(fracao * 1000) / 1000,
        matador: !!(matador && pt.id === matador.id),
        drop: !!(donoDrop && pt.id === donoDrop.id),
        chefe: !!m.chefe, ouro: m.ouro });
    }
    m.participantes = new Map();
  }

  function receberDano(conn, msg) {
    if (!base || !conn.joined) return;
    const m = monstros.get(String(msg.id || ''));
    if (!m || !m.vivo || m.andar !== conn.floor || conn.hp <= 0) return;
    const jp = jogadorPx(conn);
    const dist = Math.hypot(jp.x - m.x, jp.y - m.y);
    if (dist > 620) return; // fora de qualquer alcance: ignora
    // limite de golpes por jogador (AoE bate em vários de uma vez)
    const agora = Date.now();
    conn._golpesMonstro = (conn._golpesMonstro || []).filter((t) => agora - t < 2000);
    if (conn._golpesMonstro.length >= 60) return;
    conn._golpesMonstro.push(agora);
    const teto = 2000000;
    const danoBase = clamp(num(msg.dano, 0), 0, teto);
    if (danoBase <= 0) return;
    const def = defs[m.tipo];
    const crit = Math.random() < 0.12;
    const dano = Math.max(1, Math.round(danoBase * (0.85 + Math.random() * 0.3) * (crit ? 1.6 : 1)));
    m.hp -= dano;
    m.semDanoT = 0;
    m.aggro = true; m.alvoId = conn.id;
    const ang = num(msg.ang, Math.atan2(m.y - jp.y, m.x - jp.x));
    const recuo = def.tanque ? 4 : 13;
    mover(m, Math.cos(ang) * recuo, Math.sin(ang) * recuo);
    let pt = m.participantes.get(conn.id);
    if (!pt) { pt = { id: conn.id, nome: conn.name, dano: 0, ultimoEm: agora }; m.participantes.set(conn.id, pt); }
    pt.dano += dano; pt.ultimoEm = agora;
    enviarPerto(m, { type: 'monstro_dano', id: m.id, dano, crit,
      hp: Math.max(0, Math.round(m.hp)), hpMax: m.hpMax,
      x: Math.round(m.x), y: Math.round(m.y), atacanteId: conn.id,
      fonte: msg.fonte === 'especial' ? 'especial' : 'normal' });
    if (m.hp <= 0) morrer(m, conn);
  }

  let timer = null;
  return {
    ativo: !!base,
    iniciar() {
      if (!base) return;
      reconstruir('início');
      if (!timer) timer = setInterval(tick, TICK_MS);
      if (timer.unref) timer.unref();
    },
    reconstruir,
    enviarSnapshot,
    receberDano,
    // painel: os mesmos monstros vivos do servidor
    listaPainel() {
      if (!base) return [];
      const lista = [];
      for (const m of monstros.values()) {
        if (!m.vivo) continue;
        lista.push({ id: m.id, tipo: m.tipo, nivel: m.nivel, andar: m.andar,
          x: Math.round(m.x / TILE), y: Math.round(m.y / TILE),
          hp: Math.max(0, Math.round(m.hp)), maxHp: m.hpMax, chefe: !!m.chefe });
        if (lista.length >= 900) break;
      }
      return lista;
    },
    vivos() {
      let n = 0;
      for (const m of monstros.values()) if (m.vivo) n++;
      return n;
    },
  };
}

module.exports = { criarSistemaMonstros };
