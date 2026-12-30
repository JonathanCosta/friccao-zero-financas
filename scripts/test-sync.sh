#!/bin/bash
# Script para testar o backend GAS manualmente
# Uso: GAS_URL="<sua_url>" ./scripts/test-sync.sh
# Opcional: CHAVE_MUSE="<chave em texto>" para testar o endpoint lancar.

GAS_URL="${GAS_URL:-https://script.google.com/macros/s/SEU_ID/exec}"
CHAVE="${CHAVE:-MINHA_CHAVE_SECRETA}"

echo "=== 1. Provisionamento com chave válida ==="
PROV=$(curl -s -X POST "$GAS_URL" \
  -H "Content-Type: text/plain" \
  -d "$(jq -n --arg chave "$CHAVE" '{action: "provision", chave: $chave, nome_dispositivo: "Teste curl"}')")
echo "$PROV"
TOKEN=$(printf '%s' "$PROV" | jq -r '.token_acesso // empty')

echo ""
echo "=== 2. Provisionamento sem chave (deve retornar ok:false / nao_autorizado) ==="
curl -s -X POST "$GAS_URL" \
  -H "Content-Type: text/plain" \
  -d '{"action":"provision","nome_dispositivo":"Teste curl"}'
echo ""

echo ""
echo "=== 3. Sync2 sem token (deve retornar ok:false / nao_autorizado) ==="
curl -s -X POST "$GAS_URL" \
  -H "Content-Type: text/plain" \
  -d '{"action":"sync2","token":"","push":{},"cursor":0}'
echo ""

echo ""
echo "=== 4. Sync2 com token inválido (deve retornar ok:false / nao_autorizado) ==="
curl -s -X POST "$GAS_URL" \
  -H "Content-Type: text/plain" \
  -d '{"action":"sync2","token":"TOKEN_INVALIDO","push":{},"cursor":0}'
echo ""

echo ""
echo "=== 5. Sync2 com token válido (pull inicial) ==="
if [ -n "$TOKEN" ]; then
  curl -s -X POST "$GAS_URL" \
    -H "Content-Type: text/plain" \
    -d "$(jq -n --arg token "$TOKEN" '{action: "sync2", token: $token, push: {categorias: [], movimentacoes: []}, cursor: 0}')"
  echo ""
fi

echo ""
echo "=== 6. Endpoint lancar (opcional: defina CHAVE_MUSE) ==="
if [ -n "$CHAVE_MUSE" ]; then
  KEY="teste-$(date +%s)"
  PAYLOAD=$(jq -n --arg chave "$CHAVE_MUSE" --arg key "$KEY" \
    '{action: "lancar", chave_muse: $chave, idempotency_key: $key,
      data_compra: "2026-12-29", valor_centavos: 1234, tipo: "saida",
      categoria: "Mercado", descricao: "Teste curl", origem: "teste-curl",
      criado_em: "2026-12-29T12:00:00.000Z"}')
  echo "criar:"
  curl -s -X POST "$GAS_URL" -H "Content-Type: text/plain" -d "$PAYLOAD"
  echo ""
  echo "repetir (duplicado):"
  curl -s -X POST "$GAS_URL" -H "Content-Type: text/plain" -d "$PAYLOAD"
  echo ""
  echo "mesma chave/payload diferente (conflito):"
  curl -s -X POST "$GAS_URL" -H "Content-Type: text/plain" \
    -d "$(printf '%s' "$PAYLOAD" | jq '.valor_centavos = 9999')"
  echo ""
else
  echo "(pulado: CHAVE_MUSE não definida)"
fi
