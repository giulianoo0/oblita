// Canvas de topologia colaborativo: os nós e cabos vivem no TopologyDoc (Yjs), então duas pessoas
// editando dispositivos diferentes convergem sem se sobrescrever.
//
// A seed vem do professor via <code>seedTopology</code>; quem entra depois recebe o doc inteiro
// pelo mesmo canal cifrado das outras questões.

import { useEffect, useRef, useState } from 'react'
import type { Topology, TopologyLink, TopologyNode } from '../../shared/exam'
import { studentSession as session } from './session'
import { parseTopologyFile } from './topologyFile'
import './topology.css'

const CABLE = {
  eCopper: '#1a73e8',
  eCrossOver: '#12a150',
  eSerial: '#b3261e',
  eFiber: '#f59e0b',
  ePhone: '#8b5cf6',
  eCoaxial: '#6b7280',
}

const DEVICES = [
  ['Router', 'Router'], ['Switch', 'Switch'], ['MultiLayerSwitch', 'Multilayer Switch'],
  ['Hub', 'Hub'], ['WirelessRouter', 'Wireless Router'], ['Pc', 'PC'], ['Laptop', 'Laptop'],
  ['Server', 'Server'], ['Printer', 'Printer'], ['IpPhone', 'IP Phone'], ['Cloud', 'Cloud'],
  ['CoAxialSplitter', 'Coaxial Splitter'],
] as const

const NODE_W = 68
const NODE_H = 56

// Tipo do dispositivo -> nome do ícone em /pt-icons (PNGs do bundle do Packet Tracer 9.0.1).
const ICON_NAME: Record<string, string> = {
  Router: 'Router', Switch: 'Switch', MultiLayerSwitch: 'Switch3560', Hub: 'Hub',
  WirelessRouter: 'Linksys', Pc: 'TabletPC', Laptop: 'Laptop', Server: 'Server',
  Printer: 'Printer', IpPhone: 'IPPhone', Cloud: 'Cloud', CoAxialSplitter: 'CoaxialSplitter',
}

export function TopologyAnswer({ questionId, starter, allowImport }: { questionId: string; starter?: Topology; allowImport?: boolean }) {
  const doc = session.topologyDoc
  const [, force] = useState(0)
  const hostRef = useRef<HTMLDivElement>(null)
  const [sel, setSel] = useState<string | null>(null)
  const [cabling, setCabling] = useState<string | null>(null)
  const [from, setFrom] = useState<string | null>(null)
  const [importError, setImportError] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null)

  // Semeia uma vez, do professor, e redesenha a cada update do Yjs.
  useEffect(() => {
    if (!doc) return
    if (starter && !doc.seeded(questionId)) doc.seed(questionId, starter)
    const render = () => force((n) => n + 1)
    doc.doc.on('update', render)
    return () => { doc.doc.off('update', render) }
  }, [doc, questionId, starter])

  if (!doc) return <p className="topo-empty">Sem documento de topologia nesta sessão.</p>
  const topology: Topology = doc.snapshot(questionId)?.topology ?? { nodes: [], links: [] }

  function addDevice(kind: string, name: string) {
    // O estado vem do Yjs, não do render: dois cliques rápidos precisam ver o nó anterior.
    const current = doc!.snapshot(questionId)?.topology.nodes ?? []
    const id = `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    const sequence = current.filter((n) => n.kind === kind).length
    doc!.setNode(questionId, {
      id, kind, name: `${name}${sequence}`,
      x: 60 + ((current.length * 40) % 520),
      y: 60 + ((current.length * 60) % 360),
    })
    setSel(id)
  }

  function removeSelected() {
    if (!sel) return
    if (cabling) return
    doc!.removeNode(questionId, sel)
    setSel(null)
  }

  function onClickNode(id: string) {
    if (cabling) {
      if (!from) { setFrom(id); return }
      if (from === id) { setFrom(null); return }
      const link: TopologyLink = {
        id: `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        from, fromPort: 'Fa0/0', to: id, toPort: 'Fa0/0', kind: cabling,
      }
      doc!.setLink(questionId, link)
      setFrom(null); setCabling(null)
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
    // PointerCapture falha se o evento não veio de um ponteiro real; arrastar funciona sem ele.
    try { (e.target as HTMLElement).setPointerCapture?.(e.pointerId) } catch {}
  }

  function pointerMove(e: React.PointerEvent) {
    const d = drag.current
    if (!d) return
    const host = hostRef.current
    if (!host) return
    const rect = host.getBoundingClientRect()
    doc!.moveNode(questionId, d.id, e.clientX - rect.left - d.dx, e.clientY - rect.top - d.dy)
  }

  function pointerUp() { drag.current = null }

  const selected = topology.nodes.find((n) => n.id === sel)
  const byId = new Map(topology.nodes.map((n) => [n.id, n]))

  return (
    <div className="topo">
      <div className="topo-palette">
        {DEVICES.map(([kind, label]) => (
          <button key={kind} type="button" className="topo-pal" title={`Adicionar ${label}`} onClick={() => addDevice(kind, label)}>
            <img src={`/pt-icons/${ICON_NAME[kind] ?? 'Router'}.png`} alt="" />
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
            <input
              className="topo-name"
              value={selected.name}
              onChange={(e) => doc!.renameNode(questionId, selected.id, e.target.value)}
              aria-label="Nome do dispositivo"
            />
            <button type="button" className="topo-del" onClick={removeSelected}>Excluir</button>
          </>
        )}
        {allowImport && (
          <>
            <button type="button" className="topo-del" onClick={() => fileInput.current?.click()}>Importar topologia</button>
            <input ref={fileInput} hidden type="file" accept=".json,.pkt,.pka,application/json"
              onChange={async (e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (!file) return
                setImportError(null)
                try {
                  const imported = await parseTopologyFile(file)
                  // Importar substitui o starter: é o material do aluno, não um acréscimo.
                  doc!.doc.transact(() => {
                    const snap = doc!.snapshot(questionId)
                    for (const n of snap?.topology.nodes ?? []) doc!.removeNode(questionId, n.id)
                    for (const n of imported.topology.nodes) doc!.setNode(questionId, n)
                    for (const l of imported.topology.links) doc!.setLink(questionId, l)
                  })
                } catch (err) {
                  setImportError(err instanceof Error ? err.message : 'Não foi possível ler o arquivo.')
                }
              }} />
          </>
        )}
        <span className="topo-count">{topology.nodes.length} disp. · {topology.links.length} cabos</span>
      </div>

      {importError && <div className="topo-import-error" role="alert">{importError}</div>}

      <div className="topo-host" ref={hostRef} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerLeave={pointerUp}>
        <svg className="topo-links">
          {topology.links.map((l) => {
            const a = byId.get(l.from), b = byId.get(l.to)
            if (!a || !b) return null
            const x1 = a.x + NODE_W / 2, y1 = a.y + NODE_H / 2
            const x2 = b.x + NODE_W / 2, y2 = b.y + NODE_H / 2
            return (
              <g key={l.id} className="topo-link" onClick={() => doc!.removeLink(questionId, l.id)}>
                <path d={`M ${x1} ${y1} L ${x2} ${y2}`} stroke="transparent" strokeWidth="12" />
                <path d={`M ${x1} ${y1} L ${x2} ${y2}`} stroke={CABLE[l.kind as keyof typeof CABLE] ?? '#6b7280'} strokeWidth="2.4" fill="none" />
                <title>{l.fromPort} ↔ {l.toPort} (clique para remover)</title>
              </g>
            )
          })}
        </svg>
        {topology.nodes.map((n) => (
          <div
            key={n.id}
            className={`topo-node${sel === n.id ? ' sel' : ''}${from === n.id ? ' src' : ''}`}
            style={{ left: n.x, top: n.y }}
            onPointerDown={(e) => pointerDown(e, n)}
            // O clique é o que seleciona; sem ele, um toque sem arrasto não abre o nome.
            onClick={() => onClickNode(n.id)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter') onClickNode(n.id) }}
          >
            <img src={`/pt-icons/${ICON_NAME[n.kind] ?? 'Router'}.png`} alt="" draggable={false} />
            <span>{n.name}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
