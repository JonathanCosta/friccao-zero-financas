<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { Bug, Loader2 } from '@lucide/vue'

const props = defineProps<{
  url: string
  chave: string
  nomeDispositivo: string
  loading: boolean
  loadingTexto: string
  erro: string
  statusTeste: string
  podeSalvar: boolean
  reconfig: boolean
  nomeNaoSalvo: boolean
  urlDiferente: boolean
  devMode: boolean
  salvarLabel: string
  focoChave?: boolean
}>()

const chaveInput = ref<HTMLInputElement | null>(null)

onMounted(() => {
  if (props.focoChave) chaveInput.value?.focus()
})

const emit = defineEmits<{
  'update:url': [valor: string]
  'update:chave': [valor: string]
  'update:nomeDispositivo': [valor: string]
  testar: []
  salvar: []
}>()
</script>

<template>
  <form @submit.prevent="emit('salvar')" class="space-y-4">
    <div v-if="devMode" class="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-4 flex items-center gap-2">
      <Bug class="w-4 h-4 text-amber-600 shrink-0" />
      <span class="text-xs text-amber-700">
        Modo desenvolvimento — qualquer chave é aceita
      </span>
    </div>

    <div>
      <label class="block text-xs font-medium text-gray-600 mb-1">
        URL do Web App (Google Apps Script)
      </label>
      <input
        :value="url"
        @input="emit('update:url', ($event.target as HTMLInputElement).value)"
        type="text"
        inputmode="url"
        placeholder="https://script.google.com/macros/s/.../exec"
        autocomplete="off"
        maxlength="500"
        class="w-full px-4 py-3 rounded-lg border border-gray-300 focus:border-brand-sync focus:ring-2 focus:ring-brand-sync/20 outline-none transition text-sm"
        :disabled="loading"
      />
      <p v-if="reconfig && urlDiferente" class="text-xs text-amber-600 mt-1">
        A URL é diferente da atual.
      </p>
    </div>

    <div>
      <label class="block text-xs font-medium text-gray-600 mb-1">
        Chave de instalação
      </label>
      <input
        ref="chaveInput"
        :value="chave"
        @input="emit('update:chave', ($event.target as HTMLInputElement).value)"
        type="password"
        placeholder="Chave de instalação"
        autocomplete="off"
        maxlength="100"
        class="w-full px-4 py-3 rounded-lg border border-gray-300 focus:border-brand-sync focus:ring-2 focus:ring-brand-sync/20 outline-none transition text-center text-lg tracking-widest"
        :disabled="loading"
      />
      <p v-if="reconfig" class="text-xs text-gray-400 mt-1">
        Só preencha se for provisionar de novo. Sem ela, dá para renomear ou trocar de URL.
      </p>
    </div>

    <div>
      <label class="block text-xs font-medium text-gray-600 mb-1">
        Nome do aparelho
      </label>
      <input
        :value="nomeDispositivo"
        @input="emit('update:nomeDispositivo', ($event.target as HTMLInputElement).value)"
        type="text"
        placeholder="Nome do aparelho"
        maxlength="100"
        class="w-full px-4 py-3 rounded-lg border border-gray-300 focus:border-brand-sync focus:ring-2 focus:ring-brand-sync/20 outline-none transition text-sm"
        :disabled="loading"
      />
      <p v-if="reconfig && nomeNaoSalvo" class="text-xs text-amber-600 mt-1">
        O nome atual não estava salvo neste aparelho.
      </p>
    </div>

    <button
      type="button"
      :disabled="loading"
      class="w-full py-2 px-4 bg-gray-100 hover:bg-gray-200 text-gray-700 font-medium rounded-lg transition text-sm disabled:opacity-50"
      @click="emit('testar')"
    >
      {{ loading && loadingTexto.startsWith('Testando conexão') ? loadingTexto : 'Testar conexão' }}
    </button>
    <p v-if="statusTeste" class="text-green-600 text-sm text-center">{{ statusTeste }}</p>

    <p v-if="erro" class="text-red-500 text-sm text-center">{{ erro }}</p>

    <button
      type="submit"
      :disabled="loading || !podeSalvar"
      class="w-full py-3 px-4 bg-brand-sync hover:bg-brand-sync/80 text-white font-medium rounded-lg transition disabled:opacity-50 flex items-center justify-center gap-2"
    >
      <Loader2 v-if="loading" class="w-5 h-5 animate-spin" />
      {{ loading ? loadingTexto : salvarLabel }}
    </button>
  </form>
</template>
