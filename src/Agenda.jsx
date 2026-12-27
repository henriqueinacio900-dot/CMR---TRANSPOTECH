import { useEffect, useState } from 'react'
import { TEMA } from './theme'
import { createPortal } from 'react-dom'
import { listarNegocios, listarDepartamentos, listarConsultores, getMeuConsultor, listarVisitasPm2p } from './api'
import { ASSUNTOS } from './AgendaPm2p.jsx'
import { CORES_AGENDA, PROXIMAS_ACOES, formatarMoeda } from './constants'

const DIAS_SEMANA = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']
const ASSUNTO = Object.fromEntries(ASSUNTOS.map(a => [a.key, a]))
const horaDe = iso => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
const mesmoDia = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

export default function Agenda({ onAbrir }) {
  const [negocios, setNegocios] = useState([])
  const [departamentos, setDepartamentos] = useState([])
  const [consultores, setConsultores] = useState([])
  const [euMesmo, setEuMesmo] = useState(null)
  const [carregando, setCarregando] = useState(true)
  const [mesAtual, setMesAtual] = useState(() => { const d = new Date(); d.setDate(1); return d })
  const [deptSelecionado, setDeptSelecionado] = useState('todos')
  const [vendedorSelecionado, setVendedorSelecionado] = useState('todos')
  const [visitas, setVisitas] = useState([])
  const [modo, setModo] = useState('mes') // mes | semana
  const [inicioSemana, setInicioSemana] = useState(() => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - d.getDay()); return d })
  const [visitaAberta, setVisitaAberta] = useState(null)

  useEffect(() => {
    // visitas PM2P: se a tabela ainda não existe ou não há acesso, a agenda segue sem elas
    listarVisitasPm2p().then(setVisitas).catch(() => setVisitas([]))
  }, [])

  useEffect(() => {
    Promise.all([listarNegocios(), listarDepartamentos(), listarConsultores(), getMeuConsultor()]).then(([n, d, c, eu]) => {
      setNegocios(n)
      setDepartamentos(d)
      setConsultores(c)
      setEuMesmo(eu)
      setCarregando(false)
    })
  }, [])

  if (carregando) return <p style={{ padding: 24, color: TEMA.textoPrincipal }}>Carregando...</p>

  const ehAdmin = euMesmo?.perfil === 'administrador' || euMesmo?.perfil === 'gestor'

  const agendados = negocios.filter(n => {
    if (!n.proxima_acao_data) return false
    if (deptSelecionado !== 'todos' && n.departamento?.nome !== deptSelecionado) return false
    if (vendedorSelecionado !== 'todos' && n.consultor?.id !== vendedorSelecionado) return false
    return true
  })

  const deptDe = consultorId => departamentos.find(d => d.id === consultores.find(c => c.id === consultorId)?.departamento_id)?.nome
  const visitasFiltradas = visitas.filter(v => {
    if (deptSelecionado !== 'todos' && deptDe(v.consultor_id) !== deptSelecionado) return false
    if (vendedorSelecionado !== 'todos' && v.consultor_id !== vendedorSelecionado) return false
    return true
  })
  const visitasDoDia = d => visitasFiltradas.filter(v => mesmoDia(new Date(v.data_hora), d)).sort((a, b) => new Date(a.data_hora) - new Date(b.data_hora))
  const negociosDoDia = d => agendados.filter(n => mesmoDia(new Date(n.proxima_acao_data), d))

  const ano = mesAtual.getFullYear()
  const mes = mesAtual.getMonth()
  const primeiroDiaSemana = new Date(ano, mes, 1).getDay()
  const totalDias = new Date(ano, mes + 1, 0).getDate()
  const celulas = []
  for (let i = 0; i < primeiroDiaSemana; i++) celulas.push(null)
  for (let dia = 1; dia <= totalDias; dia++) celulas.push(dia)

  function eventosDoDia(dia) {
    if (!dia) return []
    return agendados.filter(n => {
      const d = new Date(n.proxima_acao_data)
      return d.getFullYear() === ano && d.getMonth() === mes && d.getDate() === dia
    })
  }

  const hoje = new Date()

  return (
    <div style={{ padding: 24, color: TEMA.textoPrincipal }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
        <p style={{ fontSize: 16, fontWeight: 700, margin: 0 }}>Agenda</p>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {[['mes', 'Mês'], ['semana', 'Semana']].map(([k, l]) => (
            <button key={k} onClick={() => setModo(k)} style={{ ...botaoNav, width: 'auto', padding: '0 12px', fontWeight: 700, background: modo === k ? '#F77E01' : '#fff', color: modo === k ? '#fff' : '#222', borderColor: modo === k ? '#F77E01' : '#ddd' }}>{l}</button>
          ))}
          <button onClick={() => modo === 'mes' ? setMesAtual(new Date(ano, mes - 1, 1)) : setInicioSemana(new Date(inicioSemana.getFullYear(), inicioSemana.getMonth(), inicioSemana.getDate() - 7))} style={botaoNav}>◀</button>
          <span style={{ fontSize: 13, fontWeight: 600, minWidth: 150, textAlign: 'center' }}>
            {modo === 'mes'
              ? mesAtual.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
              : `${inicioSemana.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' })} – ${new Date(inicioSemana.getFullYear(), inicioSemana.getMonth(), inicioSemana.getDate() + 6).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' })}`}
          </span>
          <button onClick={() => modo === 'mes' ? setMesAtual(new Date(ano, mes + 1, 1)) : setInicioSemana(new Date(inicioSemana.getFullYear(), inicioSemana.getMonth(), inicioSemana.getDate() + 7))} style={botaoNav}>▶</button>
          <button onClick={() => { const h = new Date(); setMesAtual(new Date(h.getFullYear(), h.getMonth(), 1)); const d = new Date(h.getFullYear(), h.getMonth(), h.getDate() - h.getDay()); setInicioSemana(d) }} style={{ ...botaoNav, width: 'auto', padding: '0 10px' }}>Hoje</button>
        </div>
      </div>

      {ehAdmin && (
        <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
          <select value={deptSelecionado} onChange={e => setDeptSelecionado(e.target.value)} style={selectStyle}>
            <option value="todos">Todos os departamentos</option>
            {departamentos.map(d => <option key={d.id} value={d.nome}>{d.nome}</option>)}
          </select>
          <select value={vendedorSelecionado} onChange={e => setVendedorSelecionado(e.target.value)} style={selectStyle}>
            <option value="todos">Todos os vendedores</option>
            {consultores.map(c => <option key={c.id} value={c.id}>{c.nome}</option>)}
          </select>
        </div>
      )}

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
        {Object.entries(CORES_AGENDA).map(([chave, info]) => (
          <span key={chave} style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: '#666' }}>
            <span style={{ width: 9, height: 9, borderRadius: '50%', background: info.cor, display: 'inline-block' }} />
            {info.label}
          </span>
        ))}
      </div>

      {visitas.length > 0 && (
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
          <span style={{ fontSize: 11, color: '#666', fontWeight: 700 }}>Visitas PM2P:</span>
          {ASSUNTOS.map(a => (
            <span key={a.key} style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: '#666' }}>
              <span style={{ width: 9, height: 9, borderRadius: '50%', background: a.cor, boxShadow: `0 0 6px ${a.cor}`, display: 'inline-block' }} />{a.label}
            </span>
          ))}
        </div>
      )}

      {modo === 'semana' ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 6 }}>
          {Array.from({ length: 7 }, (_, i) => new Date(inicioSemana.getFullYear(), inicioSemana.getMonth(), inicioSemana.getDate() + i)).map(d => {
            const vs = visitasDoDia(d); const ns = negociosDoDia(d)
            const ehHoje = mesmoDia(d, hoje)
            return (
              <div key={d.toISOString()} style={{ minHeight: 320, background: '#fff', border: '1px solid #eee', borderRadius: 8, padding: 6, outline: ehHoje ? '2px solid #F77E01' : 'none' }}>
                <p style={{ fontSize: 11, fontWeight: 700, color: ehHoje ? '#F77E01' : '#999', margin: '0 0 6px', textAlign: 'center' }}>
                  {DIAS_SEMANA[d.getDay()]} {d.getDate()}/{String(d.getMonth() + 1).padStart(2, '0')}
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {vs.map(v => <ChipVisita key={v.id} v={v} completo onClick={() => setVisitaAberta(v)} />)}
                  {ns.map(n => {
                    const info = CORES_AGENDA[n.proxima_acao] || CORES_AGENDA.outro
                    return (
                      <button key={n.id} onClick={() => onAbrir(n.id)} title={n.cliente?.razao_social}
                        style={{ display: 'block', width: '100%', textAlign: 'left', border: 'none', cursor: 'pointer', background: info.cor, color: '#fff', borderRadius: 4, padding: '3px 5px', fontSize: 10 }}>
                        <b>{n.consultor?.nome || 'Sem consultor'}</b><br />{n.cliente?.razao_social} · {info.label}
                      </button>
                    )
                  })}
                  {vs.length + ns.length === 0 && <span style={{ fontSize: 10, color: '#ccc', textAlign: 'center' }}>—</span>}
                </div>
              </div>
            )
          })}
        </div>
      ) : (<>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 6, marginBottom: 6 }}>
        {DIAS_SEMANA.map(d => (
          <p key={d} style={{ fontSize: 11, fontWeight: 700, color: '#999', textAlign: 'center', margin: 0 }}>{d}</p>
        ))}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 6 }}>
        {celulas.map((dia, i) => {
          const eventos = eventosDoDia(dia)
          const vs = dia ? visitasDoDia(new Date(ano, mes, dia)) : []
          const limite = Math.max(0, 4 - vs.slice(0, 4).length)
          const ehHoje = dia && ano === hoje.getFullYear() && mes === hoje.getMonth() && dia === hoje.getDate()
          return (
            <div key={i} style={{
              minHeight: 90, background: dia ? '#fff' : 'transparent', border: dia ? '1px solid #eee' : 'none',
              borderRadius: 8, padding: 6, outline: ehHoje ? '2px solid #F77E01' : 'none',
            }}>
              {dia && (
                <>
                  <p style={{ fontSize: 11, fontWeight: 700, color: ehHoje ? '#F77E01' : '#999', margin: '0 0 4px' }}>{dia}</p>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {vs.slice(0, 4).map(v => <ChipVisita key={v.id} v={v} onClick={() => setVisitaAberta(v)} />)}
                    {eventos.slice(0, limite).map(n => {
                      const info = CORES_AGENDA[n.proxima_acao] || CORES_AGENDA.outro
                      return (
                        <button
                          key={n.id}
                          onClick={() => onAbrir(n.id)}
                          title={`${n.cliente?.razao_social} — ${n.consultor?.nome}`}
                          style={{
                            display: 'block', width: '100%', textAlign: 'left', border: 'none', cursor: 'pointer',
                            background: info.cor, color: '#fff', borderRadius: 4, padding: '2px 4px',
                            fontSize: 10, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                          }}
                        >
                          {n.consultor?.nome || 'Sem consultor'}
                        </button>
                      )
                    })}
                    {(vs.length + eventos.length) > 4 && (
                      <span style={{ fontSize: 10, color: '#999' }}>+{vs.length + eventos.length - 4} mais</span>
                    )}
                  </div>
                </>
              )}
            </div>
          )
        })}
      </div>
      </>)}

      {visitaAberta && <DetalheVisita v={visitaAberta} onFechar={() => setVisitaAberta(null)} />}
    </div>
  )
}

function ChipVisita({ v, onClick, completo }) {
  const a = ASSUNTO[v.assunto] || ASSUNTO.outros
  return (
    <button onClick={onClick} title={`${horaDe(v.data_hora)} · ${v.cliente_nome} (${a.label}) — ${v.consultor?.nome || ''}`}
      style={{
        display: 'block', width: '100%', textAlign: 'left', border: 'none', cursor: 'pointer',
        background: a.cor, color: '#0a0f18', fontWeight: 700, borderRadius: 4, padding: completo ? '3px 5px' : '2px 4px', fontSize: 10,
        boxShadow: `0 0 8px ${a.cor}99`, opacity: v.realizada === false ? 0.5 : 1,
        overflow: 'hidden', textOverflow: completo ? 'clip' : 'ellipsis', whiteSpace: completo ? 'normal' : 'nowrap',
      }}>
      {v.realizada === true ? '✓ ' : ''}{horaDe(v.data_hora)} {completo ? <>{v.cliente_nome}<br /><span style={{ fontWeight: 500 }}>{v.consultor?.nome} · {a.label}</span></> : (v.consultor?.nome || v.cliente_nome)}
    </button>
  )
}

function DetalheVisita({ v, onFechar }) {
  const a = ASSUNTO[v.assunto] || ASSUNTO.outros
  const status = v.realizada === true ? '✓ Realizada' : v.realizada === false ? '✕ Não realizada' : (new Date(v.data_hora) <= new Date() ? '⏰ Aguardando fechamento' : 'Agendada')
  return createPortal(
    <div onClick={onFechar} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 900, padding: 16 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 12, padding: 22, width: 400, maxWidth: '100%', color: '#222', borderTop: `4px solid ${a.cor}`, boxShadow: `0 0 24px ${a.cor}88` }}>
        <p style={{ margin: 0, fontSize: 12, fontWeight: 800, color: '#222' }}><span style={{ background: a.cor, padding: '2px 8px', borderRadius: 10 }}>{a.label}</span> <span style={{ marginLeft: 6, color: '#777', fontWeight: 600 }}>{status}</span></p>
        <h2 style={{ fontSize: 17, margin: '8px 0 2px' }}>{v.cliente_nome}</h2>
        <p style={{ margin: 0, fontSize: 13, color: '#666' }}>{v.cidade} · {new Date(v.data_hora).toLocaleDateString('pt-BR')} às {horaDe(v.data_hora)}</p>
        <p style={{ margin: '8px 0 0', fontSize: 13 }}><b>Consultor:</b> {v.consultor?.nome || '—'}</p>
        {(v.contato_nome || v.contato_telefone || v.contato_email) && (
          <p style={{ margin: '4px 0 0', fontSize: 13 }}><b>Contato:</b> {[v.contato_nome, v.contato_telefone, v.contato_email].filter(Boolean).join(' · ')}</p>
        )}
        {v.observacao && <p style={{ margin: '4px 0 0', fontSize: 13 }}><b>Obs.:</b> {v.observacao}</p>}
        {v.comentario_realizacao && <p style={{ margin: '4px 0 0', fontSize: 13 }}><b>Fechamento:</b> {v.comentario_realizacao}</p>}
        <button onClick={onFechar} style={{ marginTop: 14, width: '100%', padding: 10, border: 'none', borderRadius: 6, background: '#eee', color: '#333', fontWeight: 600, cursor: 'pointer' }}>Fechar</button>
      </div>
    </div>, document.body)
}

const botaoNav = {
  background: '#fff', border: '1px solid #ddd', borderRadius: 6, width: 28, height: 28, cursor: 'pointer', fontSize: 12, color: '#222',
}

const selectStyle = {
  padding: '8px 10px', borderRadius: 8, border: '1px solid #ddd', fontSize: 13, background: '#fff', color: '#222',
}