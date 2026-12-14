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

## Notificações automáticas pelo WhatsApp

Em **Clientes**, registre a autorização de quem quer receber atualizações e cadastre um telefone com DDD ou com código internacional precedido de `+`. Para esses clientes, a abertura e as mudanças de status da OS entram automaticamente na fila do SQLite. Revogar a autorização em **Preferências de WhatsApp** cancela os avisos que ainda estão na fila.

Para ativar o envio pela API oficial da Meta, configure no processo desktop `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_GRAPH_VERSION` e `WHATSAPP_STATUS_TEMPLATE`. Use um modelo de utilidade aprovado em `pt_BR`, com dois parâmetros de corpo na ordem código da OS e status. Exemplo de corpo para submeter à aprovação: “Atualização da sua ordem {{1}}. Status: {{2}}.”

A fila é processada com o desktop aberto e online. A ficha da OS mostra a situação de cada aviso. **Aceita pela Meta** indica que a API aceitou o envio. Com o webhook configurado, a ficha também registra envio, entrega, leitura ou falha conforme os retornos da Meta. Falhas que permitem tentativa segura são reagendadas; um envio de resultado ambíguo fica como **Envio não confirmado**.

### Comprovante e retirada

Configure `WHATSAPP_RECEIPT_TEMPLATE` com um modelo de utilidade aprovado em `pt_BR`, com cabeçalho do tipo **Documento** e um parâmetro de corpo para o código da OS. Exemplo: “Recebemos seu equipamento na ordem {{1}}. Seu comprovante de entrada está anexado.” Na abertura da OS, o desktop gera e anexa um PDF com código, equipamento e data de entrada.

Configure `WHATSAPP_PICKUP_TEMPLATE` com um modelo aprovado em `pt_BR` e um parâmetro de corpo para o código da OS. Exemplo: “Seu equipamento da ordem {{1}} está pronto para retirada.” O aviso é enviado quando a ordem está pronta após o checklist de saída. Se a ordem avançar ou for reaberta antes do envio, esse aviso pendente é cancelado. Enquanto os modelos estiverem sem configuração, o aplicativo usa os avisos comuns de status.

### Lembretes de retirada

Configure `WHATSAPP_PICKUP_REMINDER_TEMPLATE` com um modelo de utilidade aprovado em `pt_BR` e dois parâmetros no corpo, na ordem código da OS e marco em dias. Exemplo: “O equipamento da ordem {{1}} está disponível para retirada há pelo menos {{2}} dias. Fale com a assistência para combinar a retirada.”

Com o desktop aberto e online, a régua padrão envia nos marcos de 15, 30 e 60 dias após a liberação. Use `WHATSAPP_PICKUP_REMINDER_DAYS` para definir outros dias inteiros de 1 a 365, separados por vírgula. Se vários marcos tiverem vencido enquanto a estação estava offline, somente o mais recente é colocado na fila. A entrega ou a reabertura cancela os lembretes pendentes. Cada tentativa da régua aparece no histórico da OS.

### Confirmações de entrega

Na Vercel, configure `WHATSAPP_META_APP_SECRET`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_RECEIPTS_TOKEN`, `UPSTASH_REDIS_RECEIPTS_REST_URL` e `UPSTASH_REDIS_RECEIPTS_REST_TOKEN`. A credencial de Redis das confirmações precisa consultar chaves e executar a atualização atômica de estado. As credenciais de leitura das OS públicas continuam separadas.

No aplicativo da Meta, cadastre `https://<hub>/api/whatsapp-webhook` como URL de retorno, informe o valor de `WHATSAPP_WEBHOOK_VERIFY_TOKEN` e assine o campo `messages` da conta do WhatsApp Business. A assinatura do corpo é validada com o segredo do aplicativo, e são considerados somente os retornos do número configurado.

No desktop, configure `WHATSAPP_RECEIPTS_URL` com o endereço HTTPS do hub e `WHATSAPP_RECEIPTS_TOKEN` com o mesmo segredo de consulta do servidor (ao menos 32 caracteres). A estação consulta em lotes os avisos com identificador da Meta e grava o estado no SQLite. O botão **Atualizar histórico** recarrega as confirmações já sincronizadas. O hub guarda apenas o hash do identificador e o código de estado por até 30 dias após a última mudança confirmada.

## Portal de acompanhamento

Para abrir o portal de demonstração, execute `npm run preview` e acesse `http://127.0.0.1:3000/os/demo`. A demonstração usa apenas dados fictícios. O comando `npm run build:portal` gera os arquivos estáticos em `portal-dist`.

O projeto da Vercel usa `vercel.json` para servir a rota `/os/<token>` e a função `/api/public-order`. A função lê as publicações no Upstash Redis, usando as variáveis de servidor `UPSTASH_REDIS_REST_URL` e `UPSTASH_REDIS_REST_TOKEN`. Para consultar publicações, use uma credencial de leitura no projeto da Vercel.

O token de uma OS tem 32 caracteres em Base64 URL-safe, gerados a partir de 24 bytes aleatórios. O armazenamento espera um documento JSON na chave `bancada:public-order:<sha256-do-token-em-hex>`. O documento requer `published: true`, `orderCode`, `device`, `status` e `receivedAt`. São opcionais `customerLabel`, `dueDate`, `timeline` (eventos com `status` e `at`), `publicUpdate` (com `text` e, opcionalmente, `technician` e `at`) e `expiresAt`. Use datas de previsão em `AAAA-MM-DD` e instantes em ISO 8601 UTC. O conteúdo deve ser selecionado para exibição pública. Para revogar pelo desktop, use **Revogar link atual** na ficha da OS.

Na ficha da OS, a seção **Publicar no portal da OS** permite escrever a nota pública e selecionar as fotos e a exibição do primeiro nome do cliente. A estação publica os dados atuais da ordem em uma cópia pública. Para mostrar mudanças posteriores, use **Atualizar publicação**. A revogação invalida o link e uma nova publicação gera outro.

Configure no desktop `BANCADA_PORTAL_URL` com o endereço HTTPS do hub e `BANCADA_PORTAL_PUBLICATION_TOKEN` com um segredo de ao menos 32 caracteres. Configure na Vercel o mesmo segredo para a função de publicação e `UPSTASH_REDIS_PUBLICATION_TOKEN` com uma credencial de escrita no Redis da publicação. O token de leitura público continua apenas no servidor e separado da credencial de publicação.

Para incluir o link no WhatsApp, aprove um segundo modelo de utilidade em `pt_BR`, com um parâmetro de corpo para o código da OS e um botão de URL dinâmica no índice 0. Exemplo de corpo: “Acompanhe a sua ordem {{1}} pelo botão abaixo.” Use no botão o prefixo `https://<hub>/os/` seguido da variável do modelo. Configure no desktop `WHATSAPP_PORTAL_TEMPLATE` com o nome desse modelo e `WHATSAPP_PORTAL_LINK_PREFIX` com o mesmo prefixo, sem a variável.

Após uma publicação confirmada, a estação enfileira o link para o cliente autorizado. Atualizações do mesmo link não repetem o aviso, e a revogação cancela envios ainda na fila. A ficha oferece **Mostrar QR Code** para o link publicado. O QR da ficha serve para acompanhamento público; a etiqueta térmica de bancada permanece no plano.

Em **Orçamento da OS**, registre peças e mão de obra com quantidade e valor unitário. Salve o orçamento e publique ou atualize o portal para disponibilizar a versão ao cliente. O total é calculado em centavos. No portal, o cliente aprova a versão que está vendo. Se a versão mudar, ele precisa conferi-la antes de aprovar. Com o desktop aberto e online, a estação consulta os orçamentos publicados e registra a aprovação no SQLite. O botão **Consultar aprovação** continua disponível para consultar imediatamente. A revogação do link também recupera uma aprovação existente.

Para enviar orçamentos pelo WhatsApp, configure `WHATSAPP_BUDGET_TEMPLATE` com um modelo de utilidade aprovado em `pt_BR`, dois parâmetros de corpo (código da OS e total) e um botão de URL dinâmica no índice 0, com o mesmo prefixo `WHATSAPP_PORTAL_LINK_PREFIX`. Após aprovar um segundo modelo, configure `WHATSAPP_BUDGET_APPROVED_TEMPLATE` com dois parâmetros (código da OS e total aprovado). O modelo de confirmação usa somente o corpo da mensagem.

A publicação enfileira um aviso com valor e botão de acompanhamento para o cliente autorizado. Se o orçamento for substituído, avisos antigos ainda pendentes são cancelados. Quando a aprovação entra no SQLite, um único aviso de confirmação é enfileirado. Se publicar uma OS com orçamento, o aviso de orçamento já inclui o link. Em ordens publicadas antes desta versão, use **Atualizar publicação** uma vez para registrar a revisão no monitoramento automático. Os adicionais opcionais seguem no plano.

Para avisar sobre notas e fotos públicas, configure `WHATSAPP_PUBLIC_UPDATE_TEMPLATE` com um modelo de utilidade aprovado em `pt_BR`. Use dois parâmetros de corpo (código da OS e resumo da atualização) e um botão de URL dinâmica no índice 0 com o prefixo `WHATSAPP_PORTAL_LINK_PREFIX`. A notificação entra na fila quando o hub confirma uma nota nova ou alterada, ou quando são incluídas fotos. A mensagem usa até 350 caracteres da nota, indica as fotos disponíveis e direciona ao conteúdo completo pelo link. Se o conteúdo for substituído, retirado ou o link for revogado, o aviso anterior que ainda está na fila é cancelado.

## Estoque e peças

Em **Estoque e peças**, cadastre cada item com código único, nome e estoque mínimo. Registre as entradas e saídas manuais e consulte as 50 últimas movimentações. O saldo inicial é zero e o sistema bloqueia saídas que deixariam o estoque negativo.

Na ficha da OS ou no Kanban, abra **Peças usadas na OS** para baixar peças aplicadas naquele reparo. Um estorno devolve as unidades ao estoque e preserva o registro da baixa original. A OS entregue ou cancelada precisa ser reaberta para novas baixas. O estoque e o histórico ficam no SQLite da estação.

Cadastre os fornecedores em **Estoque e peças**, com nome e WhatsApp, e associe um fornecedor preferencial a cada peça. Na OS, registre as quantidades pendentes. Apenas as OS em **Aguardando peça** entram na demanda da lista de compras. Uma baixa vinculada reduz a pendência daquela peça, e o estorno repõe a parte que havia sido atendida.

A **Lista de compras** agrupa as sugestões por fornecedor. Para cada peça, a sugestão cobre as pendências e recompõe o estoque mínimo, descontando o saldo atual. **Copiar lista** prepara o texto com os produtos e quantidades. **Abrir no WhatsApp** abre o rascunho para revisar e enviar manualmente. Ao confirmar uma compra com o fornecedor, use **Registrar pedido** na lista e informe as quantidades solicitadas. Enquanto estiverem em aberto, as unidades pedidas e ainda não recebidas são descontadas das próximas sugestões.

Em **Pedidos registrados**, lance o recebimento por item. O sistema registra uma entrada vinculada ao pedido e aceita recebimentos parciais. É possível cancelar apenas o saldo ainda pendente. As unidades já recebidas e seus movimentos ficam no estoque. Informe o código do lote da embalagem no recebimento, quando houver. Cada entrada tem seu próprio lote, mesmo que o fornecedor não informe código.

Na OS, em **Peças usadas na OS**, selecione o lote retirado da bancada. Se deixar a seleção no padrão, o sistema distribui a baixa pelos lotes mais antigos com saldo. A origem mostra fornecedor, compra, data e quantidade aplicada. O saldo anterior à rastreabilidade aparece como **Saldo anterior**, sem vínculo com fornecedor.

Para uma peça comprada de fornecedor e aplicada na OS, use **Abrir troca com fornecedor** para registrar motivo, quantidade e protocolo. As alterações de situação e a resolução aparecem no histórico. O RMA não movimenta estoque. Receba uma reposição como nova entrada, se aplicável. Uma baixa com RMA ativo ou resolvido fica bloqueada para estorno.

## Etapas

1. Base desktop, layout claro, navegação e inicialização do SQLite.
2. Clientes, equipamentos, ordens de serviço, checklist, fotos e comprovantes.
3. Portal público da OS e compartilhamento pelo WhatsApp.
4. Estoque, garantia, financeiro e comissões.
5. Licenciamento, backups e sincronização com o hub na Vercel.

### Pagamentos e caixa

Na OS, abra **Pagamento da OS** e registre o recebimento em cartão, Pix ou dinheiro, junto dos custos diretos e da comissão em reais, quando houver um técnico responsável. O lucro desconta a taxa, os custos e a comissão. Cada OS aceita um pagamento ativo. O registro preserva a taxa do cartão e o técnico na data do lançamento.

No **Financeiro**, configure a taxa total de cada maquininha por número de parcelas. Em **Caixa em dinheiro**, o saldo soma recebimentos em espécie e entradas manuais e desconta saídas e estornos em espécie. Use **Movimentar caixa** para registrar o fundo de troco, reforços e sangrias. Pix e cartão aparecem no histórico de pagamentos.

Para corrigir um lançamento, estorne o registro local com um motivo e faça um novo. Quando houver devolução ao cliente, realize a operação pelo meio de pagamento original.

### Histórico e garantia por aparelho

Em **Garantia**, busque um aparelho pelo modelo, cliente, IMEI ou número de série. Abra o cadastro para consultar as OS e garantias daquele aparelho. Reutilize o cadastro nas visitas seguintes para manter o histórico no mesmo lugar.

Na OS entregue, abra **Histórico do aparelho e garantia** e registre o prazo em dias corridos e a cobertura combinada. O sistema usa a data da última entrega registrada no momento do lançamento e soma o prazo informado. A garantia fica vigente até o fim da data exibida. O período e a cobertura ficam preservados no histórico da OS.

### Faturamento no Dashboard

O Dashboard traz o faturamento do mês e um relatório dos últimos 12 meses com bruto, taxas, líquido e lucro após custos e comissões. Os totais agrupam pagamentos ativos por mês do recebimento. Ao estornar uma OS, o registro sai do total do mês original e continua no histórico do Financeiro.

No lançamento, informe quanto do pagamento corresponde a peças. A diferença entra como serviço. Informe zero para um serviço sem peças ou deixe o campo vazio quando a divisão for desconhecida. Pagamentos anteriores à classificação também aparecem em **Sem classificação**.

### Backup e restauração local

O Bancada Pro cria uma cópia diária do SQLite enquanto o desktop está aberto e mantém as sete cópias automáticas mais recentes na pasta `backups` dos dados do aplicativo. As cópias incluem cadastros, ordens, fotos, estoque e financeiro. Em **Configurações → Backup e restauração**, use **Salvar backup em outra pasta** para guardar uma cópia fora do computador. Os arquivos contêm dados de clientes e devem ficar em local com acesso restrito.

Para recuperar os dados, escolha **Restaurar backup**, selecione uma cópia criada pelo aplicativo e confirme o reinício. A aplicação valida o arquivo e preserva a base substituída na pasta `backups`. Avisos antigos que ainda estavam na fila do WhatsApp são cancelados para impedir reenvio. Confira os dados e as OS publicadas antes de usar **Reativar integrações** nas Configurações.

### Fila de publicação do portal

Ao publicar, atualizar ou revogar o link de uma OS, a bancada grava a operação no SQLite. O aplicativo tenta enviá-la quando está online e repete falhas temporárias com espera progressiva, inclusive após reiniciar. O link e a última confirmação exibidos só mudam quando o hub confirma a operação. Use **Atualizar situação** na seção de publicação da OS para consultar o andamento.

A publicação usa a versão dos dados selecionados no momento do envio para a fila. Se a OS mudar depois disso, publique a nova versão. Uma revogação pendente pode deixar o link antigo acessível até a confirmação do hub. Se o portal rejeitar a operação, o motivo aparece na OS. Corrija a causa e solicite o envio novamente. Após restaurar um backup local, a equipe deve conferir os links publicados e solicitar novamente as operações necessárias.

### Licença da estação e aviso de versão

O licenciamento é opcional na configuração atual. Com `BANCADA_LICENSE_REQUIRED=1`, a bancada exige uma autorização válida para publicar no portal e enviar WhatsApp automático. Cadastros, OS, estoque, caixa, backups e revogação de links continuam disponíveis. A autorização é assinada pelo hub e funciona offline por até 72 horas, limitada ao vencimento da licença. Uma recusa do hub invalida a cópia local. Em **Configurações → Licença da estação**, a equipe pode conferir a situação e pedir uma nova validação.

- No hub, configure `BANCADA_LICENSE_SIGNING_KEY` com uma chave privada Ed25519 em PEM e `BANCADA_LICENSE_REGISTRY` com um JSON indexado pelo SHA-256 hexadecimal da chave de cada estação. Cada entrada contém `station`, `active` e `expiresAt` em ISO 8601. Configure `BANCADA_LATEST_VERSION`, como `1.0.0`, para anunciar uma atualização.
- No desktop, configure `BANCADA_LICENSE_STATION` com o identificador da entrada, `BANCADA_LICENSE_KEY` com uma chave aleatória exclusiva da estação e `BANCADA_LICENSE_PUBLIC_KEY` com a chave pública correspondente em PEM. Defina `BANCADA_LICENSE_URL` se o licenciamento usar um endereço HTTPS diferente de `BANCADA_PORTAL_URL`. As chaves de licença devem ter ao menos 32 caracteres no formato Base64URL.

A validação envia o identificador da estação e a versão instalada ao hub. A chave de assinatura privada fica no hub.

### Telemetria das estações

O hub pode guardar a versão instalada e o horário UTC da última validação bem-sucedida de cada estação. O registro é atualizado por estação e expira após 30 dias sem novo contato. A autorização offline continua disponível mesmo quando o armazenamento da telemetria falha.

Para habilitar, configure `UPSTASH_REDIS_TELEMETRY_WRITE_TOKEN` no hub. Use `UPSTASH_REDIS_TELEMETRY_URL` para um Redis dedicado ou a URL padrão `UPSTASH_REDIS_REST_URL`. Para consultar, configure a mesma URL e `UPSTASH_REDIS_TELEMETRY_READ_TOKEN` em um terminal administrativo. Execute `node scripts/station-telemetry.cjs estacao-teste-01` com até 50 identificadores do cadastro de licenças. A consulta mostra a versão e o último contato ou indica quando a estação está sem registro.

### Etiqueta térmica de bancada

Abra a OS e use **Imprimir etiqueta** ou **Salvar etiqueta em PDF**. O formato é 80 × 50 mm, com número da OS, aparelho, cliente, prazo e QR interno. Selecione a mídia de 80 × 50 mm na impressora térmica. Ao imprimir o PDF, use tamanho real.

Em **Ordens de serviço → Abrir OS pela etiqueta**, selecione o campo e use um leitor QR que funcione como teclado e esteja configurado para enviar Enter. Também é possível digitar o número da OS. A consulta funciona offline na estação que tem a ordem cadastrada. O QR carrega somente o identificador interno.

### Base de conhecimento da bancada

Na ficha da OS, abra **Base de conhecimento da bancada**. Em uma OS pronta ou entregue, registre o sintoma técnico, diagnóstico, solução e tempo efetivo em bancada. O registro leva as peças baixadas na OS no momento em que for salvo. Use a mesma descrição técnica para sintomas equivalentes.

A consulta cruza o modelo e a descrição do sintoma sem diferenciar acentos, maiúsculas e pontuação. Cada sugestão mostra quantas OS concluídas tiveram o mesmo diagnóstico, solução e conjunto de peças, além do tempo médio e da média dos pagamentos ativos registrados. Reparos sem pagamento entram apenas na média de tempo. A base fica no SQLite da bancada.

### Perguntas no portal da OS

Com uma OS publicada, abra **Publicar no portal da OS → Perguntas ao cliente**. Publique uma pergunta que possa ser respondida com **Sim**, **Não** ou **Não sei**, como uma confirmação de backup. O cliente responde pelo link existente da OS. Em **Consultar perguntas e respostas**, a equipe vê a escolha e o horário da resposta. A página pública mostra apenas que a resposta foi recebida.

O hub aceita uma pergunta pendente por vez, até dez por link ativo. A função exige conexão e usa o mesmo armazenamento da publicação. O histórico fica associado ao link no hub e é removido ao revogá-lo. Use esse fluxo para informações do atendimento. A solicitação protegida de credenciais tem um fluxo separado no plano do projeto.

O mesmo modelo aprovado em `WHATSAPP_PUBLIC_UPDATE_TEMPLATE` também envia um aviso quando o hub confirma uma pergunta. Para clientes com autorização, o aviso inclui o código da OS e o botão de acompanhamento. O texto da pergunta e a resposta ficam no portal. Antes do envio, a bancada confere se a pergunta ainda está pendente. Falhas temporárias na consulta usam a fila de novas tentativas.

No editor de orçamento, marque **Adicional opcional** nos itens que o cliente pode escolher. O portal mostra esses itens desmarcados e recalcula o total conforme a seleção. O hub registra os extras aceitos junto à revisão aprovada, e a bancada mostra quais foram escolhidos ao consultar a aprovação. Os avisos de aprovação e o valor sugerido no pagamento da OS usam o total aceito.

### Identidade da loja

Em **Configurações → Identidade da loja**, salve o nome da assistência e um logotipo PNG ou JPEG de até 2 MB. A bancada usa a identidade no menu e nos comprovantes de entrada, incluindo o PDF enviado pelo WhatsApp. O portal incorpora a marca na próxima publicação de cada OS. Para voltar à identidade padrão, deixe o nome em branco e remova o logotipo.

### Pacote para Windows

O workflow **Bancada Pro para Windows** gera um ZIP x64 e seu SHA-256 na aba **Actions** do GitHub. Ele testa o código, empacota o Electron com as dependências e verifica se o executável abre a base local. Para usar o pacote, extraia todo o ZIP e abra **Bancada Pro.exe**. O aplicativo usa a pasta de dados do usuário do Windows para a base SQLite e os backups. O pacote atual é um ZIP sem instalador e sem assinatura de distribuição.

Para gerar a pasta do aplicativo em um ambiente de desenvolvimento Windows x64, rode `npm ci` e `npm run package:desktop`. O resultado fica em `desktop-dist`.

### Verificação antes da implantação

Carregue as variáveis do ambiente correspondente e execute `npm run check:deployment -- desktop` ou `npm run check:deployment -- hub`. O verificador lista configurações e modelos pendentes pelo nome e retorna código de saída 1 se encontrar pendências.

Depois de publicar o hub, acrescente `--online` ao comando. No desktop, ele consulta uma publicação fictícia, a consulta de confirmações e o identificador do número na Meta. No perfil hub, testa a leitura do Redis com as três credenciais configuradas. As sondagens não publicam uma OS, não alteram o Redis e não enviam mensagens. A checagem informa se os nomes dos modelos estão configurados. A aprovação dos modelos na Meta, a entrega a um número de teste e o retorno do webhook são confirmados na validação em produção.

### Perfis de acesso no desktop

No primeiro acesso após a atualização, o responsável pela instalação cria a conta de Administração. Em **Configurações**, a administração cadastra os usuários da equipe. Os perfis e as senhas são locais à base SQLite. Use **Sair** para trocar de usuário.

- **Balcão** começa em Ordens de serviço. Pode cadastrar clientes e aparelhos, abrir e atribuir OS, registrar pagamentos e concluir a entrega. Faturamento, comissões e estornos ficam na Administração.
- **Técnico** começa no Kanban. Vê as OS atribuídas ao seu usuário e pode registrar etapas do reparo, peças e a conclusão técnica. Ao atribuir uma OS, use o nome de usuário do técnico no campo **Técnico responsável**.
- **Administração** começa no Dashboard e acessa o financeiro, estoque, backups e cadastro de usuários.

Ao restaurar uma cópia, a estação recupera também os usuários daquele backup. Guarde o acesso administrativo correspondente à cópia.

Em **Funcionários**, a Administração consulta e cadastra as contas locais da equipe. No Balcão, a equipe cria e acompanha OS e adiciona observações internas com autoria e data. O andamento do reparo é atualizado pelo técnico responsável ou pela Administração.

Na abertura, selecione um técnico cadastrado ou deixe **Sem técnico**. Ordens livres aparecem na bancada dos técnicos, que podem assumi-las. Depois da atribuição, apenas o responsável pode repassar a OS a outro técnico. A Administração pode corrigir a atribuição. Se um cadastro antigo tiver um nome que não corresponde a um usuário, a Administração pode substituí-lo na ficha da OS.
