# Bancada Pro

Sistema desktop local-first para assistência técnica, com assinatura **Silva & CO. Systems**.

## Rodar no computador da assistência

Requer Node.js 22.13 ou posterior e npm.

```sh
npm ci
npm start
```

O Electron cria `bancada-pro.sqlite` no diretório de dados da aplicação do usuário. A tela **Configurações** indica se a conexão local está disponível. A interface e as fontes são carregadas de arquivos locais após a instalação das dependências.

Para conferir o layout no navegador, execute `npm run preview` e acesse `http://127.0.0.1:3000`. A prévia serve apenas a interface e os arquivos de fontes. O SQLite é inicializado pelo aplicativo desktop.

## Etapas

1. Base desktop, layout claro, navegação e inicialização do SQLite.
2. Clientes, equipamentos, ordens de serviço, checklist, fotos e comprovantes.
3. Portal público da OS e compartilhamento pelo WhatsApp.
4. Estoque, garantia, financeiro e comissões.
5. Licenciamento, backups e sincronização com o hub na Vercel.
