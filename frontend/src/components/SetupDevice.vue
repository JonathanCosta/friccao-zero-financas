<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { CONFIG, getEffectiveGasUrl, hasGasUrlConfigured, validateGasUrlInput } from '../config'
import { GAS_APP_ID, normalizeGasUrl } from '../utils/gasUrl'
import { generateUUID } from '../utils/uuid'
import {
  clearTokenRefused,
  commitConfig,
  getDeviceToken,
  getNomeDispositivo,
  setNomeDispositivo,
  wasTokenRefused,
} from '../services/device'
import { getPendenciasSync } from '../services/sync'
import { db } from '../db/dexie'
import SetupForm from './SetupForm.vue'
import { KeyRound, WifiOff, TriangleAlert, X } from '@lucide/vue'

const props = defineProps<{
  mode?: 'inicial' | 'reconfigurar'
}>()

const emit = defineEmits<{
  provisioned: [token: string, dispositivoId?: string]
  configured: [mensagem: string]
  close: []
}>()

const reconfig = computed(() => props.mode === 'reconfigurar')

const SETUP_TIMEOUT_MS = 10000

type SetupErrorKind = 'url' | 'network' | 'not_public' | 'not_dimdim' | 'key' | 'server'

class SetupError extends Error {
  kind: SetupErrorKind
  constructor(kind: SetupErrorKind, message: string) {
    super(message)
    this.kind = kind
  }
}

const urlInicial = getEffectiveGasUrl()
const url = ref(urlInicial)
const chave = ref('')
const nomeDispositivo = ref(reconfig.value ? getNomeDispositivo() : 'web')
const nomeBase = ref(nomeDispositivo.value) // nome salvo/carregado no aparelho
const nomeNaoSalvo = ref(reconfig.value && !getNomeDispositivo())
const loading = ref(false)
const loadingTexto = ref('Validando...')
const modoOffline = ref(false)
const erro = ref('')
const statusTeste = ref('')
const tokenRecusado = ref(wasTokenRefused() !== null)
const urlConfigurada = ref(hasGasUrlConfigured())

const showTrocaConfirm = ref(false)
const contagemTroca = ref({ movimentacoes: 0, categorias: 0, pendencias: 0 })

const ultimoSync = ref(localStorage.getItem('ultimo_sync') || '')
const totalPendencias = ref(getPendenciasSync().length)

const urlDiferente = computed(() => {
  const atual = normalizeGasUrl(url.value)
  return atual !== '' && atual !== normalizeGasUrl(urlInicial)
})

const nomeTrimmed = computed(() => nomeDispositivo.value.trim())
const nomeMudou = computed(() => nomeTrimmed.value !== nomeBase.value)
const chavePreenchida = computed(() => chave.value.trim() !== '')
const podeSalvar = computed(() =>
  !loading.value && (nomeMudou.value || urlDiferente.value || chavePreenchida.value)
)

function limparMensagens() {
  erro.value = ''
  statusTeste.value = ''
}

async function postAcao(urlGas: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  let response: Response
  try {
    response = await fetch(urlGas, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') {
      throw new SetupError('network', 'Servidor não respondeu (tempo esgotado). Nada foi alterado; tente novamente.')
    }
    throw new SetupError('network', 'Servidor não respondeu. Verifique a conexão e tente novamente.')
  } finally {
    clearTimeout(timer)
  }
  const texto = await response.text().catch(() => '')
  let data: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(texto)
    if (parsed && typeof parsed === 'object') data = parsed as Record<string, unknown>
  } catch {
    throw new SetupError(
      'not_public',
      'Resposta não-JSON do servidor. Verifique se o Web App está publicado com acesso "Qualquer pessoa".'
    )
  }
  return data
}

async function testarConexao(urlGas: string): Promise<void> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), SETUP_TIMEOUT_MS)
  let response: Response
  try {
    response = await fetch(urlGas, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    })
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') {
      throw new SetupError(
        'network',
        'Servidor não respondeu (tempo esgotado). Verifique a URL e a conexão.'
      )
    }
    throw new SetupError(
      'network',
      'Servidor não respondeu. Verifique a URL, a conexão e se o Web App foi publicado.'
    )
  } finally {
    clearTimeout(timer)
  }

  const texto = await response.text().catch(() => '')
  let data: unknown
  try {
    data = JSON.parse(texto)
  } catch {
    throw new SetupError(
      'not_public',
      'A implantação não está com acesso público ("Qualquer pessoa"). Publique o Web App e tente novamente.'
    )
  }

  if (!response.ok) {
    throw new SetupError(
      'network',
      `Servidor respondeu com erro (${response.status}). Verifique a URL e tente novamente.`
    )
  }

  const payload = data as { ok?: unknown; app?: unknown } | null
  if (!payload || payload.ok !== true || payload.app !== GAS_APP_ID) {
    throw new SetupError(
      'not_dimdim',
      'O servidor respondeu, mas não parece ser o dimdim. Confira a URL do Web App.'
    )
  }
}

// --- Reconfigurar: preenchimento inicial ---

onMounted(() => {
  if (!reconfig.value) return
  document.addEventListener('keydown', onEsc)
  // Se o nome local está vazio mas há token, tenta descobrir o nome no servidor
  // atual (best effort, sem bloquear a abertura).
  const token = getDeviceToken()
  if (!nomeDispositivo.value && token && urlInicial) {
    postAcao(urlInicial, { action: 'validar_token', token })
      .then((data) => {
        const nome = typeof data.nome_dispositivo === 'string' ? data.nome_dispositivo : ''
        if (data.ok && nome && !nomeDispositivo.value.trim()) {
          nomeDispositivo.value = nome
          nomeBase.value = nome
        }
      })
      .catch(() => {
        // silencioso
      })
  }
})

onUnmounted(() => {
  document.removeEventListener('keydown', onEsc)
})

function onEsc(e: KeyboardEvent) {
  if (e.key === 'Escape' && !loading.value) fechar()
}

function fechar() {
  if (loading.value) return
  emit('close')
}

async function testarConexaoClick() {
  limparMensagens()
  const validacaoUrl = validateGasUrlInput(url.value)
  if (!validacaoUrl.valid) {
    erro.value = validacaoUrl.error || 'URL inválida.'
    return
  }
  loading.value = true
  loadingTexto.value = 'Testando conexão...'
  try {
    await testarConexao(validacaoUrl.url)
    statusTeste.value = 'Conexão OK: este servidor é o dimdim.'
  } catch (e) {
    erro.value = e instanceof Error ? e.message : 'Erro ao testar conexão'
  } finally {
    loading.value = false
    loadingTexto.value = 'Validando...'
  }
}

function erroDoServidor(data: Record<string, unknown>): SetupError {
  if (data.erro === 'acao_invalida') {
    return new SetupError(
      'server',
      'Este servidor ainda não conhece esta ação. Republique o Apps Script (nova versão da mesma implantação) e tente novamente. Nada foi alterado.'
    )
  }
  return new SetupError('server', typeof data.erro === 'string' && data.erro ? data.erro : 'Erro no servidor')
}

function validarNomeReconfig(): string {
  if (!nomeTrimmed.value) {
    erro.value = 'Informe o nome do aparelho'
    return ''
  }
  if (nomeTrimmed.value.length > 100) {
    erro.value = 'Nome excede o limite máximo de 100 caracteres'
    return ''
  }
  return nomeTrimmed.value
}

// --- Salvar inteligente (modo reconfigurar) ---

async function salvar() {
  limparMensagens()
  const validacaoUrl = validateGasUrlInput(url.value)
  if (!validacaoUrl.valid) {
    erro.value = validacaoUrl.error || 'URL inválida.'
    return
  }
  const nome = validarNomeReconfig()
  if (!nome) return
  const urlValidada = validacaoUrl.url
  const urlMudou = urlDiferente.value
  const token = getDeviceToken()

  loading.value = true
  try {
    // Só o nome mudou: renomear no servidor com o token atual.
    if (!urlMudou && !chavePreenchida.value && nomeMudou.value) {
      if (!token) {
        throw new SetupError('server', 'Sem token local para renomear. Provisione novamente com a chave.')
      }
      loadingTexto.value = 'Renomeando aparelho...'
      const data = await postAcao(normalizeGasUrl(urlInicial), {
        action: 'renomear_dispositivo',
        token,
        nome_dispositivo: nome,
      })
      if (!data.ok) {
        if (data.erro === 'nao_autorizado') {
          throw new SetupError('key', 'Token recusado pelo servidor. Use a chave de instalação para provisionar novamente.')
        }
        if (data.erro === 'nome_invalido') {
          throw new SetupError('server', 'Nome inválido para o servidor.')
        }
        throw erroDoServidor(data)
      }
      setNomeDispositivo(nome)
      loading.value = false
      emit('configured', 'Nome do aparelho atualizado')
      return
    }

    // URL mudou sem chave: valida o token atual na URL nova.
    if (urlMudou && !chavePreenchida.value) {
      if (!token) {
        throw new SetupError('key', 'Informe a chave de instalação da nova planilha para provisionar.')
      }
      loadingTexto.value = 'Testando servidor...'
      await testarConexao(urlValidada)
      loadingTexto.value = 'Validando token...'
      const data = await postAcao(normalizeGasUrl(urlValidada), {
        action: 'validar_token',
        token,
      })
      if (!data.ok) {
        if (data.erro === 'nao_autorizado') {
          throw new SetupError(
            'key',
            'A nova planilha não reconhece este aparelho. Informe a chave de instalação dela para provisionar.'
          )
        }
        throw erroDoServidor(data)
      }
      const nomeFinal = nome
      if (nomeMudou.value) {
        loadingTexto.value = 'Renomeando aparelho...'
        const ren = await postAcao(normalizeGasUrl(urlValidada), {
          action: 'renomear_dispositivo',
          token,
          nome_dispositivo: nome,
        })
        if (!ren.ok) {
          // Renomear falhou: aborta sem gravar nada localmente.
          if (ren.erro === 'nao_autorizado') {
            throw new SetupError('key', 'Token recusado ao renomear na nova URL. Nada foi alterado.')
          }
          throw erroDoServidor(ren)
        }
      }
      loadingTexto.value = 'Salvando configuração...'
      commitConfig({ url: urlValidada, nome: nomeFinal, resetSync: false })
      loading.value = false
      emit('configured', 'Servidor atualizado: token validado na nova URL')
      return
    }

    // Chave preenchida: provisionamento (mesma URL ou troca de servidor).
    if (chavePreenchida.value) {
      const chaveLimpa = chave.value.trim()
      if (chaveLimpa.length > 100) {
        erro.value = 'Chave excede o limite máximo de 100 caracteres'
        return
      }
      loadingTexto.value = 'Testando servidor...'
      await testarConexao(urlValidada)
      if (urlMudou && !showTrocaConfirm.value) {
        const [totalMovs, totalCats] = await Promise.all([
          db.movimentacoes.count(),
          db.categorias.count(),
        ])
        contagemTroca.value = {
          movimentacoes: totalMovs,
          categorias: totalCats,
          pendencias: getPendenciasSync().length,
        }
        showTrocaConfirm.value = true
        return
      }
      showTrocaConfirm.value = false
      await provisionarComChave(normalizeGasUrl(urlValidada), chaveLimpa, nome, urlMudou)
      return
    }

    // Não deveria chegar aqui: nada a fazer.
  } catch (e) {
    if (e instanceof SetupError) {
      if (e.kind === 'network') modoOffline.value = true
      erro.value = e.message
    } else {
      erro.value = e instanceof Error ? e.message : 'Erro ao salvar'
    }
  } finally {
    loading.value = false
    loadingTexto.value = 'Validando...'
  }
}

async function provisionarComChave(
  urlValidada: string,
  chaveLimpa: string,
  nome: string,
  urlMudou: boolean
) {
  const tokenAtual = getDeviceToken()
  loadingTexto.value = urlMudou ? 'Provisionando no novo servidor...' : 'Provisionando...'
  const data = await postAcao(urlValidada, {
    action: 'provision',
    chave: chaveLimpa,
    nome_dispositivo: nome,
    token_atual: tokenAtual || undefined,
  })

  if (!data.ok || typeof data.token_acesso !== 'string' || !data.token_acesso) {
    if (data.erro === 'nao_autorizado') {
      throw new SetupError(
        'key',
        'Chave de instalação recusada. Confira a chave mestra configurada no Apps Script. Nada foi alterado.'
      )
    }
    const detalhe = typeof data.erro === 'string' && data.erro
      ? data.erro
      : 'Resposta inválida do servidor (token ausente)'
    throw new SetupError('server', detalhe)
  }

  const tokenAcesso = data.token_acesso as string
  const dispositivoId = typeof data.dispositivo_id === 'string' ? data.dispositivo_id : undefined
  const reaproveitado = data.reaproveitado === true

  loadingTexto.value = 'Salvando configuração...'
  commitConfig({
    url: urlValidada,
    token: tokenAcesso,
    dispositivoId,
    nome,
    // Cursor só continua válido se reaproveitou o dispositivo na mesma planilha.
    resetSync: urlMudou && !reaproveitado,
  })

  clearTokenRefused()
  tokenRecusado.value = false
  urlConfigurada.value = true
  chave.value = ''

  let mensagem: string
  if (reaproveitado) {
    mensagem = 'Aparelho reaproveitado no servidor: token anterior invalidado, novo token ativo.'
  } else if (!urlMudou) {
    mensagem = 'Novo dispositivo provisionado. O aparelho anterior pode continuar válido até ser revogado na planilha.'
  } else {
    mensagem = 'Aparelho provisionado no novo servidor. Seus dados locais serão enviados no próximo sync.'
  }
  emit('provisioned', tokenAcesso, dispositivoId)
  emit('configured', mensagem)
}

function voltarDaTroca() {
  if (loading.value) return
  showTrocaConfirm.value = false
}

// --- Modo inicial (comportamento atual preservado) ---

async function confirmar() {
  limparMensagens()
  const validacaoUrl = validateGasUrlInput(url.value)
  if (!validacaoUrl.valid) {
    erro.value = validacaoUrl.error || 'URL inválida.'
    return
  }
  const chaveLimpa = chave.value.trim()
  if (!chaveLimpa) {
    erro.value = 'Informe a chave de instalação'
    return
  }
  if (chaveLimpa.length > 100) {
    erro.value = 'Chave excede o limite máximo de 100 caracteres'
    return
  }

  const nomeLimpo = nomeDispositivo.value.trim().slice(0, 100) || 'web'
  const urlValidada = validacaoUrl.url

  loading.value = true
  loadingTexto.value = 'Testando servidor...'
  modoOffline.value = false

  try {
    await testarConexao(urlValidada)

    loadingTexto.value = 'Validando...'
    const data = await postAcao(urlValidada, {
      action: 'provision',
      chave: chaveLimpa,
      nome_dispositivo: nomeLimpo,
    })

    if (!data.ok || typeof data.token_acesso !== 'string' || !data.token_acesso) {
      if (data.erro === 'nao_autorizado') {
        throw new SetupError(
          'key',
          'Chave de instalação recusada. Confira a chave mestra configurada no Apps Script.'
        )
      }
      const detalhe = typeof data.erro === 'string' && data.erro
        ? data.erro
        : 'Resposta inválida do servidor (token ausente)'
      throw new SetupError('server', detalhe)
    }

    const tokenAcesso = data.token_acesso as string
    const dispositivoId = typeof data.dispositivo_id === 'string' ? data.dispositivo_id : undefined

    // Commit com retrato: URL é salva antes de qualquer reset de vínculo.
    loadingTexto.value = 'Salvando configuração...'
    commitConfig({
      url: urlValidada,
      token: tokenAcesso,
      dispositivoId,
      nome: nomeLimpo,
      resetSync: normalizeGasUrl(getEffectiveGasUrl()) !== normalizeGasUrl(urlValidada),
    })

    clearTokenRefused()
    tokenRecusado.value = false
    urlConfigurada.value = true
    emit('provisioned', tokenAcesso, dispositivoId)
  } catch (e) {
    if (e instanceof SetupError) {
      if (e.kind === 'network') modoOffline.value = true
      erro.value = e.message
    } else {
      modoOffline.value = true
      erro.value = e instanceof Error ? e.message : 'Erro ao conectar'
    }
  } finally {
    loading.value = false
    loadingTexto.value = 'Validando...'
  }
}

// M-4: Token criptograficamente seguro via randomUUID em vez de charCode + timestamp
function provisionarLocal() {
  const nome = nomeDispositivo.value.trim().slice(0, 100)
  if (nome) setNomeDispositivo(nome)
  const token = generateUUID()
  clearTokenRefused()
  tokenRecusado.value = false
  emit('provisioned', token)
}

function continuarOffline() {
  provisionarLocal()
}

</script>

<template>
  <!-- Modo reconfigurar: modal sobre a tela atual -->
  <div v-if="reconfig" class="fixed inset-0 z-40 flex items-center justify-center p-4">
    <div
      class="absolute inset-0 bg-black/50"
      data-testid="reconfig-backdrop"
      @click="fechar"
    ></div>
    <div class="relative w-full max-w-sm bg-white rounded-2xl shadow-2xl p-6 max-h-[90vh] overflow-y-auto">
      <div class="flex items-center justify-between mb-4">
        <h2 class="text-lg font-bold text-brand-text">Configurações do aparelho</h2>
        <button
          type="button"
          aria-label="Fechar configurações"
          class="p-1 hover:bg-gray-100 rounded"
          :disabled="loading"
          @click="fechar"
        >
          <X class="w-5 h-5 text-gray-500" />
        </button>
      </div>
      <p class="text-xs text-gray-500 mb-3">
        Último sync: {{ ultimoSync ? new Date(ultimoSync).toLocaleString('pt-BR') : 'nunca' }}
        · Pendências de sync: {{ totalPendencias }}
      </p>
      <SetupForm
        :url="url"
        :chave="chave"
        :nome-dispositivo="nomeDispositivo"
        :loading="loading"
        :loading-texto="loadingTexto"
        :erro="erro"
        :status-teste="statusTeste"
        :pode-salvar="podeSalvar"
        :reconfig="true"
        :nome-nao-salvo="nomeNaoSalvo"
        :url-diferente="urlDiferente"
        :dev-mode="CONFIG.DEV_MODE"
        salvar-label="Salvar"
        :foco-chave="tokenRecusado"
        @update:url="url = $event"
        @update:chave="chave = $event"
        @update:nome-dispositivo="nomeDispositivo = $event"
        @testar="testarConexaoClick"
        @salvar="salvar"
      />
      <div
        v-if="showTrocaConfirm"
        class="fixed inset-0 z-50 flex items-center justify-center p-4"
      >
        <div class="absolute inset-0 bg-black/50" @click="voltarDaTroca"></div>
        <div class="relative bg-white rounded-2xl shadow-2xl p-6 w-full max-w-sm">
          <h3 class="font-bold text-brand-text mb-2">Trocar de servidor</h3>
          <p class="text-sm text-gray-600 mb-2">
            Você está trocando a URL do servidor. Se for outra planilha, o próximo sync envia seus
            dados locais para ela e baixa do zero. Se for a mesma planilha em nova implantação e o
            aparelho for reaproveitado, o cursor de sync é mantido.
          </p>
          <p class="text-sm text-gray-600 mb-3">
            Seus dados locais serão mantidos: {{ contagemTroca.movimentacoes }} movimentação(ões),
            {{ contagemTroca.categorias }} categoria(s) e {{ contagemTroca.pendencias }} pendência(s)
            de sync serão enviados à nova planilha no próximo sync.
          </p>
          <div class="flex gap-2">
            <button
              type="button"
              class="flex-1 py-2 px-3 bg-brand-sync text-white rounded-lg text-sm font-medium"
              :disabled="loading"
              @click="salvar"
            >
              Confirmar troca
            </button>
            <button
              type="button"
              class="flex-1 py-2 px-3 bg-gray-200 text-gray-700 rounded-lg text-sm font-medium"
              :disabled="loading"
              @click="voltarDaTroca"
            >
              Voltar
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>

  <!-- Modo inicial: tela cheia -->
  <div v-else class="min-h-screen flex items-center justify-center bg-gradient-to-br from-brand-sync to-brand-lock p-4">
    <div class="w-full max-w-sm bg-white rounded-2xl shadow-2xl p-8">
      <div class="flex justify-center mb-6">
        <div class="bg-brand-sync/10 p-3 rounded-full">
          <KeyRound class="w-8 h-8 text-brand-sync" />
        </div>
      </div>

      <div class="flex items-center justify-center gap-3 mb-2">
        <img src="/logo_transparent.png" alt="dimdim logo" class="w-10 h-10 object-contain drop-shadow-sm contrast-125 saturate-150" />
        <h1 class="text-2xl font-bold text-brand-text tracking-tight">dimdim</h1>
      </div>
      <p class="text-sm text-center text-gray-500 mb-2">
        Informe o servidor da sua planilha e a chave de instalação
      </p>

      <div
        v-if="tokenRecusado"
        class="bg-red-50 border border-red-200 rounded-lg px-3 py-2 mb-4 flex items-center gap-2"
      >
        <TriangleAlert class="w-4 h-4 text-red-600 shrink-0" />
        <span class="text-xs text-red-700">
          O token anterior foi recusado. Provisione este aparelho novamente ou troque a URL do servidor.
        </span>
      </div>

      <div
        v-if="urlDiferente"
        class="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-4 flex items-start gap-2"
      >
        <TriangleAlert class="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
        <span class="text-xs text-amber-700">
          Ao trocar de servidor será preciso provisionar novamente. Seus dados locais serão mantidos
          e enviados à nova planilha no próximo sync.
        </span>
      </div>

      <SetupForm
        :url="url"
        :chave="chave"
        :nome-dispositivo="nomeDispositivo"
        :loading="loading"
        :loading-texto="loadingTexto"
        :erro="erro"
        :status-teste="statusTeste"
        :pode-salvar="true"
        :reconfig="false"
        :nome-nao-salvo="false"
        :url-diferente="urlDiferente"
        :dev-mode="CONFIG.DEV_MODE"
        salvar-label="Confirmar"
        @update:url="url = $event"
        @update:chave="chave = $event"
        @update:nome-dispositivo="nomeDispositivo = $event"
        @testar="testarConexaoClick"
        @salvar="confirmar"
      />

      <div v-if="modoOffline || CONFIG.DEV_MODE || !urlConfigurada" class="space-y-2 mt-2">
        <p class="text-amber-600 text-sm text-center flex items-center justify-center gap-1">
          <WifiOff class="w-4 h-4" />
          {{ modoOffline || !urlConfigurada ? 'Servidor indisponível' : 'Modo offline local (desenvolvimento)' }}
        </p>
        <button
          type="button"
          @click="continuarOffline"
          class="w-full py-2.5 px-4 bg-amber-500 hover:bg-amber-600 text-white font-medium rounded-lg transition text-sm"
        >
          Continuar em modo offline
        </button>
      </div>
    </div>
  </div>
</template>

