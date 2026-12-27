import { supabase } from './supabaseClient'
import { SEQUENCIA_ORCAMENTO } from './constants'
import { cadenciaDevePular } from './regrasEtapa'
import { addMeses } from './pm2pCalc'

export async function getMeuConsultor() {
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const { data, error } = await supabase
    .from('consultores')
    .select('*')
    .eq('usuario_id', user.id)
    .single()
  if (error) {
    console.error('Erro ao buscar consultor logado:', error)
    return null
  }
  return data
}

export async function listarDepartamentos() {
  const { data, error } = await supabase.from('departamentos').select('*').order('nome')
  if (error) {
    console.error('Erro ao listar departamentos:', error)
    return []
  }
  return data
}

// Colunas criadas pela migração "melhorias-fluxo-comercial.sql". Se o SQL ainda não foi rodado,
// o app continua funcionando sem elas (nada quebra por ordem de deploy).
const COLUNAS_NOVAS_NEGOCIO = ['proxima_acao_origem', 'previsao_faturamento', 'unidade_id', 'equipamento_id']

function erroDeColunaInexistente(error) {
  const msg = String(error?.message || '')
  return error?.code === '42703' || error?.code === 'PGRST204' || /does not exist|Could not find the .* column/i.test(msg)
}

function semColunasNovas(dados) {
  const limpo = { ...dados }
  COLUNAS_NOVAS_NEGOCIO.forEach(c => delete limpo[c])
  return limpo
}

const SELECT_NEGOCIOS_BASE = `
      id, etapa, substatus, valor_cotacao, valor_final, temperatura, ultima_interacao_em, data_retorno,
      titulo, produto_servico, descricao_necessidade, origem, probabilidade_fechamento, previsao_fechamento,
      urgencia, numero_orcamento, data_orcamento, validade_proposta, observacoes,
      proxima_acao, proxima_acao_data, proxima_acao_canal,
      concorrente, data_perda, pode_reativar, data_sugerida_reativacao, motivo_perda_id, desconto_valor, status_faturamento,
      atualizado_em, criado_em,
      cliente:clientes ( id, razao_social, nome_fantasia, cnpj, cidade, telefone_whats ),
      departamento:departamentos ( id, nome ),
      consultor:consultores ( id, nome ),
      motivo_perda:motivos_perda ( descricao ),
      avaliacoes_pci ( nota_total )
    `

export async function listarNegocios() {
  let { data, error } = await supabase
    .from('negocios')
    .select(`${SELECT_NEGOCIOS_BASE}, proxima_acao_origem, previsao_faturamento, unidade_id, equipamento_id, eh_pm2p, tentativas_ligacao`)
    .order('atualizado_em', { ascending: false })

  if (error && erroDeColunaInexistente(error)) {
    ;({ data, error } = await supabase
      .from('negocios')
      .select(SELECT_NEGOCIOS_BASE)
      .order('atualizado_em', { ascending: false }))
  }

  if (error) {
    console.error('Erro ao listar negócios:', error)
    return []
  }
  return data
}

export async function criarCliente(dados) {
  const consultor = await getMeuConsultor()
  const { data, error } = await supabase
    .from('clientes')
    .insert({ ...dados, criado_por: consultor?.id })
    .select()
    .single()
  if (error) throw error
  return data
}

export async function buscarClientesDuplicados({ cnpj, razao_social, telefone, email }) {
  const termos = []
  if (cnpj) termos.push(`cnpj.ilike.%${cnpj}%`)
  if (razao_social) termos.push(`razao_social.ilike.%${razao_social}%`, `nome_fantasia.ilike.%${razao_social}%`)
  if (telefone) termos.push(`telefone_whats.ilike.%${telefone}%`)
  if (termos.length === 0) return []

  const { data, error } = await supabase
    .from('clientes')
    .select('id, razao_social, nome_fantasia, cnpj, telefone_whats, cidade, estado, departamento_id')
    .or(termos.join(','))
    .is('excluido_em', null)
    .limit(5)

  if (error) {
    console.error('Erro ao buscar duplicidade:', error)
    return []
  }
  return data
}

export async function criarNegocio(dados) {
  const consultor = await getMeuConsultor()
  const inserir = campos => supabase
    .from('negocios')
    .insert({ ...campos, consultor_id: campos.consultor_id || consultor?.id })
    .select()
    .single()
  let { data, error } = await inserir(dados)
  if (error && erroDeColunaInexistente(error)) ({ data, error } = await inserir(semColunasNovas(dados)))
  if (error) throw error
  await registrarHistorico({ negocio_id: data.id, tipo_evento: 'criacao', descricao: 'Negócio criado' })
  return data
}

export async function atualizarNegocio(negocioId, dados) {
  let { data, error } = await supabase.from('negocios').update(dados).eq('id', negocioId).select().single()
  if (error && erroDeColunaInexistente(error)) {
    ;({ data, error } = await supabase.from('negocios').update(semColunasNovas(dados)).eq('id', negocioId).select().single())
  }
  if (error) throw error
  return data
}

export async function moverEtapa(negocioId, novaEtapa, extra = {}) {
  const montar = campos => supabase.from('negocios')
    .update({ etapa: novaEtapa, atualizado_em: new Date().toISOString(), ...campos })
    .eq('id', negocioId).select().single()
  let { data, error } = await montar(extra)
  if (error && erroDeColunaInexistente(error)) ({ data, error } = await montar(semColunasNovas(extra)))
  if (error) throw error
  await registrarHistorico({
    negocio_id: negocioId,
    tipo_evento: 'mudanca_etapa',
    descricao: `Movido para ${novaEtapa}`,
    dados_novos: { etapa: novaEtapa, ...extra },
  })
  return data
}

// Entrar em "Orçamento enviado": número, valor e próxima ação com data, tudo no mesmo salvamento.
// O retorno combinado (origem 'manual') vale mais que o lembrete automático da cadência.
export async function moverParaOrcamento(negocioId, { numero_orcamento, valor_cotacao, proxima_acao, proxima_acao_data, data_orcamento, temperatura }) {
  return moverEtapa(negocioId, 'orcamento_enviado', {
    numero_orcamento: String(numero_orcamento).trim(),
    valor_cotacao: Number(valor_cotacao),
    data_orcamento: data_orcamento || new Date().toISOString().slice(0, 10),
    proxima_acao,
    proxima_acao_data,
    proxima_acao_origem: 'manual',
    ...(temperatura ? { temperatura } : {}),
  })
}

// Registrar contato + próxima ação em UMA operação (função do banco, transação única).
export async function registrarContatoEAgendar({ negocio_id, canal, resultado, descricao, proxima_acao, proxima_acao_data }) {
  const { data, error } = await supabase.rpc('registrar_contato_e_agendar', {
    p_negocio_id: negocio_id,
    p_canal: canal,
    p_resultado: resultado,
    p_descricao: descricao,
    p_proxima_acao: proxima_acao,
    p_proxima_acao_data: proxima_acao_data,
  })
  if (error) {
    if (/registrar_contato_e_agendar/.test(error.message || '') && /not find|does not exist/i.test(error.message || '')) {
      throw new Error('Falta rodar o SQL "melhorias-fluxo-comercial.sql" no Supabase.')
    }
    throw error
  }
  return data
}

// Todas as transições de etapa (paginado: o Supabase devolve no máximo 1000 linhas por consulta).
export async function listarTransicoesEtapa() {
  const todas = []
  const tamanho = 1000
  for (let inicio = 0; ; inicio += tamanho) {
    const { data, error } = await supabase
      .from('etapa_transicoes')
      .select('negocio_id, etapa_anterior, etapa_nova, eh_entrada, ocorrido_em')
      .order('ocorrido_em', { ascending: true })
      .range(inicio, inicio + tamanho - 1)
    if (error) { console.error('Erro ao listar transições:', error); return null } // null = histórico indisponível
    todas.push(...data)
    if (data.length < tamanho) break
  }
  return todas
}

export async function registrarInteracao({ negocio_id, tipo, resultado, observacao, atendeu }) {
  const consultor = await getMeuConsultor()
  const { data, error } = await supabase
    .from('interacoes')
    .insert({ negocio_id, tipo, resultado, observacao, ...(atendeu !== undefined ? { atendeu } : {}), criado_por: consultor?.id })
    .select()
    .single()
  if (error) throw error
  return data
}

export async function gerarOrcamento(negocioId, { valor_cotacao, temperatura, numero_orcamento }) {
  const hoje = new Date().toISOString().slice(0, 10)
  const resultado = await moverEtapa(negocioId, 'orcamento_enviado', {
    valor_cotacao, temperatura, numero_orcamento: String(numero_orcamento || '').trim() || null,
    data_orcamento: hoje,
    proxima_acao_origem: 'sequencia',
  })
  await recalcularProximoPassoOrcamento(negocioId, hoje)
  return resultado
}

export async function recalcularProximoPassoOrcamento(negocioId, dataOrcamento) {
  if (!dataOrcamento) return null

  // O retorno combinado com o cliente prevalece sobre o lembrete automático (sem tarefa duplicada).
  const { data: atual } = await supabase
    .from('negocios').select('*').eq('id', negocioId).maybeSingle()
  if (cadenciaDevePular(atual)) return { pulado: true }

  const config = await listarConfiguracoesAutomacao()
  const base = new Date(dataOrcamento + 'T00:00:00')
  const agora = new Date()
  let passoEscolhido = null
  let dataEscolhida = null

  for (const passo of SEQUENCIA_ORCAMENTO) {
    const dias = Number(config[passo.chave] || 0)
    const dataPasso = new Date(base)
    dataPasso.setDate(dataPasso.getDate() + dias)
    if (dataPasso > agora) {
      passoEscolhido = passo
      dataEscolhida = dataPasso
      break
    }
  }

  if (!passoEscolhido) return null

  await atualizarNegocio(negocioId, {
    proxima_acao: passoEscolhido.proxima_acao,
    proxima_acao_data: dataEscolhida.toISOString(),
    proxima_acao_origem: 'sequencia',
  })
  await registrarHistorico({
    negocio_id: negocioId,
    tipo_evento: 'sequencia_orcamento',
    descricao: `Sequência de orçamento: próximo passo agendado — ${passoEscolhido.label}`,
  })
  return { ...passoEscolhido, data: dataEscolhida.toISOString() }
}

export async function moverParaRetornoFuturo(negocioId, dataRetorno) {
  return moverEtapa(negocioId, 'retorno_futuro', { data_retorno: dataRetorno })
}

export async function descartarNegocio(negocioId) {
  return moverEtapa(negocioId, 'descartada', {})
}

export async function voltarParaProspeccao(negocioId) {
  return moverEtapa(negocioId, 'prospeccao', { data_retorno: null })
}

export async function listarConfiguracoesAutomacao() {
  const { data, error } = await supabase.from('configuracoes_automacao').select('*')
  if (error) { console.error(error); return {} }
  const mapa = {}
  data.forEach(c => { mapa[c.chave] = c.valor })
  return mapa
}

export async function adiarProximaAcao(negocioId, novaData) {
  return atualizarNegocio(negocioId, { proxima_acao_data: novaData })
}

export async function listarMotivosPerda() {
  const { data, error } = await supabase.from('motivos_perda').select('*').order('descricao')
  if (error) { console.error(error); return [] }
  return data
}

export async function marcarPerdida(negocioId, { motivo_perda_id, observacoes, concorrente, pode_reativar, data_sugerida_reativacao }) {
  return moverEtapa(negocioId, 'perdida', {
    motivo_perda_id, observacoes, concorrente, pode_reativar, data_sugerida_reativacao,
    data_perda: new Date().toISOString().slice(0, 10),
  })
}

// Marcar como Ganha já deixa o negócio no Provisionado: o Provisionado lê os próprios negócios Ganhos,
// então não existe um segundo registro para duplicar. A previsão de faturamento mora no mesmo negócio;
// repetir ou salvar de novo só atualiza essa mesma linha.
// Guarda no histórico do negócio o desconto concedido (valor de cotação, valor fechado, R$ e %).
export async function registrarDescontoNoHistorico(negocioId, valorCotacao, valorFinal) {
  const cot = Number(valorCotacao) || 0
  const fin = Number(valorFinal) || 0
  const desconto = Math.round((cot - fin) * 100) / 100
  if (!(desconto > 0) || !(cot > 0)) return
  const pct = (desconto / cot) * 100
  const brl = v => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
  await registrarHistorico({
    negocio_id: negocioId,
    tipo_evento: 'desconto_concedido',
    descricao: `Desconto concedido: ${brl(desconto)} (${pct.toFixed(1).replace('.', ',')}%) — cotação ${brl(cot)}, valor fechado ${brl(fin)}`,
    dados_novos: { valor_cotacao: cot, valor_final: fin, desconto_valor: desconto, desconto_percentual: Number(pct.toFixed(2)) },
  })
}

export async function marcarGanha(negocioId, { valor_final, desconto_valor, status_faturamento, previsao_faturamento, valor_cotacao }) {
  if (valor_cotacao != null) await registrarDescontoNoHistorico(negocioId, valor_cotacao, valor_final)
  return moverEtapa(negocioId, 'ganha', {
    valor_final, desconto_valor, status_faturamento,
    previsao_faturamento: status_faturamento === 'faturado' ? null : (previsao_faturamento || null),
  })
}

export async function criarPassagemBastao(dados) {
  const consultor = await getMeuConsultor()
  const { data, error } = await supabase
    .from('passagens_bastao')
    .insert({ ...dados, responsavel_operacional_id: dados.responsavel_operacional_id || null })
    .select()
    .single()
  if (error) throw error
  await registrarHistorico({
    negocio_id: dados.negocio_id,
    tipo_evento: 'passagem_bastao',
    descricao: `Passagem de bastão criada — pedido ${dados.numero_pedido || 's/n'}`,
  })
  return data
}

export async function buscarPassagemBastao(negocioId) {
  const { data, error } = await supabase.from('passagens_bastao').select('*').eq('negocio_id', negocioId).maybeSingle()
  if (error) { console.error(error); return null }
  return data
}

export async function atualizarPassagemBastao(id, dados) {
  const { data, error } = await supabase.from('passagens_bastao').update(dados).eq('id', id).select().single()
  if (error) throw error
  return data
}

export async function listarPassagensBastao() {
  const { data, error } = await supabase
    .from('passagens_bastao')
    .select(`
      id, status, produto_servico, valor_final, numero_pedido, prazo_prometido, criado_em,
      negocio:negocios ( id, cliente:clientes ( razao_social ) ),
      departamento_destino:departamentos ( nome ),
      responsavel_operacional:consultores ( nome )
    `)
    .order('criado_em', { ascending: false })
  if (error) { console.error(error); return [] }
  return data
}

export async function listarCandidatosReativacao() {
  const hoje = new Date().toISOString().slice(0, 10)
  const seissentaDiasAtras = new Date()
  seissentaDiasAtras.setDate(seissentaDiasAtras.getDate() - 60)

  const { data: perdidos, error: erroPerdidos } = await supabase
    .from('negocios')
    .select(`
      id, produto_servico, valor_cotacao, data_perda, motivo_perda_id,
      cliente:clientes ( id, razao_social, telefone_whats ),
      departamento:departamentos ( id, nome ),
      motivo_perda:motivos_perda ( descricao )
    `)
    .eq('etapa', 'perdida')
    .eq('pode_reativar', true)
    .or(`data_sugerida_reativacao.is.null,data_sugerida_reativacao.lte.${hoje}`)

  const { data: ganhos, error: erroGanhos } = await supabase
    .from('negocios')
    .select(`
      id, produto_servico, valor_final, atualizado_em,
      cliente:clientes ( id, razao_social, telefone_whats ),
      departamento:departamentos ( id, nome )
    `)
    .eq('etapa', 'ganha')
    .lt('atualizado_em', seissentaDiasAtras.toISOString())

  if (erroPerdidos) console.error(erroPerdidos)
  if (erroGanhos) console.error(erroGanhos)

  const listaPerdidos = (perdidos || []).map(n => ({
    ...n,
    motivo: `Perdido${n.motivo_perda?.descricao ? ' (' + n.motivo_perda.descricao + ')' : ''} — reativação sugerida`,
  }))
  const listaGanhos = (ganhos || []).map(n => ({
    ...n,
    motivo: `${Math.floor((Date.now() - new Date(n.atualizado_em)) / 86400000)} dias sem compra`,
  }))

  return [...listaPerdidos, ...listaGanhos]
}

export async function criarNegocioReativacao({ cliente_id, departamento_id, produto_servico }) {
  return criarNegocio({
    cliente_id,
    departamento_id,
    titulo: produto_servico ? `Reativação - ${produto_servico}` : 'Reativação',
    produto_servico: produto_servico || null,
    origem: 'recompra',
  })
}

export async function listarConsultores() {
  const { data, error } = await supabase.from('consultores').select('id, nome, perfil, departamento_id').order('nome')
  if (error) { console.error(error); return [] }
  return data
}

export async function listarContatos(clienteId) {
  const { data, error } = await supabase.from('contatos').select('*').eq('cliente_id', clienteId).order('principal', { ascending: false })
  if (error) { console.error(error); return [] }
  return data
}

export async function criarContato(dados) {
  const { data, error } = await supabase.from('contatos').insert(dados).select().single()
  if (error) throw error
  return data
}

export async function atualizarContato(id, dados) {
  const { data, error } = await supabase.from('contatos').update(dados).eq('id', id).select().single()
  if (error) throw error
  return data
}

export async function buscarPci(negocioId) {
  const { data, error } = await supabase.from('avaliacoes_pci').select('*').eq('negocio_id', negocioId).maybeSingle()
  if (error) { console.error(error); return null }
  return data
}

export async function salvarPci(negocioId, respostas) {
  const { data, error } = await supabase
    .from('avaliacoes_pci')
    .upsert({ negocio_id: negocioId, ...respostas, atualizado_em: new Date().toISOString() }, { onConflict: 'negocio_id' })
    .select()
    .single()
  if (error) throw error
  await registrarHistorico({ negocio_id: negocioId, tipo_evento: 'pci_atualizado', descricao: `Nota PCI: ${data.nota_total}` })
  return data
}

export async function listarAtividades(negocioId) {
  const { data, error } = await supabase.from('atividades').select('*, responsavel:consultores(nome)').eq('negocio_id', negocioId).order('data_hora', { ascending: false })
  if (error) { console.error(error); return [] }
  return data
}

export async function criarAtividade(dados) {
  const consultor = await getMeuConsultor()
  const { data, error } = await supabase.from('atividades').insert({ ...dados, responsavel_id: consultor?.id }).select().single()
  if (error) throw error
  return data
}

export async function registrarHistorico({ negocio_id, tipo_evento, descricao, dados_anteriores, dados_novos }) {
  const consultor = await getMeuConsultor()
  const { error } = await supabase.from('historico').insert({
    negocio_id, tipo_evento, descricao, dados_anteriores, dados_novos, usuario_id: consultor?.id,
  })
  if (error) console.error('Erro ao registrar histórico:', error)
}

export async function listarHistorico(negocioId) {
  const { data, error } = await supabase.from('historico').select('*, usuario:consultores(nome)').eq('negocio_id', negocioId).order('criado_em', { ascending: false })
  if (error) { console.error(error); return [] }
  return data
}

export async function listarTodosClientes() {
  const { data, error } = await supabase
    .from('clientes')
    .select('id, razao_social, nome_fantasia, cnpj, cidade, estado, telefone_whats, status_cliente, departamento_id, qtd_maquinas_estimada, observacoes_gerais, pci_nota, pci_classificacao, departamento:departamentos(id, nome)')
    .is('excluido_em', null)
    .order('razao_social')
  if (error) { console.error(error); return [] }
  return data
}

export async function listarAtividadesRecentes(limite = 30) {
  const { data, error } = await supabase
    .from('atividades')
    .select('id, tipo, descricao, data_hora, negocio_id, responsavel:consultores(nome), negocio:negocios(id, cliente:clientes(razao_social, cidade))')
    .order('data_hora', { ascending: false })
    .limit(limite)
  if (error) { console.error(error); return [] }
  return data
}

export async function atualizarStatusPassagem(id, status) {
  const { data, error } = await supabase.from('passagens_bastao').update({ status }).eq('id', id).select().single()
  if (error) throw error
  return data
}

export async function listarMetasMes(ano, mes) {
  const { data, error } = await supabase.from('metas_mensais').select('*, consultor:consultores(nome)').eq('ano', ano).eq('mes', mes)
  if (error) { console.error(error); return [] }
  return data
}

export async function salvarMetaMensal(consultorId, ano, mes, valorMeta) {
  const { data, error } = await supabase
    .from('metas_mensais')
    .upsert({ consultor_id: consultorId, ano, mes, valor_meta: valorMeta }, { onConflict: 'consultor_id,ano,mes' })
    .select()
    .single()
  if (error) throw error
  return data
}

export async function atualizarCliente(id, dados) {
  const { data, error } = await supabase.from('clientes').update(dados).eq('id', id).select().single()
  if (error) throw error
  return data
}

// Exclusão "daqui pra frente": o cliente some das listas e buscas, mas negócios, vendas e histórico ficam intactos.
export async function excluirCliente(id) {
  const { data, error } = await supabase.from('clientes').update({ excluido_em: new Date().toISOString() }).eq('id', id).select('id')
  if (error) throw error
  if (!data || data.length === 0) throw new Error('Sem permissão para excluir este cliente.')
}

export async function buscarCoordenadasCache() {
  const { data, error } = await supabase.from('cidade_coordenadas').select('*')
  if (error) { console.error(error); return [] }
  return data
}

export async function salvarCoordenada({ chave, cidade, estado, latitude, longitude }) {
  const { error } = await supabase
    .from('cidade_coordenadas')
    .upsert({ chave, cidade, estado, latitude, longitude }, { onConflict: 'chave' })
  if (error) console.error('Erro ao salvar coordenada:', error)
}

export async function excluirNegocio(id) {
  const { error } = await supabase.from('negocios').delete().eq('id', id)
  if (error) throw error
}

export async function sair() {
  return supabase.auth.signOut()
}

export async function contarInteracoesMes() {
  const inicioMes = new Date()
  inicioMes.setDate(1)
  inicioMes.setHours(0, 0, 0, 0)
  const { count, error } = await supabase
    .from('interacoes')
    .select('*', { count: 'exact', head: true })
    .gte('criado_em', inicioMes.toISOString())
  if (error) { console.error(error); return 0 }
  return count || 0
}

function daquiADias(dias) {
  const d = new Date()
  d.setDate(d.getDate() + dias)
  return d.toISOString().slice(0, 10)
}
export { daquiADias }

// ---------- Leads (SDR) ----------
export async function listarLeads() {
  const { data, error } = await supabase
    .from('leads')
    .select(`
      id, nome_cliente, cnpj, contato_nome, decisor_nome, decisor_cargo, telefone, email, cidade, estado, endereco,
      porte, segmento, origem, numero_funcionarios, qtd_maquinas_estimada, marca_atual, distancia_km,
      status, funcionarios_pontos, maquinas_pontos, distancia_pontos, marca_pontos, nota_qualificacao, observacoes,
      criado_em, atualizado_em,
      sdr_responsavel:consultores!leads_sdr_responsavel_id_fkey ( nome ),
      departamento_destino:departamentos ( nome ),
      consultor_destino:consultores!leads_consultor_destino_id_fkey ( nome )
    `)
    .order('nota_qualificacao', { ascending: false, nullsFirst: false })
  if (error) { console.error('Erro ao listar leads:', error); return [] }
  return data
}

export async function importarLeads(lista) {
  const consultor = await getMeuConsultor()
  const linhas = lista.map(l => ({ ...l, sdr_responsavel_id: consultor?.id, status: 'novo' }))
  const { data, error } = await supabase.from('leads').insert(linhas).select()
  if (error) throw error
  return data
}

export async function criarLead(dados) {
  const consultor = await getMeuConsultor()
  const { data, error } = await supabase
    .from('leads')
    .insert({ ...dados, sdr_responsavel_id: consultor?.id, status: 'novo' })
    .select()
    .single()
  if (error) throw error
  return data
}

export async function atualizarLead(id, dados) {
  const { data, error } = await supabase
    .from('leads')
    .update({ ...dados, atualizado_em: new Date().toISOString() })
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function salvarQualificacaoLead(id, { numero_funcionarios, qtd_maquinas_estimada, marca_atual, distancia_km, funcionarios_pontos, maquinas_pontos, distancia_pontos, marca_pontos }) {
  const nota = (funcionarios_pontos || 0) + (maquinas_pontos || 0) + (distancia_pontos || 0) + (marca_pontos || 0)
  return atualizarLead(id, {
    numero_funcionarios, qtd_maquinas_estimada, marca_atual, distancia_km,
    funcionarios_pontos, maquinas_pontos, distancia_pontos, marca_pontos,
    nota_qualificacao: nota, status: 'qualificado',
  })
}

// Geocodifica uma cidade via Nominatim (OpenStreetMap), reaproveitando o mesmo
// cache de coordenadas já usado no Mapa.
async function geocodificarCidade(cidade, estado) {
  if (!cidade) return null
  const chave = `${cidade}-${estado || ''}`.toLowerCase().trim()
  const cache = await buscarCoordenadasCache()
  const existente = cache.find(c => c.chave === chave)
  if (existente) return { lat: existente.latitude, lon: existente.longitude }

  const query = encodeURIComponent(`${cidade}, ${estado || ''}, Brasil`)
  const resp = await fetch(`https://nominatim.openstreetmap.org/search?q=${query}&format=json&limit=1`, {
    headers: { 'Accept-Language': 'pt-BR' },
  })
  const resultado = await resp.json()
  if (!resultado[0]) return null
  const lat = parseFloat(resultado[0].lat)
  const lon = parseFloat(resultado[0].lon)
  await salvarCoordenada({ chave, cidade, estado, latitude: lat, longitude: lon })
  return { lat, lon }
}

function distanciaKm(lat1, lon1, lat2, lon2) {
  const R = 6371
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLon = (lon2 - lon1) * Math.PI / 180
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

// Cidade base da Transpotech pra calcular a distância dos leads
const CIDADE_BASE = { nome: 'Novo Santa Rita', estado: 'RS' }

export async function calcularDistanciaLead(lead) {
  if (!lead.cidade) throw new Error('Esse lead não tem cidade preenchida.')
  const [coordLead, coordBase] = await Promise.all([
    geocodificarCidade(lead.cidade, lead.estado),
    geocodificarCidade(CIDADE_BASE.nome, CIDADE_BASE.estado),
  ])
  if (!coordLead) throw new Error(`Não consegui localizar "${lead.cidade}" no mapa.`)
  if (!coordBase) throw new Error('Não consegui localizar a cidade base (Novo Santa Rita).')
  const km = distanciaKm(coordLead.lat, coordLead.lon, coordBase.lat, coordBase.lon)
  return Math.round(km * 10) / 10
}

export async function passarBastaoLead(lead, { departamento_id, consultor_id }) {
  const cliente = await criarCliente({
    razao_social: lead.nome_cliente,
    cidade: lead.cidade,
    estado: lead.estado || null,
    departamento_id,
    telefone_whats: lead.telefone || null,
    observacoes_gerais: lead.endereco ? `Endereço: ${lead.endereco}` : null,
  })

  if (lead.contato_nome) {
    await criarContato({
      cliente_id: cliente.id,
      nome: lead.contato_nome,
      telefone: lead.telefone || null,
      principal: true,
    })
  }

  const negocio = await criarNegocio({
    cliente_id: cliente.id,
    departamento_id,
    consultor_id,
    etapa: 'contato_realizado',
    titulo: lead.nome_cliente,
    origem: lead.origem === 'instagram' || lead.origem === 'facebook' ? 'campanha' : 'prospeccao_ativa',
    observacoes: lead.observacoes || null,
  })

  await atualizarLead(lead.id, {
    status: 'convertido',
    departamento_destino_id: departamento_id,
    consultor_destino_id: consultor_id,
    negocio_criado_id: negocio.id,
  })

  return negocio
}

export async function descartarLead(id, motivo) {
  return atualizarLead(id, { status: 'descartado', observacoes: motivo || null })
}

// ---------- PM2P (contratos de manutenção) ----------
export async function listarContratosManutencao() {
  const { data, error } = await supabase
    .from('contratos_manutencao')
    .select('*, analista_consultor:consultores!contratos_manutencao_analista_consultor_id_fkey(nome)')
    .order('data_vencimento', { ascending: true, nullsFirst: false })
  if (error) { console.error('Erro ao listar contratos:', error); return [] }
  return data
}

export async function importarContratosManutencao(lista) {
  const consultor = await getMeuConsultor()
  const linhas = lista.map(c => ({ ...c, criado_por: consultor?.id }))
  const { data, error } = await supabase.from('contratos_manutencao').insert(linhas).select()
  if (error) throw error
  return data
}

export async function criarContratoManutencao(dados) {
  const consultor = await getMeuConsultor()
  const { data, error } = await supabase
    .from('contratos_manutencao')
    .insert({ ...dados, criado_por: consultor?.id })
    .select()
    .single()
  if (error) throw error
  return data
}

export async function atualizarContratoManutencao(id, dados) {
  const { data, error } = await supabase
    .from('contratos_manutencao')
    .update({ ...dados, atualizado_em: new Date().toISOString() })
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function registrarContatoContrato(id) {
  return atualizarContratoManutencao(id, { ultimo_contato_em: new Date().toISOString().slice(0, 10) })
}

export async function marcarContratoFaturado(id, faturado) {
  return atualizarContratoManutencao(id, { faturado, faturado_em: faturado ? new Date().toISOString() : null })
}

export async function excluirContratoManutencao(id) {
  const { error } = await supabase.from('contratos_manutencao').delete().eq('id', id)
  if (error) throw error
}

// Busca a data da última visita registrada no pipeline (atividades) pra cada
// cliente, pra usar como "último contato" automático no PM2P.
export async function buscarUltimosContatosPipeline() {
  const { data, error } = await supabase
    .from('atividades')
    .select('data_hora, negocio:negocios(cliente:clientes(razao_social))')
    .ilike('tipo', '%visita%')
    .order('data_hora', { ascending: false })
  if (error) { console.error('Erro ao buscar contatos do pipeline:', error); return {} }

  const mapa = {}
  data.forEach(a => {
    const nome = a.negocio?.cliente?.razao_social
    if (!nome) return
    const chave = nome.trim().toLowerCase()
    if (!mapa[chave]) mapa[chave] = a.data_hora // já vem ordenado do mais recente pro mais antigo
  })
  return mapa
}

// ---------- Relatório de visita ----------
export async function listarRelatoriosVisita() {
  const { data, error } = await supabase
    .from('relatorios_visita')
    .select('*, negocio:negocios(id, cliente:clientes(razao_social)), consultor:consultores(nome)')
    .order('data_visita', { ascending: false })
  if (error) { console.error('Erro ao listar relatórios de visita:', error); return [] }
  return data
}

export async function buscarRelatorioPorAtividade(atividadeId) {
  const { data, error } = await supabase
    .from('relatorios_visita')
    .select('*')
    .eq('atividade_id', atividadeId)
    .maybeSingle()
  if (error) { console.error(error); return null }
  return data
}

export async function salvarRelatorioVisita(dados, id) {
  const consultor = await getMeuConsultor()
  let resultado
  if (id) {
    const { data, error } = await supabase
      .from('relatorios_visita')
      .update({ ...dados, atualizado_em: new Date().toISOString() })
      .eq('id', id)
      .select()
      .single()
    if (error) throw error
    resultado = data
  } else {
    const { data, error } = await supabase
      .from('relatorios_visita')
      .insert({ ...dados, consultor_id: consultor?.id })
      .select()
      .single()
    if (error) throw error
    resultado = data
  }

  // Propaga a nota PCI calculada pro cadastro do cliente, pra ficar em destaque lá
  if (resultado.negocio_id && dados.nota_pci !== undefined && dados.nota_pci !== null) {
    await atualizarPciDoClientePorNegocio(resultado.negocio_id, dados.nota_pci, dados.pci_classificacao)
  }

  return resultado
}

async function atualizarPciDoClientePorNegocio(negocioId, nota, classificacao) {
  const { data: negocio, error: erroNegocio } = await supabase
    .from('negocios')
    .select('cliente_id')
    .eq('id', negocioId)
    .single()
  if (erroNegocio || !negocio) { console.error('Erro ao achar cliente do negócio:', erroNegocio); return }

  const { error } = await supabase
    .from('clientes')
    .update({ pci_nota: nota, pci_classificacao: classificacao, pci_atualizado_em: new Date().toISOString() })
    .eq('id', negocio.cliente_id)
  if (error) console.error('Erro ao atualizar PCI do cliente:', error)
}

export async function uploadFotoRelatorio(arquivo) {
  const nomeArquivo = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${arquivo.name.replace(/[^a-zA-Z0-9._-]/g, '')}`
  const { error } = await supabase.storage.from('relatorio-fotos').upload(nomeArquivo, arquivo)
  if (error) throw error
  const { data } = supabase.storage.from('relatorio-fotos').getPublicUrl(nomeArquivo)
  return data.publicUrl
}

// ---------- Visitas programadas (uso mobile) ----------
// Visitas programadas = negócios com "Próxima ação" = Visita e uma data marcada.
// Pega da segunda desta semana pra frente, mais qualquer atrasada (não perde nada).
export async function listarVisitasProgramadasPendentes() {
  const hoje = new Date()
  const diaSemana = hoje.getDay() // 0=domingo
  const segundaDestaSemanaOffset = diaSemana === 0 ? -6 : 1 - diaSemana
  const inicioSemana = new Date(hoje)
  inicioSemana.setDate(hoje.getDate() + segundaDestaSemanaOffset)
  const fimSemana = new Date(inicioSemana)
  fimSemana.setDate(inicioSemana.getDate() + 6)
  fimSemana.setHours(23, 59, 59, 999)

  const { data, error } = await supabase
    .from('negocios')
    .select('id, proxima_acao_data, cliente:clientes(razao_social, cidade, estado)')
    .eq('proxima_acao', 'visita')
    .not('proxima_acao_data', 'is', null)
    .lte('proxima_acao_data', fimSemana.toISOString())
    .order('proxima_acao_data', { ascending: true })

  if (error) { console.error('Erro ao listar visitas programadas:', error); return [] }
  return data
}

// Marca a visita como feita (limpa a próxima ação, some da lista de pendentes)
export async function concluirVisitaProgramada(negocioId) {
  return atualizarNegocio(negocioId, { proxima_acao: null, proxima_acao_data: null })
}

// ---------- Documentos dos contratos PM2P (bucket PRIVADO) ----------
const BUCKET_DOCS_CONTRATO = 'contratos-documentos'

export async function uploadDocumentoContrato(contratoId, arquivo) {
  const limpo = arquivo.name.replace(/[^a-zA-Z0-9._-]/g, '_')
  const caminho = `${contratoId}/${Date.now()}-${limpo}`
  const { error } = await supabase.storage.from(BUCKET_DOCS_CONTRATO).upload(caminho, arquivo)
  if (error) throw error
  return { nome: arquivo.name, caminho, tamanho: arquivo.size, enviado_em: new Date().toISOString() }
}

export async function gerarUrlDocumentoContrato(caminho) {
  const { data, error } = await supabase.storage.from(BUCKET_DOCS_CONTRATO).createSignedUrl(caminho, 300)
  if (error) throw error
  return data.signedUrl
}

export async function removerDocumentoContrato(caminho) {
  const { error } = await supabase.storage.from(BUCKET_DOCS_CONTRATO).remove([caminho])
  if (error) throw error
}

// ---------- Ficha do cliente ----------
export async function listarUnidadesCliente(clienteId) {
  const { data, error } = await supabase.from('cliente_unidades').select('*').eq('cliente_id', clienteId).order('nome')
  if (error) { console.error('Erro ao listar unidades:', error); return null }
  return data
}

export async function criarUnidadeCliente(dados) {
  const { data, error } = await supabase.from('cliente_unidades').insert(dados).select().single()
  if (error) throw error
  return data
}

export async function excluirUnidadeCliente(id) {
  const { error } = await supabase.from('cliente_unidades').delete().eq('id', id)
  if (error) throw error
}

export async function listarEquipamentosCliente(clienteId) {
  const { data, error } = await supabase.from('cliente_equipamentos').select('*').eq('cliente_id', clienteId).order('modelo')
  if (error) { console.error('Erro ao listar equipamentos:', error); return null }
  return data
}

export async function criarEquipamentoCliente(dados) {
  const { data, error } = await supabase.from('cliente_equipamentos').insert(dados).select().single()
  if (error) throw error
  return data
}

export async function excluirEquipamentoCliente(id) {
  const { error } = await supabase.from('cliente_equipamentos').delete().eq('id', id)
  if (error) throw error
}

export async function listarNegociosDoCliente(clienteId) {
  const { data, error } = await supabase
    .from('negocios')
    .select('id, etapa, titulo, produto_servico, valor_cotacao, valor_final, numero_orcamento, proxima_acao, proxima_acao_data, criado_em, atualizado_em, consultor:consultores(nome), departamento:departamentos(nome)')
    .eq('cliente_id', clienteId)
    .order('criado_em', { ascending: false })
  if (error) { console.error('Erro ao listar negócios do cliente:', error); return [] }
  return data
}

export async function listarAtividadesDoCliente(clienteId, limite = 30) {
  const { data: negs, error: e1 } = await supabase.from('negocios').select('id').eq('cliente_id', clienteId)
  if (e1 || !negs?.length) return []
  const { data, error } = await supabase
    .from('atividades')
    .select('id, tipo, descricao, resultado, data_hora, responsavel:consultores(nome)')
    .in('negocio_id', negs.map(n => n.id))
    .order('data_hora', { ascending: false })
    .limit(limite)
  if (error) { console.error('Erro ao listar atividades do cliente:', error); return [] }
  return data
}

// Vínculo CONSULTIVO com PM2P: casa por nome do cliente (mesmo critério já usado no "último contato").
export async function listarContratosDoCliente(razaoSocial) {
  const { data, error } = await supabase
    .from('contratos_manutencao')
    .select('id, cliente_nome, valor_mensalidade, modelo, data_vencimento, status')
    .ilike('cliente_nome', String(razaoSocial || '').trim())
  if (error) { console.error('Erro ao listar contratos do cliente:', error); return [] }
  return data
}


// ---------- Proposta PM2P ----------
// Ligação não atendida: grava a tentativa (data e hora) e soma no contador, numa operação só.
export async function registrarLigacaoSemResposta(negocioId, observacao) {
  const { data, error } = await supabase.rpc('registrar_ligacao_sem_resposta', {
    p_negocio_id: negocioId, p_observacao: observacao || null,
  })
  if (error) throw error
  return data
}

export async function listarLigacoesNaoAtendidas(negocioId) {
  const { data, error } = await supabase
    .from('interacoes')
    .select('id, criado_em, observacao')
    .eq('negocio_id', negocioId).eq('tipo', 'ligacao').eq('atendeu', false)
    .order('criado_em', { ascending: false })
  if (error) { console.error(error); return [] }
  return data
}

// Agendar visita: aparece no calendário (próxima ação) e já leva o negócio para Contato realizado.
export async function agendarVisitaEAvancar(negocioId, { dataISO, observacao }) {
  await criarAtividade({
    negocio_id: negocioId, tipo: 'visita', descricao: observacao || 'Visita agendada (PM2P)',
    data_hora: dataISO, concluida: false,
  })
  return moverEtapa(negocioId, 'contato_realizado', {
    proxima_acao: 'visita', proxima_acao_data: dataISO, proxima_acao_origem: 'manual',
    ultima_interacao_em: new Date().toISOString(),
  })
}

export async function buscarPropostaPm2p(negocioId) {
  const { data, error } = await supabase.from('propostas_pm2p').select('*').eq('negocio_id', negocioId).maybeSingle()
  if (error) { console.error(error); return null }
  return data
}

// Uma proposta por negócio: gerar de novo atualiza a mesma linha.
export async function salvarPropostaPm2p(negocioId, dados, resumo) {
  const consultor = await getMeuConsultor()
  const { data, error } = await supabase
    .from('propostas_pm2p')
    .upsert({
      negocio_id: negocioId,
      numero: dados.numero,
      valor_mensal: resumo.valorMensal,
      validade_meses: resumo.validadeMeses,
      resultado_valor: resumo.resultadoValor,
      dados,
      criado_por: consultor?.id,
      atualizado_em: new Date().toISOString(),
    }, { onConflict: 'negocio_id' })
    .select()
    .single()
  if (error) throw error
  return data
}

// Venda Ganha de uma proposta PM2P vira contrato na aba PM2P, com vencimento = início + validade.
// negocio_id é único: marcar Ganha de novo atualiza o mesmo contrato, nunca duplica.
export async function criarContratoDaProposta({ negocio, proposta, inicioISO }) {
  const consultor = await getMeuConsultor()
  const d = proposta.dados
  const mensal = Number(proposta.valor_mensal) || 0
  const rent = Number(proposta.resultado_valor) || 0
  const meses = Number(proposta.validade_meses)
  const linha = {
    negocio_id: negocio.id,
    cliente_nome: negocio.cliente?.razao_social || d.cliente,
    modelo: `${d.maquinas} máquina${Number(d.maquinas) === 1 ? '' : 's'}`,
    valor_mensalidade: mensal,
    rentabilidade_valor: rent || null,
    rentabilidade_percentual: mensal > 0 && rent ? Math.round((rent / mensal) * 1000) / 10 : null,
    data_inicio: inicioISO,
    duracao_meses: meses,
    data_vencimento: addMeses(inicioISO, meses),
    status: 'ativo',
    observacoes: `Proposta ${proposta.numero || ''} — ${d.maquinas} máquina(s), ${d.diariasSemana} diária(s)/semana, ${d.tecnicos} técnico(s), ${meses} meses.`.replace(/\s+/g, ' '),
    atualizado_em: new Date().toISOString(),
  }
  const { data, error } = await supabase
    .from('contratos_manutencao')
    .upsert({ ...linha, criado_por: consultor?.id }, { onConflict: 'negocio_id' })
    .select()
    .single()
  if (error) throw error
  await registrarHistorico({
    negocio_id: negocio.id, tipo_evento: 'contrato_pm2p_criado',
    descricao: `Contrato PM2P criado — vence em ${new Date(linha.data_vencimento + 'T00:00:00').toLocaleDateString('pt-BR')}`,
    dados_novos: { contrato_id: data.id, data_inicio: inicioISO, data_vencimento: linha.data_vencimento },
  })
  return data
}

// ---------- Agendamento de visitas PM2P ----------
export async function listarVisitasPm2p() {
  const de = new Date(); de.setDate(de.getDate() - 400)
  const consulta = campos => supabase.from('visitas_pm2p').select(campos).gte('data_hora', de.toISOString()).order('data_hora', { ascending: true })
  // com o status do relatório de visita; se o SQL do relatório ainda não foi rodado, cai para a consulta simples
  let { data, error } = await consulta('*, consultor:consultores(id, nome), relatorio:relatorios_visita(id, nota_pci)')
  if (error) ({ data, error } = await consulta('*, consultor:consultores(id, nome)'))
  if (error) { console.error('Erro ao listar visitas PM2P:', error); throw error }
  return data
}

// Visitas do próprio consultor marcadas para gerar relatório e ainda sem relatório (usado no celular)
export async function listarVisitasPm2pParaRelatorio() {
  const consultor = await getMeuConsultor()
  if (!consultor) return []
  const de = new Date(); de.setDate(de.getDate() - 30)
  const ate = new Date(); ate.setDate(ate.getDate() + 14)
  const { data, error } = await supabase
    .from('visitas_pm2p')
    .select('*, relatorio:relatorios_visita(id)')
    .eq('consultor_id', consultor.id)
    .eq('gerar_relatorio', true)
    .gte('data_hora', de.toISOString())
    .lte('data_hora', ate.toISOString())
    .order('data_hora', { ascending: true })
  if (error) { console.error('Erro ao listar visitas para relatório:', error); return [] }
  return data.filter(v => !(v.relatorio || []).length)
}

export async function criarVisitaPm2p(dados) {
  const consultor = await getMeuConsultor()
  const { data, error } = await supabase
    .from('visitas_pm2p')
    .insert({ ...dados, consultor_id: dados.consultor_id || consultor?.id })
    .select().single()
  if (error) throw error
  return data
}

export async function atualizarVisitaPm2p(id, dados) {
  const { data, error } = await supabase.from('visitas_pm2p').update(dados).eq('id', id).select('id')
  if (error) throw error
  if (!data || data.length === 0) throw new Error('Sem permissão para alterar esta visita.')
}

export async function fecharVisitaPm2p(id, realizada, comentario) {
  await atualizarVisitaPm2p(id, { realizada, comentario_realizacao: comentario, concluida_em: new Date().toISOString() })
}

export async function excluirVisitaPm2p(id) {
  const { data, error } = await supabase.from('visitas_pm2p').delete().eq('id', id).select('id')
  if (error) throw error
  if (!data || data.length === 0) throw new Error('Sem permissão para excluir esta visita.')
}