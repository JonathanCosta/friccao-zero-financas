# dimdim

Aplicativo de controle financeiro pessoal **PWA Local-First** (Vue 3 + TypeScript + Dexie/IndexedDB), com Google Sheets como destino de sincronização via Google Apps Script.

---

## Comandos

| Comando | O que faz |
|---------|-----------|
| `./scripts/start-dev.sh` | Sobe mock GAS (3100) + Vite (5173) |
| `cd frontend && npm run build` | `vue-tsc -b && vite build` — typecheck obrigatório |
| `node scripts/test-evolution.mjs` | Testes automatizados (Node test runner) do contrato, multi-device e Muses |
| `node scripts/test-e2e.mjs` | Testes E2E (Puppeteer) |
| `node scripts/mock-gas.js` | Mock GAS avulso, dados em `scripts/mock-gas-data.json` |

---

## Arquitetura atual

```
Navegador (local-first, offline)
  ├── Dexie v3 ────────────── fonte primária: categorias, movimentações, dispositivos
  ├── Sync push + pull ────── dirty records, cursor de sequência, last-write-wins
  └── PWA (SW precache)

GAS (backend pobre em Sheets)
  ├── Código.gs ───────────── doPost: provision | validar_token | renomear_dispositivo | sync2 | lancar | resumo_semanal (sempre { ok: boolean })
  ├── Auth.gs ─────────────── provisionamento; planilha guarda hash SHA-256 do token
  ├── Sync.gs ─────────────── sync2 com LockService, upsert em lote por ID, sequência
  ├── Lancar.gs ───────────── endpoint estreito das Muses (chave própria por Muse)
  ├── Resumo.gs ───────────── resumo_semanal das Muses (escopo leitura_resumo)
  ├── Sheets.gs ───────────── getSheetByName, sanitização de fórmula, batch helpers
  └── Utils.gs
```

### Contrato de erro

- **Toda resposta do GAS tem `ok` booleano.**
- Falha de autenticação usa sempre `{ ok: false, erro: "nao_autorizado" }` (frontend, GAS e mock).
- `sync2` só avança `cursor`/`ultimo_sync` com `ok: true`. Registro rejeitado entra na fila local
  `sync_pendencias` com motivo; `ultimo_push` avança para os aceitos e só a fila é reenviada nos
  próximos syncs, sem bloquear os demais. A UI mostra a contagem/detalhe das pendências no botão
  Sincronizar.
- Se o `cursor` enviado for maior que a sequência atual do servidor (planilha limpa/reconstruída),
  `sync2` responde `cursor_reset: true` e devolve alterações desde o início; o frontend regrava o
  cursor para a sequência atual da resposta.
- `SetupDevice` só aceita resposta com `token_acesso`; chave errada mostra erro e permite tentar de novo.
- Token recusado no sync **não** limpa mais o token: marca `token_recusado_em`, o app segue lançável
  offline e um banner persistente oferece "Reconfigurar agora" (modal pré-preenchido) ou "Continuar
  offline". O sync funcionando de novo limpa a marca e o banner desaparece.

### Modelo local (Dexie v3)

- `Categorias`: `atualizado_em`, `deletado_em`, `versao`.
- `Movimentações`: `dispositivo_origem`, `versao` (além dos campos atuais).
- Migração v1/v2 → v3 preserva registros existentes.
- Categorias canônicas têm IDs fixos iguais em toda instalação (`frontend/src/db/canonical.ts`),
  incluindo **Mercado** (`cat-mercado`, tipo `saida`) e **Alimentação**.
- O seed reconcilia categorias legadas de mesmo nome para o ID canônico, sem duplicar e sem apagar
  categorias personalizadas do usuário.
- Last-write-wins local/remoto por `versao` e `atualizado_em`; soft delete propaga normalmente.
- **Delete-wins:** se o registro existente já tem `deletado_em`, uma edição concorrente não o
  ressuscita. Só uma restauração explícita mais nova (`deletado_em: null` + `restaurado_em` maior
  que o `deletado_em` existente e versão/timestamp mais recentes) é aceita; caso contrário o item
  é rejeitado com `motivo: "delete_wins"`.
- **Auditoria:** no overwrite, `auditoria` vazia preserva a existente; quando traz novo evento,
  o histórico é concatenado (sem duplicar eventos idênticos).

### Sync2

Requisição (Simple Request, `Content-Type: text/plain`, token no body):

```json
{
  "action": "sync2",
  "token": "<token do dispositivo>",
  "push": { "categorias": [], "movimentacoes": [] },
  "cursor": 0
}
```

Resposta:

```json
{
  "ok": true,
  "aceitos": { "categorias": [], "movimentacoes": [] },
  "rejeitados": { "categorias": [], "movimentacoes": [] },
  "mapeamento_categorias": {},
  "alteracoes": { "categorias": [], "movimentacoes": [] },
  "cursor": 42,
  "cursor_reset": false,
  "dispositivo_id": "..."
}
```

- `LockService` serializa escritas; cada alteração aceita recebe sequência crescente de servidor.
- Planilha: `categorias` ganha `atualizado_em`, `deletado_em`, `versao`, `sequencia`;
  `movimentacoes` ganha `dispositivo_origem`, `versao`, `sequencia`, `auditoria`.
  As colunas antigas permanecem na mesma ordem.
- Leitura em lote com mapa por ID; linhas legadas sem sequência recebem backfill no primeiro sync.
- Textos gravados na planilha são neutralizados contra formula injection (`=`, `+`, `-`, `@`, tab, CR).
- Categorias duplicadas por nome normalizado + tipo (criadas em devices diferentes) não geram
  segunda linha: a categoria conflitante é rejeitada com `motivo: "categoria_duplicada"`, o ID
  convergente vem em `mapeamento_categorias` e as movimentações do mesmo push já são gravadas com
  o ID convergente. O frontend remapeia as referências locais e sai da fila de pendências.
- Auditoria trafega em `alteracoes.movimentacoes[].auditoria`; no overwrite, vazio preserva a
  existente e eventos novos são concatenados sem duplicar.

### Endpoint das Muses (`action: lancar`)

Autenticação por **chave separada por Muse** (`chave_muse` no body), guardada apenas como hash
SHA-256 na aba `muses`. Escopo necessário: `criar_lancamento`.

Payload de criação:

```json
{
  "action": "lancar",
  "chave_muse": "<chave>",
  "idempotency_key": "uuid-ou-chave-unica",
  "data_compra": "2026-12-29",
  "valor_centavos": 1234,
  "tipo": "saida",
  "categoria": "Mercado",
  "criar_categoria": false,
  "categoria_tipo": "saida",
  "descricao": "opcional curta",
  "origem": "nome-da-muse",
  "criado_em": "2026-12-29T12:00:00.000Z"
}
```

- `valor_centavos` é inteiro positivo e `tipo` aceita `saida` ou `entrada`; o GAS grava `valor`
  em reais com sinal no modelo interno (negativo para saída, positivo para entrada).
- Resposta: `{ ok, status: "criado" | "duplicado" | "conflito", transacao_id, sequencia }`.
- Mesma `idempotency_key` + mesmo payload → `duplicado` sem criar linha. O hash do payload não
  inclui `criado_em`: retry do mesmo lançamento com timestamp novo continua duplicado.
- Mesma `idempotency_key` + payload diferente → `ok: false`, `status: "conflito"`,
  `erro: "conflito_idempotencia"`.
- `doLancar` usa `LockService` (mesma serialização do `sync2`) para evitar corrida entre Muse e
  devices na resolução/criação de categorias.
- A aba `idempotencia` guarda `idempotency_key`, `payload_hash`, `transacao_id`, `sequencia` e
  `criado_em` para deduplicação. Retenção sugerida: manter pelo menos a janela de retry adotada
  (ex.: 30 dias) e limpar periodicamente, por trigger/manual, as linhas com `criado_em` mais antigo
  que essa janela. O GAS não apaga essas linhas automaticamente.
- Correção: mesma ação com `operacao: "corrigir"`, nova `idempotency_key` e `transacao_id` original.
  Incrementa `versao`, gera nova sequência e registra histórico mínimo em `auditoria`.
- Cancelamento: `operacao: "cancelar"` + `transacao_id` original → soft delete sincronizável
  (`deletado_em`) com auditoria.
- Categoria é resolvida por nome existente normalizado (sem diferenciar caixa, acentos e espaços).
- Categoria desconhecida retorna `erro: "categoria_inexistente"` e não é criada, a menos que o payload
  traga `criar_categoria: true` (também aceito na `corrigir`). Nesse caso cria uma categoria customizada
  na aba `categorias` com ID estável, `atualizado_em`, `deletado_em` nulo, versão 1 e sequência de
  servidor; `categoria_tipo` aceita `entrada`, `saida` (padrão para lançamento de saída) ou `misto`.
  Repetir o nome com caixa/acento/espaço diferente reutiliza a categoria sem duplicar.
- O endpoint não lista lançamentos e não expõe a planilha inteira (usa busca pontual por chave/ID).
- Lançamentos e categorias criados caem nas abas `movimentacoes`/`categorias` e descem para os
  aparelhos no próximo `sync2`.

### Endpoint das Muses (`action: resumo_semanal`)

Leitura resumida para review financeiro semanal conjunto, sem acesso amplo à planilha.
Autenticação com a mesma `chave_muse` (hash na aba `muses`), mas com escopo próprio
**`leitura_resumo`**. Chave sem esse escopo recebe `{ ok: false, erro: "nao_autorizado" }`;
uma chave só com `leitura_resumo` não consegue chamar `lancar` (que exige `criar_lancamento`).
Para conceder, inclua o escopo na coluna `escopo` da linha da Muse separado por vírgula, por
exemplo `criar_lancamento,leitura_resumo` (ou `leitura_resumo` para acesso somente leitura).

Payload:

```json
{
  "action": "resumo_semanal",
  "chave_muse": "<chave>",
  "semana_inicio": "2026-12-28"
}
```

- `semana_inicio` é opcional (`YYYY-MM-DD`); a semana é sempre normalizada para segunda a domingo
  (fuso `America/Sao_Paulo`). Também é aceito `data_referencia` (`YYYY-MM-DD`) como alternativa:
  qualquer data válida aponta para a semana (segunda a domingo) que a contém.
- Sem `semana_inicio`/`data_referencia`, usa a semana atual em `America/Sao_Paulo`.
- Data inválida → `{ ok: false, erro: "data_invalida" }`.
- Leitura em lote (`getValues`), sem `LockService`, ignorando registros com `deletado_em`.
- Categoria vem do nome atual na aba `categorias`; se a categoria não existir mais, usa
  `"Sem categoria"`. Valores internos em reais (com sinal) viram centavos inteiros na borda.

Resposta:

```json
{
  "ok": true,
  "semana": { "inicio": "2026-12-28", "fim": "2027-01-03" },
  "semana_anterior": { "inicio": "2026-12-21", "fim": "2026-12-27" },
  "totais": {
    "entradas_centavos": 500000,
    "saidas_centavos": 48550,
    "saldo_centavos": 451450,
    "lancamentos": 7
  },
  "comparacao": { "saidas_centavos_delta": 33550, "saidas_percentual": 223.67 },
  "por_categoria": [
    {
      "categoria": "Mercado",
      "tipo": "saida",
      "total_centavos": 15050,
      "lancamentos": 2,
      "delta_centavos_vs_anterior": 5050
    }
  ],
  "maiores_gastos": [
    { "data": "2026-12-28", "descricao": "Aluguel", "categoria": "Moradia", "valor_centavos": 30000 }
  ],
  "por_origem": [
    { "origem": "muse-teste", "lancamentos": 7, "saidas_centavos": 48550 }
  ]
}
```

- `entradas_centavos`/`saidas_centavos` são magnitudes positivas; `saldo_centavos` é
  `entradas - saídas`. `por_categoria` separa entradas e saídas por `tipo`, com saídas primeiro
  ordenadas por total desc; `total_centavos` é magnitude positiva e
  `delta_centavos_vs_anterior` compara com a mesma categoria/tipo na semana anterior.
- `comparacao` compara com a semana imediata anterior (7 dias antes do início):
  `saidas_percentual` é `null` quando não há saídas na semana anterior.
- `maiores_gastos` traz no máximo 5 saídas (data, descrição, categoria e valor) e nunca expõe
  `transacao_id`, tokens ou hashes.
- `por_origem` usa `origem_registro` (fallback `dispositivo_origem`).

---

## Atualizar o GAS no Apps Script

1. Abra o projeto no Apps Script vinculado à planilha.
2. Em **Propriedades do Script**, garanta `CHAVE_SECRETA` (chave mestra de provisionamento).
3. Copie/atualize os arquivos `.gs` de `gas/`: `Código.gs`, `Auth.gs`, `Sync.gs`, `Lancar.gs`,
   `Resumo.gs`, `Sheets.gs`, `Utils.gs`.
4. Publique uma nova versão do Web App (Implantar → Gerenciar implantações → Editar → Nova versão).
5. As abas/colunas novas são criadas/estendidas automaticamente no primeiro uso.
   A planilha atual pode ser usada como ambiente de teste; depois Jonathan limpa e sincroniza do zero.

### Tokens de dispositivo e hash

O token em texto **não** é mais gravado: `dispositivos` guarda `token_hash` (SHA-256), `escopo`,
`criado_em`, `ultimo_uso_em` e `revogado_em`. Isso é viável porque o provisionamento gera um token
novo a cada aparelho e a validação calcula o hash recebido. Consequência: tokens antigos gravados em
texto na planilha legada deixam de validar; o aparelho deve ser **re-provisionado** com a chave mestra
(fluxo já tratado na tela de setup). Para revogar um aparelho, preencha `revogado_em` na linha da aba
`dispositivos`.

### Criar/revogar chave de Muse

1. Gere o hash da chave fora do repositório (nunca commite a chave):
   `printf '%s' 'SUA_CHAVE_FORTE' | sha256sum`
2. Na aba `muses` (criada pelo GAS com cabeçalhos `muse, chave_hash, escopo, criado_em, ultimo_uso_em, revogado_em`),
   adicione uma linha: `nome_da_muse | <hash_hex> | criar_lancamento | <ISO> | |`
   (para permitir também o resumo semanal, use `criar_lancamento,leitura_resumo`; para somente
   leitura, use `leitura_resumo`).
3. Entregue a chave em texto apenas para a Muse, fora do repositório.
4. Para revogar, preencha `revogado_em` na linha da Muse. Para rotacionar, troque `chave_hash`.

---

## Self-hosted (usar com a própria planilha)

1. Faça uma cópia da planilha modelo no Google Sheets.
2. Abra **Extensões → Apps Script** e copie os arquivos `.gs` de `gas/` para o projeto da sua cópia.
3. Em **Propriedades do Script**, defina `CHAVE_SECRETA` com uma chave forte (será a chave de
   instalação usada no app; nunca commite a chave).
4. Publique em **Implantar → Novo implantação → Web App**, executando como o proprietário e com
   acesso **"Qualquer pessoa"**. Sem esse acesso, o app recebe HTML de login em vez de JSON.
5. Copie a URL do Web App (`https://script.google.com/macros/s/.../exec`).
6. Abra o dimdim no aparelho, cole a URL do Web App no campo do setup, informe a chave de
   instalação e o nome do aparelho. O app testa o `GET` do servidor (espera
   `{ ok: true, app: "Financeiro PWA" }`), provisiona o aparelho e salva URL + token localmente.

### Prioridade da URL do GAS

Resolução em tempo de execução, por aparelho:

1. URL salva no aparelho (`localStorage`, chave `gas_url`);
2. `VITE_GAS_URL` definida no build (opcional, funciona como padrão);
3. mock local `/gas-api` apenas em desenvolvimento.

A URL salva precisa ser `https://script.google.com/...` (em DEV também é aceito o mock local).
URL inválida não é salva. Sem URL configurada, o modo offline continua disponível.

### Reconfigurar o aparelho (engrenagem no Dashboard)

O Dashboard tem um botão de engrenagem ("Configurações do aparelho") que abre o setup como **modal
de reconfiguração**, pré-preenchido com a URL efetiva e o nome salvo, com cancelar sem tocar em
nada. O botão "Testar conexão" só faz o GET que identifica o dimdim, sem enviar chave nem gravar
nada. O salvar é inteligente conforme o que mudou (testa a conexão antes e só grava localmente
depois que o servidor aceita, com retrato da configuração anterior para desfazer em falha):

- **Só nome mudou:** renomeia no servidor via `renomear_dispositivo` com o token atual; nada é
  gravado em caso de erro.
- **URL mudou sem chave:** testa o GET e valida o token atual na URL nova via `validar_token`. Se
  aceito (mesma planilha, nova implantação), grava URL e nome mantendo token, cursor e pendências.
  Se recusado (`nao_autorizado`), pede a chave de instalação da nova planilha, sem gravar nada.
- **Com chave preenchida:** provisiona via `provision`, enviando `token_atual` quando houver. O
  servidor **reaproveita o dispositivo** (mesmo `dispositivo_id`, token trocado) quando o
  `token_atual` é válido — nesse caso o cursor de sync continua válido. Sem token válido, cria
  dispositivo novo. Em troca de servidor sem reaproveitamento, um aviso com números reais do Dexie
  pede confirmação antes de prosseguir; os dados locais são sempre mantidos e enviados à nova
  planilha no próximo sync, que baixa do zero (cursor e marcadores de sync são reiniciados).

### Trocar de servidor

A URL pode ser editada no modal de reconfiguração. Ao trocar para uma URL diferente, o app valida
o token ou provisiona com a chave mestra do novo servidor **antes** de gravar qualquer coisa
localmente; as categorias e movimentações locais são **mantidas** e serão enviadas à nova planilha
no próximo sync. Confira o aviso exibido na tela antes de confirmar.

## Provisionar aparelhos

1. Em produção, `VITE_GAS_URL` é opcional: a URL também pode ser informada no setup de cada
   aparelho (nunca coloque segredos no código ou no build).
2. Abra o app no aparelho; sem `device_token`, a tela de setup aparece.
3. Informe a URL do Web App (pré-preenchida com a URL efetiva, se houver), a chave mestra
   (`CHAVE_SECRETA` configurada no Apps Script) e o nome do aparelho.
4. O app testa a conexão, recebe `token_acesso`, salva URL + token localmente e passa a usar `sync2`.
5. Para cada aparelho adicional, repita o setup com a mesma chave mestra; cada um recebe token próprio.
   Já provisionado, o setup vira o **modal de reconfiguração** (engrenagem no Dashboard): renomear
   sem chave (`renomear_dispositivo`), trocar de URL validando o token (`validar_token`) ou
   provisionar de novo (`provision` reaproveitando o dispositivo quando o token atual ainda é válido).
6. Em dev (`npm run dev` + mock), o mock exige a chave mestra configurada (padrão `teste123`,
   ou `MOCK_MASTER_KEY`); chave ausente/errada retorna `nao_autorizado`, como no GAS real. Sem
   servidor, o botão de modo offline continua disponível.

**Importante:** as ações `validar_token` e `renomear_dispositivo` e o reaproveitamento do
`provision` precisam existir no servidor. Se você atualizou o GAS, **republique o Apps Script**
(nova versão da mesma implantação, acesso "Qualquer pessoa") para as rotas novas responderem.

---

## Roteiro de teste na planilha atual (antes da limpeza)

1. Faça backup/cópia da planilha atual se quiser inspecionar o antes.
2. Atualize o GAS e publique nova versão; confirme `{ ok: true }` no GET do Web App.
3. Provisione um aparelho de teste e rode **Sincronizar**:
   - confira `ok: true`, categorias canônicas (incluindo Mercado) na aba `categorias`;
   - confira que linhas antigas ganharam `versao`/`sequencia` e aparecem no app.
4. Provisione um segundo aparelho, sincronize, crie/edite/exclua um lançamento no primeiro e
   sincronize nos dois: os dois devem convergir (inclusive o soft delete).
5. Teste `sync2` com token inválido → `{ ok: false, erro: "nao_autorizado" }`.
6. Crie uma chave de Muse de teste na aba `muses`, chame `lancar` duas vezes com a mesma
   `idempotency_key` (esperado `criado` e depois `duplicado`), mude o payload com a mesma chave
   (esperado `conflito`), faça `corrigir` e `cancelar`, e sincronize os aparelhos.
   Teste também categoria customizada com `criar_categoria: true` (repetindo com caixa/acento
   diferente sem duplicar) e categoria desconhecida sem a flag (esperado `categoria_inexistente`).
7. Só depois da validação, Jonathan limpa a planilha e sincroniza do zero.

---

## Segurança

| Medida | Implementação |
|--------|---------------|
| Token no body | JSON com `Content-Type: text/plain`, nunca header (CORS GAS) |
| Token de dispositivo | Hash SHA-256 na planilha; escopo, uso e revogação |
| Chave de Muse | Hash SHA-256 na aba `muses`; chave em texto só fora do repo |
| PIN | SHA-256 via `crypto.subtle.digest` + salt |
| Idempotência | `idempotency_key` + hash do payload |
| Auditoria | Coluna `auditoria` em correções/cancelamentos |
| Formula injection | Prefixo seguro em textos gravados na planilha |
| Soft delete | `deletado_em`, registros nunca removidos fisicamente |
