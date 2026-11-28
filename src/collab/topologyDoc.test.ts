import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { TopologyDoc } from './topologyDoc'

// O doc vem de fora (o mesmo do ExamDoc em produção); aqui cada instância cria o seu.
const make = () => new TopologyDoc(new Y.Doc())

const Q = 't1'
const base = {
  nodes: [
    { id: 'r1', kind: 'Router', name: 'Router0', x: 100, y: 100 },
    { id: 's1', kind: 'Switch', name: 'Switch0', x: 300, y: 100 },
  ],
  links: [{ id: 'l1', from: 'r1', fromPort: 'Fa0/0', to: 's1', toPort: 'Fa0/1', kind: 'eCopper' }],
}

function team() {
  const teacher = make()
  teacher.seed(Q, base)
  const a = make()
  const b = make()
  a.apply(teacher.encodeState())
  b.apply(teacher.encodeState())
  return { teacher, a, b, sync: () => {
    a.apply(b.diffFor(a.encodeVector()))
    b.apply(a.diffFor(b.encodeVector()))
  } }
}

describe('TopologyDoc', () => {
  test('semear duas vezes não duplica', () => {
    const d = make()
    d.seed(Q, base)
    d.seed(Q, base)
    expect(d.snapshot(Q)!.topology.nodes).toHaveLength(2)
    expect(d.snapshot(Q)!.topology.links).toHaveLength(1)
  })

  test('mover nós diferentes ao mesmo tempo preserva as duas posições', () => {
    const { a, b, sync } = team()
    a.moveNode(Q, 'r1', 500, 400)
    b.moveNode(Q, 's1', 50, 60)
    sync()
    const nodes = a.snapshot(Q)!.topology.nodes
    expect(nodes.find((n) => n.id === 'r1')).toMatchObject({ x: 500, y: 400 })
    expect(nodes.find((n) => n.id === 's1')).toMatchObject({ x: 50, y: 60 })
  })

  test('mover o mesmo nó converge para a mesma posição nos dois lados', () => {
    const { a, b, sync } = team()
    a.moveNode(Q, 'r1', 10, 20)
    b.moveNode(Q, 'r1', 30, 40)
    sync()
    // Qual escrita vence é decidido pelo Yjs; o contrato é convergir, não "último vence".
    const fromA = a.snapshot(Q)!.topology.nodes.find((n) => n.id === 'r1')!
    const fromB = b.snapshot(Q)!.topology.nodes.find((n) => n.id === 'r1')!
    expect([fromA.x, fromA.y]).toEqual([fromB.x, fromB.y])
    expect([[10, 20], [30, 40]]).toContainEqual([fromA.x, fromA.y])
  })

  test('apagar um nó leva junto os cabos dele', () => {
    const d = make()
    d.seed(Q, base)
    d.removeNode(Q, 'r1')
    const snap = d.snapshot(Q)!.topology
    expect(snap.nodes.map((n) => n.id)).toEqual(['s1'])
    expect(snap.links).toHaveLength(0)
  })

  test('cabo criado por um aparece para o outro', () => {
    const { a, b, sync } = team()
    a.setLink(Q, { id: 'l2', from: 'r1', fromPort: 'Fa0/1', to: 's1', toPort: 'Fa0/2', kind: 'eSerial' })
    sync()
    expect(b.snapshot(Q)!.topology.links.map((l) => l.id).sort()).toEqual(['l1', 'l2'])
  })

  test('quem ficou sem rede mescla ao voltar', () => {
    const { a, b, sync } = team()
    for (let i = 0; i < 20; i++) a.setNode(Q, { id: `n${i}`, kind: 'Pc', name: `PC${i}`, x: i, y: i })
    b.renameNode(Q, 'r1', 'Borda')
    sync()
    expect(a.snapshot(Q)!.topology.nodes).toHaveLength(22)
    expect(b.snapshot(Q)!.topology.nodes.find((n) => n.id === 'r1')!.name).toBe('Borda')
  })
})
