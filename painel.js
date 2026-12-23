'use strict';
// Painel do servidor — página única servida em /painel pelo server.js.
// Abas: Visão do jogo (mapa ao vivo), Personagens, Itens, Mapas e
// Monstros. O catálogo (itens/monstros/mapas/sprites) vem do próprio
// jogo: o painel carrega /?painel=1 num iframe escondido e lê
// window.__REINOS_PAINEL__ — fonte única, sem lista duplicada aqui.
// Jogadores/inventário/monstros ao vivo vêm de /api/players (token).
exports.html = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Painel do Servidor — Reinos de Brisa</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:#10101c;color:#f2f2fa;font-family:system-ui,sans-serif;padding:16px}
h1{font-size:24px;margin:0}h2{margin:18px 0 8px}h3{margin:14px 0 6px}
.sub{color:#a8abc4;margin:4px 0 14px}
.badge{background:#14532d;color:#bbf7d0;border-radius:999px;padding:4px 12px;font-weight:700;white-space:nowrap}
.top{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}
input,button,select{background:#1d1d30;color:#f2f2fa;border:1px solid #3a3a58;border-radius:10px;padding:9px 12px;font-size:15px}
button{cursor:pointer}button:hover{border-color:#f59e0b}
button.ativo{background:#f59e0b;color:#1c1206;border-color:#f59e0b;font-weight:700}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.tabs{display:flex;gap:8px;flex-wrap:wrap;margin:16px 0 4px}
.tabs button{font-size:16px;padding:11px 16px;border-radius:12px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px;margin-top:14px}
.gridItens{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:12px;margin-top:14px}
.card{background:#1d1d30;border:1px solid #343452;border-radius:16px;padding:14px;text-align:left;width:100%}
button.card{cursor:pointer}button.card:hover,.card:hover{border-color:#f59e0b}
.card b{font-size:17px}.muted{color:#a8abc4}.act{font-weight:700;margin:6px 0 2px}
.bar{height:8px;background:#343452;border-radius:99px;margin-top:6px;overflow:hidden}.bar i{display:block;height:100%}
.hp i{background:#ef4444}.mp i{background:#3b82f6}
.spriteJogo{display:inline-block;vertical-align:middle;background-repeat:no-repeat;image-rendering:pixelated;flex:none}
.avatar{float:left;width:54px;height:64px;border-radius:12px;margin-right:12px;display:flex;align-items:center;justify-content:center;font-size:26px;font-weight:800}
.detail{background:#1d1d30;border:1px solid #343452;border-radius:16px;padding:16px;margin-top:16px}
.chips{display:flex;flex-wrap:wrap;gap:8px}.chip{background:#262640;border-radius:10px;padding:7px 10px}
.inv{columns:2;line-height:1.7}@media(max-width:640px){.inv{columns:1}}
section{margin-top:22px}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:14px 0}
.stat{background:#1d1d30;border:1px solid #343452;border-radius:16px;padding:14px}
.stat b{font-size:28px;display:block}
.mapaWrap{background:#07060c;border:1px solid #343452;border-radius:16px;overflow:hidden;margin-top:12px}
.mapaWrap canvas{display:block;width:100%;height:auto;touch-action:none;cursor:grab}
.mapaWrap canvas:active{cursor:grabbing}
.sprite{float:left;width:56px;height:56px;margin-right:12px;background:#141424;border:1px solid #343452;border-radius:12px;image-rendering:pixelated}
.linha{margin:3px 0}.pequeno{font-size:13px}
ul.compacto{margin:6px 0;padding-left:18px;line-height:1.55}
.listaLocais{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:10px;margin-top:10px}
.local{background:#1d1d30;border:1px solid #343452;border-radius:12px;padding:10px 12px;text-align:left;width:100%}
.local:hover{border-color:#f59e0b}
.oculto{display:none}
.aviso{background:#262640;border:1px solid #3a3a58;border-radius:12px;padding:12px 14px;margin-top:12px}
</style></head><body>
<div class="top"><div><h1>Painel do Servidor — Reinos de Brisa</h1>
<div class="sub">Visão do jogo, personagens, itens, mapas e monstros · atualização ao vivo</div></div>
<span class="badge" id="online">● 0 online</span></div>
<div class="row" id="login">
<input id="token" type="password" placeholder="Token do painel" autocomplete="off">
<button id="entrar">Entrar</button><span class="muted" id="msg">Entre com o token para ver o painel.</span></div>

<div id="app" class="oculto">
<nav class="tabs" id="abas">
<button data-aba="visao" class="ativo">🗺️ Visão do jogo</button>
<button data-aba="personagens">👥 Personagens</button>
<button data-aba="itens">🎒 Itens</button>
<button data-aba="mapas">🧭 Mapas</button>
<button data-aba="monstros">👹 Monstros</button>
<button id="abrirEditor" type="button">🛠️ Editor de Jogo (mapa/monstros/itens/sprites/drops/preços/spawns/chefes)</button>
</nav>
<div class="muted pequeno" id="catalogoStatus">Carregando o catálogo do jogo…</div>

<section id="aba-visao">
<div class="stats" id="stats"></div>
<div class="row" id="visaoAndares"></div>
<div class="row" style="margin-top:8px">
<button id="visaoZoomMais">Zoom +</button><button id="visaoZoomMenos">Zoom −</button>
<button id="visaoMonstros" class="ativo">👹 Monstros ao vivo</button>
<span class="muted pequeno">Arraste para mover · rodinha dá zoom · clique num jogador para ver inventário e posição</span></div>
<div class="mapaWrap"><canvas id="mapaVisao" width="1200" height="1000"></canvas></div>
<div class="muted pequeno" style="margin-top:6px">🔵 jogador online · 🔴 monstro · 🟣 chefe. Os monstros são os do servidor, os mesmos para todos os jogadores online naquele andar.</div>
<div id="visaoInfo"></div>
<div id="visaoDetail"></div>
</section>

<section id="aba-personagens" class="oculto">
<div class="row">
<input id="busca" placeholder="Buscar personagem">
<select id="classe"><option value="">Todas as classes</option><option>Guerreiro</option><option>Arqueiro</option><option>Mago</option></select>
</div>
<div class="grid" id="grid"></div>
<div id="detail"></div>
<h2>Whitelist do Desenvolvedor</h2>
<p class="muted">Personagens desta lista são reconhecidos como Desenvolvedor ao conectar.</p>
<div class="row"><input id="wlNome" placeholder="Nome do personagem"><button id="wlAdd">Adicionar</button></div>
<div class="chips" id="wl" style="margin-top:10px"></div>
</section>

<section>
<h2>👤 Contas de jogadores</h2>
<p class="muted" id="avisoDisco"></p>
<div id="contas"><span class="muted">Carregando…</span></div>
<h3>💾 Backup (contas + edições + whitelist)</h3>
<p class="muted">Com o banco Neon ligado (DATABASE_URL no Render), contas e edições ficam guardadas fora do servidor e sobrevivem a redeploy/reinício. Sem banco, o disco do Render free é temporário. O backup JSON abaixo continua valendo como segurança extra.</p>
<div class="row">
<button id="backupExportar" type="button">⬇ Exportar backup JSON</button>
<label>Importar backup <input id="backupArquivo" type="file" accept="application/json"></label>
</div>
<p class="muted" id="backupMsg"></p>
<h3>🕘 Histórico de alterações</h3>
<div id="historico"><span class="muted">—</span></div>
</section>

<section id="aba-itens" class="oculto">
<div class="row">
<input id="buscaItem" placeholder="Buscar item (nome, tipo, onde cai…)" style="min-width:260px">
<select id="catItem">
<option value="">Todas as categorias</option>
<option value="armas">⚔️ Armas</option>
<option value="armaduras">🛡️ Armaduras</option>
<option value="acessorios">💍 Acessórios</option>
<option value="bolsas">🎒 Bolsas</option>
<option value="consumiveis">🧪 Consumíveis</option>
<option value="unicos">👑 Únicos de chefes</option>
</select>
<select id="ordemItem">
<option value="nivel">Ordenar: level</option>
<option value="nome">Ordenar: nome</option>
<option value="preco">Ordenar: preço</option>
</select>
<span class="muted" id="qtdItens"></span></div>
<div class="aviso pequeno">Atributos e preços abaixo são os da versão <b>comum no level mínimo</b> do item. No jogo, item de drop/loja escala com o level do monstro ou do jogador, e a raridade multiplica: <span id="raridades"></span></div>
<div class="gridItens" id="gridItens"></div>
</section>

<section id="aba-mapas" class="oculto">
<div class="row" id="mapasAndares"></div>
<div class="row" style="margin-top:8px">
<button id="mapasZoomMais">Zoom +</button><button id="mapasZoomMenos">Zoom −</button>
<span class="muted pequeno">Arraste para mover · rodinha dá zoom · clique num local da lista para centralizar</span></div>
<div class="mapaWrap"><canvas id="mapaMapas" width="1200" height="1000"></canvas></div>
<div id="mapaInfo"></div>
</section>

<section id="aba-monstros" class="oculto">
<div class="row">
<input id="buscaMonstro" placeholder="Buscar monstro (nome, área…)" style="min-width:260px">
<select id="filtroMonstro">
<option value="">Todos os monstros</option>
<option value="chefes">👑 Só chefes</option>
<option value="andar0">Superfície</option>
<option value="andar-1">Subsolo -1</option>
<option value="andar-2">Subsolo -2</option>
<option value="andar-3">Subsolo -3</option>
<option value="andar-4">Subsolo -4</option>
<option value="semspawn">Sem nascimento no mundo (bestiário)</option>
</select>
<span class="muted" id="qtdMonstros"></span></div>
<div class="gridItens" id="gridMonstros"></div>
</section>
</div>

<script>
var $=function(id){return document.getElementById(id);};
var token=sessionStorage.getItem('reinos-admin')||'';
var players=[], selected=null, catalogo=null, abaAtual='visao'; var monstrosServidor=[];
var esc=function(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){
  return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});};
var cor=function(c){return {Guerreiro:'#b45309',Arqueiro:'#15803d',Mago:'#6d28d9'}[c]||'#334155';};
var pct=function(a,b){return Math.max(0,Math.min(100,Math.round(100*(+a||0)/Math.max(1,+b||1))));};
var num=function(n){return Number(n||0).toLocaleString('pt-BR');};
var faixa=function(a,b){return a===b?num(a):num(a)+'–'+num(b);};
function api(path,opts){
  opts=opts||{};
  opts.headers=Object.assign({'X-Admin-Token':token,'Content-Type':'application/json'},opts.headers||{});
  return fetch(path,opts).then(function(r){
    if(!r.ok)return r.json().catch(function(){return {};}).then(function(j){
      throw new Error(j.erro||j.error||r.status);});
    return r.json();
  });
}

/* ---------- catálogo: vem do próprio jogo (iframe ?painel=1) ---------- */
var jogoFrame=null, folhasImg={}, prontoAntes='';
function carregarCatalogo(){
  if(jogoFrame)return;
  jogoFrame=document.createElement('iframe');
  jogoFrame.src='/?painel=1';
  jogoFrame.setAttribute('aria-hidden','true');
  jogoFrame.style.cssText='position:absolute;width:2px;height:2px;left:-10px;top:-10px;visibility:hidden;border:0';
  document.body.appendChild(jogoFrame);
  var tentativas=0;
  var timer=setInterval(function(){
    tentativas++;
    var apiJogo=null;
    try{apiJogo=jogoFrame.contentWindow&&jogoFrame.contentWindow.__REINOS_PAINEL__;}catch(e){}
    if(apiJogo){
      try{
        if(!catalogo){
          catalogo=apiJogo.catalogo();
          prepararFolhas();
          renderCatalogo();
        }
        var pronto=JSON.stringify(apiJogo.pronto());
        if(pronto!==prontoAntes){
          prontoAntes=pronto;
          invalidarMapas();
          desenharMapas();
          var p=apiJogo.pronto();
          $('catalogoStatus').textContent=(p.mapa&&p.itens&&p.monstros)
            ?'Catálogo carregado do jogo: '+catalogo.itens.length+' itens · '+
             catalogo.monstros.length+' monstros · '+catalogo.mapas.length+' mapas.'
            :'Catálogo carregado; sprites/mapa ainda carregando…';
          if(p.mapa&&p.itens&&p.monstros&&p.cenario)clearInterval(timer);
        }
      }catch(e){/* jogo ainda inicializando */}
    }
    if(tentativas>120){clearInterval(timer);
      if(!catalogo)$('catalogoStatus').textContent=
        'Não consegui carregar o catálogo do jogo (o jogo.html ao lado do server.js é antigo?). Atualize o jogo.html e recarregue o painel.';}
  },300);
}
function prepararFolhas(){
  Object.keys(catalogo.folhas).forEach(function(nome){
    var folha=catalogo.folhas[nome];
    var img=new Image();
    img.onload=function(){pintarSprites(document);};
    img.src=/^data:/.test(folha.url)?folha.url:new URL(folha.url,jogoFrame.src).href;
    folhasImg[nome]=img;
  });
}

/* Sprites reais do jogo no painel (personagens/NPCs/jogadores) */
var PERS64_PAINEL={"jog_guerreiro": [0, 0], "jog_guerreiro_ouro": [64, 0], "jog_arqueiro": [128, 0], "jog_mago": [192, 0], "npc_banco_midgard": [256, 0], "npc_banco_asgard": [320, 0], "npc_equip_midgard": [384, 0], "npc_equip_asgard": [448, 0], "npc_pocoes_midgard": [0, 64], "npc_pocoes_asgard": [64, 64], "npc_specialist": [128, 64], "npc_ferreiro": [192, 64], "vil_lia": [256, 64], "vil_tomas": [320, 64], "vil_marta": [384, 64], "vil_bento": [448, 64], "vil_rita": [0, 128], "vil_padre": [64, 128], "npc_rei": [128, 128], "npc_rainha": [192, 128]};
var ESPELHADO_BASE={"loboSombrio": "lobo", "esqAmaldicoado": "esqueleto", "morcegoEsgoto": "morcego", "aranhaEsgoto": "aranhaCaverna", "zumbiCripta": "zumbi", "fantasmaEsgoto": "fantasma", "gosmaEsgoto": "gosma", "assassinoEsgoto": "assassino", "loboPedra": "lobo", "cavaleiroEsqueleto": "esqGuerreiro", "vampiroCatacumba": "vampiro", "minotauroPedra": "minotauro", "gargulaCatacumba": "gargula", "lagartoPedra": "lagartoGuerreiro", "dragaoCaverna": "dragaoJovem", "golemCatacumba": "golem", "loboCristal": "loboNeve", "lichMenor": "fantasmaAntigo", "dragaoCristal": "dragaoGelo", "elementalCristal": "elementalGelo", "yetiCristal": "yeti", "golemCristalSub": "golemCristal", "vampiroCristal": "vampiroNobre", "gargulaCristal": "gargulaAncia", "loboInfernal": "ortros", "lichInfernal": "fantasmaAntigo", "dragaoAncestral": "dragao", "demonioProfundo": "demonioMenor", "salamandraInfernal": "salamandra", "golemLavaAncestral": "golemLava", "ortrosInfernal": "ortros", "minotauroInfernal": "minotauroBruto"};
var spritesTrocadas={};
fetch('/api/config').then(function(r){return r.ok?r.json():null;}).then(function(d){
  var cfg=d&&d.config; var aj=cfg&&(cfg.ajustes||cfg);
  if(aj&&aj.sprites){spritesTrocadas=aj.sprites;renderPersonagens();renderVisao();}
}).catch(function(){});
function folhaPainelHtml(url,fw,fh,x,y,tam){
  var esc=tam/64;
  return '<span class="spriteJogo" style="width:'+tam+'px;height:'+tam+'px;background-image:url('+url+');'+
   'background-size:'+(fw*esc)+'px '+(fh*esc)+'px;background-position:'+(-x*esc)+'px '+(-y*esc)+'px"></span>';
}
function spriteTrocadaHtml(chave,tam){
  var url=spritesTrocadas[chave]; if(!url)return '';
  return '<img class="spriteJogo" alt="" src="'+url+'" style="width:'+tam+'px;height:'+tam+'px;object-fit:contain">';
}
function spriteClasseHtml(className,tam){
  var chave='jog_'+String(className||'Guerreiro').toLowerCase();
  var t=spriteTrocadaHtml('personagem:'+chave,tam); if(t)return t;
  var cel=PERS64_PAINEL[chave]; if(!cel)return '';
  return folhaPainelHtml('assets/personagens-64-v1.png',512,192,cel[0],cel[1],tam||54);
}
function spriteNpcPainelHtml(n,tam){
  var t=spriteTrocadaHtml('npc:'+(n.nome||''),tam); if(t)return t;
  var local=String(n.local||'').toLowerCase();
  var cidade=String(n.cidade||'').toLowerCase()==='asgard'?'asgard':'midgard';
  var chave=local.indexOf('banco')>=0?'npc_banco_'+cidade:
    local.indexOf('equip')>=0?'npc_equip_'+cidade:
    local.indexOf('suprimento')>=0||local.indexOf('poç')>=0?'npc_pocoes_'+cidade:
    local.indexOf('ferreiro')>=0?'npc_ferreiro':
    local.indexOf('specialist')>=0?'npc_specialist':null;
  var cel=chave&&PERS64_PAINEL[chave]; if(!cel)return '';
  return folhaPainelHtml('assets/personagens-64-v1.png',512,192,cel[0],cel[1],tam||40);
}
function spriteItemNomeHtml(nome,tam){
  if(!catalogo)return '';
  var limpo=String(nome||'').replace(/\s*\+\d+\s*$/,'').trim().toLowerCase();
  var item=catalogo.itens.find(function(i){return i.nome.toLowerCase()===limpo;});
  if(!item)return '';
  var t=spriteTrocadaHtml('item:'+item.id,tam); if(t)return t;
  if(!item.icone)return '';
  return '<canvas class="spriteJogo" width="112" height="112" data-folha="'+esc(item.icone.folha)+
   '" data-x="'+item.icone.x+'" data-y="'+item.icone.y+'" data-w="'+item.icone.w+'" data-h="'+item.icone.h+
   '" style="width:'+(tam||36)+'px;height:'+(tam||36)+'px"></canvas>';
}
function spriteHtml(icone,emoji){
  if(!icone)return '<span class="sprite" style="display:flex;align-items:center;justify-content:center;font-size:28px">'+esc(emoji||'❔')+'</span>';
  return '<canvas class="sprite" width="112" height="112" data-folha="'+esc(icone.folha)+
    '" data-x="'+icone.x+'" data-y="'+icone.y+'" data-w="'+icone.w+'" data-h="'+icone.h+'"></canvas>';
}
function pintarSprites(raiz){
  raiz.querySelectorAll('canvas.sprite[data-folha]').forEach(function(cv){
    var img=folhasImg[cv.dataset.folha];
    if(!img||!img.complete||!img.naturalWidth)return;
    var g=cv.getContext('2d');
    g.imageSmoothingEnabled=false;
    g.clearRect(0,0,cv.width,cv.height);
    g.drawImage(img,+cv.dataset.x,+cv.dataset.y,+cv.dataset.w,+cv.dataset.h,0,0,cv.width,cv.height);
  });
}

/* ---------- mapas ao vivo (Visão + Mapas) ---------- */
var mapasEstado={
  visao:{canvas:'mapaVisao',andar:0,zoom:1,cx:null,cy:null,base:null,chave:'',mostrarMonstros:true},
  mapas:{canvas:'mapaMapas',andar:0,zoom:1,cx:null,cy:null,base:null,chave:'',mostrarMonstros:true}
};
function mapaDoAndar(andar){
  if(!catalogo)return null;
  for(var i=0;i<catalogo.mapas.length;i++)
    if(catalogo.mapas[i].andar===andar)return catalogo.mapas[i];
  return null;
}
function invalidarMapas(){
  Object.keys(mapasEstado).forEach(function(k){mapasEstado[k].chave='';});
}
function desenharMapaPainel(estado){
  var cv=$(estado.canvas);
  if(!cv||!catalogo)return;
  var mapa=mapaDoAndar(estado.andar);
  if(!mapa)return;
  if(estado.cx==null){estado.cx=mapa.largura/2;estado.cy=mapa.altura/2;}
  var chave=estado.andar+'|'+estado.zoom.toFixed(2)+'|'+
    Math.round(estado.cx/40)+'|'+Math.round(estado.cy/40)+'|'+prontoAntes;
  var g=cv.getContext('2d');
  if(estado.chave!==chave||!estado.base){
    estado.base=document.createElement('canvas');
    estado.base.width=cv.width;estado.base.height=cv.height;
    try{
      estado.transform=jogoFrame.contentWindow.__REINOS_PAINEL__
        .desenharMapa(estado.base,mapa.id,estado.cx,estado.cy,estado.zoom);
    }catch(e){estado.transform=null;}
    estado.chave=chave;
  }
  g.drawImage(estado.base,0,0);
  var tr=estado.transform;
  if(!tr)return;
  function X(x){return tr.ox+x*tr.escala;}
  function Y(y){return tr.oy+y*tr.escala;}
  if(estado.mostrarMonstros){
    players.forEach(function(p){
      if(p.floor!==estado.andar)return;
      (p.monstros||[]).forEach(function(m){
        var px=X(m.x),py=Y(m.y);
        if(px<-30||py<-30||px>cv.width+30||py>cv.height+30)return;
        var mon=catalogo?catalogo.monstros.find(function(mm){return mm.tipo===m.tipo;}):null;
        var imgMon=mon&&mon.icone?folhasImg[mon.icone.folha]:null;
        if(imgMon&&imgMon.complete&&imgMon.naturalWidth){
          var tamM=m.chefe?40:28;g.imageSmoothingEnabled=false;
          g.drawImage(imgMon,mon.icone.x,mon.icone.y,mon.icone.w,mon.icone.h,px-tamM/2,py-tamM/2,tamM,tamM);
        }else{
          g.beginPath();g.arc(px,py,m.chefe?7:4,0,6.29);
          g.fillStyle=m.chefe?'#c792ff':'rgba(224,69,46,.9)';g.fill();
        }
      });
    });
  }
  players.forEach(function(p){
    if(p.floor!==estado.andar)return;
    var px=X(p.x),py=Y(p.y);
    var celJog=PERS64_PAINEL['jog_'+String(p.className||'Guerreiro').toLowerCase()];
    var imgJog=folhasImg.personagens;
    if(celJog&&imgJog&&imgJog.complete&&imgJog.naturalWidth){
      g.imageSmoothingEnabled=false;
      g.drawImage(imgJog,celJog[0],celJog[1],64,64,px-18,py-18,36,36);
    }else{
      g.beginPath();g.arc(px,py,10,0,6.29);g.fillStyle='#35c4ff';g.fill();
    }
    g.beginPath();g.arc(px,py,19,0,6.29);
    g.lineWidth=3;g.strokeStyle=p.id===selected?'#ffd23e':'rgba(255,255,255,.75)';g.stroke();
    g.font='bold 17px system-ui,sans-serif';g.textAlign='center';
    g.lineWidth=4;g.strokeStyle='rgba(0,0,0,.75)';
    var rotulo=p.name+' · Lv.'+p.level;
    g.strokeText(rotulo,px,py-16);
    g.fillStyle='#fff';g.fillText(rotulo,px,py-16);
  });
}
function desenharMapas(){
  desenharMapaPainel(mapasEstado.visao);
  desenharMapaPainel(mapasEstado.mapas);
}
function botoesAndar(containerId,estado,aoTrocar){
  var box=$(containerId);
  box.innerHTML='';
  [0,-1,-2,-3,-4].forEach(function(andar){
      var b=document.createElement('button');
      b.textContent=andar===0?'Superfície':'Subsolo '+andar;
      if(estado.andar===andar)b.className='ativo';
      b.onclick=function(){
        estado.andar=andar;estado.cx=null;estado.cy=null;estado.zoom=1;
        botoesAndar(containerId,estado,aoTrocar);
        desenharMapas();
        if(aoTrocar)aoTrocar();
      };
      box.appendChild(b);
  });
}
function ligarMapa(estado,aoClicarJogador){
  var cv=$(estado.canvas), arrasto=null;
  cv.addEventListener('pointerdown',function(e){
    arrasto={x:e.clientX,y:e.clientY,cx:estado.cx,cy:estado.cy,mexeu:false};
    cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove',function(e){
    if(!arrasto||!estado.transform)return;
    var rect=cv.getBoundingClientRect();
    var dx=(e.clientX-arrasto.x)*(cv.width/rect.width);
    var dy=(e.clientY-arrasto.y)*(cv.height/rect.height);
    if(Math.abs(dx)+Math.abs(dy)>4)arrasto.mexeu=true;
    estado.cx=arrasto.cx-dx/estado.transform.escala;
    estado.cy=arrasto.cy-dy/estado.transform.escala;
    desenharMapaPainel(estado);
  });
  cv.addEventListener('pointerup',function(e){
    var foiArrasto=arrasto&&arrasto.mexeu;
    arrasto=null;
    if(foiArrasto||!estado.transform)return;
    var rect=cv.getBoundingClientRect();
    var mx=(e.clientX-rect.left)*(cv.width/rect.width);
    var my=(e.clientY-rect.top)*(cv.height/rect.height);
    var melhor=null,melhorD=26;
    players.forEach(function(p){
      if(p.floor!==estado.andar)return;
      var d=Math.hypot(estado.transform.ox+p.x*estado.transform.escala-mx,
                       estado.transform.oy+p.y*estado.transform.escala-my);
      if(d<melhorD){melhorD=d;melhor=p;}
    });
    if(melhor&&aoClicarJogador)aoClicarJogador(melhor);
    else if(aoClicarJogador)aoClicarJogador(null,mx,my,estado);
  });
  cv.addEventListener('wheel',function(e){
    e.preventDefault();
    estado.zoom=Math.max(0.6,Math.min(6,estado.zoom*(e.deltaY<0?1.2:0.83)));
    desenharMapaPainel(estado);
  },{passive:false});
}

/* ---------- personagens ---------- */
function cardJogador(p){
  return '<button class="card" data-id="'+esc(p.id)+'"><span class="avatar" style="background:'+cor(p.className)+'">'+(spriteClasseHtml(p.className,54)||esc((p.name||'?')[0]))+'</span>'
   +'<b>'+esc(p.name)+' · Lv.'+esc(p.level)+'</b><div class="muted">'+esc(p.className)+'</div>'
   +'<div class="act">'+esc(p.activity||'Explorando')+'</div><div class="muted">'+esc(p.area||'')+' · '+esc(p.floorLabel)+' · X '+esc(p.x)+' · Y '+esc(p.y)+'</div>'
   +'<div class="bar hp"><i style="width:'+pct(p.hp,p.maxHp)+'%"></i></div><div class="bar mp"><i style="width:'+pct(p.mana,p.maxMana)+'%"></i></div></button>';
}
function detailJogador(p){
  if(!p)return '';
  var eq=(p.equipment||[]).map(function(i){return '<span class="chip">'+spriteItemNomeHtml(i,30)+' '+esc(i)+'</span>';}).join('')
    ||'<span class="muted">Nada equipado</span>';
  var inv=(p.inventory||[]).map(function(i){
    return '<div>'+spriteItemNomeHtml(i.name,32)+' '+esc(i.name)+(i.qty>1?' ×'+esc(i.qty):'')+'</div>';}).join('')
    ||'<div class="muted">Mochila vazia</div>';
  return '<div class="detail"><h2 style="margin:0">'+spriteClasseHtml(p.className,56)+' '+esc(p.name)+'</h2>'
   +'<div class="muted">'+esc(p.className)+' · Level '+esc(p.level)+'</div>'
   +'<p><b>Fazendo agora:</b> '+esc(p.activity||'Explorando')+'<br><span class="muted">Vida '+pct(p.hp,p.maxHp)+'% · Mana '+pct(p.mana,p.maxMana)+'% · '+num(p.coins)+' moedas</span></p>'
   +'<h3>Posição exata</h3><p>'+esc(p.area||'—')+'<br>'+esc(p.floorLabel)+' · X '+esc(p.x)+' · Y '+esc(p.y)+' <span class="muted">(unidades do mundo)</span></p>'
   +'<h3>Equipado</h3><div class="chips">'+eq+'</div>'
   +'<h3>Inventário completo da mochila</h3><div class="inv">'+inv+'</div></div>';
}
function renderPersonagens(){
  var q=$('busca').value.toLowerCase(), c=$('classe').value;
  var list=players.filter(function(p){
    return (!c||p.className===c)&&(!q||p.name.toLowerCase().indexOf(q)>=0);});
  $('grid').innerHTML=list.map(cardJogador).join('')
    ||'<p class="muted">Nenhum personagem online agora.</p>';
  document.querySelectorAll('#grid .card').forEach(function(el){
    el.onclick=function(){selected=el.dataset.id;renderPersonagens();renderVisao();};
  });
  $('detail').innerHTML=detailJogador(players.filter(function(p){return p.id===selected;})[0]);
  pintarSprites(document);
}
function renderVisao(){
  var porAndar={0:0,"-1":0,"-2":0,"-3":0,"-4":0}, monstrosVivos=0;
  players.forEach(function(p){
    if(porAndar[p.floor]!=null)porAndar[p.floor]++;
  });
  monstrosVivos=(monstrosServidor&&monstrosServidor.length)?
    monstrosServidor.length:
    players.reduce(function(s,p){return s+(p.monstros||[]).length;},0);
  var stats=[
    [players.length,'jogador(es) online'],
    [[0,-1,-2,-3,-4].map(function(a){return (a===0?'Superfície':'Subsolo '+a)+': '+porAndar[a];}).join(' · '),'por andar'],
    [monstrosVivos,'monstros ao vivo no servidor (mesmos para todos)']
  ];
  if(catalogo){
    var areas=catalogo.mapas.reduce(function(s,m){return s+m.areas.length;},0);
    var cidades=catalogo.mapas.reduce(function(s,m){return s+m.cidades.length;},0);
    stats.push([catalogo.itens.length,'itens no jogo']);
    stats.push([catalogo.monstros.length,'espécies de monstros']);
    stats.push([areas+' áreas · '+cidades+' cidades','em '+catalogo.mapas.length+' mapas']);
  }
  $('stats').innerHTML=stats.map(function(s){
    return '<div class="stat"><b>'+esc(s[0])+'</b><span class="muted">'+esc(s[1])+'</span></div>';
  }).join('');
  var sel=players.filter(function(p){return p.id===selected;})[0];
  $('visaoDetail').innerHTML=detailJogador(sel);
  desenharMapaPainel(mapasEstado.visao);
}

/* ---------- itens ---------- */
function renderItens(){
  if(!catalogo)return;
  var q=$('buscaItem').value.toLowerCase(), cat=$('catItem').value, ordem=$('ordemItem').value;
  var list=catalogo.itens.filter(function(i){
    if(cat==='unicos'&&i.raridade!=='Único')return false;
    if(cat&&cat!=='unicos'&&i.categoria!==cat)return false;
    if(!q)return true;
    return (i.nome+' '+i.tipo+' '+i.slotNome+' '+(i.classe||'')+' '+i.onde)
      .toLowerCase().indexOf(q)>=0;
  });
  list.sort(function(a,b){
    if(ordem==='nome')return a.nome.localeCompare(b.nome);
    if(ordem==='preco')return b.precoCompra-a.precoCompra;
    return (a.nivelReq-b.nivelReq)||((a.tier||0)-(b.tier||0))||a.nome.localeCompare(b.nome);
  });
  $('qtdItens').textContent=list.length+' de '+catalogo.itens.length+' itens';
  $('gridItens').innerHTML=list.map(function(i){
    var atributos=[];
    if(i.atk)atributos.push('+'+i.atk+' de dano');
    if(i.def)atributos.push('+'+i.def+' de defesa');
    if(i.vel)atributos.push('+'+i.vel+' de velocidade');
    if(i.capacidade)atributos.push('+'+i.capacidade+' espaços');
    if(!atributos.length&&i.desc)atributos.push(i.desc);
    return '<div class="card">'+spriteHtml(i.icone,i.emoji)
      +'<b style="color:'+esc(i.raridadeCor)+'">'+esc(i.nome)+'</b>'
      +'<div class="muted linha">'+esc(i.tipo)+(i.tier!=null?' · tier '+i.tier:'')
      +' · '+esc(i.raridade)+' · Lv.'+i.nivelReq+'+</div>'
      +'<div class="linha">'+esc(atributos.join(' · '))+'</div>'
      +'<div class="linha">🪙 '+(i.precoCompra?('compra '+num(i.precoCompra)):'não vende em loja')
      +(i.precoVenda?' · vende por '+num(i.precoVenda):'')+'</div>'
      +'<div class="muted pequeno linha">📍 '+esc(i.onde)+'</div>'
      +'<div style="clear:both"></div></div>';
  }).join('')||'<p class="muted">Nenhum item encontrado.</p>';
  pintarSprites($('gridItens'));
}

/* ---------- monstros ---------- */
function renderMonstros(){
  if(!catalogo)return;
  var q=$('buscaMonstro').value.toLowerCase(), filtro=$('filtroMonstro').value;
  var list=catalogo.monstros.filter(function(m){
    if(filtro==='chefes'&&!m.chefe)return false;
    if(filtro==='semspawn'&&m.onde.length)return false;
    if(/^andar-?\d$/.test(filtro)){
      var andar=+filtro.slice(5);
      if(!m.onde.some(function(o){return o.andar===andar;}))return false;
    }
    if(!q)return true;
    var onde=m.onde.map(function(o){return o.area;}).join(' ');
    return (m.nome+' '+onde+' '+m.tracos.join(' ')).toLowerCase().indexOf(q)>=0;
  });
  $('qtdMonstros').textContent=list.length+' de '+catalogo.monstros.length+' espécies';
  $('gridMonstros').innerHTML=list.map(function(m){
    var onde=m.onde.length
      ?'<ul class="compacto">'+m.onde.map(function(o){
          return '<li>'+esc(o.area)+' — '+(o.andar===0?'Superfície':'Subsolo '+o.andar)+(o.niveis?' · '+esc(o.niveis):'')
            +' · '+o.qtd+' por vez</li>';}).join('')+'</ul>'
      :'<div class="muted linha">Não nasce no mundo agora (bestiário/Desenvolvedor).</div>';
    return '<div class="card">'+spriteHtml(m.icone,'👹')
      +'<b>'+esc(m.nome)+'</b> <span class="muted">Lv.'+faixa(m.nivelMin,m.nivelMax)+'</span>'
      +(m.tracos.length?'<div class="linha">'+esc(m.tracos.join(' · '))+'</div>':'')
      +'<div class="linha">❤️ '+faixa(m.hp[0],m.hp[1])+' · ⚔️ dano '+faixa(m.dano[0],m.dano[1])+'</div>'
      +'<div class="linha">⭐ XP '+faixa(m.xp[0],m.xp[1])+' · 🪙 '+faixa(m.ouro[0],m.ouro[1])+'</div>'
      +'<div style="clear:both"></div>'
      +'<h3>Onde vive</h3>'+onde
      +'<h3>Loot</h3><ul class="compacto">'+m.loot.map(function(l){
          return '<li>'+esc(l)+'</li>';}).join('')+'</ul>'
      +(m.respawnSeg?'<div class="muted pequeno">Volta '+Math.round(m.respawnSeg/60)+' min depois de cair.</div>':'')
      +'</div>';
  }).join('')||'<p class="muted">Nenhum monstro encontrado.</p>';
  pintarSprites($('gridMonstros'));
}

/* ---------- mapas (listas) ---------- */
function renderMapaInfo(){
  if(!catalogo)return;
  var mapa=mapaDoAndar(mapasEstado.mapas.andar);
  if(!mapa)return;
  function local(nome,sub,x,y,sprite){
    return '<button class="local" data-x="'+x+'" data-y="'+y+'">'+(sprite||'')+'<b>'+esc(nome)+'</b>'
      +'<div class="muted pequeno">'+esc(sub)+' · X '+x+' · Y '+y+'</div></button>';
  }
  var html='<h2>'+esc(mapa.nome)+' <span class="muted">('+num(mapa.largura)+'×'+num(mapa.altura)+' unidades)</span></h2>';
  if(mapa.cidades.length){
    html+='<h3>🏰 Cidades (área segura)</h3><div class="listaLocais">'
      +mapa.cidades.map(function(c){
        return local(c.icone+' '+c.nome,'Lv.'+c.nivelRec+'+ · tier '+c.tier,c.x,c.y);}).join('')
      +'</div>';
  }
  html+='<h3>📍 Áreas e hunts</h3><div class="listaLocais">'
    +mapa.areas.map(function(a){
      return local(a.icone+' '+a.nome,
        a.niveis+(a.monstros.length?' · '+a.monstros.join(', '):''),a.x,a.y);}).join('')
    +'</div>';
  html+='<h3>🕳️ Portais e escadas</h3><div class="listaLocais">'
    +mapa.portais.map(function(p){
      return local(p.nome,(p.rotulo||('para o Andar '+p.destinoAndar)),p.x,p.y);}).join('')
    +'</div>';
  if(mapa.andar===0&&catalogo.npcs.length){
    html+='<h3>🧑 NPCs das cidades</h3><div class="listaLocais">'
      +catalogo.npcs.map(function(n){
        return local(n.nome,n.local+' · '+n.cidade,n.x,n.y,spriteNpcPainelHtml(n,40)+' ');}).join('')
      +'</div>';
  }
  $('mapaInfo').innerHTML=html; pintarSprites($('mapaInfo'));
  document.querySelectorAll('#mapaInfo .local').forEach(function(el){
    el.onclick=function(){
      mapasEstado.mapas.cx=+el.dataset.x;
      mapasEstado.mapas.cy=+el.dataset.y;
      if(mapasEstado.mapas.zoom<2)mapasEstado.mapas.zoom=2;
      desenharMapaPainel(mapasEstado.mapas);
      $('mapaMapas').scrollIntoView({behavior:'smooth',block:'center'});
    };
  });
}
function renderCatalogo(){
  $('raridades').innerHTML=catalogo.raridades.map(function(r){
    return '<span style="color:'+esc(r.cor)+'"><b>'+esc(r.nome)+'</b></span> ×'+r.mult
      +(r.extraAtk?' (+'+r.extraAtk+' dano)':'');
  }).join(' · ')+'.';
  renderItens();renderMonstros();renderMapaInfo();renderVisao();
  desenharMapas();
}

/* ---------- abas e controles ---------- */
var btnEditor=document.getElementById('abrirEditor');
if(btnEditor)btnEditor.addEventListener('click',function(){
  window.open('/editor'+(token?'?token='+encodeURIComponent(token):''),'_blank');
});
document.querySelectorAll('#abas button').forEach(function(b){
  b.onclick=function(){
    abaAtual=b.dataset.aba;
    document.querySelectorAll('#abas button').forEach(function(x){
      x.classList.toggle('ativo',x===b);});
    ['visao','personagens','itens','mapas','monstros'].forEach(function(a){
      $('aba-'+a).classList.toggle('oculto',a!==abaAtual);});
    if(abaAtual==='visao')renderVisao();
    if(abaAtual==='mapas'){renderMapaInfo();desenharMapaPainel(mapasEstado.mapas);}
    if(abaAtual==='itens')renderItens();
    if(abaAtual==='monstros')renderMonstros();
  };
});
botoesAndar('visaoAndares',mapasEstado.visao,null);
botoesAndar('mapasAndares',mapasEstado.mapas,renderMapaInfo);
$('visaoZoomMais').onclick=function(){mapasEstado.visao.zoom=Math.min(6,mapasEstado.visao.zoom*1.3);desenharMapaPainel(mapasEstado.visao);};
$('visaoZoomMenos').onclick=function(){mapasEstado.visao.zoom=Math.max(0.6,mapasEstado.visao.zoom/1.3);desenharMapaPainel(mapasEstado.visao);};
$('mapasZoomMais').onclick=function(){mapasEstado.mapas.zoom=Math.min(6,mapasEstado.mapas.zoom*1.3);desenharMapaPainel(mapasEstado.mapas);};
$('mapasZoomMenos').onclick=function(){mapasEstado.mapas.zoom=Math.max(0.6,mapasEstado.mapas.zoom/1.3);desenharMapaPainel(mapasEstado.mapas);};
$('visaoMonstros').onclick=function(){
  mapasEstado.visao.mostrarMonstros=!mapasEstado.visao.mostrarMonstros;
  this.classList.toggle('ativo',mapasEstado.visao.mostrarMonstros);
  desenharMapaPainel(mapasEstado.visao);
};
ligarMapa(mapasEstado.visao,function(p,mx,my,estado){
  if(p){selected=p.id;$('visaoInfo').innerHTML='';renderVisao();renderPersonagens();return;}
  /* clique num monstro: mostra quem é */
  var tr=estado.transform,melhor=null,melhorD=18,dono=null;
  players.forEach(function(pl){
    if(pl.floor!==estado.andar)return;
    (pl.monstros||[]).forEach(function(m){
      var d=Math.hypot(tr.ox+m.x*tr.escala-mx,tr.oy+m.y*tr.escala-my);
      if(d<melhorD){melhorD=d;melhor=m;dono=pl;}
    });
  });
  if(melhor){
    var def=catalogo?catalogo.monstros.filter(function(m){return m.tipo===melhor.tipo;})[0]:null;
    $('visaoInfo').innerHTML='<div class="aviso">'+(melhor.chefe?'👑 ':'👹 ')
      +'<b>'+esc(def?def.nome:melhor.tipo)+'</b> Lv.'+melhor.nivel
      +' · ❤️ '+num(melhor.hp)+'/'+num(melhor.maxHp)
      +' · X '+melhor.x+' · Y '+melhor.y
      +' <span class="muted">(monstro do servidor, igual para todos)</span></div>';
  }
});
ligarMapa(mapasEstado.mapas,function(p){
  if(p){selected=p.id;renderPersonagens();}
});
$('busca').oninput=renderPersonagens;
$('classe').onchange=renderPersonagens;
$('buscaItem').oninput=renderItens;
$('catItem').onchange=renderItens;
$('ordemItem').onchange=renderItens;
$('buscaMonstro').oninput=renderMonstros;
$('filtroMonstro').onchange=renderMonstros;

/* ---------- dados ao vivo + whitelist ---------- */
function refresh(){
  if(!token)return;
  api('/api/players').then(function(d){
    players=d.players; monstrosServidor=d.monstrosServidor||[];
    $('msg').textContent='';
    $('app').classList.remove('oculto');
    $('online').textContent='● '+players.length+' online';
    carregarCatalogo();
    renderPersonagens();
    renderVisao();
    if(abaAtual==='mapas')desenharMapaPainel(mapasEstado.mapas);
  }).catch(function(e){
    $('msg').textContent='Não consegui entrar: '+e.message;
    $('app').classList.add('oculto');
  });
}
function wlRefresh(){
  if(!token)return;
  api('/api/whitelist').then(function(d){
    $('wl').innerHTML=d.names.map(function(nm){
      return '<span class="chip">'+esc(nm)+' <button data-wl="'+esc(nm)+'" title="Remover">✕</button></span>';
    }).join('')||'<span class="muted">Lista vazia</span>';
    document.querySelectorAll('[data-wl]').forEach(function(b){
      b.onclick=function(){
        api('/api/whitelist',{method:'POST',body:JSON.stringify({remove:b.dataset.wl})})
          .then(wlRefresh);
      };
    });
  }).catch(function(){});
}
$('entrar').onclick=function(){
  token=$('token').value.trim();
  sessionStorage.setItem('reinos-admin',token);
  refresh();wlRefresh();contasRefresh();
};
$('token').addEventListener('keydown',function(e){
  if(e.key==='Enter')$('entrar').click();
});
$('wlAdd').onclick=function(){
  var nm=$('wlNome').value.trim();if(!nm)return;
  api('/api/whitelist',{method:'POST',body:JSON.stringify({add:nm})}).then(function(){
    $('wlNome').value='';wlRefresh();
  });
};
function contasRefresh(){
  if(!token)return;
  api('/api/admin/contas').then(function(d){
    $('avisoDisco').textContent='⚠️ '+d.avisoDisco;
    $('contas').innerHTML=d.contas.length?d.contas.map(function(c){
      return '<div class="chip" style="display:block;margin:4px 0">'
        +(c.online?'🟢 ':'⚪ ')+'<b>'+esc(c.personagemNome)+'</b> · usuário '+esc(c.usuario)
        +(c.classe?' · '+esc(c.classe)+' Lv.'+(c.nivel||1):' · sem personagem salvo')
        +' · criada em '+new Date(c.criadoEm).toLocaleDateString('pt-BR')
        +(c.ultimoLogin?' · último login '+new Date(c.ultimoLogin).toLocaleString('pt-BR'):'')
        +'</div>';}).join('')
      :'<span class="muted">Nenhuma conta criada ainda. Jogadores criam conta no painel Online do jogo.</span>';
    $('historico').innerHTML=d.historico.length?d.historico.map(function(h){
      return '<div class="muted">'+new Date(h.em).toLocaleString('pt-BR')+' — '+esc(h.acao)
        +(h.detalhe?': '+esc(h.detalhe):'')+'</div>';}).join('')
      :'<span class="muted">Nenhuma alteração registrada ainda.</span>';
  }).catch(function(){});
}
$('backupExportar').onclick=function(){
  fetch('/api/admin/backup',{headers:{'X-Admin-Token':token}})
    .then(function(r){return r.blob();})
    .then(function(blob){
      var a=document.createElement('a');a.href=URL.createObjectURL(blob);
      a.download='reinos-de-brisa-backup.json';document.body.appendChild(a);a.click();
      setTimeout(function(){URL.revokeObjectURL(a.href);a.remove();},500);
      $('backupMsg').textContent='Backup exportado. Guarde esse arquivo num lugar seguro.';
    }).catch(function(){$('backupMsg').textContent='Não consegui exportar o backup.';});
};
$('backupArquivo').addEventListener('change',function(e){
  var arq=e.target.files[0];if(!arq)return;
  arq.text().then(function(texto){
    return api('/api/admin/backup',{method:'POST',body:texto});
  }).then(function(d){
    $('backupMsg').textContent='Backup importado: '+d.contas+' conta(s) restaurada(s). Jogadores precisam entrar de novo.';
    contasRefresh();wlRefresh();
  }).catch(function(err){$('backupMsg').textContent='Não importou: '+err.message;});
});
if(token){$('token').value=token;refresh();wlRefresh();contasRefresh();}
setInterval(contasRefresh,15000);
setInterval(refresh,2000);
</script></body></html>`;
