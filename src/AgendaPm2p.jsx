import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  listarVisitasPm2p, criarVisitaPm2p, atualizarVisitaPm2p, fecharVisitaPm2p, excluirVisitaPm2p,
  listarConsultores, listarContratosManutencao,
} from './api'
import { formatarTelefoneInput, paraISOLocal } from './constants'
import { TEMA } from './theme'

// Assuntos e cores neon (pedido: PM2P laranja, Telemetria azul, Segurança vermelho, Bateria verde, Relacionamento lilás, Renovação azul claro)
export const ASSUNTOS = [
  { key: 'pm2p', label: 'PM2P', cor: '#FF8A00' },
  { key: 'telemetria', label: 'Telemetria', cor: '#2D6BFF' },
  { key: 'itens_seguranca', label: 'Itens segurança', cor: '#FF2D55' },
  { key: 'bateria', label: 'Bateria', cor: '#39FF14' },
  { key: 'relacionamento', label: 'Relacionamento', cor: '#C77DFF' },
  { key: 'renovacao', label: 'Renovação', cor: '#4DE1FF' },
  { key: 'outros', label: 'Outros', cor: '#A3B1C6' },
]
const ASSUNTO = Object.fromEntries(ASSUNTOS.map(a => [a.key, a]))
const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro']
const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']

const chaveDia = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const hora = iso => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
const paraInputLocal = iso => {
  const d = new Date(iso); const p = x => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
// pendente de fechamento = já passou do horário e ninguém informou se foi realizada
const pendente = v => v.realizada === null && new Date(v.data_hora) <= new Date()

// Lista oficial de municípios do Rio Grande do Sul (IBGE), guardada no navegador depois da primeira busca. "Gravataí/RS"
let municipiosEmMemoria = null
async function carregarMunicipios() {
  if (municipiosEmMemoria) return municipiosEmMemoria
  try {
    const salvo = JSON.parse(localStorage.getItem('municipios_rs_v1') || 'null')
    if (Array.isArray(salvo) && salvo.length > 400) return (municipiosEmMemoria = salvo)
  } catch { /* sem cache, segue */ }
  const resp = await fetch('https://servicodados.ibge.gov.br/api/v1/localidades/estados/43/municipios?orderBy=nome')
  if (!resp.ok) throw new Error('IBGE indisponível')
  const dados = await resp.json()
  const lista = dados.map(m => {
    return `${m.nome}/RS`
  })
  municipiosEmMemoria = lista
  try { localStorage.setItem('municipios_rs_v1', JSON.stringify(lista)) } catch { /* sem espaço, tudo bem */ }
  return lista
}
const semAcento = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()

function useCompacto() {
  const [c, setC] = useState(() => typeof window !== 'undefined' && window.innerWidth < 760)
  useEffect(() => {
    const f = () => setC(window.innerWidth < 760)
    window.addEventListener('resize', f)
    return () => window.removeEventListener('resize', f)
  }, [])
  return c
}

const CSS = `
@keyframes pm2pFade { from { opacity: 0; transform: translateY(8px) } to { opacity: 1; transform: none } }
@keyframes pm2pPulse { 0%,100% { box-shadow: 0 0 0 0 rgba(255,176,32,.55) } 50% { box-shadow: 0 0 0 7px rgba(255,176,32,0) } }
@keyframes pm2pHoje { 0%,100% { box-shadow: inset 0 0 0 1px rgba(255,138,0,.9), 0 0 10px rgba(255,138,0,.35) } 50% { box-shadow: inset 0 0 0 1px rgba(255,138,0,.5), 0 0 18px rgba(255,138,0,.6) } }
@keyframes pm2pBarra { from { width: 0 } }
.pm2p-fade { animation: pm2pFade .35s ease both }
.pm2p-dia { transition: transform .15s ease, background .15s ease }
.pm2p-dia:hover { transform: translateY(-2px); background: rgba(56,189,248,.12) !important }
.pm2p-chip { transition: transform .12s ease, filter .12s ease }
.pm2p-chip:hover { transform: scale(1.04); filter: brightness(1.25) }
.pm2p-btn { transition: transform .12s ease, filter .12s ease }
.pm2p-btn:hover { transform: translateY(-1px); filter: brightness(1.12) }
`

export default function AgendaPm2p({ euMesmo }) {
  const compacto = useCompacto()
  const verTodas = euMesmo?.perfil === 'administrador' || euMesmo?.perfil === 'gestor' || !!euMesmo?.pm2p_ve_tudo
  const [visitas, setVisitas] = useState([])
  const [consultores, setConsultores] = useState([])
  const [carregando, setCarregando] = useState(true)
  const [erro, setErro] = useState('')
  const [aba, setAba] = useState('calendario')
  const [mes, setMes] = useState(() => { const h = new Date(); return new Date(h.getFullYear(), h.getMonth(), 1) })
  const [diaSel, setDiaSel] = useState(() => chaveDia(new Date()))
  // quem usa o PM2P (ex.: Guilherme) já abre só com a própria agenda; administrador/gestor abrem com todos
  const [filtroConsultor, setFiltroConsultor] = useState(() => (euMesmo?.id && euMesmo.perfil !== 'administrador' && euMesmo.perfil !== 'gestor' ? euMesmo.id : 'todos'))
  const [ocultos, setOcultos] = useState([]) // assuntos escondidos pela legenda
  const [editando, setEditando] = useState(null) // visita | {novo:true, dia}
  const [fechando, setFechando] = useState(null)

  async function carregar() {
    try {
      setErro('')
      setVisitas(await listarVisitasPm2p())
    } catch (e) {
      setErro('Não deu pra carregar as visitas: ' + (e.message || 'erro desconhecido') + '. Confira se o SQL agendamento-visitas-pm2p.sql foi rodado.')
    } finally { setCarregando(false) }
  }
  useEffect(() => { carregar() }, [])
  useEffect(() => { if (verTodas) listarConsultores().then(setConsultores) }, [verTodas])

  const visiveis = useMemo(() => visitas.filter(v =>
    !ocultos.includes(v.assunto) && (filtroConsultor === 'todos' || v.consultor_id === filtroConsultor)
  ), [visitas, ocultos, filtroConsultor])

  // visitas para fechar: as minhas (ou, para quem vê tudo, as do filtro)
  const paraFechar = useMemo(() => visitas.filter(v =>
    pendente(v) && (filtroConsultor === 'todos' ? (verTodas || v.consultor_id === euMesmo?.id) : v.consultor_id === filtroConsultor)
  ), [visitas, filtroConsultor, verTodas, euMesmo])

  const porDia = useMemo(() => {
    const m = {}
    visiveis.forEach(v => { (m[chaveDia(new Date(v.data_hora))] ||= []).push(v) })
    return m
  }, [visiveis])

  const celulas = useMemo(() => {
    const primeiro = new Date(mes.getFullYear(), mes.getMonth(), 1)
    const inicio = new Date(primeiro); inicio.setDate(1 - primeiro.getDay())
    return Array.from({ length: 42 }, (_, i) => { const d = new Date(inicio); d.setDate(inicio.getDate() + i); return d })
  }, [mes])

  const hojeKey = chaveDia(new Date())
  const visitasDoDia = (porDia[diaSel] || []).slice().sort((a, b) => new Date(a.data_hora) - new Date(b.data_hora))

  if (euMesmo && !verTodas && !euMesmo.eh_analista_pm2p) return <p style={{ padding: 24, color: TEMA.textoPrincipal }}>A agenda é usada pela equipe PM2P.</p>

  return (
    <div style={{ padding: compacto ? 12 : 24, color: TEMA.textoPrincipal }}>
      <style>{CSS}</style>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        <div>
          <p style={{ fontSize: 16, fontWeight: 700, margin: 0 }}>Agenda</p>
          <p style={{ fontSize: 12, color: TEMA.textoSecundario, margin: '2px 0 0' }}>Monte sua agenda e, no fim do dia, informe se a visita aconteceu.</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {verTodas && (
            <select value={filtroConsultor} onChange={e => setFiltroConsultor(e.target.value)} style={selectStyle}>
              <option value="todos">Todos os consultores</option>
              {consultores.map(c => <option key={c.id} value={c.id}>{c.nome}</option>)}
            </select>
          )}
          <button className="pm2p-btn" onClick={() => setEditando({ novo: true, dia: diaSel })} style={botaoLaranja}>＋ Agendar visita</button>
        </div>
      </div>

      {erro && <p style={{ color: TEMA.vermelho, fontSize: 13 }}>{erro}</p>}

      {paraFechar.length > 0 && (
        <div className="pm2p-fade" style={{ background: 'rgba(255,176,32,.12)', border: `1px solid ${TEMA.ambar}`, borderRadius: 10, padding: '10px 14px', marginBottom: 14, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', animation: 'pm2pPulse 2s infinite' }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: TEMA.ambar }}>⏰ {paraFechar.length} visita(s) aguardando fechamento</span>
          <span style={{ fontSize: 12, color: TEMA.textoSecundario, flex: 1 }}>Informe se foi realizada e deixe um comentário.</span>
          <button className="pm2p-btn" onClick={() => setFechando(paraFechar[0])} style={{ ...botaoLaranja, background: TEMA.ambar, color: '#1a1200' }}>Fechar agora</button>
        </div>
      )}

      <div style={{ display: 'flex', gap: 6, marginBottom: 14 }}>
        {[['calendario', '📅 Calendário'], ['aderencia', '📊 Aderência']].map(([k, l]) => (
          <button key={k} onClick={() => setAba(k)} className="pm2p-btn" style={{
            padding: '7px 14px', borderRadius: 20, fontSize: 13, fontWeight: 700, cursor: 'pointer',
            border: `1px solid ${aba === k ? TEMA.laranja : TEMA.borda}`,
            background: aba === k ? 'rgba(255,121,0,.18)' : 'transparent', color: aba === k ? TEMA.laranjaLuminoso : TEMA.textoSecundario,
          }}>{l}</button>
        ))}
      </div>

      {carregando ? <p>Carregando...</p> : aba === 'calendario' ? (
        <>
          {/* Legenda clicável */}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
            {ASSUNTOS.map(a => {
              const off = ocultos.includes(a.key)
              return (
                <button key={a.key} className="pm2p-chip" onClick={() => setOcultos(off ? ocultos.filter(x => x !== a.key) : [...ocultos, a.key])}
                  title="Clique para mostrar/esconder"
                  style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 14, fontSize: 12, cursor: 'pointer', background: 'transparent', color: off ? TEMA.textoDiscreto : TEMA.textoPrincipal, border: `1px solid ${off ? TEMA.linhaInterna : a.cor}`, opacity: off ? 0.5 : 1 }}>
                  <span style={{ width: 9, height: 9, borderRadius: '50%', background: a.cor, boxShadow: off ? 'none' : `0 0 8px ${a.cor}` }} />{a.label}
                </button>
              )
            })}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: compacto ? 'minmax(0, 1fr)' : 'minmax(0, 2fr) minmax(260px, 1fr)', gap: 16, alignItems: 'start' }}>
            <div style={{ background: TEMA.card, border: `1px solid ${TEMA.borda}`, borderRadius: 12, padding: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <button className="pm2p-btn" onClick={() => setMes(new Date(mes.getFullYear(), mes.getMonth() - 1, 1))} style={navBtn}>‹</button>
                <div style={{ textAlign: 'center' }}>
                  <p style={{ margin: 0, fontWeight: 800, fontSize: 16 }}>{MESES[mes.getMonth()]} {mes.getFullYear()}</p>
                  <button onClick={() => { const h = new Date(); setMes(new Date(h.getFullYear(), h.getMonth(), 1)); setDiaSel(hojeKey) }} style={{ background: 'none', border: 'none', color: TEMA.azulAnalitico, fontSize: 11, cursor: 'pointer' }}>ir para hoje</button>
                </div>
                <button className="pm2p-btn" onClick={() => setMes(new Date(mes.getFullYear(), mes.getMonth() + 1, 1))} style={navBtn}>›</button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0,1fr))', gap: 4 }}>
                {DIAS.map(d => <div key={d} style={{ fontSize: 11, color: TEMA.textoSecundario, textAlign: 'center', padding: 4 }}>{d}</div>)}
                {celulas.map(d => {
                  const k = chaveDia(d); const lista = porDia[k] || []
                  const fora = d.getMonth() !== mes.getMonth()
                  const sel = k === diaSel; const ehHoje = k === hojeKey
                  return (
                    <div key={k} className="pm2p-dia" onClick={() => setDiaSel(k)} style={{
                      minHeight: compacto ? 50 : 84, padding: compacto ? 2 : 4, borderRadius: 8, cursor: 'pointer', overflow: 'hidden',
                      background: sel ? 'rgba(56,189,248,.16)' : 'rgba(255,255,255,.03)',
                      border: `1px solid ${sel ? TEMA.azulAnalitico : TEMA.linhaInterna}`, opacity: fora ? 0.4 : 1,
                      animation: ehHoje ? 'pm2pHoje 2.4s infinite' : undefined,
                    }}>
                      <div style={{ fontSize: 12, fontWeight: ehHoje ? 800 : 500, color: ehHoje ? TEMA.laranjaLuminoso : TEMA.textoPrincipal, marginBottom: 2 }}>{d.getDate()}</div>
                      {compacto ? (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3, justifyContent: 'center' }}>
                          {lista.slice(0, 6).map(v => <span key={v.id} style={{ width: 8, height: 8, borderRadius: '50%', background: ASSUNTO[v.assunto].cor, boxShadow: `0 0 6px ${ASSUNTO[v.assunto].cor}`, opacity: v.realizada === false ? 0.4 : 1 }} />)}
                        </div>
                      ) : lista.slice(0, 3).map(v => {
                        const a = ASSUNTO[v.assunto]
                        return (
                          <div key={v.id} className="pm2p-chip" title={`${hora(v.data_hora)} · ${v.cliente_nome} (${a.label})`}
                            style={{ fontSize: 10, lineHeight: '14px', marginBottom: 2, padding: '0 4px', borderRadius: 4, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: '#fff', fontWeight: 600,
                              background: `${a.cor}33`, borderLeft: `3px solid ${a.cor}`, boxShadow: `0 0 6px ${a.cor}66`, opacity: v.realizada === false ? 0.45 : 1, textDecoration: v.realizada === false ? 'line-through' : 'none' }}>
                            {v.realizada === true ? '✓ ' : ''}{hora(v.data_hora)} {v.cliente_nome}
                          </div>
                        )
                      })}
                      {!compacto && lista.length > 3 && <div style={{ fontSize: 10, color: TEMA.textoSecundario }}>+{lista.length - 3} mais</div>}
                    </div>
                  )
                })}
              </div>
            </div>

            {/* Painel do dia */}
            <div key={diaSel} className="pm2p-fade" style={{ background: TEMA.card, border: `1px solid ${TEMA.borda}`, borderRadius: 12, padding: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <p style={{ margin: 0, fontWeight: 700, fontSize: 14 }}>
                  {new Date(diaSel + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' })}
                </p>
                <button className="pm2p-btn" onClick={() => setEditando({ novo: true, dia: diaSel })} style={{ ...botaoLaranja, padding: '4px 10px', fontSize: 12 }}>＋</button>
              </div>
              {visitasDoDia.length === 0 && <p style={{ fontSize: 13, color: TEMA.textoDiscreto }}>Nenhuma visita neste dia.</p>}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {visitasDoDia.map(v => <CardVisita key={v.id} v={v} mostrarConsultor={verTodas} onEditar={() => setEditando(v)} onFechar={() => setFechando(v)} />)}
              </div>
            </div>
          </div>
        </>
      ) : (
        <PainelAderencia visitas={visitas} verTodas={verTodas} euMesmo={euMesmo} filtroConsultor={filtroConsultor} />
      )}

      {editando && (
        <ModalVisita
          visita={editando.novo ? null : editando} diaInicial={editando.dia} verTodas={verTodas} consultores={consultores} euMesmo={euMesmo}
          onFechar={() => setEditando(null)} onSalvo={() => { setEditando(null); carregar() }}
        />
      )}
      {fechando && (
        <ModalFechar visita={fechando} onFechar={() => setFechando(null)}
          onSalvo={() => {
            setFechando(null)
            carregar()
          }} />
      )}
    </div>
  )
}

function CardVisita({ v, mostrarConsultor, onEditar, onFechar }) {
  const a = ASSUNTO[v.assunto]
  const pend = pendente(v)
  return (
    <div className="pm2p-fade" style={{ borderRadius: 10, padding: 10, background: `${a.cor}14`, border: `1px solid ${a.cor}88`, boxShadow: `0 0 12px ${a.cor}33` }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
        <span style={{ fontWeight: 800, fontSize: 13, color: a.cor, textShadow: `0 0 8px ${a.cor}88` }}>{hora(v.data_hora)} · {a.label}</span>
        {v.realizada === true && <span style={{ fontSize: 11, color: TEMA.verde, fontWeight: 700 }}>✓ Realizada</span>}
        {v.realizada === false && <span style={{ fontSize: 11, color: TEMA.vermelho, fontWeight: 700 }}>✕ Não realizada</span>}
        {pend && <span style={{ fontSize: 11, color: TEMA.ambar, fontWeight: 700 }}>⏰ Fechar</span>}
        {v.realizada === null && !pend && <span style={{ fontSize: 11, color: TEMA.textoSecundario }}>Agendada</span>}
      </div>
      <p style={{ margin: '4px 0 0', fontWeight: 700, fontSize: 14 }}>{v.cliente_nome}</p>
      <p style={{ margin: 0, fontSize: 12, color: TEMA.textoSecundario }}>{v.cidade}{mostrarConsultor && v.consultor?.nome ? ` · ${v.consultor.nome}` : ''}</p>
      {(v.contato_nome || v.contato_telefone || v.contato_email) && (
        <p style={{ margin: '4px 0 0', fontSize: 12 }}>
          {[v.contato_nome, v.contato_telefone, v.contato_email].filter(Boolean).join(' · ')}
        </p>
      )}
      {v.observacao && <p style={{ margin: '4px 0 0', fontSize: 12, color: TEMA.textoSecundario }}>📝 {v.observacao}</p>}
      {v.comentario_realizacao && <p style={{ margin: '4px 0 0', fontSize: 12, color: TEMA.textoPrincipal }}>💬 {v.comentario_realizacao}</p>}
      {v.gerar_relatorio && (
        <p style={{ margin: '6px 0 0', fontSize: 12, fontWeight: 700, color: (v.relatorio || []).length ? TEMA.verde : TEMA.ambar }}>
          {(v.relatorio || []).length ? `📋 Relatório preenchido${v.relatorio[0].nota_pci != null ? ` · PCI ${v.relatorio[0].nota_pci}` : ''} — veja em Relatórios de visita` : '📋 Relatório pendente (preencher no celular)'}
        </p>
      )}
      <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
        {(pend || v.realizada !== null || new Date(v.data_hora) <= new Date()) && (
          <button className="pm2p-btn" onClick={onFechar} style={{ ...miniBtn, color: TEMA.ambar, borderColor: TEMA.ambar }}>{v.realizada === null ? 'Fechar visita' : 'Alterar fechamento'}</button>
        )}
        <button className="pm2p-btn" onClick={onEditar} style={miniBtn}>Editar</button>
      </div>
    </div>
  )
}

function PainelAderencia({ visitas, verTodas, euMesmo, filtroConsultor }) {
  const [periodo, setPeriodo] = useState('este_mes')
  const faixa = useMemo(() => {
    const a = new Date()
    if (periodo === 'mes_passado') return [new Date(a.getFullYear(), a.getMonth() - 1, 1), new Date(a.getFullYear(), a.getMonth(), 0, 23, 59, 59)]
    if (periodo === '3m') return [new Date(a.getFullYear(), a.getMonth() - 2, 1), new Date(a.getFullYear(), a.getMonth() + 1, 0, 23, 59, 59)]
    if (periodo === 'tudo') return [new Date(2000, 0, 1), new Date(2100, 0, 1)]
    return [new Date(a.getFullYear(), a.getMonth(), 1), new Date(a.getFullYear(), a.getMonth() + 1, 0, 23, 59, 59)]
  }, [periodo])

  const agora = new Date()
  // só entram na aderência visitas que já deveriam ter acontecido
  const base = visitas.filter(v => {
    const d = new Date(v.data_hora)
    return d >= faixa[0] && d <= faixa[1] && d <= agora && (filtroConsultor === 'todos' || v.consultor_id === filtroConsultor)
  })
  const resumo = vs => {
    const real = vs.filter(v => v.realizada === true).length
    const nao = vs.filter(v => v.realizada === false).length
    const sem = vs.filter(v => v.realizada === null).length
    return { total: vs.length, real, nao, sem, pct: vs.length ? (real / vs.length) * 100 : null }
  }
  const geral = resumo(base)
  const porConsultor = Object.values(base.reduce((m, v) => {
    (m[v.consultor_id] ||= { nome: v.consultor?.nome || '—', itens: [] }).itens.push(v); return m
  }, {})).map(x => ({ nome: x.nome, ...resumo(x.itens) })).sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1))
  const porAssunto = ASSUNTOS.map(a => ({ ...a, ...resumo(base.filter(v => v.assunto === a.key)) })).filter(a => a.total > 0)
  const problemas = base.filter(v => v.realizada !== true).sort((a, b) => new Date(b.data_hora) - new Date(a.data_hora)).slice(0, 15)
  const cor = p => p === null ? TEMA.textoDiscreto : p >= 85 ? TEMA.verde : p >= 60 ? TEMA.ambar : TEMA.vermelho

  return (
    <div className="pm2p-fade">
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 14, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, color: TEMA.textoSecundario }}>Período:</span>
        <select value={periodo} onChange={e => setPeriodo(e.target.value)} style={selectStyle}>
          <option value="este_mes">Este mês</option><option value="mes_passado">Mês passado</option>
          <option value="3m">Últimos 3 meses</option><option value="tudo">Todo o período</option>
        </select>
        <span style={{ fontSize: 11, color: TEMA.textoDiscreto }}>Aderência = visitas realizadas ÷ visitas que já deveriam ter acontecido.</span>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12, marginBottom: 18 }}>
        <Resumo label="Aderência" valor={geral.pct === null ? '—' : `${geral.pct.toFixed(0)}%`} cor={cor(geral.pct)} grande />
        <Resumo label="Agendadas (até agora)" valor={geral.total} />
        <Resumo label="Realizadas" valor={geral.real} cor={TEMA.verde} />
        <Resumo label="Não realizadas" valor={geral.nao} cor={TEMA.vermelho} />
        <Resumo label="Sem fechamento" valor={geral.sem} cor={TEMA.ambar} />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16, marginBottom: 18 }}>
        {(verTodas && filtroConsultor === 'todos') && (
          <div style={caixa}>
            <p style={tituloCaixa}>Aderência por consultor</p>
            {porConsultor.length === 0 && <p style={vazio}>Sem visitas no período.</p>}
            {porConsultor.map(c => <Barra key={c.nome} rotulo={c.nome} pct={c.pct} cor={cor(c.pct)} detalhe={`${c.real}/${c.total} realizadas${c.sem ? ` · ${c.sem} sem fechamento` : ''}`} />)}
          </div>
        )}
        <div style={caixa}>
          <p style={tituloCaixa}>Por assunto</p>
          {porAssunto.length === 0 && <p style={vazio}>Sem visitas no período.</p>}
          {porAssunto.map(a => <Barra key={a.key} rotulo={a.label} pct={a.pct} cor={a.cor} detalhe={`${a.real}/${a.total}`} neon />)}
        </div>
      </div>

      <div style={caixa}>
        <p style={tituloCaixa}>Visitas não realizadas ou sem fechamento</p>
        {problemas.length === 0 && <p style={vazio}>Nada pendente no período 🎉</p>}
        {problemas.map(v => (
          <div key={v.id} style={{ display: 'flex', gap: 10, padding: '8px 0', borderBottom: `1px solid ${TEMA.linhaInterna}`, fontSize: 13, alignItems: 'flex-start' }}>
            <span style={{ width: 9, height: 9, borderRadius: '50%', marginTop: 5, background: ASSUNTO[v.assunto].cor, boxShadow: `0 0 8px ${ASSUNTO[v.assunto].cor}`, flexShrink: 0 }} />
            <div style={{ flex: 1 }}>
              <b>{v.cliente_nome}</b> <span style={{ color: TEMA.textoSecundario }}>· {new Date(v.data_hora).toLocaleDateString('pt-BR')} {hora(v.data_hora)}{verTodas && v.consultor?.nome ? ` · ${v.consultor.nome}` : ''}</span>
              {v.comentario_realizacao && <div style={{ color: TEMA.textoSecundario, fontSize: 12 }}>💬 {v.comentario_realizacao}</div>}
            </div>
            <span style={{ fontSize: 11, fontWeight: 700, color: v.realizada === false ? TEMA.vermelho : TEMA.ambar }}>{v.realizada === false ? 'Não realizada' : 'Sem fechamento'}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function Resumo({ label, valor, cor, grande }) {
  return (
    <div style={{ background: TEMA.card, border: `1px solid ${TEMA.borda}`, borderRadius: 12, padding: 14, boxShadow: cor ? `0 0 14px ${cor}22` : undefined }}>
      <p style={{ margin: 0, fontSize: 11, color: TEMA.textoSecundario }}>{label}</p>
      <p style={{ margin: '4px 0 0', fontSize: grande ? 30 : 24, fontWeight: 800, color: cor || TEMA.textoPrincipal, textShadow: cor ? `0 0 12px ${cor}66` : 'none' }}>{valor}</p>
    </div>
  )
}

function Barra({ rotulo, pct, cor, detalhe, neon }) {
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 3 }}>
        <span style={{ fontWeight: 600 }}>{rotulo}</span>
        <span style={{ color: TEMA.textoSecundario }}>{detalhe} · <b style={{ color: cor }}>{pct === null ? '—' : `${pct.toFixed(0)}%`}</b></span>
      </div>
      <div style={{ height: 8, borderRadius: 4, background: 'rgba(255,255,255,.08)', overflow: 'hidden' }}>
        <div style={{ height: '100%', width: `${pct || 0}%`, background: cor, borderRadius: 4, boxShadow: neon ? `0 0 10px ${cor}` : 'none', animation: 'pm2pBarra .8s ease' }} />
      </div>
    </div>
  )
}

function ModalVisita({ visita, diaInicial, verTodas, consultores, euMesmo, onFechar, onSalvo }) {
  const editando = !!visita
  const [f, setF] = useState(() => ({
    cliente_nome: visita?.cliente_nome || '', cidade: visita?.cidade || '',
    data_hora: visita ? paraInputLocal(visita.data_hora) : `${diaInicial}T09:00`,
    contato_nome: visita?.contato_nome || '', contato_telefone: visita?.contato_telefone || '', contato_email: visita?.contato_email || '',
    assunto: visita?.assunto || '', observacao: visita?.observacao || '', gerar_relatorio: !!visita?.gerar_relatorio,
    consultor_id: visita?.consultor_id || euMesmo?.id || '',
  }))
  const [clientes, setClientes] = useState([])
  const [municipios, setMunicipios] = useState([])
  const [erro, setErro] = useState('')
  const [salvando, setSalvando] = useState(false)
  useEffect(() => { listarContratosManutencao().then(l => setClientes([...new Set(l.map(c => c.cliente_nome).filter(Boolean))].sort())).catch(() => {}) }, [])
  useEffect(() => { carregarMunicipios().then(setMunicipios).catch(() => setMunicipios([])) }, [])
  const set = (k, v) => setF(x => ({ ...x, [k]: v }))
  // sugestões: nomes que começam com o que foi digitado (sem acento), no máximo 30
  const termo = semAcento(f.cidade.split('/')[0])
  const sugestoes = termo.length >= 2 ? municipios.filter(m => semAcento(m).startsWith(termo)).slice(0, 30) : []

  async function salvar() {
    setErro('')
    if (!f.cliente_nome.trim()) return setErro('Informe o nome do cliente.')
    if (!f.cidade.trim()) return setErro('Informe a cidade.')
    // com a lista oficial carregada, a cidade precisa ser uma das opções (evita erro de digitação)
    const cidadeOficial = municipios.find(m => semAcento(m) === semAcento(f.cidade)) || (municipios.length ? municipios.find(m => semAcento(m.split('/')[0]) === semAcento(f.cidade) && municipios.filter(x => semAcento(x.split('/')[0]) === semAcento(f.cidade)).length === 1) : f.cidade.trim())
    if (!cidadeOficial) return setErro('Escolha uma cidade do RS na lista de sugestões (ex.: Gravataí/RS).')
    if (!f.data_hora) return setErro('Informe a data e o horário.')
    if (!f.assunto) return setErro('Escolha o assunto.')
    if (f.assunto === 'outros' && !f.observacao.trim()) return setErro('Para o assunto "Outros", escreva o motivo no campo observação.')
    setSalvando(true)
    try {
      const dados = {
        cliente_nome: f.cliente_nome.trim(), cidade: cidadeOficial, data_hora: paraISOLocal(f.data_hora),
        contato_nome: f.contato_nome.trim() || null, contato_telefone: f.contato_telefone.trim() || null, contato_email: f.contato_email.trim() || null,
        assunto: f.assunto, observacao: f.observacao.trim() || null, gerar_relatorio: f.gerar_relatorio,
      }
      if (editando) await atualizarVisitaPm2p(visita.id, dados)
      else await criarVisitaPm2p({ ...dados, consultor_id: verTodas ? f.consultor_id : undefined })
      onSalvo()
    } catch (e) { setErro('Não deu pra salvar: ' + (e.message || 'erro desconhecido')) } finally { setSalvando(false) }
  }

  async function excluir() {
    if (!window.confirm('Excluir esta visita da agenda?')) return
    try { await excluirVisitaPm2p(visita.id); onSalvo() } catch (e) { setErro('Não deu pra excluir: ' + e.message) }
  }

  return createPortal(
    <Overlay>
      <h2 style={{ fontSize: 16, margin: '0 0 12px' }}>{editando ? 'Editar visita' : 'Agendar visita'}</h2>
      {verTodas && !editando && (
        <Campo label="Consultor"><select value={f.consultor_id} onChange={e => set('consultor_id', e.target.value)} style={inputClaro}>
          {consultores.map(c => <option key={c.id} value={c.id}>{c.nome}</option>)}
        </select></Campo>
      )}
      <Campo label="Nome do cliente *">
        <input list="pm2p-clientes" value={f.cliente_nome} onChange={e => set('cliente_nome', e.target.value)} style={inputClaro} />
        <datalist id="pm2p-clientes">{clientes.map(c => <option key={c} value={c} />)}</datalist>
      </Campo>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Campo label="Cidade * (escolha na lista)" style={{ flex: '1 1 160px' }}>
          <input list="pm2p-cidades" value={f.cidade} onChange={e => set('cidade', e.target.value)} placeholder="Digite e escolha: Gravataí/RS" style={inputClaro} />
          <datalist id="pm2p-cidades">{sugestoes.map(m => <option key={m} value={m} />)}</datalist>
        </Campo>
        <Campo label="Data e horário *" style={{ flex: '1 1 160px' }}><input type="datetime-local" value={f.data_hora} onChange={e => set('data_hora', e.target.value)} style={inputClaro} /></Campo>
      </div>
      <Campo label="Nome do contato"><input value={f.contato_nome} onChange={e => set('contato_nome', e.target.value)} style={inputClaro} /></Campo>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Campo label="Telefone do contato" style={{ flex: '1 1 160px' }}><input value={f.contato_telefone} onChange={e => set('contato_telefone', formatarTelefoneInput(e.target.value))} style={inputClaro} /></Campo>
        <Campo label="E-mail do contato" style={{ flex: '1 1 160px' }}><input type="email" value={f.contato_email} onChange={e => set('contato_email', e.target.value)} style={inputClaro} /></Campo>
      </div>
      <Campo label="Assunto *">
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {ASSUNTOS.map(a => {
            const on = f.assunto === a.key
            return (
              <button key={a.key} type="button" className="pm2p-chip" onClick={() => set('assunto', a.key)} style={{
                padding: '6px 12px', borderRadius: 16, fontSize: 12, fontWeight: 700, cursor: 'pointer',
                border: `1px solid ${a.cor}`, background: on ? a.cor : 'transparent', color: on ? '#0a0f18' : '#333', boxShadow: on ? `0 0 12px ${a.cor}` : 'none',
              }}>{a.label}</button>
            )
          })}
        </div>
      </Campo>
      <Campo label={f.assunto === 'outros' ? 'Observação * (obrigatória em "Outros")' : 'Observação'}>
        <textarea rows={2} value={f.observacao} onChange={e => set('observacao', e.target.value)} style={{ ...inputClaro, resize: 'vertical' }} />
      </Campo>
      <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, margin: '0 0 12px', cursor: 'pointer', background: '#fff6ec', border: '1px solid #f5c48f', borderRadius: 8, padding: '8px 10px' }}>
        <input type="checkbox" checked={f.gerar_relatorio} onChange={e => set('gerar_relatorio', e.target.checked)} style={{ width: 18, height: 18, marginTop: 1 }} />
        <span style={{ fontSize: 13 }}><b>📋 Gerar relatório de visita</b><br /><span style={{ fontSize: 11, color: '#777' }}>A visita aparece na sua lista do celular para você preencher o relatório (PCI) na hora.</span></span>
      </label>
      {erro && <p style={{ color: '#a32d2d', fontSize: 13, margin: '0 0 8px' }}>{erro}</p>}
      <div style={{ display: 'flex', gap: 8 }}>
        {editando && <button onClick={excluir} style={{ ...botaoModal, background: '#fff', color: '#a32d2d', border: '1px solid #e8b4b4', flex: 'none', padding: '10px 14px' }}>🗑</button>}
        <button onClick={onFechar} style={{ ...botaoModal, background: '#eee', color: '#333' }}>Cancelar</button>
        <button onClick={salvar} disabled={salvando} style={{ ...botaoModal, background: '#F77E01', color: '#fff' }}>{salvando ? 'Salvando...' : 'Salvar'}</button>
      </div>
    </Overlay>, document.body)
}

function ModalFechar({ visita, onFechar, onSalvo }) {
  const [realizada, setRealizada] = useState(visita.realizada)
  const [comentario, setComentario] = useState(visita.comentario_realizacao || '')
  const [erro, setErro] = useState('')
  const [salvando, setSalvando] = useState(false)
  async function salvar() {
    if (realizada === null) return setErro('Informe se a visita foi realizada.')
    if (!comentario.trim()) return setErro('Escreva um comentário sobre a visita.')
    setSalvando(true)
    try { await fecharVisitaPm2p(visita.id, realizada, comentario.trim()); onSalvo() }
    catch (e) { setErro('Não deu pra salvar: ' + (e.message || 'erro desconhecido')) } finally { setSalvando(false) }
  }
  return createPortal(
    <Overlay>
      <h2 style={{ fontSize: 16, margin: '0 0 2px' }}>Fechar visita</h2>
      <p style={{ fontSize: 12, color: '#777', margin: '0 0 12px' }}>{visita.cliente_nome} · {new Date(visita.data_hora).toLocaleDateString('pt-BR')} {hora(visita.data_hora)} · {ASSUNTO[visita.assunto].label}</p>
      <p style={{ fontSize: 12, fontWeight: 700, color: '#F77E01', margin: '0 0 6px', textTransform: 'uppercase' }}>A visita foi realizada?</p>
      <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
        <button onClick={() => setRealizada(true)} style={{ ...botaoModal, background: realizada === true ? '#2e9d4f' : '#eaf3de', color: realizada === true ? '#fff' : '#333' }}>✓ Sim, realizada</button>
        <button onClick={() => setRealizada(false)} style={{ ...botaoModal, background: realizada === false ? '#d63b3b' : '#fcebeb', color: realizada === false ? '#fff' : '#333' }}>✕ Não realizada</button>
      </div>
      <Campo label={realizada === false ? 'Por que não aconteceu? *' : 'Comentário sobre a visita *'}>
        <textarea rows={4} value={comentario} onChange={e => setComentario(e.target.value)} style={{ ...inputClaro, resize: 'vertical' }} placeholder="Como foi, o que ficou combinado, próximos passos..." />
      </Campo>
      {erro && <p style={{ color: '#a32d2d', fontSize: 13, margin: '0 0 8px' }}>{erro}</p>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button onClick={onFechar} style={{ ...botaoModal, background: '#eee', color: '#333' }}>Depois</button>
        <button onClick={salvar} disabled={salvando} style={{ ...botaoModal, background: '#F77E01', color: '#fff' }}>{salvando ? 'Salvando...' : 'Salvar fechamento'}</button>
      </div>
    </Overlay>, document.body)
}

function Overlay({ children }) {
  return (
    <div onClick={e => e.stopPropagation()} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 900, padding: 16 }}>
      <div className="pm2p-fade" style={{ background: '#fff', borderRadius: 12, padding: 22, width: 480, maxWidth: '100%', maxHeight: '92vh', overflowY: 'auto', color: '#222' }}>{children}</div>
    </div>
  )
}
function Campo({ label, children, style }) {
  return <div style={{ marginBottom: 10, ...style }}><label style={{ fontSize: 12, color: '#666', display: 'block', marginBottom: 4 }}>{label}</label>{children}</div>
}

const selectStyle = { padding: '7px 10px', borderRadius: 8, border: `1px solid ${TEMA.borda}`, background: TEMA.cardElevado, color: TEMA.textoPrincipal, fontSize: 12 }
const botaoLaranja = { padding: '8px 14px', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 700, background: TEMA.laranja, color: '#fff', cursor: 'pointer', boxShadow: '0 0 14px rgba(255,121,0,.45)' }
const navBtn = { width: 34, height: 34, borderRadius: 8, border: `1px solid ${TEMA.borda}`, background: 'transparent', color: TEMA.textoPrincipal, fontSize: 18, cursor: 'pointer' }
const miniBtn = { padding: '3px 10px', fontSize: 11, fontWeight: 700, borderRadius: 6, background: 'transparent', color: TEMA.textoSecundario, border: `1px solid ${TEMA.borda}`, cursor: 'pointer' }
const caixa = { background: TEMA.card, border: `1px solid ${TEMA.borda}`, borderRadius: 12, padding: 14 }
const tituloCaixa = { margin: '0 0 10px', fontWeight: 700, fontSize: 13 }
const vazio = { fontSize: 13, color: TEMA.textoDiscreto, margin: 0 }
const inputClaro = { width: '100%', padding: 8, borderRadius: 6, border: '1px solid #ddd', boxSizing: 'border-box', fontSize: 13, color: '#222', background: '#fff' }
const botaoModal = { flex: 1, padding: 10, border: 'none', borderRadius: 6, fontWeight: 600, cursor: 'pointer', fontSize: 13 }