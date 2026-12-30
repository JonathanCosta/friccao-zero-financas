export interface CanonicalCategoria {
  categoria_id: string
  nome: string
  tipo: 'entrada' | 'saida' | 'misto'
}

// IDs fixos e iguais em toda instalação. Nunca gerar UUID para estas categorias.
export const CANONICAL_CATEGORIES: CanonicalCategoria[] = [
  { categoria_id: 'cat-alimentacao', nome: 'Alimentação', tipo: 'saida' },
  { categoria_id: 'cat-transporte', nome: 'Transporte', tipo: 'saida' },
  { categoria_id: 'cat-moradia', nome: 'Moradia', tipo: 'saida' },
  { categoria_id: 'cat-saude', nome: 'Saúde', tipo: 'saida' },
  { categoria_id: 'cat-educacao', nome: 'Educação', tipo: 'saida' },
  { categoria_id: 'cat-lazer', nome: 'Lazer', tipo: 'saida' },
  { categoria_id: 'cat-assinaturas', nome: 'Assinaturas', tipo: 'saida' },
  { categoria_id: 'cat-compras', nome: 'Compras', tipo: 'saida' },
  { categoria_id: 'cat-mercado', nome: 'Mercado', tipo: 'saida' },
  { categoria_id: 'cat-salario', nome: 'Salário', tipo: 'entrada' },
  { categoria_id: 'cat-freelance', nome: 'Freelance', tipo: 'entrada' },
  { categoria_id: 'cat-investimentos', nome: 'Investimentos', tipo: 'entrada' },
  { categoria_id: 'cat-outros', nome: 'Outros', tipo: 'misto' },
]
