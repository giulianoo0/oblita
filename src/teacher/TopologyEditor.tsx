// Editor de topologia do professor: monta o starter da questão no mesmo canvas que o aluno vê.
// É a versão de autoria do TopologyAnswer, sem colaboração: aqui o estado é local e vira
// `starter` no exam.json.

import { useCallback, useMemo, useRef, useState } from 'react'
import { parseTopologyFile } from '../student/topologyFile'
import type { Topology, TopologyLink, TopologyNode } from '../../shared/exam'
import '../student/topology.css'

const CABLE = {
  eCopper: '#1a73e8',
  eCrossOver: '#12a150',
  eSerial: '#b3261e',
  eFiber: '#f59e0b',
  ePhone: '#8b5cf6',
  eCoaxial: '#6b7280',
}

const DEVICES: [string, string][] = [
  ['Router', 'Router'], ['Switch', 'Switch'], ['MultiLayerSwitch', 'Multilayer'],
  ['Hub', 'Hub'], ['WirelessRouter', 'Wireless'], ['Pc', 'PC'], ['Laptop', 'Laptop'],
  ['Server', 'Server'], ['Printer', 'Printer'], ['IpPhone', 'IP Phone'], ['Cloud', 'Cloud'],
]

const ICON: Record<string, string> = {
  Router: 'Router', Switch: 'Switch', MultiLayerSwitch: 'Switch3560', Hub: 'Hub',
  WirelessRouter: 'Linksys', Pc: 'TabletPC', Laptop: 'Laptop', Server: 'Server',
  Printer: 'Printer', IpPhone: 'IPPhone', Cloud: 'Cloud',
}

const NODE_W = 68
const NODE_H = 56

export function TopologyEditor({ value, onChange }: { value?: Topology; onChange: (t: Topology) => void }) {
  const topology: Topology = value ?? { nodes: [], links: [] }
  const [sel, setSel] = useState<string | null>(null)
  const [importError, setImportError] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const [cabling, setCabling] = useState<string | null>(null)
  const [from, setFrom] = useState<string | null>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null)

  const byId = useMemo(() => new Map(topology.nodes.map((n) => [n.id, n])), [topology.nodes])

  // Cliques rápidos (adicionar três dispositivos) rodam antes do React repassar o novo `value`;
  // por isso o update lê sempre o último estado recebido, não o capturado quando o handler nasceu.
  const latest = useRef(topology)
  latest.current = topology
  const put = useCallback((next: Partial<Topology>) => onChange({ ...latest.current, ...next }), [onChange])

  function addDevice(kind: string, label: string) {
    const id = `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`
    const now = latest.current
    const n = now.nodes.filter((x) => x.kind === kind).length
    put({
      nodes: [...now.nodes, {
        id, kind, name: `${label}${n}`,
        x: 40 + ((now.nodes.length * 46) % 420),
        y: 40 + ((now.nodes.length * 58) % 300),
      }],
    })
    setSel(id)
  }

  function removeNode(id: string) {
    // Sempre a partir do último estado recebido: logo depois de importar, `topology` ainda é a
    // lista antiga, e filtrar por ela desfaria a importação.
    const now = latest.current
    put({
      nodes: now.nodes.filter((n) => n.id !== id),
      links: now.links.filter((l) => l.from !== id && l.to !== id),
    })
    if (sel === id) setSel(null)
  }

  function clickNode(id: string) {
    if (cabling) {
      if (!from) return setFrom(id)
      if (from === id) return setFrom(null)
      const link: TopologyLink = {
        id: `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
        from, fromPort: 'Fa0/0', to: id, toPort: 'Fa0/0', kind: cabling,
      }
      put({ links: [...latest.current.links, link] })
      setFrom(null)
      setCabling(null)
      return
    }
    setSel(id)
  }

  function pointerDown(e: React.PointerEvent, node: TopologyNode) {
    if (cabling) return
    const host = hostRef.current
    if (!host) return
    const rect = host.getBoundingClientRect()
    drag.current = { id: node.id, dx: e.clientX - rect.left - node.x, dy: e.clientY - rect.top - node.y }
    try { (e.target as HTMLElement).setPointerCapture?.(e.pointerId) } catch {}
  }

  function pointerMove(e: React.PointerEvent) {
    const d = drag.current
    const host = hostRef.current
    if (!d || !host) return
    const rect = host.getBoundingClientRect()
    put({
      nodes: latest.current.nodes.map((n) => n.id === d.id
        ? { ...n, x: Math.round(e.clientX - rect.left - d.dx), y: Math.round(e.clientY - rect.top - d.dy) }
        : n),
    })
  }

  const selected = sel ? byId.get(sel) : undefined

  return (
    <div className="topo">
      <div className="topo-palette">
        {DEVICES.map(([kind, label]) => (
          <button key={kind} type="button" className="topo-pal" title={`Adicionar ${label}`} onClick={() => addDevice(kind, label)}>
            <img src={`/pt-icons/${ICON[kind] ?? 'Router'}.png`} alt="" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      <div className="topo-tools">
        <select value={cabling ?? ''} onChange={(e) => { setCabling(e.target.value || null); setFrom(null) }} aria-label="Tipo de cabo">
          <option value="">Sem cabo</option>
          {Object.keys(CABLE).map((k) => <option key={k} value={k}>{k.replace(/^e/, '')}</option>)}
        </select>
        {cabling && <span className="topo-hint">{from ? 'Clique no destino' : 'Clique na origem'}</span>}
        {selected && (
          <>
            <input className="topo-name" value={selected.name} aria-label="Nome do dispositivo"
              onChange={(e) => put({ nodes: latest.current.nodes.map((n) => n.id === selected.id ? { ...n, name: e.target.value } : n) })} />
            <button type="button" className="topo-del" onClick={() => removeNode(selected.id)}>Excluir</button>
          </>
        )}
        {/* Montar do zero é opcional: um .pkt do próprio Packet Tracer serve de base. */}
        <button type="button" className="topo-del" disabled={importing} onClick={() => fileInput.current?.click()}>
          {importing ? 'Lendo…' : 'Importar .pkt/.json'}
        </button>
        <input ref={fileInput} hidden type="file" accept=".json,.pkt,.pka,application/json"
          onChange={async (e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (!file) return
            setImportError(null)
            setImporting(true)
            try {
              const imported = await parseTopologyFile(file)
              onChange(imported.topology)
              setSel(null)
            } catch (err) {
              setImportError(err instanceof Error ? err.message : 'Não foi possível ler o arquivo.')
            } finally {
              setImporting(false)
            }
          }} />
        <span className="topo-count">{topology.nodes.length} disp. · {topology.links.length} cabos</span>
      </div>

      {importError && <div className="topo-import-error" role="alert">{importError}</div>}

      <div className="topo-host" ref={hostRef} onPointerMove={pointerMove} onPointerUp={() => { drag.current = null }} onPointerLeave={() => { drag.current = null }}>
        <svg className="topo-links">
          {topology.links.map((l) => {
            const a = byId.get(l.from), b = byId.get(l.to)
            if (!a || !b) return null
            const d = `M ${a.x + NODE_W / 2} ${a.y + NODE_H / 2} L ${b.x + NODE_W / 2} ${b.y + NODE_H / 2}`
            return (
              <g key={l.id} className="topo-link" onClick={() => put({ links: latest.current.links.filter((x) => x.id !== l.id) })}>
                <path d={d} stroke="transparent" strokeWidth="12" />
                <path d={d} stroke={CABLE[l.kind as keyof typeof CABLE] ?? '#6b7280'} strokeWidth="2.4" fill="none" />
                <title>{l.fromPort} ↔ {l.toPort} (clique para remover)</title>
              </g>
            )
          })}
        </svg>
        {topology.nodes.map((n) => (
          <div key={n.id}
            className={`topo-node${sel === n.id ? ' sel' : ''}${from === n.id ? ' src' : ''}`}
            style={{ left: n.x, top: n.y }}
            onPointerDown={(e) => pointerDown(e, n)}
            onClick={() => clickNode(n.id)}
            role="button" tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter') clickNode(n.id) }}>
            <img src={`/pt-icons/${ICON[n.kind] ?? 'Router'}.png`} alt="" draggable={false} />
            <span>{n.name}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
