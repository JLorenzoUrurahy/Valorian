# Valorian no seu servidor

O Valorian roda como um app web no seu VPS. O mesmo endereço entrega o app, o login e a sincronização das notas.

```
https://valorian.seudominio.com.br
├── /            o app (roda no navegador)
├── /auth/...    login das contas do Valorian
└── /sync, /graphs, /api/v1 ...  servidor de notas (sincronização e API)
```

- **As notas ficam no seu servidor**, no volume `data` do Docker. O navegador guarda uma cópia para funcionar sem internet e sincroniza quando volta.
- **Contas próprias.** Não há cadastro público: quem cria as contas é você, pelo terminal do servidor. Nada passa pela Logseq nem por outro serviço de fora.
- **API para a DOT e outros programas** em `/api/v1`, com tokens de acesso que você gera no app.

## Instalar

Você precisa de um servidor Ubuntu 24.04 e de um endereço (ex.: `valorian.seudominio.com.br`) com um registro DNS do tipo A apontando para o IP do servidor.

No terminal do servidor, como root:

```bash
curl -fsSL https://raw.githubusercontent.com/JLorenzoUrurahy/Valorian/master/deploy/valorian/install.sh -o install.sh
bash install.sh
```

Se o repositório for privado, abra `deploy/valorian/install.sh` no GitHub, copie o conteúdo para um arquivo no servidor (`nano install.sh`) e rode `bash install.sh`.

O instalador instala o Docker, pergunta o endereço, baixa o Valorian, liga o HTTPS e pede o e-mail e a senha da sua conta (mínimo de 10 caracteres). No fim, abra o endereço no navegador e entre.

### No mesmo servidor da DOT

É o jeito recomendado. Instale a DOT primeiro e depois rode o instalador do Valorian no mesmo VPS. Ele encontra a DOT em `/opt/dot` e:

- põe o Valorian no mesmo conjunto de serviços da DOT;
- faz o HTTPS da DOT atender os dois endereços (o da DOT e o do Valorian), cada um com o seu certificado;
- guarda as notas num volume separado (`valorian_data`).

O instalador cria dois arquivos em `/opt/dot` (`docker-compose.override.yml` e `Caddyfile.valorian`) e não altera os arquivos da DOT, então as atualizações dela continuam funcionando. Os comandos de contas e de manutenção abaixo passam a ser rodados em `/opt/dot`. Durante a instalação, o painel da DOT fica fora do ar por alguns segundos enquanto o HTTPS reinicia.

O Valorian precisa de um endereço próprio, diferente do da DOT (ex.: `valorian.seudominio.com.br`), também apontando para o IP do servidor.

Se você instalou o Valorian antes da DOT, pare-o (`cd /opt/valorian && docker compose down`), instale a DOT e rode o instalador do Valorian de novo. As notas são mantidas.

### Servidor que já tem outro projeto (sem ser a DOT)

O instalador vê se as portas 80 e 443 (as do HTTPS) já estão em uso:

- **Livres:** o Valorian cuida do próprio HTTPS, como num servidor novo.
- **Ocupadas por outro projeto:** o Valorian fica numa porta interna, a partir de `127.0.0.1:8380`, sem mexer no outro projeto. No fim, o instalador mostra o bloco pronto para você colar no proxy que já existe (Caddy ou nginx) e ligar o endereço do Valorian a essa porta.

Se o proxy que já existe roda dentro do Docker (Traefik, Nginx Proxy Manager, Easypanel, Coolify), ele não enxerga `127.0.0.1` do servidor. Nesse caso, ligue o Valorian à rede desse proxy, ou use o IP `172.17.0.1` no lugar de `127.0.0.1`.

O Valorian é leve: parado, usa uns 160 MB de memória (reserve 512 MB para ter folga) e pouco disco além das suas notas.

### De onde vem o programa

Cada mudança no ramo `master` do GitHub gera uma imagem nova em `ghcr.io/jlorenzoururahy/valorian` (ação **Build-Docker**). O servidor só baixa essa imagem; a construção pesada acontece no GitHub.

Se o repositório for privado, a imagem também é. Para o servidor conseguir baixá-la, escolha uma das opções:

- No GitHub, abra **Packages → valorian → Package settings** e mude a visibilidade para pública. O código do repositório continua privado.
- Ou, no servidor: `docker login ghcr.io`, com o seu usuário e um token do GitHub com permissão `read:packages`.

## Primeiro uso

1. Entre com o e-mail e a senha que você criou.
2. Crie um grafo (o seu banco de notas) e ligue a sincronização dele. Assim as notas passam a ficar guardadas no servidor e aparecem em qualquer navegador onde você entrar.

## Contas

Dentro de `/opt/valorian`:

| O quê | Comando |
| --- | --- |
| Criar conta | `docker compose exec valorian node cli.mjs create-user` |
| Trocar senha (encerra as sessões abertas) | `docker compose exec valorian node cli.mjs set-password` |
| Listar contas | `docker compose exec valorian node cli.mjs list` |
| Apagar conta | `docker compose exec valorian node cli.mjs delete-user` |

Cinco senhas erradas seguidas bloqueiam a conta por 15 minutos.

## Ligar a DOT (ou outro programa)

1. No Valorian, abra **Configurações → Personal access tokens** e crie um token para o grafo, com permissão de leitura e escrita.
2. Na DOT, informe o endereço do Valorian e esse token.

A DOT usa a API em `https://SEU-ENDERECO/api/v1`: páginas, blocos, tarefas, diário, etiquetas e busca. O manual completo da API fica em `https://SEU-ENDERECO/openapi.json`.

Exemplo, para conferir se o token funciona:

```bash
curl -H "Authorization: Bearer logseq_pat_..." https://SEU-ENDERECO/api/v1/graphs
```

O arquivo [`dot/valorian-client.ts`](dot/valorian-client.ts) é o cliente pronto para a DOT, sem dependências. Ele faz cinco coisas:

- grava no diário do dia (`captureToToday`);
- cria tarefas com prioridade e prazo (`createTask`);
- cria páginas (`createPage`);
- pesquisa (`search`);
- lista tarefas (`listTasks`).

Para usar na DOT, copie o arquivo para `src/integrations/valorian.ts` no repositório dela.

O grafo precisa estar **sem criptografia de ponta a ponta** (é o padrão no Valorian). Com criptografia, o servidor não consegue ler as notas, e a API recusa o pedido.

## Manutenção

| O quê | Comando (em `/opt/valorian`) |
| --- | --- |
| Atualizar | `docker compose pull valorian && docker compose up -d` |
| Ver registros | `docker compose logs -f valorian` |
| Cópia de segurança | `docker run --rm -v valorian_data:/data -v /var/backups:/out alpine tar czf /out/valorian-$(date +%F).tgz -C /data .` |

Guarde as cópias também fora do servidor.

## Rodar no computador (para testar)

```bash
pnpm install && pnpm release-app
(cd deps/db-sync && pnpm install --ignore-workspace && pnpm build:node-adapter)
cd deps/valorian-server
VALORIAN_PASSWORD='uma-senha-longa' node cli.mjs create-user voce@exemplo.com
node server.mjs   # abre em http://localhost:8080
node --test server_test.mjs
```
