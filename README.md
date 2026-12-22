# Reinos de Brisa — servidor do online básico

Pacote pronto para rodar no seu PC ou celular só com Node.js (a única
dependência é o driver do banco, instalado pelo Render; sem banco, roda
sem instalar nada). Ele **não publica nada sozinho** e não gasta dinheiro:
só funciona onde você ligar, enquanto a janela estiver aberta.

## O que ele faz

- **O servidor entrega o jogo como site**: abrindo o endereço dele no navegador, a
  pessoa já cai no Reinos de Brisa (o `jogo.html` deste pacote) — ninguém baixa arquivo.
  Para atualizar o jogo de todo mundo, troque o `jogo.html` por uma versão nova.
- Jogadores apertam **🌐 Online → Conectar** dentro do jogo (o endereço já vem
  preenchido), se veem no mundo (nome, classe, level, posição), veem a lista de quem
  está online e conversam no chat global. Se cair, reconecta sozinho.
- Painel de moderador em `/painel` (com token), com abas:
  - **🗺️ Visão do jogo**: o mapa ao vivo de cada andar (superfície e Andares 1–4,
    com zoom e arrastar), jogadores online posicionados em tempo real e os
    monstros da simulação de cada jogador naquele andar; clicar num jogador abre
    inventário completo, equipamentos, moedas e posição exata.
  - **👥 Personagens**: todos os personagens, onde estão e o que estão fazendo,
    com inventário/equipamentos/posição ao clicar, mais a whitelist.
  - **🎒 Itens**: catálogo completo do jogo (equipamentos, bolsas, consumíveis e
    os únicos de chefes) com sprite, tipo, level, atributos, preço e onde cai ou
    é vendido, com busca e filtro por categoria.
  - **🧭 Mapas**: os 5 mapas navegáveis com zoom, cidades, áreas por level,
    portais/escadas e NPCs — clicar num local da lista centraliza o mapa.
  - **👹 Monstros**: catálogo completo com sprite, level, vida, dano, XP, loot e
    onde vive, com busca e filtro (chefes, andar…).
  O catálogo vem do próprio `jogo.html` (o painel lê os dados do jogo), então
  trocar o `jogo.html` por uma versão nova atualiza as abas junto.
- Whitelist do Desenvolvedor gerenciável no painel (salva em `whitelist.json`).
- Inventário, equipamentos e moedas **só aparecem no painel com token** — os outros
  jogadores nunca recebem esses dados.
- Sem conectar, o jogo continua um jogador normalmente, com o mesmo save de sempre.

## Rodar no PC (Windows)

1. Instale o Node.js (nodejs.org, botão LTS) se ainda não tiver.
2. Extraia o ZIP numa pasta nova.
3. Abra a pasta, clique na barra de endereço, digite `cmd` e aperte Enter.
4. Na janela preta, rode:

   ```
   node server.js
   ```

5. A janela mostra os endereços e o **token do painel** (guarde, não compartilhe;
   ele muda cada vez que o servidor liga de novo).
   - **Jogo:** `http://localhost:8787/` — abre o Reinos de Brisa no navegador.
     Dentro dele, entre no personagem e aperte **🌐 Online → Conectar**.
   - **Painel de moderador:** `http://localhost:8787/painel` — cole o token.
6. Não feche a janela preta: enquanto ela estiver aberta, o servidor está no ar.
   Para desligar, feche a janela (ou aperte Ctrl+C nela).

Quer uma senha sua fixa em vez do token que muda? Antes de ligar, rode
`set ADMIN_TOKEN=suasenha` na mesma janela e depois `node server.js`.
No painel, digite `suasenha`. Escolha uma senha que não seja óbvia.

## Rodar num celular Android velho (Termux)

1. Instale o Termux, abra e rode `pkg install nodejs`.
2. Copie esta pasta para o celular, entre nela (`cd` até a pasta) e rode `node server.js`.
3. Deixe o celular na tomada e o Termux aberto. No próprio celular, o jogo abre em
   `http://localhost:8787/` e o painel em `http://localhost:8787/painel`.

## Link público para outras pessoas jogarem (sem expor seu IP)

O `localhost` só funciona no aparelho onde o servidor roda. Para mandar um link
para os amigos entrarem de qualquer lugar, use o **túnel gratuito da Cloudflare**:
ele cria um endereço público que aponta para o seu servidor, sem abrir porta no
roteador e sem mostrar o IP da sua casa.

No PC (com o servidor já ligado):

1. Baixe o `cloudflared` em developers.cloudflare.com → Cloudflare Tunnel → Downloads
   (arquivo `.exe` para Windows) e coloque na mesma pasta do servidor.
2. Abra outra janela preta na pasta e rode:

   ```
   cloudflared tunnel --url http://localhost:8787
   ```

3. Ele mostra um endereço tipo `https://alguma-coisa.trycloudflare.com`.
   **Esse é o link do jogo**: mande para quem quiser — a pessoa toca, o jogo abre
   no navegador e, ao apertar Conectar, já entra no seu servidor (o endereço vem
   preenchido sozinho). No celular, dá para "Adicionar à tela inicial" e vira ícone.
4. Esse endereço gratuito muda quando o túnel reinicia. Um endereço fixo seu
   (tipo `jogar.seudominio.com`) exige registrar um domínio — opcional, depois.
5. Nunca mande o link do `/painel` nem o token para ninguém: o painel é só seu.

No Termux (celular servidor): `pkg install cloudflared` e o mesmo comando do passo 2.

## Arquivos

- `server.js` — o servidor inteiro (jogo como site + online + painel).
- `jogo.html` — o Reinos de Brisa (HTML único) que o servidor entrega em `/` e `/jogo`.
- `painel.js` — a página do painel de moderador.
- `whitelist.json` — whitelist do Desenvolvedor (começa com Oliver).
- `PROTOCOLO.md` — como o jogo conversa com o servidor.

---

## Contas, captcha e editor completo (novo)

- **Conta de jogador**: no jogo, **🌐 Online → Criar conta** (usuário, senha,
  nome do personagem único e captcha de conta matemática gerado pelo servidor).
  Depois é só **Entrar** em qualquer aparelho: o personagem fica salvo **no
  servidor** (sobe automaticamente ao jogar). Sem conta, o jogo continua
  offline com o save local de sempre. Login erra 2 vezes → captcha passa a ser
  pedido; tentativas têm limite por IP/usuário. Senha guardada só com hash
  forte (scrypt). Captcha Cloudflare Turnstile é opcional via variáveis
  `TURNSTILE_SITE_KEY`/`TURNSTILE_SECRET` (não precisa).
- **Editor de Jogo (`/editor`, mesmo token do painel)**: além de drops, preços,
  spawns e chefes, agora tem **Mapa** (pintar blocos com as suas sprites,
  camadas terreno/detalhe/colisão, superfície e subsolos -1 a -4, desfazer),
  **Monstros** (criar/editar nome, level, vida, ataque, defesa, XP, ouro,
  chefe), **Itens** (criar/editar nome, slot, level, ataque, defesa, preço) e
  **Sprites** (enviar PNG e trocar monstro/item/personagem/NPC/bloco, com
  prévia e voltar ao original). Publicar aplica **sem reiniciar**: quem está
  jogando vê ao vivo; quem abrir depois já entra com tudo novo.
- **Painel (`/painel`)**: jogadores online, inventário só no painel, contas
  criadas, whitelist do Desenvolvedor, histórico de alterações e
  **exportar/importar backup JSON** (contas + edições + whitelist).
- **Persistência**: com `DATABASE_URL` definida (Postgres grátis do Neon,
  passo a passo abaixo), contas/personagens, sessões, edições do editor,
  whitelist e histórico ficam **no banco**, fora do Render — dormir,
  reiniciar e redeploy não apagam nada. As tabelas são criadas sozinhas na
  primeira subida e os dados do arquivo local são migrados se o banco
  estiver vazio. Sem `DATABASE_URL`, continua em arquivo JSON local
  (`dados.json` + `dados-editados.json`) — no Render free o disco é
  temporário, então sem banco exporte o backup no painel regularmente.
- **Render free dorme**: após ~15 minutos sem ninguém, o serviço dorme e o
  primeiro jogador espera cerca de 1 minuto para ele acordar. Depois funciona
  normal. É o preço do grátis sem cartão.

## Publicar no Render (grátis, sem CNPJ, sem cartão) — o que VOCÊ faz

Nada foi publicado por você: estes passos são seus, quando quiser.

1. Crie uma conta grátis em **render.com** (pode entrar com GitHub ou e-mail).
2. Coloque esta pasta `servidor/` num repositório seu no GitHub (grátis) —
   ou peça ajuda para preparar isso.
3. No Render: **New → Blueprint**, escolha o repositório (ele lê o
   `render.yaml` daqui) — ou **New → Web Service** com Start Command
   `node server.js`.
4. Em **Environment**, defina `ADMIN_TOKEN` com uma senha forte inventada por
   você (é a senha do `/painel` e do `/editor`; não compartilhe nem mande em
   print). Não precisa definir `PORT` — o Render define sozinho.
5. Deploy. O endereço fica tipo `https://reinos-de-brisa.onrender.com`:
   jogo em `/`, painel em `/painel`, editor em `/editor`. Quem abrir o link
   já joga com o servidor certo preenchido no Online.
6. De tempos em tempos, entre no `/painel` e **exporte o backup JSON**.

## Banco grátis no Neon (para não perder contas/edições) — o que VOCÊ faz

O servidor já está preparado: falta só criar o banco e colar o endereço
dele no Render. Grátis, sem CNPJ e sem cartão.

1. Entre em **neon.tech** e crie a conta com **Continue with GitHub**
   (a mesma conta do GitHub do jogo).
2. Crie um projeto novo (**New Project**), nome `reinos-de-brisa`, plano
   **Free**. Região: qualquer uma (a mais perto, se aparecer).
3. Na tela do projeto, copie a **connection string** (começa com
   `postgresql://...`). É a senha do banco: **não mande para ninguém**,
   nem em print.
4. No **Render**, abra seu serviço `reinos-de-brisa` → **Environment** →
   **Add Environment Variable**:
   - **Key:** `DATABASE_URL`
   - **Value:** cole a connection string do Neon
5. Se ainda não definiu, adicione também `ADMIN_TOKEN` com sua senha do
   painel/editor.
6. **Save Changes** e espere o redeploy terminar (status **Live**).
   Na primeira subida ele cria as tabelas sozinho. Para conferir, abra
   `https://reinos-de-brisa.onrender.com/healthz`: tem que mostrar
   `"banco":"postgres"`.

Pronto: pode dormir, reiniciar e atualizar que contas, personagens e
suas edições continuam guardados no Neon.

Rodar local continua igual: `node server.js` e abrir `http://localhost:8787/`.
