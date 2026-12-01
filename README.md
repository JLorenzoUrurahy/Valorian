<p align="center"><img src="resources/icons/logseq_big_sur.png" height="160" alt="Logo Valorian"/></p>

<h1 align="center">Valorian</h1>

<h4 align="center">Plataforma de notas e gestão de conhecimento, privada e de código aberto.</h4>

Valorian é um fork do [Logseq](https://github.com/logseq/logseq): notas em Markdown guardadas no seu computador, links entre páginas, backlinks, visão em grafo e plugins.

## Rodar no seu servidor (web)

O Valorian roda como app web no seu VPS, com contas próprias, sincronização e uma API para a DOT. O passo a passo está em [`deploy/valorian/README.md`](deploy/valorian/README.md).

## Como rodar em modo de desenvolvimento

Requisitos: Node.js, pnpm, Java (JDK 11+) e Clojure CLI.

```bash
pnpm install
pnpm watch          # inicia o app web em http://localhost:3001
pnpm dev-electron-app  # (em outro terminal) abre a versão desktop
```

Mais detalhes em [docs/develop-logseq.md](docs/develop-logseq.md). O README original do Logseq está em [README.logseq.md](README.logseq.md).

## Licença

Este projeto é distribuído sob a licença **AGPL-3.0**, a mesma do Logseq ([LICENSE.md](LICENSE.md)). Se você distribuir o app ou disponibilizá-lo online, o código-fonte com suas alterações também precisa estar disponível. Os créditos ao projeto original Logseq devem ser mantidos.
