<script setup lang="ts">
import { onMounted, ref, provide } from 'vue'
import { useAuth } from './store/auth'
import { db } from './db/dexie'
import { setDispositivoId } from './services/device'
import SetupDevice from './components/SetupDevice.vue'
import InstallPrompt from './components/InstallPrompt.vue'
import Toast from './components/Toast.vue'
import { TriangleAlert } from '@lucide/vue'

const { state, init, isDeviceProvisioned, setDeviceToken, clearTokenRefused, openConfigModal } = useAuth()
const ready = ref(false)
const bannerDispensado = ref(false)
const toastMessage = ref('')
const toastType = ref<'success' | 'error'>('success')

provide('auth', { state })

onMounted(async () => {
  // Token recusado não limpa mais o token: só marca o estado para o banner.
  window.addEventListener('dimdim-token-recusado', () => {
    state.tokenRefused = true
    bannerDispensado.value = false
  })
  window.addEventListener('dimdim-token-reautorizado', () => {
    clearTokenRefused()
  })
  try {
    init()
    await db.seedDefaultCategories()
  } catch (e) {
    console.error('Erro na inicialização:', e)
  } finally {
    ready.value = true
  }
})

function onProvisioned(token: string, dispositivoId?: string) {
  if (dispositivoId) setDispositivoId(dispositivoId)
  setDeviceToken(token)
}

function onConfigured(mensagem: string) {
  // Sucesso em qualquer caminho implica token válido: banner de recusa sai.
  clearTokenRefused()
  state.showConfigModal = false
  bannerDispensado.value = false
  toastMessage.value = mensagem
  toastType.value = 'success'
}

function reconfigurarAgora() {
  if (state.isAuthorized || !state.pinHash) {
    openConfigModal()
  } else {
    state.pendingConfig = true
    state.showPinModal = true
  }
}

function continuarOffline() {
  bannerDispensado.value = true
}

const mostrarBanner = () =>
  state.tokenRefused &&
  !!state.deviceToken &&
  !state.showConfigModal &&
  !bannerDispensado.value
</script>

<template>
  <div class="min-h-screen bg-brand-bg text-brand-text font-sans flex flex-col items-center justify-center">
    <div v-if="!ready" class="text-gray-400 text-sm">Carregando...</div>
    <template v-else>
      <SetupDevice
        v-if="!isDeviceProvisioned()"
        @provisioned="onProvisioned"
      />
      <div v-else class="w-full min-h-screen flex flex-col">
        <!-- Banner de token recusado: em fluxo, acima do conteúdo -->
        <div
          v-if="mostrarBanner()"
          class="w-full bg-red-50 border-b border-red-200 px-4 py-3"
        >
          <div class="max-w-lg mx-auto flex items-start gap-2">
            <TriangleAlert class="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
            <div class="flex-1">
              <p class="text-sm text-red-700">
                O servidor recusou este aparelho. Seus lançamentos locais estão salvos e o sync está pausado.
              </p>
              <div class="flex gap-2 mt-2">
                <button
                  type="button"
                  class="px-3 py-1.5 bg-brand-sync text-white rounded-lg text-sm font-medium"
                  @click="reconfigurarAgora"
                >
                  Reconfigurar agora
                </button>
                <button
                  type="button"
                  class="px-3 py-1.5 bg-gray-200 text-gray-700 rounded-lg text-sm font-medium"
                  @click="continuarOffline"
                >
                  Continuar offline
                </button>
              </div>
            </div>
          </div>
        </div>
        <router-view />
      </div>

      <SetupDevice
        v-if="state.showConfigModal"
        mode="reconfigurar"
        @provisioned="onProvisioned"
        @configured="onConfigured"
        @close="state.showConfigModal = false"
      />
    </template>
    <InstallPrompt />
    <Toast
      :message="toastMessage"
      :type="toastType"
      @dismiss="toastMessage = ''"
    />
  </div>
</template>
