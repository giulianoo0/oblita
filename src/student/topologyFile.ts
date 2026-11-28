// Leitura de um arquivo de topologia vindo de fora: o JSON do editor ou o .pkt do Packet Tracer.
// O .pkt passa pelo codec do port (XOR + qCompress + Twofish-EAX quando houver); aqui só
// interessam posições, nomes e ligações, porque o formato de origem não entra na nota.
import type { Topology } from '../../shared/exam'

export interface Imported {
  file: string
  topology: Topology
}

export async function parseTopologyFile(file: File): Promise<Imported> {
  const name = file.name
  if (/\.json$/i.test(name)) {
    const raw = JSON.parse(await file.text())
    const nodes = Array.isArray(raw?.nodes) ? raw.nodes : Array.isArray(raw?.topology?.nodes) ? raw.topology.nodes : null
    const links = Array.isArray(raw?.links) ? raw.links : Array.isArray(raw?.topology?.links) ? raw.topology.links : []
    if (!nodes) throw new Error('JSON sem "nodes".')
    return {
      file: name,
      topology: {
        nodes: nodes.map((n: Record<string, unknown>, i: number) => ({
          id: String(n.id ?? `n${i}`),
          kind: String(n.kind ?? n.type ?? 'Pc'),
          name: String(n.name ?? n.id ?? `Dispositivo${i}`),
          x: Number(n.x ?? 60 + i * 40),
          y: Number(n.y ?? 60 + (i % 5) * 60),
          ...(n.model ? { model: String(n.model) } : {}),
        })),
        links: links.map((l: Record<string, unknown>, i: number) => ({
          id: String(l.id ?? `l${i}`),
          from: String(l.from),
          fromPort: String(l.fromPort ?? 'Fa0/0'),
          to: String(l.to),
          toPort: String(l.toPort ?? 'Fa0/0'),
          kind: String(l.kind ?? 'eCopper'),
        })),
      },
    }
  }
  if (/\.(pkt|pka|pkz)$/i.test(name)) {
    const { decodePkt } = await import('./pktImport')
    return { file: name, topology: await decodePkt(new Uint8Array(await file.arrayBuffer())) }
  }
  throw new Error('Formato não reconhecido: use .json, .pkt ou .pka.')
}
