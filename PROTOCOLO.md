# Protocolo do online básico — Reinos de Brisa

Base: endereço do servidor configurável no jogo (padrão `http://localhost:8787`;
quando o jogo é aberto pelo próprio servidor/túnel, o padrão é o endereço da página).
Online é opcional: o jogo só conecta quando o jogador aperta Conectar.
Transporte: WebSocket (JSON) no mesmo endereço/porta do HTTP.

## Mensagens do jogo para o servidor

- `{type:"join", name, class:"guerreiro|arqueiro|mago", level, floor, area, x, y, hp, maxHp, admin:{...}}`
  — x/y em unidades do mundo (0–10000). Resposta: `{type:"welcome", id, devAllowed, players:[...]}`.
- `{type:"move", x, y, floor, area, dir, moving, hp, maxHp, level}` — ~10x/s andando.
- `{type:"admin", admin:{coins, mana, maxMana, equipment:[...], inventory:[{name,qty}],
  monstros:[{tipo,nivel,x,y,hp,maxHp,chefe}]}}`
  — inventário/equipamentos/moedas e os monstros do andar atual (simulação local
  do jogador, para o mapa ao vivo do painel); o servidor guarda **só para o
  painel**, nunca repassa aos outros jogadores.
- `{type:"chat", text}` e `{type:"ping"}` (a cada 25s).

## Mensagens do servidor para o jogo

- `welcome` (id + lista inicial), `player_join`, `player_update`, `player_leave` (`{id}`),
  `chat` (`{from, text, at}`) e `announce` (`{text}`).
- Jogador público: `{id, name, class, level, floor, area, x, y, hp, maxHp, dir, moving, onlineSince}`.
  Nunca inclui inventário, equipamentos ou moedas.

## Páginas e APIs HTTP

- `GET /` e `GET /jogo` — servem o `jogo.html` ao lado do `server.js` (com a marca
  `__REINOS_SERVIDOR__`, para o painel Online já vir com o endereço certo).
- `GET /api/status` — `{ok, jogo, online}`.
- `GET /painel` — painel de moderador (pede o token na tela): abas Visão do jogo
  (mapa ao vivo por andar), Personagens, Itens, Mapas e Monstros. O catálogo de
  itens/monstros/mapas vem do próprio jogo: o painel carrega `/?painel=1` num
  iframe escondido e lê `window.__REINOS_PAINEL__` (catálogo + desenho dos mapas
  derivados das estruturas do jogo — fonte única, sem lista duplicada).
- `GET /api/players` com cabeçalho `X-Admin-Token` — estado completo de todos
  (inclui inventário/equipamentos/moedas, monstros do andar e posição exata).
- `GET/POST /api/whitelist` com `X-Admin-Token` — listar; POST `{add:"Nome"}` ou `{remove:"Nome"}`.
- `POST /api/kick?id=...` e `POST /api/announce` com `X-Admin-Token` — expulsar / anunciar.
