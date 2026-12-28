import { useEffect, useState } from 'react'
import { TEMA } from './theme'
import { getMeuConsultor } from './api'
import AgendaPm2p from './AgendaPm2p.jsx'

// Agenda oficial do CRM: agenda de visitas (calendário, fechamento do dia e aderência).
export default function Agenda() {
  const [euMesmo, setEuMesmo] = useState(null)
  const [carregando, setCarregando] = useState(true)

  useEffect(() => {
    getMeuConsultor().then(eu => { setEuMesmo(eu); setCarregando(false) })
  }, [])

  if (carregando) return <p style={{ padding: 24, color: TEMA.textoPrincipal }}>Carregando...</p>
  return <AgendaPm2p euMesmo={euMesmo} />
}