import { useEffect, useState } from 'react'
import * as XLSX from 'xlsx'
import {
  listarContratosManutencao, importarContratosManutencao, criarContratoManutencao,
  atualizarContratoManutencao, registrarContatoContrato, excluirContratoManutencao, buscarUltimosContatosPipeline,
  marcarContratoFaturado, listarConsultores,
  uploadDocumentoContrato, gerarUrlDocumentoContrato, removerDocumentoContrato,
} from './api'
import { formatarMoeda } from './constants'
import { TEMA } from './theme'
import AgendaPm2p from './AgendaPm2p.jsx'

const DIAS_ALERTA_VENCIMENTO = 60
const DIAS_ALERTA_CONTATO = 45

function PM2PContratos({ euMesmo }) {
  const [contratos, setContratos] = useState([])
  const [contatosPipeline, setContatosPipeline] = useState({})
  const [carregando, setCarregando] = useState(true)
  const [busca, setBusca] = useState('')
  const [ordenacao, setOrdenacao] = useState('az')
  const [filtroFaturado, setFiltroFaturado] = useState('todos')
  const [filtroConsultor, setFiltroConsultor] = useState('todos')
  const [filtroStatus, setFiltroStatus] = useState('todos')
  const [modalNovoAberto, setModalNovoAberto] = useState(false)
  const [contratoSelecionado, setContratoSelecionado] = useState(null)
  const [importando, setImportando] = useState(false)
  const [mensagemImport, setMensagemImport] = useState('')

  async function carregar() {
    setCarregando(true)
    const [c, mapa] = await Promise.all([listarContratosManutencao(), buscarUltimosContatosPipeline()])
    setContratos(c)
    setContatosPipeline(mapa)
    setCarregando(false)
  }

  useEffect(() => { carregar() }, [])

  const ehAdmin = euMesmo?.perfil === 'administrador' || euMesmo?.perfil === 'gestor' || !!euMesmo?.pm2p_ve_tudo
  const ehAnalistaPm2p = euMesmo?.eh_analista_pm2p
  if (euMesmo && !ehAdmin && !ehAnalistaPm2p) {
    return <p style={{ padding: 24, color: TEMA.textoPrincipal }}>Você não tem acesso a essa área.</p>
  }

  // Analista PM2P (não admin/gestor): tela simplificada, só marcar faturado
  if (euMesmo && !ehAdmin && ehAnalistaPm2p) {
    return <MeusContratosPm2p euMesmo={euMesmo} />
  }

  function normalizarChave(s) {
    return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
  }

  function pegarColuna(linha, ...nomesPossiveis) {
    const linhaNormalizada = {}
    Object.keys(linha).forEach(k => { linhaNormalizada[normalizarChave(k)] = linha[k] })
    for (const nome of nomesPossiveis) {
      const valor = linhaNormalizada[normalizarChave(nome)]
      if (valor !== undefined && valor !== null && String(valor).trim() !== '') return valor
    }
    return ''
  }

  // Busca uma coluna que CONTENHA todos os pedaços de palavra pedidos (ex: "rentabilid"
  // acha "rentabilidade" e também "rentabildiade" com erro de digitação) e, se
  // "excluir" for passado, ignora colunas que também contenham esse pedaço.
  function pegarColunaParecida(linha, pedacos, excluir) {
    for (const chave of Object.keys(linha)) {
      const chaveNorm = normalizarChave(chave)
      const bate = pedacos.every(p => chaveNorm.includes(p))
      const excluida = excluir && chaveNorm.includes(excluir)
      if (bate && !excluida) {
        const valor = linha[chave]
        if (valor !== undefined && valor !== null && String(valor).trim() !== '') return valor
      }
    }
    return ''
  }

  function paraNumero(valor) {
    if (valor === '' || valor === null || valor === undefined) return null
    if (typeof valor === 'number') return valor
    const limpo = String(valor).replace('%', '').replace(/\./g, '').replace(',', '.').trim()
    const n = Number(limpo)
    return isNaN(n) ? null : n
  }

  function paraData(valor) {
    if (!valor) return null
    if (typeof valor === 'number') {
      // data serial do Excel
      const data = XLSX.SSF.parse_date_code(valor)
      if (!data) return null
      return `${data.y}-${String(data.m).padStart(2, '0')}-${String(data.d).padStart(2, '0')}`
    }
    // tira espaço e qualquer caractere que não seja número ou barra (ex: "01/09/2026%")
    const texto = String(valor).trim().replace(/[^\d/]/g, '')
    const partesBr = texto.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/)
    if (partesBr) {
      const [, dStr, mStr, aStr] = partesBr
      const d = Number(dStr)
      const m = Number(mStr)
      if (d < 1 || d > 31 || m < 1 || m > 12) return null // data inválida (ex: dia 00) — ignora em vez de quebrar
      const ano = aStr.length === 2 ? `20${aStr}` : aStr
      return `${ano}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    }
    const comoData = new Date(texto)
    if (!isNaN(comoData)) return comoData.toISOString().slice(0, 10)
    return null
  }

  async function handleImportar(e) {
    const arquivo = e.target.files[0]
    if (!arquivo) return
    setImportando(true)
    setMensagemImport('')
    try {
      const buffer = await arquivo.arrayBuffer()
      const workbook = XLSX.read(buffer, { cellDates: false })
      const planilha = workbook.Sheets[workbook.SheetNames[0]]
      const linhas = XLSX.utils.sheet_to_json(planilha)

      const mapeados = linhas.map(l => {
        const valorMensalidade = paraNumero(pegarColuna(l, 'Valor mensalidade', 'Mensalidade', 'Valor')) || 0
        const valorRentabilidade = paraNumero(pegarColunaParecida(l, ['valor', 'rentabil'])) || 0
        return {
          cliente_nome: String(pegarColuna(l, 'Cliente', 'Nome do cliente', 'Razão social') || '').trim(),
          modelo: String(pegarColuna(l, 'Modelo') || '').trim() || null,
          analista: String(pegarColuna(l, 'Analista') || '').trim() || null,
          valor_mensalidade: valorMensalidade,
          data_vencimento: paraData(pegarColuna(l, 'Vencimento', 'Quando vence', 'Data de vencimento', 'Data vencimento')),
          rentabilidade_valor: valorRentabilidade || null,
          rentabilidade_percentual: valorMensalidade > 0 ? Math.round((valorRentabilidade / valorMensalidade) * 1000) / 10 : null,
        }
      }).filter(c => c.cliente_nome)

      if (mapeados.length === 0) {
        setMensagemImport(`Não achei nenhuma linha com cliente preenchido. Colunas encontradas: ${linhas[0] ? Object.keys(linhas[0]).join(', ') : 'nenhuma'}.`)
        return
      }

      await importarContratosManutencao(mapeados)
      setMensagemImport(`${mapeados.length} contrato(s) importado(s) com sucesso.`)
      await carregar()
    } catch (err) {
      console.error(err)
      setMensagemImport('Não deu pra importar: ' + (err.message || 'erro desconhecido'))
    } finally {
      setImportando(false)
      e.target.value = ''
    }
  }

  if (carregando) return <p style={{ padding: 24, color: TEMA.textoPrincipal }}>Carregando...</p>

  const hoje = new Date()
  function diasAte(dataStr) {
    if (!dataStr) return null
    const d = new Date(dataStr + 'T00:00:00')
    return Math.round((d - hoje) / 86400000)
  }
  function diasDesde(dataStr) {
    if (!dataStr) return null
    const d = new Date(dataStr.slice(0, 10) + 'T00:00:00')
    return Math.round((hoje - d) / 86400000)
  }

  function ultimoContatoReal(contrato) {
    const doPipeline = contatosPipeline[contrato.cliente_nome.trim().toLowerCase()]
    return doPipeline || contrato.ultimo_contato_em || null
  }

  function statusVencimento(dias) {
    if (dias === null) return { label: '-', cor: TEMA.textoDiscreto }
    if (dias < 0) return { label: 'Vencido', cor: TEMA.vermelho }
    if (dias <= 90) return { label: 'A vencer', cor: TEMA.ambar }
    return { label: 'Em dia', cor: TEMA.verde }
  }

  let filtrados = contratos.filter(c => !busca || c.cliente_nome.toLowerCase().includes(busca.toLowerCase()))
  if (filtroFaturado === 'faturado') filtrados = filtrados.filter(c => c.faturado)
  if (filtroFaturado === 'nao_faturado') filtrados = filtrados.filter(c => !c.faturado)
  if (filtroConsultor !== 'todos') filtrados = filtrados.filter(c => c.analista_consultor_id === filtroConsultor)
  if (filtroStatus !== 'todos') filtrados = filtrados.filter(c => statusVencimento(diasAte(c.data_vencimento)).label === filtroStatus)
  filtrados = [...filtrados].sort((a, b) => {
    if (ordenacao === 'az') return a.cliente_nome.localeCompare(b.cliente_nome)
    if (ordenacao === 'rentabilidade') return (b.rentabilidade_percentual || 0) - (a.rentabilidade_percentual || 0)
    return 0
  })

  const consultoresComContrato = []
  const idsVistos = new Set()
  contratos.forEach(c => {
    if (c.analista_consultor_id && c.analista_consultor?.nome && !idsVistos.has(c.analista_consultor_id)) {
      idsVistos.add(c.analista_consultor_id)
      consultoresComContrato.push({ id: c.analista_consultor_id, nome: c.analista_consultor.nome })
    }
  })
  consultoresComContrato.sort((a, b) => a.nome.localeCompare(b.nome))
  const ativos = filtrados.filter(c => c.status === 'ativo')
  const totalMensalidade = ativos.reduce((s, c) => s + (c.valor_mensalidade || 0), 0)
  const totalFaturadoPm2p = ativos.filter(c => c.faturado).reduce((s, c) => s + (c.valor_mensalidade || 0), 0)
  const percentualFaturadoPm2p = totalMensalidade > 0 ? (totalFaturadoPm2p / totalMensalidade) * 100 : 0
  const totalRentabilidadeValor = ativos.reduce((s, c) => s + (c.rentabilidade_valor || 0), 0)
  const rentabilidadeMedia = totalMensalidade > 0 ? (totalRentabilidadeValor / totalMensalidade) * 100 : 0
  const vencendoLogo = ativos.filter(c => { const d = diasAte(c.data_vencimento); return d !== null && d <= DIAS_ALERTA_VENCIMENTO && d >= 0 })
  const contatoPendente = ativos.filter(c => { const d = diasDesde(ultimoContatoReal(c)); return d === null || d >= DIAS_ALERTA_CONTATO })

  return (
    <div style={{ padding: 24, color: TEMA.textoPrincipal }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4, flexWrap: 'wrap', gap: 8 }}>
        <p style={{ fontSize: 16, fontWeight: 700, margin: 0 }}>PM2P — Contratos de manutenção</p>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <label style={botaoSecundario}>
            {importando ? 'Importando...' : '⬆ Importar planilha'}
            <input type="file" accept=".xlsx,.xls,.csv" onChange={handleImportar} disabled={importando} style={{ display: 'none' }} />
          </label>
          <button onClick={() => setModalNovoAberto(true)} style={botaoPrimario}>+ Novo contrato</button>
        </div>
      </div>
      {mensagemImport && <p style={{ fontSize: 12, color: TEMA.textoSecundario, margin: '6px 0 0' }}>{mensagemImport}</p>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0,1fr))', gap: 12, margin: '16px 0' }}>
        <CardResumo label="Contratos ativos" valor={ativos.length} />
        <CardResumo label="Total mensalidade" valor={formatarMoeda(totalMensalidade)} />
        <CardResumo label="Rentabilidade média (%)" valor={`${rentabilidadeMedia.toFixed(1)}%`} />
        <CardResumo label="Rentabilidade total (R$)" valor={formatarMoeda(totalRentabilidadeValor)} />
        <CardResumo label="Vencendo em 60 dias" valor={vencendoLogo.length} destaque={vencendoLogo.length > 0 ? TEMA.vermelho : null} />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: 12, marginBottom: 16 }}>
        <CardResumo label="Total a faturar (PM2P)" valor={formatarMoeda(totalMensalidade)} />
        <CardResumo label="Já faturado (PM2P)" valor={formatarMoeda(totalFaturadoPm2p)} destaque={TEMA.verde} />
        <CardResumo label="% faturado" valor={`${percentualFaturadoPm2p.toFixed(1)}%`} destaque={percentualFaturadoPm2p >= 100 ? TEMA.verde : TEMA.ambar} />
      </div>

      <div style={{ marginBottom: 16 }}>
        <Top5Rentaveis contratos={ativos} />
      </div>

      {contatoPendente.length > 0 && (
        <div style={{ background: 'rgba(255,69,69,0.08)', border: `1px solid ${TEMA.vermelho}55`, borderRadius: 10, padding: 12, marginBottom: 16 }}>
          <p style={{ fontSize: 12, fontWeight: 700, color: TEMA.vermelho, margin: 0 }}>
            ⚠ {contatoPendente.length} contrato(s) sem contato há {DIAS_ALERTA_CONTATO}+ dias — vale ligar pra esses clientes.
          </p>
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <input
          placeholder="Buscar por cliente..."
          value={busca}
          onChange={e => setBusca(e.target.value)}
          style={{ ...inputStyle, width: 240 }}
        />
        <select value={ordenacao} onChange={e => setOrdenacao(e.target.value)} style={inputStyle}>
          <option value="az" style={{ color: '#222' }}>Ordenar: A a Z</option>
          <option value="rentabilidade" style={{ color: '#222' }}>Ordenar: Rentabilidade (maior p/ menor)</option>
        </select>
        <select value={filtroFaturado} onChange={e => setFiltroFaturado(e.target.value)} style={inputStyle}>
          <option value="todos" style={{ color: '#222' }}>Todos os contratos</option>
          <option value="faturado" style={{ color: '#222' }}>Só já faturados</option>
          <option value="nao_faturado" style={{ color: '#222' }}>Só não faturados</option>
        </select>
        <select value={filtroStatus} onChange={e => setFiltroStatus(e.target.value)} style={inputStyle}>
          <option value="todos" style={{ color: '#222' }}>Todos os status</option>
          <option value="Vencido" style={{ color: '#222' }}>Vencido</option>
          <option value="A vencer" style={{ color: '#222' }}>A vencer</option>
          <option value="Em dia" style={{ color: '#222' }}>Em dia</option>
        </select>
        <select value={filtroConsultor} onChange={e => setFiltroConsultor(e.target.value)} style={inputStyle}>
          <option value="todos" style={{ color: '#222' }}>Todos os consultores</option>
          {consultoresComContrato.map(c => <option key={c.id} value={c.id} style={{ color: '#222' }}>{c.nome}</option>)}
        </select>
      </div>

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr style={{ textAlign: 'left', color: TEMA.textoSecundario, borderBottom: `1px solid ${TEMA.linhaInterna}` }}>
              <th style={thStyle}>Cliente</th>
              <th style={thStyle}>Mensalidade</th>
              <th style={thStyle}>Modelo</th>
              <th style={thStyle}>Analista responsável</th>
              <th style={thStyle}>Já faturado</th>
              <th style={thStyle}>Valor rentabilidade</th>
              <th style={thStyle}>Vencimento</th>
              <th style={thStyle}>% rentabilidade</th>
              <th style={thStyle}>Último contato</th>
              <th style={thStyle}>Status</th>
              <th style={thStyle}>Documentos</th>
            </tr>
          </thead>
          <tbody>
            {filtrados.map(c => {
              const diasVenc = diasAte(c.data_vencimento)
              const contatoReal = ultimoContatoReal(c)
              const diasContato = diasDesde(contatoReal)
              const vencendoLogoLinha = diasVenc !== null && diasVenc <= DIAS_ALERTA_VENCIMENTO
              const contatoAtrasado = diasContato === null || diasContato >= DIAS_ALERTA_CONTATO
              const statusCalc = statusVencimento(diasVenc)
              return (
                <tr
                  key={c.id}
                  onClick={() => setContratoSelecionado(c)}
                  style={{ borderBottom: `1px solid ${TEMA.linhaInterna}`, cursor: 'pointer' }}
                >
                  <td style={tdStyle}>{c.cliente_nome}</td>
                  <td style={tdStyle}>{formatarMoeda(c.valor_mensalidade)}</td>
                  <td style={tdStyle}>{c.modelo || '-'}</td>
                  <td style={tdStyle}>{c.analista_consultor?.nome || c.analista || '-'}</td>
                  <td style={tdStyle} onClick={e => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={!!c.faturado}
                      onChange={async e => {
                        await marcarContratoFaturado(c.id, e.target.checked)
                        carregar()
                      }}
                      style={{ width: 18, height: 18, cursor: 'pointer' }}
                    />
                  </td>
                  <td style={tdStyle}>{c.rentabilidade_valor ? formatarMoeda(c.rentabilidade_valor) : '-'}</td>
                  <td style={{ ...tdStyle, color: vencendoLogoLinha ? TEMA.vermelho : TEMA.textoPrincipal, fontWeight: vencendoLogoLinha ? 700 : 400 }}>
                    {c.data_vencimento ? new Date(c.data_vencimento + 'T00:00:00').toLocaleDateString('pt-BR') : '-'}
                    {vencendoLogoLinha && ` (${diasVenc}d)`}
                  </td>
                  <td style={tdStyle}>{c.rentabilidade_percentual !== null ? `${c.rentabilidade_percentual}%` : '-'}</td>
                  <td style={{ ...tdStyle, color: contatoAtrasado ? TEMA.vermelho : TEMA.textoPrincipal, fontWeight: contatoAtrasado ? 700 : 400 }}>
                    {contatoReal ? new Date(contatoReal.slice(0, 10) + 'T00:00:00').toLocaleDateString('pt-BR') : 'Nunca'}
                  </td>
                  <td style={{ ...tdStyle, color: statusCalc.cor, fontWeight: 700 }}>{statusCalc.label}</td>
                  <td style={{ ...tdStyle, color: (c.documentos || []).length ? TEMA.laranjaLuminoso : TEMA.textoDiscreto, fontWeight: 600 }}>
                    {(c.documentos || []).length ? `📎 ${(c.documentos || []).length}` : '-'}
                  </td>
                </tr>
              )
            })}
            {filtrados.length === 0 && (
              <tr><td colSpan={11} style={{ ...tdStyle, color: TEMA.textoDiscreto }}>Nenhum contrato encontrado.</td></tr>
            )}
          </tbody>
          {filtrados.length > 0 && (
            <tfoot>
              <tr style={{ borderTop: `2px solid ${TEMA.linhaInterna}`, fontWeight: 700 }}>
                <td style={tdStyle}>Total ({ativos.length} ativos)</td>
                <td style={tdStyle}>{formatarMoeda(totalMensalidade)}</td>
                <td style={tdStyle} colSpan={3}></td>
                <td style={tdStyle}>{formatarMoeda(totalRentabilidadeValor)}</td>
                <td style={tdStyle}></td>
                <td style={tdStyle}>{rentabilidadeMedia.toFixed(1)}% (média)</td>
                <td style={tdStyle} colSpan={3}></td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {modalNovoAberto && (
        <ModalContrato onFechar={() => setModalNovoAberto(false)} onSalvo={() => { setModalNovoAberto(false); carregar() }} />
      )}

      {contratoSelecionado && (
        <ModalContrato
          contrato={contratoSelecionado}
          onFechar={() => setContratoSelecionado(null)}
          onMudou={carregar}
          onSalvo={() => { setContratoSelecionado(null); carregar() }}
        />
      )}
    </div>
  )
}

function Top5Rentaveis({ contratos }) {
  const top5 = [...contratos]
    .filter(c => c.rentabilidade_percentual !== null && c.rentabilidade_percentual !== undefined)
    .sort((a, b) => b.rentabilidade_percentual - a.rentabilidade_percentual)
    .slice(0, 5)

  if (top5.length === 0) return null

  return (
    <div style={{ background: TEMA.card, border: `1px solid ${TEMA.borda}`, borderRadius: 10, padding: 16 }}>
      <p style={{ fontSize: 14, fontWeight: 600, margin: '0 0 10px', color: TEMA.textoPrincipal }}>
        Top 5 contratos mais rentáveis (por % de rentabilidade)
      </p>
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {top5.map((c, i) => (
          <div
            key={c.id}
            style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 0',
              borderBottom: i < top5.length - 1 ? `1px solid ${TEMA.linhaInterna}` : 'none',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <span style={{ fontSize: 11, color: TEMA.textoDiscreto, width: 14 }}>{i + 1}</span>
              <span style={{ fontSize: 13, fontWeight: 600, color: TEMA.textoPrincipal }}>{c.cliente_nome}</span>
            </div>
            <div style={{ textAlign: 'right', flexShrink: 0 }}>
              <span style={{ fontSize: 14, fontWeight: 700, color: TEMA.verde }}>{c.rentabilidade_percentual}%</span>
              <span style={{ fontSize: 11, color: TEMA.textoSecundario, marginLeft: 6 }}>
                ({formatarMoeda(c.rentabilidade_valor || 0)})
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function MeusContratosPm2p({ euMesmo }) {
  const [contratos, setContratos] = useState([])
  const [carregando, setCarregando] = useState(true)
  const [contratoSelecionado, setContratoSelecionado] = useState(null)

  async function carregar() {
    setCarregando(true)
    setContratos(await listarContratosManutencao()) // RLS já traz só os do próprio analista
    setCarregando(false)
  }

  useEffect(() => { carregar() }, [])

  if (carregando) return <p style={{ padding: 24, color: TEMA.textoPrincipal }}>Carregando...</p>

  const ativos = contratos.filter(c => c.status === 'ativo')
  const totalMensalidade = ativos.reduce((s, c) => s + (c.valor_mensalidade || 0), 0)
  const totalFaturado = ativos.filter(c => c.faturado).reduce((s, c) => s + (c.valor_mensalidade || 0), 0)
  const percentual = totalMensalidade > 0 ? (totalFaturado / totalMensalidade) * 100 : 0

  return (
    <div style={{ padding: 24, color: TEMA.textoPrincipal }}>
      <p style={{ fontSize: 16, fontWeight: 700, margin: '0 0 4px' }}>PM2P — Meus contratos</p>
      <p style={{ fontSize: 12, color: TEMA.textoSecundario, margin: '0 0 16px' }}>{euMesmo?.nome}</p>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: 12, marginBottom: 20 }}>
        <CardResumo label="Total a faturar" valor={formatarMoeda(totalMensalidade)} />
        <CardResumo label="Já faturado" valor={formatarMoeda(totalFaturado)} destaque={TEMA.verde} />
        <CardResumo label="% faturado" valor={`${percentual.toFixed(1)}%`} destaque={percentual >= 100 ? TEMA.verde : TEMA.ambar} />
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {ativos.map(c => (
          <div
            key={c.id}
            style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12,
              background: TEMA.card, border: `1px solid ${TEMA.borda}`, borderRadius: 10, padding: 14,
            }}
          >
            <div onClick={() => setContratoSelecionado(c)} style={{ cursor: 'pointer', flex: 1 }}>
              <p style={{ margin: 0, fontWeight: 700, fontSize: 14 }}>{c.cliente_nome}</p>
              <p style={{ margin: '2px 0 0', fontSize: 12, color: TEMA.textoSecundario }}>{formatarMoeda(c.valor_mensalidade)} / mês · toque pra editar</p>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
              <span style={{ fontSize: 12, color: c.faturado ? TEMA.verde : TEMA.textoSecundario, fontWeight: 600 }}>
                {c.faturado ? 'Faturado ✓' : 'Marcar como faturado'}
              </span>
              <input
                type="checkbox"
                checked={!!c.faturado}
                onChange={async e => { await marcarContratoFaturado(c.id, e.target.checked); carregar() }}
                style={{ width: 20, height: 20, cursor: 'pointer' }}
              />
            </label>
          </div>
        ))}
        {ativos.length === 0 && <p style={{ color: TEMA.textoDiscreto, fontSize: 13 }}>Nenhum contrato PM2P atribuído a você ainda.</p>}
      </div>

      {contratoSelecionado && (
        <ModalContrato
          contrato={contratoSelecionado}
          ehAdmin={false}
          onFechar={() => setContratoSelecionado(null)}
          onMudou={carregar}
          onSalvo={() => { setContratoSelecionado(null); carregar() }}
        />
      )}
    </div>
  )
}

function ModalContrato({ contrato, onFechar, onSalvo, onMudou, ehAdmin = true }) {
  const [clienteNome, setClienteNome] = useState(contrato?.cliente_nome || '')
  const [modelo, setModelo] = useState(contrato?.modelo || '')
  const [analistaConsultorId, setAnalistaConsultorId] = useState(contrato?.analista_consultor_id || '')
  const [consultores, setConsultores] = useState([])
  const [valorMensalidade, setValorMensalidade] = useState(contrato?.valor_mensalidade ?? '')
  const [rentabilidadeValor, setRentabilidadeValor] = useState(contrato?.rentabilidade_valor ?? '')
  const rentabilidadeCalculada = valorMensalidade > 0 && rentabilidadeValor !== ''
    ? Math.round((Number(rentabilidadeValor) / Number(valorMensalidade)) * 1000) / 10
    : null
  const [dataVencimento, setDataVencimento] = useState(contrato?.data_vencimento || '')
  const [status, setStatus] = useState(contrato?.status || 'ativo')
  const [observacoes, setObservacoes] = useState(contrato?.observacoes || '')
  const [salvando, setSalvando] = useState(false)
  const [documentos, setDocumentos] = useState(contrato?.documentos || [])
  const [enviandoDoc, setEnviandoDoc] = useState(false)
  const [erroDoc, setErroDoc] = useState('')

  async function enviarDocumentos(e) {
    const arquivos = Array.from(e.target.files || [])
    e.target.value = ''
    if (!arquivos.length || !contrato) return
    setEnviandoDoc(true); setErroDoc('')
    try {
      let lista = [...documentos]
      for (const arq of arquivos) {
        if (arq.size > 20 * 1024 * 1024) { setErroDoc(`"${arq.name}" passa de 20 MB.`); continue }
        lista.push(await uploadDocumentoContrato(contrato.id, arq))
      }
      await atualizarContratoManutencao(contrato.id, { documentos: lista })
      setDocumentos(lista)
      onMudou && onMudou()
    } catch (err) {
      setErroDoc('Não deu pra enviar: ' + (err.message || err))
    } finally {
      setEnviandoDoc(false)
    }
  }

  async function abrirDocumento(doc) {
    try { window.open(await gerarUrlDocumentoContrato(doc.caminho), '_blank') }
    catch (err) { setErroDoc('Não deu pra abrir: ' + (err.message || err)) }
  }

  async function apagarDocumento(doc) {
    if (!window.confirm(`Remover "${doc.nome}"?`)) return
    try {
      await removerDocumentoContrato(doc.caminho)
      const lista = documentos.filter(d => d.caminho !== doc.caminho)
      await atualizarContratoManutencao(contrato.id, { documentos: lista })
      setDocumentos(lista)
      onMudou && onMudou()
    } catch (err) { setErroDoc('Não deu pra remover: ' + (err.message || err)) }
  }

  useEffect(() => { listarConsultores().then(setConsultores) }, [])

  async function salvar(e) {
    e.preventDefault()
    setSalvando(true)
    try {
      const dados = {
        cliente_nome: clienteNome,
        modelo: modelo || null,
        analista: analistaConsultorId ? consultores.find(c => c.id === analistaConsultorId)?.nome || null : null,
        analista_consultor_id: analistaConsultorId || null,
        valor_mensalidade: valorMensalidade ? Number(valorMensalidade) : 0,
        rentabilidade_percentual: rentabilidadeCalculada,
        rentabilidade_valor: rentabilidadeValor !== '' ? Number(rentabilidadeValor) : null,
        data_vencimento: dataVencimento || null,
        status,
        observacoes: observacoes || null,
      }
      if (contrato) await atualizarContratoManutencao(contrato.id, dados)
      else await criarContratoManutencao(dados)
      onSalvo()
    } finally {
      setSalvando(false)
    }
  }

  async function marcarContatoAgora() {
    setSalvando(true)
    try {
      await registrarContatoContrato(contrato.id)
      onSalvo()
    } finally {
      setSalvando(false)
    }
  }

  async function excluir() {
    setSalvando(true)
    try {
      await excluirContratoManutencao(contrato.id)
      onSalvo()
    } finally {
      setSalvando(false)
    }
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 70, padding: 16 }}>
      <form onSubmit={salvar} style={{ background: '#fff', borderRadius: 12, padding: 24, width: 420, maxHeight: '90vh', overflowY: 'auto', color: '#222' }}>
        <h2 style={{ fontSize: 16, margin: '0 0 16px' }}>{contrato ? 'Editar contrato' : 'Novo contrato'}</h2>
        <Campo label="Cliente"><input required value={clienteNome} onChange={e => setClienteNome(e.target.value)} style={inputStyleModal} /></Campo>
        <div style={{ display: 'flex', gap: 8 }}>
          <Campo label="Modelo" style={{ flex: 1 }}><input value={modelo} onChange={e => setModelo(e.target.value)} style={inputStyleModal} /></Campo>
          <Campo label="Analista responsável" style={{ flex: 1 }}>
            {ehAdmin ? (
              <select value={analistaConsultorId} onChange={e => setAnalistaConsultorId(e.target.value)} style={inputStyleModal}>
                <option value="">-</option>
                {consultores.map(c => <option key={c.id} value={c.id}>{c.nome}</option>)}
              </select>
            ) : (
              <div style={{ ...inputStyleModal, background: '#f2f2f2', color: '#555', display: 'flex', alignItems: 'center' }}>
                {contrato?.analista_consultor?.nome || contrato?.analista || '-'}
              </div>
            )}
          </Campo>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <Campo label="Valor mensalidade (R$)" style={{ flex: 1 }}><input type="number" step="0.01" value={valorMensalidade} onChange={e => setValorMensalidade(e.target.value)} style={inputStyleModal} /></Campo>
          <Campo label="Rentabilidade (%) — calculada" style={{ flex: 1 }}>
            <div style={{ ...inputStyleModal, background: '#f2f2f2', color: '#555', display: 'flex', alignItems: 'center' }}>
              {rentabilidadeCalculada !== null ? `${rentabilidadeCalculada}%` : '-'}
            </div>
          </Campo>
          <Campo label="Rentabilidade (R$)" style={{ flex: 1 }}><input type="number" step="0.01" value={rentabilidadeValor} onChange={e => setRentabilidadeValor(e.target.value)} style={inputStyleModal} /></Campo>
        </div>
        <Campo label="Vencimento"><input type="date" value={dataVencimento} onChange={e => setDataVencimento(e.target.value)} style={inputStyleModal} /></Campo>
        <Campo label="Status">
          <select value={status} onChange={e => setStatus(e.target.value)} style={inputStyleModal}>
            <option value="ativo">Ativo</option>
            <option value="renovado">Renovado</option>
            <option value="cancelado">Cancelado</option>
          </select>
        </Campo>
        <Campo label="Observações"><textarea rows={2} value={observacoes} onChange={e => setObservacoes(e.target.value)} style={{ ...inputStyleModal, resize: 'vertical' }} /></Campo>

        <Campo label="Documentos do contrato">
          {contrato ? (
            <div>
              {documentos.map(d => (
                <div key={d.caminho} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderBottom: '1px solid #eee', fontSize: 13 }}>
                  <span onClick={() => abrirDocumento(d)} style={{ flex: 1, cursor: 'pointer', color: '#0b5cad', textDecoration: 'underline', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>📎 {d.nome}</span>
                  <button type="button" onClick={() => apagarDocumento(d)} style={{ background: 'none', border: 'none', color: '#a32d2d', cursor: 'pointer', fontSize: 12 }}>remover</button>
                </div>
              ))}
              {documentos.length === 0 && <p style={{ fontSize: 12, color: '#777', margin: '0 0 6px' }}>Nenhum documento anexado.</p>}
              <label style={{ display: 'inline-block', marginTop: 8, padding: '8px 12px', background: '#eee', borderRadius: 8, fontSize: 13, cursor: enviandoDoc ? 'wait' : 'pointer' }}>
                {enviandoDoc ? 'Enviando...' : '+ Anexar documento'}
                <input type="file" multiple disabled={enviandoDoc} onChange={enviarDocumentos} accept=".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg" style={{ display: 'none' }} />
              </label>
              {erroDoc && <p style={{ fontSize: 12, color: '#a32d2d', margin: '6px 0 0' }}>{erroDoc}</p>}
            </div>
          ) : <p style={{ fontSize: 12, color: '#777', margin: 0 }}>Salve o contrato primeiro, depois anexe os documentos.</p>}
        </Campo>

        {contrato && (
          <p style={{ fontSize: 11, color: '#777', margin: '0 0 10px' }}>
            Último contato manual: {contrato.ultimo_contato_em ? new Date(contrato.ultimo_contato_em + 'T00:00:00').toLocaleDateString('pt-BR') : 'Nunca'} — a tabela mostra a visita do pipeline quando tiver uma mais recente.
          </p>
        )}

        <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
          {contrato && (
            <button type="button" onClick={marcarContatoAgora} disabled={salvando} style={{ ...botaoModal, background: '#3b6d11', color: '#fff' }}>
              Registrar contato hoje
            </button>
          )}
          <button type="button" onClick={onFechar} style={{ ...botaoModal, background: '#eee', color: '#333' }}>Cancelar</button>
          <button type="submit" disabled={salvando} style={{ ...botaoModal, background: '#F77E01', color: '#fff' }}>
            {salvando ? 'Salvando...' : 'Salvar'}
          </button>
          {contrato && ehAdmin && (
            <button type="button" onClick={excluir} disabled={salvando} style={{ ...botaoModal, background: 'none', color: '#a32d2d', border: '1px solid #eee' }}>
              Excluir
            </button>
          )}
        </div>
      </form>
    </div>
  )
}

function Campo({ label, children, style }) {
  return (
    <div style={{ marginBottom: 10, ...style }}>
      <label style={{ fontSize: 12, color: '#666', display: 'block', marginBottom: 4 }}>{label}</label>
      {children}
    </div>
  )
}

function CardResumo({ label, valor, destaque }) {
  return (
    <div style={{ background: TEMA.card, border: `1px solid ${TEMA.borda}`, borderRadius: 10, padding: 14 }}>
      <p style={{ fontSize: 11, color: TEMA.textoSecundario, margin: '0 0 6px', textTransform: 'uppercase', fontWeight: 600 }}>{label}</p>
      <p style={{ fontSize: 22, fontWeight: 700, margin: 0, color: destaque || TEMA.textoPrincipal }}>{valor}</p>
    </div>
  )
}

const thStyle = { padding: '8px 10px' }
const tdStyle = { padding: '8px 10px' }

const inputStyle = {
  padding: '8px 10px', borderRadius: 8, border: `1px solid ${TEMA.linhaInterna}`, fontSize: 13,
  background: 'rgba(255,255,255,0.03)', color: TEMA.textoPrincipal,
}

const inputStyleModal = {
  width: '100%', padding: 8, borderRadius: 6, border: '1px solid #ddd', boxSizing: 'border-box', fontSize: 13,
}

const botaoPrimario = {
  background: '#F77E01', color: '#fff', border: 'none', borderRadius: 8, padding: '9px 16px', fontSize: 13, fontWeight: 700, cursor: 'pointer',
}

const botaoSecundario = {
  background: 'rgba(255,255,255,0.06)', color: TEMA.textoPrincipal, border: `1px solid ${TEMA.linhaInterna}`,
  borderRadius: 8, padding: '9px 16px', fontSize: 13, fontWeight: 600, cursor: 'pointer', display: 'inline-flex', alignItems: 'center',
}

const botaoModal = {
  flex: 1, padding: 10, border: 'none', borderRadius: 6, fontWeight: 600, cursor: 'pointer', fontSize: 13,
}

// Aba PM2P: Contratos | Agendamento de visitas
export default function PM2P({ euMesmo }) {
  const [sub, setSub] = useState('contratos')
  return (
    <div>
      <div style={{ display: 'flex', gap: 6, padding: '16px 24px 0' }}>
        {[['contratos', '📄 Contratos'], ['visitas', '📅 Agendamento de visitas']].map(([k, l]) => (
          <button key={k} onClick={() => setSub(k)} style={{
            padding: '8px 16px', borderRadius: 20, fontSize: 13, fontWeight: 700, cursor: 'pointer',
            border: `1px solid ${sub === k ? TEMA.laranja : TEMA.borda}`,
            background: sub === k ? 'rgba(255,121,0,.18)' : 'transparent',
            color: sub === k ? TEMA.laranjaLuminoso : TEMA.textoSecundario,
          }}>{l}</button>
        ))}
      </div>
      {sub === 'contratos' ? <PM2PContratos euMesmo={euMesmo} /> : <AgendaPm2p euMesmo={euMesmo} />}
    </div>
  )
}