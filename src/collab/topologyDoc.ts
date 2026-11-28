// A topologia de uma questão como documento Yjs: cada nó e cada cabo é uma entrada de Y.Map,
// então dois alunos editando dispositivos diferentes nunca se sobrescrevem.
//
// Estrutura no doc (mesmo Y.Doc do ExamDoc, então o canal cifrado e o docState já transportam):
//   topo:<qid>          Y.Map<Y.Map>   id do nó   -> { kind, name, x, y, model? }
//   toplinks:<qid>      Y.Map<Y.Map>   id do cabo -> { from, fromPort, to, toPort, kind }
//   topometa:<qid>      Y.Map<string>  format
//
// Duas regras do Yjs governam este arquivo:
//   1. root types só nascem FORA de transação. Criados dentro, ficam como conteúdo preliminar
//      e o encoder falha ao serializar.
//   2. um Y.Map já integrado não pode ser reintegrado, e um mapa vazio virando valor de outro
//      mapa também deixa conteúdo preliminar. Por isso o filho é preenchido antes de entrar
//      no pai.
import * as Y from 'yjs'
import type { Topology, TopologyLink, TopologyNode } from '../../shared/exam'
import type { Answer } from '../../shared/protocol'

const FORMAT = '1'

type Fields = Y.Map<string | number>

export class TopologyDoc {
  constructor(readonly doc: Y.Doc) {}

  // Único ponto que cria root types. Nunca chamar de dentro de `transact`.
  private roots(questionId: string) {
    return {
      nodes: this.doc.getMap<Fields>(`topo:${questionId}`),
      links: this.doc.getMap<Fields>(`toplinks:${questionId}`),
      meta: this.doc.getMap<string>(`topometa:${questionId}`),
    }
  }

  seeded(questionId: string) {
    return this.roots(questionId).meta.get('format') === FORMAT
  }

  /** Só o professor semeia; semear duas vezes duplicaria os nós ao mesclar. */
  seed(questionId: string, topology: Topology) {
    // Todas as raízes resolvidas antes da transação: criá-las dentro deixa conteúdo
    // preliminar que o encoder do Yjs não escreve.
    const { nodes, links, meta } = this.roots(questionId)
    if (meta.get('format') === FORMAT) return
    // Filhos montados antes da transação pelo mesmo motivo de `setNode`.
    const freshNodes = topology.nodes.filter((n) => !nodes.has(n.id)).map((n) => [n, nodeValue(n)] as const)
    const freshLinks = topology.links.filter((l) => !links.has(l.id)).map((l) => [l, linkValue(l)] as const)
    const nodeValues = new Map(freshNodes)
    const linkValues = new Map(freshLinks)
    this.doc.transact(() => {
      meta.set('format', FORMAT)
      for (const node of topology.nodes) putNode(nodes, node, nodeValues.get(node) ?? null)
      for (const link of topology.links) putLink(links, link, linkValues.get(link) ?? null)
    })
  }

  setNode(questionId: string, node: TopologyNode) {
    const { nodes } = this.roots(questionId)
    // O Y.Map do nó é montado fora da transação. Criado dentro, o filho fica com o conteúdo
    // preliminar e o encoder do Yjs falha ao serializar.
    const fresh = nodes.has(node.id) ? null : nodeValue(node)
    this.doc.transact(() => putNode(nodes, node, fresh))
  }

  /** Arrastar: só x/y mudam, então a edição não toca nome nem tipo. */
  moveNode(questionId: string, id: string, x: number, y: number) {
    const map = this.roots(questionId).nodes.get(id)
    if (!map) return
    this.doc.transact(() => {
      map.set('x', Math.round(x))
      map.set('y', Math.round(y))
    })
  }

  renameNode(questionId: string, id: string, name: string) {
    this.roots(questionId).nodes.get(id)?.set('name', name)
  }

  removeNode(questionId: string, id: string) {
    const { nodes, links } = this.roots(questionId)
    this.doc.transact(() => {
      nodes.delete(id)
      for (const [key, link] of [...links.entries()]) {
        if (link.get('from') === id || link.get('to') === id) links.delete(key)
      }
    })
  }

  setLink(questionId: string, link: TopologyLink) {
    const { links } = this.roots(questionId)
    const fresh = links.has(link.id) ? null : linkValue(link)
    this.doc.transact(() => putLink(links, link, fresh))
  }

  removeLink(questionId: string, id: string) {
    this.roots(questionId).links.delete(id)
  }

  /** Snapshot para o professor: a mesma forma do `Answer` de topologia. */
  snapshot(questionId: string): Extract<Answer, { type: 'topology' }> | null {
    const { nodes: nodeMap, links: linkMap, meta } = this.roots(questionId)
    if (meta.get('format') !== FORMAT) return null
    const nodes: TopologyNode[] = []
    nodeMap.forEach((map, id) => {
      const kind = map.get('kind')
      const name = map.get('name')
      if (typeof kind !== 'string' || typeof name !== 'string') return
      const model = map.get('model')
      nodes.push({
        id,
        kind,
        name,
        x: Number(map.get('x') ?? 0),
        y: Number(map.get('y') ?? 0),
        ...(typeof model === 'string' ? { model } : {}),
      })
    })
    const links: TopologyLink[] = []
    linkMap.forEach((map, id) => {
      const from = map.get('from')
      const to = map.get('to')
      if (typeof from !== 'string' || typeof to !== 'string') return
      links.push({
        id,
        from,
        fromPort: String(map.get('fromPort') ?? ''),
        to,
        toPort: String(map.get('toPort') ?? ''),
        kind: String(map.get('kind') ?? 'eCopper'),
      })
    })
    nodes.sort((a, b) => a.id.localeCompare(b.id))
    return { type: 'topology', topology: { nodes, links } }
  }

  encodeState() {
    return Y.encodeStateAsUpdate(this.doc)
  }

  encodeVector() {
    return Y.encodeStateVector(this.doc)
  }

  diffFor(vector: Uint8Array) {
    return Y.encodeStateAsUpdate(this.doc, vector)
  }

  apply(update: Uint8Array, origin?: unknown) {
    Y.applyUpdate(this.doc, update, origin)
    // Depois de um apply, os root types que vieram no estado não estão registrados no doc
    // local. Passar por getMap em cada chave os torna conhecidos antes do próximo encode.
    for (const name of [...this.doc.share.keys()]) {
      if (name.startsWith('topo:') || name.startsWith('toplinks:') || name.startsWith('topometa:')) this.doc.getMap(name)
    }
  }
}

// Monta o Y.Map do nó FORA de qualquer transação: um mapa criado e preenchido dentro da
// transação fica com conteúdo preliminar e o encoder do Yjs falha com `str.length`.
function nodeValue(node: TopologyNode) {
  const map = new Y.Map<string | number>()
  map.set('kind', node.kind)
  map.set('name', node.name)
  map.set('x', node.x)
  map.set('y', node.y)
  if (typeof node.model === 'string' && node.model) map.set('model', node.model)
  return map
}

function linkValue(link: TopologyLink) {
  const map = new Y.Map<string | number>()
  map.set('from', link.from)
  map.set('fromPort', link.fromPort)
  map.set('to', link.to)
  map.set('toPort', link.toPort)
  map.set('kind', link.kind)
  return map
}

/** Grava o nó: muta o mapa existente ou insere o novo, já montado. */
function putNode(nodes: Y.Map<Fields>, node: TopologyNode, fresh: Fields | null) {
  const existing = nodes.get(node.id)
  if (existing) {
    existing.set('kind', node.kind)
    existing.set('name', node.name)
    existing.set('x', node.x)
    existing.set('y', node.y)
    if (typeof node.model === 'string' && node.model) existing.set('model', node.model)
    return
  }
  nodes.set(node.id, fresh ?? nodeValue(node))
}

function putLink(links: Y.Map<Fields>, link: TopologyLink, fresh: Fields | null) {
  const existing = links.get(link.id)
  if (existing) {
    existing.set('from', link.from)
    existing.set('fromPort', link.fromPort)
    existing.set('to', link.to)
    existing.set('toPort', link.toPort)
    existing.set('kind', link.kind)
    return
  }
  links.set(link.id, fresh ?? linkValue(link))
}
