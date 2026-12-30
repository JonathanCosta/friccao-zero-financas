<script setup lang="ts">
import { computed, ref } from 'vue'
import { CONFIG, getEffectiveGasUrl, hasGasUrlConfigured, saveGasUrl, validateGasUrlInput } from '../config'
import { GAS_APP_ID, normalizeGasUrl } from '../utils/gasUrl'
import { generateUUID } from '../utils/uuid'
import { clearTokenRefused, resetDeviceForNewServer, wasTokenRefused } from '../services/device'
import { KeyRound, Loader2, WifiOff, Bug, TriangleAlert } from '@lucide/vue'

const emit = defineEmits<{
  provisioned: [token: string, dispositivoId?: string]
}>()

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
const nomeDispositivo = ref('web')
const loading = ref(false)
const loadingTexto = ref('Validando...')
const modoOffline = ref(false)
const erro = ref('')
const tokenRecusado = ref(wasTokenRefused() !== null)
const urlConfigurada = ref(hasGasUrlConfigured())

const urlDiferente = computed(() => {
  const atual = normalizeGasUrl(url.value)
  return atual !== '' && atual !== normalizeGasUrl(urlInicial)
})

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

async function confirmar() {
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
  erro.value = ''
  modoOffline.value = false

  try {
    await testarConexao(urlValidada)

    loadingTexto.value = 'Validando...'
    let response: Response
    try {
      response = await fetch(urlValidada, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({
          action: 'provision',
          chave: chaveLimpa,
          nome_dispositivo: nomeLimpo,
        }),
      })
    } catch {
      throw new SetupError(
        'network',
        'Servidor não respondeu durante o provisionamento. Verifique a conexão e tente novamente.'
      )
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

    const urlAnterior = getEffectiveGasUrl()
    if (normalizeGasUrl(urlAnterior) !== normalizeGasUrl(urlValidada)) {
      resetDeviceForNewServer()
    }
    if (!saveGasUrl(urlValidada)) {
      throw new SetupError('server', 'Não foi possível salvar a URL neste aparelho.')
    }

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
  <div class="min-h-screen flex items-center justify-center bg-gradient-to-br from-brand-sync to-brand-lock p-4">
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

      <div
        v-if="CONFIG.DEV_MODE"
        class="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-4 flex items-center gap-2"
      >
        <Bug class="w-4 h-4 text-amber-600 shrink-0" />
        <span class="text-xs text-amber-700">
          Modo desenvolvimento — qualquer chave é aceita
        </span>
      </div>

      <form @submit.prevent="confirmar" class="space-y-4">
        <div>
          <label class="block text-xs font-medium text-gray-600 mb-1">
            URL do Web App (Google Apps Script)
          </label>
          <input
            v-model="url"
            type="text"
            inputmode="url"
            placeholder="https://script.google.com/macros/s/.../exec"
            autocomplete="off"
            maxlength="500"
            class="w-full px-4 py-3 rounded-lg border border-gray-300 focus:border-brand-sync focus:ring-2 focus:ring-brand-sync/20 outline-none transition text-sm"
            :disabled="loading"
          />
        </div>

        <div>
          <label class="block text-xs font-medium text-gray-600 mb-1">
            Chave de instalação
          </label>
          <input
            v-model="chave"
            type="password"
            placeholder="Chave de instalação"
            autocomplete="off"
            maxlength="100"
            class="w-full px-4 py-3 rounded-lg border border-gray-300 focus:border-brand-sync focus:ring-2 focus:ring-brand-sync/20 outline-none transition text-center text-lg tracking-widest"
            :disabled="loading"
          />
        </div>

        <div>
          <label class="block text-xs font-medium text-gray-600 mb-1">
            Nome do aparelho
          </label>
          <input
            v-model="nomeDispositivo"
            type="text"
            placeholder="Nome do aparelho"
            maxlength="100"
            class="w-full px-4 py-3 rounded-lg border border-gray-300 focus:border-brand-sync focus:ring-2 focus:ring-brand-sync/20 outline-none transition text-sm"
            :disabled="loading"
          />
        </div>

        <p v-if="erro" class="text-red-500 text-sm text-center">{{ erro }}</p>

        <button
          type="submit"
          :disabled="loading"
          class="w-full py-3 px-4 bg-brand-sync hover:bg-brand-sync/80 text-white font-medium rounded-lg transition disabled:opacity-50 flex items-center justify-center gap-2"
        >
          <Loader2 v-if="loading" class="w-5 h-5 animate-spin" />
          {{ loading ? loadingTexto : 'Confirmar' }}
        </button>

        <div v-if="modoOffline || CONFIG.DEV_MODE || !urlConfigurada" class="space-y-2">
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
      </form>
    </div>
  </div>
</template>
