<script setup lang="ts">
import { ref } from 'vue'
import { RotateCw } from '@lucide/vue'
import { getPendenciasSync, syncToGAS } from '../services/sync'
import { db } from '../db/dexie'

const emit = defineEmits<{
  result: [message: string, type: 'success' | 'error']
}>()

const syncing = ref(false)

const ultimoSyncLabel = ref('')
const pendenciasCount = ref(0)
const pendenciasDetalhe = ref('')

function atualizarLabel() {
  const ts = db.getUltimoSync()
  if (ts) {
    const d = new Date(ts)
    ultimoSyncLabel.value = d.toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
    })
  } else {
    ultimoSyncLabel.value = 'nunca'
  }
}

function atualizarPendencias() {
  const pendencias = getPendenciasSync()
  pendenciasCount.value = pendencias.length
  pendenciasDetalhe.value = pendencias
    .map((p) => `${p.id}: ${p.motivo}`)
    .join('; ')
}

atualizarLabel()
atualizarPendencias()

async function sync() {
  if (syncing.value) return
  syncing.value = true

  try {
    const result = await syncToGAS()
    if (result.synced) {
      emit('result', result.message, 'success')
    } else {
      emit('result', result.message, 'error')
    }
    atualizarLabel()
    atualizarPendencias()
  } catch {
    emit('result', 'Erro inesperado', 'error')
  } finally {
    syncing.value = false
  }
}
</script>

<template>
  <button
    @click="sync"
    :disabled="syncing"
    class="flex items-center gap-2 px-4 py-2 bg-white border border-gray-200 rounded-xl shadow-sm text-sm font-medium text-gray-600 hover:bg-gray-50 transition disabled:opacity-50"
    :title="'Último sync: ' + ultimoSyncLabel + (pendenciasCount > 0 ? ' | Pendências: ' + pendenciasDetalhe : '')"
  >
    <RotateCw
      class="w-4 h-4"
      :class="syncing ? 'animate-spin text-brand-sync' : ''"
    />
    <span>{{ syncing ? 'Sincronizando...' : 'Sincronizar' }}</span>
    <span
      v-if="pendenciasCount > 0"
      class="text-xs font-semibold text-amber-600"
    >
      {{ pendenciasCount }} pendência{{ pendenciasCount > 1 ? 's' : '' }}
    </span>
  </button>
</template>
