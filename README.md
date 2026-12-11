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

## Ordens de serviço

No aplicativo desktop, cadastre um cliente em **Clientes** e vincule um aparelho em **Equipamentos**. Em **Ordens de serviço**, selecione o aparelho, descreva o defeito, preencha o checklist e anexe até cinco fotos de entrada (JPEG, PNG ou WebP, até 5 MB cada).

O checklist de entrada separa a condição do aparelho (tela, carcaça, bateria, câmeras, conector e botões) das conferências adicionais. Na ficha da OS e no Kanban, os itens sem marcação aparecem como tal. O comprovante lista os itens marcados.

Após abrir a OS, use a página de detalhes para atualizar o status, consultar o histórico e salvar o comprovante em PDF. Cadastros, ordens, fotos e movimentações ficam no banco SQLite da estação. Cada OS recebe um token que será usado na integração com o portal público na Etapa 3.

Na **Bancada (Kanban)**, as ordens são agrupadas por status com contadores por coluna. Pesquise por código, cliente ou aparelho e abra um cartão para ver os detalhes, atualizar o status ou salvar o comprovante. Use **Incluir entregues e canceladas** para consultar as ordens encerradas. A prévia no navegador mostra a bancada com dados fictícios.

Para marcar uma OS como **Pronta para retirada**, confira cada item do checklist de saída. Marque **Não se aplica** para itens que não se enquadram no equipamento ou no serviço. A conferência fica no histórico local e é exigida novamente após reabrir o reparo.

Ao abrir ou editar uma OS, informe o técnico responsável e a previsão de entrega quando disponíveis. No Kanban, selecione um técnico para filtrar as ordens. O indicador de prazo usa dias corridos pela data local da estação e acompanha ordens ativas até ficarem prontas para retirada.

O **Dashboard** apresenta as ordens ativas, as que aguardam aprovação, as prontas para retirada e a proporção de ordens ativas com previsão que estão no prazo. O gráfico agrupa entradas e primeiras conclusões nos últimos 7, 30 ou 90 dias. Uma OS entra como concluída quando fica pronta pela primeira vez. A lista permite pesquisar nas 12 últimas ordens.

## Etapas

1. Base desktop, layout claro, navegação e inicialização do SQLite.
2. Clientes, equipamentos, ordens de serviço, checklist, fotos e comprovantes.
3. Portal público da OS e compartilhamento pelo WhatsApp.
4. Estoque, garantia, financeiro e comissões.
5. Licenciamento, backups e sincronização com o hub na Vercel.
