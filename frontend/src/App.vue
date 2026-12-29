<script setup lang="ts">
import { onMounted, ref, provide } from 'vue'
import { useAuth } from './store/auth'
import { db } from './db/dexie'
import { setDispositivoId } from './services/device'
import SetupDevice from './components/SetupDevice.vue'
import InstallPrompt from './components/InstallPrompt.vue'

const { state, init, isDeviceProvisioned, setDeviceToken, clearDeviceToken } = useAuth()
const ready = ref(false)

provide('auth', { state })

onMounted(async () => {
  window.addEventListener('dimdim-token-recusado', clearDeviceToken)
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
</script>

<template>
  <div class="min-h-screen bg-brand-bg text-brand-text font-sans flex items-center justify-center">
    <div v-if="!ready" class="text-gray-400 text-sm">Carregando...</div>
    <SetupDevice
      v-else-if="!isDeviceProvisioned()"
      @provisioned="onProvisioned"
    />
    <router-view v-else />
    <InstallPrompt />
  </div>
</template>
