import { useEffect, useState } from 'react'
import { listarVisitasProgramadasPendentes, concluirVisitaProgramada, sair, getMeuConsultor, listarVisitasPm2pParaRelatorio, fecharVisitaPm2p } from './api'
import AgendaPm2p, { ASSUNTOS } from './AgendaPm2p.jsx'
import { FormularioRelatorio } from './RelatorioVisita.jsx'
import { TEMA } from './theme'

export default function VisitasMobile() {
  const [visitas, setVisitas] = useState([])
  const [carregando, setCarregando] = useState(true)
  const [visitaAberta, setVisitaAberta] = useState(null)
  const [visitasPm2p, setVisitasPm2p] = useState([])
  const [visitaPm2pAberta, setVisitaPm2pAberta] = useState(null)
  const [aba, setAba] = useState('agenda') // agenda | relatorios
  const [euMesmo, setEuMesmo] = useState(null)

  async function carregar() {
    setCarregando(true)
    const [v, eu, vp] = await Promise.all([listarVisitasProgramadasPendentes(), getMeuConsultor(), listarVisitasPm2pParaRelatorio().catch(() => [])])
    setVisitas(v)
    setVisitasPm2p(vp)
    setEuMesmo(eu)
    setCarregando(false)
  }

  useEffect(() => { carregar() }, [])

  async function aoSalvarRelatorio() {
    // Marca a próxima ação como concluída — some da lista automaticamente
    await concluirVisitaProgramada(visitaAberta.id)
    setVisitaAberta(null)
    carregar()
  }

  async function aoSalvarRelatorioPm2p() {
    // relatório preenchido = visita aconteceu; se ainda não foi fechada, fecha como realizada
    try {
      if (visitaPm2pAberta.realizada === null) await fecharVisitaPm2p(visitaPm2pAberta.id, true, 'Relatório de visita preenchido.')
    } catch (e) { console.error(e) }
    setVisitaPm2pAberta(null)
    carregar()
  }

  if (carregando) {
    return (
      <div style={estiloTela}>
        <p style={{ color: TEMA.textoSecundario }}>Carregando...</p>
      </div>
    )
  }

  if (visitaPm2pAberta) {
    const vp = visitaPm2pAberta
    return (
      <div style={estiloTela}>
        <FormularioRelatorio
          relatorio={{
            visita_pm2p_id: vp.id,
            empresa: vp.cliente_nome || '',
            cidade: vp.cidade || '',
            contato_nome: vp.contato_nome || '',
            data_visita: new Date(vp.data_hora).toISOString().slice(0, 10),
          }}
          onSalvo={aoSalvarRelatorioPm2p}
          onCancelar={() => setVisitaPm2pAberta(null)}
        />
      </div>
    )
  }

  if (visitaAberta) {
    return (
      <div style={estiloTela}>
        <FormularioRelatorio
          relatorio={{
            negocio_id: visitaAberta.id,
            empresa: visitaAberta.cliente?.razao_social || '',
            cidade: visitaAberta.cliente?.cidade || '',
            estado: visitaAberta.cliente?.estado || '',
            data_visita: new Date().toISOString().slice(0, 10),
          }}
          onSalvo={aoSalvarRelatorio}
          onCancelar={() => setVisitaAberta(null)}
        />
      </div>
    )
  }

  return (
    <div style={estiloTela}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
        <p style={{ fontSize: 18, fontWeight: 700, margin: 0, color: TEMA.textoPrincipal }}>Minhas visitas</p>
        <button onClick={() => sair()} style={{ background: 'none', border: 'none', color: TEMA.textoSecundario, fontSize: 12, cursor: 'pointer' }}>Sair</button>
      </div>
      {euMesmo?.nome && <p style={{ fontSize: 12, color: TEMA.textoSecundario, margin: '0 0 12px' }}>{euMesmo.nome}</p>}

      <div style={{ display: 'flex', gap: 6, marginBottom: 14 }}>
        {[['agenda', '📅 Agenda'], ['relatorios', `📋 Relatórios${visitasPm2p.length + visitas.length ? ` (${visitasPm2p.length + visitas.length})` : ''}`]].map(([k, l]) => (
          <button key={k} onClick={() => setAba(k)} style={{
            flex: 1, padding: '10px 8px', borderRadius: 20, fontSize: 14, fontWeight: 700, cursor: 'pointer',
            border: `1px solid ${aba === k ? TEMA.laranja : TEMA.borda}`,
            background: aba === k ? 'rgba(255,121,0,.18)' : 'transparent', color: aba === k ? TEMA.laranjaLuminoso : TEMA.textoSecundario,
          }}>{l}</button>
        ))}
      </div>

      {aba === 'agenda' && <div style={{ margin: '0 -16px' }}><AgendaPm2p euMesmo={euMesmo} /></div>}
      {aba === 'relatorios' && <>

      {visitasPm2p.length > 0 && (
        <>
          <p style={{ fontSize: 12, fontWeight: 700, color: TEMA.laranjaLuminoso, textTransform: 'uppercase', margin: '0 0 8px' }}>Visitas PM2P — relatório pendente</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 20 }}>
            {visitasPm2p.map(v => {
              const a = ASSUNTOS.find(x => x.key === v.assunto) || ASSUNTOS[0]
              const d = new Date(v.data_hora)
              return (
                <button key={v.id} onClick={() => setVisitaPm2pAberta(v)} style={{
                  textAlign: 'left', background: TEMA.card, border: `1px solid ${a.cor}`, boxShadow: `0 0 12px ${a.cor}44`,
                  borderRadius: 12, padding: 16, cursor: 'pointer',
                }}>
                  <p style={{ margin: 0, fontSize: 15, fontWeight: 700, color: TEMA.textoPrincipal }}>Relatório visita — {v.cliente_nome}</p>
                  <p style={{ margin: '4px 0 0', fontSize: 13, color: TEMA.textoSecundario }}>{v.cidade}</p>
                  <p style={{ margin: '4px 0 0', fontSize: 12, fontWeight: 700, color: a.cor }}>
                    {a.label} · {d.toLocaleDateString('pt-BR')} às {d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                  </p>
                </button>
              )
            })}
          </div>
        </>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {visitas.map(v => {
          const data = v.proxima_acao_data ? new Date(v.proxima_acao_data) : null
          const atrasada = data && data < new Date()
          return (
            <button
              key={v.id}
              onClick={() => setVisitaAberta(v)}
              style={{
                textAlign: 'left', background: TEMA.card, border: `1px solid ${atrasada ? TEMA.vermelho + '77' : TEMA.borda}`,
                borderRadius: 12, padding: 16, cursor: 'pointer',
              }}
            >
              <p style={{ margin: 0, fontSize: 15, fontWeight: 700, color: TEMA.textoPrincipal }}>
                Relatório visita — {v.cliente?.razao_social}
              </p>
              <p style={{ margin: '4px 0 0', fontSize: 13, color: TEMA.textoSecundario }}>
                {v.cliente?.cidade}
              </p>
              <p style={{ margin: '4px 0 0', fontSize: 12, fontWeight: 600, color: atrasada ? TEMA.vermelho : TEMA.laranjaLuminoso }}>
                {atrasada ? '⚠ Atrasada — ' : '📅 '}
                {data ? data.toLocaleDateString('pt-BR') : ''}
              </p>
            </button>
          )
        })}
        {visitas.length === 0 && visitasPm2p.length === 0 && (
          <p style={{ color: TEMA.textoDiscreto, fontSize: 14, textAlign: 'center', marginTop: 40 }}>
            Nenhuma visita programada pra essa semana. 🎉
          </p>
        )}
      </div>
      </>}
    </div>
  )
}

const estiloTela = {
  minHeight: '100vh',
  background: TEMA.fundoPrincipal,
  padding: '20px 16px 60px',
  color: TEMA.textoPrincipal,
}