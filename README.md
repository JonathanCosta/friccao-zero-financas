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
  ├── Código.gs ───────────── doPost: provision | sync2 | lancar (sempre { ok: boolean })
  ├── Auth.gs ─────────────── provisionamento; planilha guarda hash SHA-256 do token
  ├── Sync.gs ─────────────── sync2 com LockService, upsert em lote por ID, sequência
  ├── Lancar.gs ───────────── endpoint estreito das Muses (chave própria por Muse)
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
- Token recusado no sync limpa o token local e reabre o provisionamento com aviso de re-provisionamento.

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

- `valor_centavos` é inteiro positivo; o GAS grava `valor` em reais com sinal no modelo interno.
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

---

## Atualizar o GAS no Apps Script

1. Abra o projeto no Apps Script vinculado à planilha.
2. Em **Propriedades do Script**, garanta `CHAVE_SECRETA` (chave mestra de provisionamento).
3. Copie/atualize os arquivos `.gs` de `gas/`: `Código.gs`, `Auth.gs`, `Sync.gs`, `Lancar.gs`,
   `Sheets.gs`, `Utils.gs`.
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
3. Entregue a chave em texto apenas para a Muse, fora do repositório.
4. Para revogar, preencha `revogado_em` na linha da Muse. Para rotacionar, troque `chave_hash`.

---

## Provisionar aparelhos

1. Em produção, defina `VITE_GAS_URL` no secret do build (nunca no código).
2. Abra o app no aparelho; sem `device_token`, a tela de setup aparece.
3. Digite a chave mestra (`CHAVE_SECRETA` configurada no Apps Script).
4. O app recebe `token_acesso`, salva o token localmente e passa a usar `sync2`.
5. Para cada aparelho adicional, repita o setup com a mesma chave mestra; cada um recebe token próprio.
6. Em dev (`npm run dev` + mock), o mock exige a chave mestra configurada (padrão `teste123`,
   ou `MOCK_MASTER_KEY`); chave ausente/errada retorna `nao_autorizado`, como no GAS real. Sem
   servidor, o botão de modo offline continua disponível.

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
