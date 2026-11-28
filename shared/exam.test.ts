import { describe, expect, test } from 'bun:test'
import { examForStudent, validateExam } from './exam'

const png = 'data:image/png;base64,iVBORw0KGgo='
const exam = (statement: string) => ({ version: 1, title: 'P', durationMin: 10, questions: [{ id: 'q1', type: 'text', title: 'T', statement, points: 1 }] })

describe('imagem no enunciado', () => {
  test('embutida passa', () => {
    expect(validateExam(exam(`Veja: ![grafo](${png})`)).errors).toEqual([])
  })
  test('endereço externo é recusado, porque não abriria sem internet', () => {
    expect(validateExam(exam('![a](https://x.test/a.png)')).errors.length).toBe(1)
  })
  test('svg é recusado, porque pode carregar script', () => {
    expect(validateExam(exam('![a](data:image/svg+xml;base64,AAAA)')).errors.length).toBe(1)
  })
  test('prova grande demais é recusada', () => {
    expect(validateExam(exam(`![a](data:image/png;base64,${'A'.repeat(13 * 1024 * 1024)})`)).errors[0]).toContain('12 MB')
  })
})

describe('questão de topologia', () => {
  const base = { id: 't1', title: 'Rede', statement: 'Monte a rede', points: 2, type: 'topology' as const }

  test('aceita sem starter', () => {
    const { errors } = validateExam({ version: 1, title: 'P', durationMin: 10, questions: [base] })
    expect(errors).toEqual([])
  })

  test('aceita starter válido', () => {
    const starter = {
      nodes: [{ id: 'r1', kind: 'Router', name: 'R0', x: 10, y: 20 }],
      links: [{ id: 'l1', from: 'r1', to: 'r1', fromPort: 'a', toPort: 'b', kind: 'eCopper' }],
    }
    const { errors } = validateExam({ version: 1, title: 'P', durationMin: 10, questions: [{ ...base, starter }] })
    expect(errors).toEqual([])
  })

  test('recusa nó sem coordenada', () => {
    const starter = { nodes: [{ id: 'r1', kind: 'Router', name: 'R0', x: 'a', y: 1 }], links: [] }
    const { errors } = validateExam({ version: 1, title: 'P', durationMin: 10, questions: [{ ...base, starter }] })
    expect(errors.some((e) => e.includes('starter.nodes'))).toBe(true)
  })

  test('o exam.json publicado preserva o starter', () => {
    const starter = { nodes: [{ id: 'r1', kind: 'Router', name: 'R0', x: 1, y: 2 }], links: [] }
    const exam = { version: 1 as const, title: 'P', durationMin: 10, questions: [{ ...base, starter }] }
    const pub = examForStudent(exam)
    expect(pub.questions[0]).toMatchObject({ type: 'topology', starter })
  })
})
