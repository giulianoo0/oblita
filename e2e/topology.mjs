// E2E da questão de topologia: o professor monta uma prova com starter, dois alunos entram
// em equipe, cada um edita dispositivos diferentes no canvas colaborativo, as edições
// convergem e o professor vê a topologia final.
//
// Uso: node e2e/topology.mjs [--no-build] [--visible]
//
// Mesmos helpers do run.mjs: navegador real, site local, hub local, arquivos JSON de verdade.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Edge, Person, sleep, withTimeout } from './helpers/cdp.mjs'
import { displayStub } from './helpers/inject.mjs'
import { Servers, lanIp } from './helpers/servers.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const VISIBLE = process.argv.includes('--visible')
const NO_BUILD = process.argv.includes('--no-build')
const SHOTS = join(ROOT, 'e2e', 'shots')
const PASSWORD = 'topo-senha-1'
const TEAM = 'Equipe Topo'

const results = []
const failures = []
let teamCode = ''

function row(name, ok, detail) {
  results.push({ name, ok, detail })
  console.log(`  ${ok ? 'ok   ' : 'FALHA'} ${name}${!ok && detail ? `\n        ${String(detail).slice(0, 700)}` : ''}`)
  if (!ok) failures.push(name)
}

function assert(cond, detail) {
  if (!cond) throw new Error(detail ?? 'condição falsa')
}

async function check(name, fn) {
  try {
    await withTimeout(Promise.resolve(fn()), 40_000, name)
    row(name, true)
  } catch (e) {
    row(name, false, e?.message || e)
  }
}

// A propagação entre dois navegadores passa por hub, cifra e Yjs: o tempo varia. Em vez de
// timeout fixo, tenta o predicado até valer, sem falhar no primeiro quadro perdido.
async function eventually(tab, expr, { timeout = 30_000, every = 250 } = {}) {
  const end = Date.now() + timeout
  let last
  while (Date.now() < end) {
    try { if (await tab.ev(expr)) return true } catch (e) { last = e }
    await sleep(every)
  }
  throw last ?? new Error(`condição não valeu: ${expr.slice(0, 80)}`)
}

async function must(name, fn) {
  try {
    return await withTimeout(Promise.resolve(fn()), 60_000, name)
  } catch (e) {
    row(name, false, e?.message || e)
    throw e
  }
}

// Prova com uma questão de topologia: dois roteadores já ligados, o aluno renomeia e acrescenta.
const STARTER = {
  nodes: [
    { id: 'r0', kind: 'Router', name: 'R0', x: 80, y: 90 },
    { id: 'r1', kind: 'Router', name: 'R1', x: 340, y: 90 },
  ],
  links: [{ id: 'l0', from: 'r0', fromPort: 'Fa0/0', to: 'r1', toPort: 'Fa0/0', kind: 'eSerial' }],
}
const exam = {
  version: 1,
  title: 'Prova de topologia',
  durationMin: 60,
  questions: [
    { id: 't1', type: 'topology', title: 'Monte a rede', statement: 'Renomeie R1 para Borda e ligue um PC.', points: 2, starter: STARTER },
  ],
}
const solutions = { version: 1, solutions: [] }

// ---- passos de tela que o run.mjs já usa, na mesma ordem

// O input é escondido (w=0), então o CDP não consegue definir arquivos nele. O dropzone escuta
// `drop` e lê `dataTransfer.files`, então o arquivo é criado dentro da página.
async function dropJson(tab, index, name, payload) {
  const text = JSON.stringify(payload)
  await tab.ev(`(() => {
    const dt = new DataTransfer()
    dt.items.add(new File([${JSON.stringify(text)}], '${name}', { type: 'application/json' }))
    const dz = document.querySelectorAll('.dropzone')[${index}]
    dz.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
  })()`)
}

async function createRoom(T, origin) {
  await T.navigate(`${origin}/`)
  await T.clickText('Sou professor')
  await T.waitFor(`location.pathname === '/nova'`)
  await T.waitText('Nova sala')
  await dropJson(T, 0, 'exam.json', exam)
  await T.waitText(`1 questões em "${exam.title}"`, { timeout: 45_000 })
  await T.waitFor(`document.querySelectorAll('.dropzone')[1]?.getAttribute('aria-disabled') !== 'true'`)
  await dropJson(T, 1, 'solutions.json', solutions)
  await T.fill('Senha da sala', PASSWORD)
  // A colaboração só existe dentro de uma equipe: o relay do professor envia os updates para
  // os membros do mesmo grupo. Individual cada aluno é a própria equipe e nada se compartilha.
  await T.clickText('Em equipe')
  await T.waitFor(`!!(${T.fieldInput('Máximo por equipe')})`)
  await T.fill('Máximo por equipe', '2')
  // Fluxo manual: o professor libera a questão pelo painel, que é o que este teste exercita.
  await T.clickText('Manual')
  // "Exigir rede sem internet" vem ligado; em headless o isolamento nunca fica verdadeiro e a
  // prova não sai. A sala por código não precisa dele, então é desligado aqui.
  await T.ev(`(() => {
    const label = [...document.querySelectorAll('label.switch')].find(l => /Exigir rede sem internet/.test(l.textContent))
    const box = label?.querySelector('input[type=checkbox]')
    if (box?.checked === true) box.click()
  })()`)
  await T.waitFor(`(() => {
    const label = [...document.querySelectorAll('label.switch')].find(l => /Exigir rede sem internet/.test(l.textContent))
    return label?.querySelector('input[type=checkbox]')?.checked === false
  })()`, { timeout: 10_000 })
  await T.clickText('Criar sala')
  await T.waitFor(`location.pathname.startsWith('/sala/')`, { timeout: 30_000 })
  // O aluno só entra depois que o painel abre o canal com o hub.
  await T.waitText('Conectar ao programa', { timeout: 20_000 })
  await T.clickText('Conectar ao programa')
  await T.waitFor(`document.body.innerText.includes('Conectado') || !!document.querySelector('.dash-fp b')`, { timeout: 30_000 })
  return T.url()
}

// Mesma sequência do e2e/run.mjs: o IP digitado é o do hub na rede local, e o botão de entrar
// é o `.join-inline .pill` ao lado do campo.
async function joinTeam(tab, origin, hubAddr, name, enrollment) {
  await tab.navigate(`${origin}/`)
  await tab.waitText('Sou aluno', { timeout: 30_000 })
  await tab.clickText('Sou aluno')
  await tab.waitFor(`!!(${tab.fieldInput('IP do professor')})`, { timeout: 30_000 })
  await tab.fill('IP do professor', hubAddr)
  await tab.clickSel('.join-inline .pill')
  await tab.waitText('Quem é você?', { timeout: 30_000 })
  await tab.fill('Nome', name)
  await tab.fill('Matrícula (opcional)', enrollment)
  await tab.clickText('Entrar')
  await tab.waitText('Esta sala tem senha', { timeout: 25_000 })
  await tab.fill('Senha da sala', PASSWORD)
  await tab.clickText('Entrar')
  // Depois da senha vem a escolha de equipe (sala em equipe) ou direto a sala de espera
  // (sala individual). Os dois caminhos valem.
  await tab.waitFor(`document.body.innerText.includes('Sua equipe') || document.body.innerText.includes('Compartilhe a tela inteira') || document.body.innerText.includes('Entre em tela cheia')`, { timeout: 30_000 })
}

// Ana cria a equipe e devolve o código; Bruno entra com ele. Mesmos seletores do run.mjs.
// A prova só abre depois de compartilhar a tela inteira e entrar em tela cheia, como no run.mjs.
async function shareAndFullscreen(tab) {
  await tab.clickText('Compartilhar tela')
  await tab.waitText('Entre em tela cheia', { timeout: 25_000 })
  await tab.clickText('Entrar em tela cheia')
  await tab.waitNoText('Entre em tela cheia')
  await tab.waitFor('!!document.fullscreenElement', { timeout: 20_000 })
  // Com internet a sala não libera; bloquear as origens externas é o que o aluno faria.
  await tab.waitText('Bloqueie a internet', { timeout: 20_000 }).catch(() => {})
}

async function createTeam(tab, name) {
  await tab.fill('Nome da equipe', name)
  await tab.clickText('Criar')
  await tab.waitFor(`!!document.querySelector('.team-card .team-code')`, { timeout: 30_000 })
  const code = await tab.ev(`document.querySelector('.team-card .team-code').textContent.trim()`)
  // O servidor só manda a prova quando sabe a equipe: espera o eco do grupo antes de seguir.
  await tab.waitFor(`!!document.querySelector('.team-card')`, { timeout: 20_000 })
  return code
}

async function joinTeamByCode(tab, code) {
  // O modo é escolhido antes: sem isso o campo do código não existe.
  await tab.clickText('Entrar com código')
  await tab.waitFor(`!!(${tab.fieldInput('Código da equipe')})`, { timeout: 15_000 })
  await tab.fill('Código da equipe', code)
  await tab.clickText('Entrar')
}


async function main() {
  mkdirSync(SHOTS, { recursive: true })
  if (!NO_BUILD) {
    const build = spawnSync('npm', ['run', 'build'], { cwd: ROOT, stdio: 'inherit' })
    if (build.status !== 0) throw new Error('build falhou')
  }
  // OBLITA_EXTERNAL=1 usa um servidor já de pé (o serviço oblita-hub), sem subir outro.
  const external = process.env.OBLITA_EXTERNAL === '1'
  const servers = external ? null : await must('site e hub sobem', async () => new Servers(ROOT).start())
  const origin = external ? 'http://127.0.0.1:3000' : servers.origin
  const lan = lanIp() ?? '127.0.0.1'
  const hubAddr = external || !servers.altHub ? lan : `${lan}:${servers.hubPort}`
  console.log(`  site ${origin} · hub ${external ? '7787 (externo)' : servers.hubPort}`)
  const edge = await Edge.launch({ visible: VISIBLE, tag: 'topo' })
  const teacherP = await Person.create(edge, 'professor', { shotsDir: SHOTS })
  const aP = await Person.create(edge, 'Ana', { shotsDir: SHOTS })
  const bP = await Person.create(edge, 'Bruno', { shotsDir: SHOTS })
  // O stub de getDisplayMedia permite ao teste escolher "tela inteira" sem picker.
  for (const p of [aP, bP]) p.inits.push(displayStub(false))
  const BLOCK = ['*www.gstatic.com*', '*1.1.1.1*', '*oblita.giuli.dev*']
  for (const p of [aP, bP]) await p.block(BLOCK)
  const tmp = mkdtempSync(join(tmpdir(), 'oblita-topo-'))
  const T = await teacherP.tab()
  const A = await aP.tab()
  const B = await bP.tab()

  try {
    const roomUrl = await must('professor cria a sala com a prova de topologia', () => createRoom(T, origin))
    check('a sala abre no painel', async () => {
      assert(roomUrl.includes('/sala/'), roomUrl)
    })

    await must('Ana entra e cria a equipe', async () => {
      await joinTeam(A, origin, hubAddr, 'Ana', '2024A')
      teamCode = await createTeam(A, 'Equipe Topo')
      row('Ana vê o código da equipe', /^[A-Z0-9]{6}$/.test(teamCode ?? ''), teamCode)
      await shareAndFullscreen(A)
    })

    await must('Bruno entra na mesma equipe', async () => {
      await joinTeam(B, origin, hubAddr, 'Bruno', '2024B')
      await joinTeamByCode(B, teamCode)
      await shareAndFullscreen(B)
    })

    // O rótulo depende do andamento escolhido: "Começar" no global/manual, "Abrir prova" no
    // cada-um-no-seu-tempo, que é o padrão do formulário.
    await must('professor abre a prova', async () => {
      await T.waitFor(`[...document.querySelectorAll('button, .pill')].some(b => /^(Abrir prova|Começar)$/.test(b.textContent.trim()))`, { timeout: 30_000 })
      const label = await T.ev(`[...document.querySelectorAll('button, .pill')].map(b => b.textContent.trim()).find(t => t === 'Abrir prova' || t === 'Começar')`)
      await T.clickText(label)
      await T.waitFor(`![...document.querySelectorAll('button, .pill')].some(b => /^(Abrir prova|Começar)$/.test(b.textContent.trim()))`, { timeout: 30_000 })
    })

    await must('professor libera a questão', async () => {
      // No fluxo manual cada questão é liberada pelo painel, com um countdown de 3 s antes
      // da transmissão — por isso o clique é feito no elemento, não pelo centro calculado.
      await T.waitFor(`[...document.querySelectorAll('button, .pill')].some(b => b.textContent.trim() === 'Liberar')`, { timeout: 30_000 })
      await T.ev(`[...document.querySelectorAll('button, .pill')].find(b => b.textContent.trim() === 'Liberar')?.click()`)
      await T.waitText('Retirar', { timeout: 30_000 })
    })

    await must('os dois batem o ponto', async () => {
      // Com "cada um no seu tempo" (clock-in) cada aluno começa o próprio relógio.
      for (const tab of [A, B]) {
        const label = await tab.ev(`[...document.querySelectorAll('button, .pill')].map(b => b.textContent.trim()).find(t => /Bater ponto|Começar com a equipe/.test(t)) ?? null`)
        if (label) await tab.clickText(label)
      }
    })

    // Se o canvas não abrir, o diagnóstico vem do motor da sala (que roda no navegador do
    // professor), não de adivinhação pela tela.
    const gate = await T.ev(`(() => {
      const r = window.__room
      if (!r) return 'sem room'
      const out = []
      for (const s of r.students?.values?.() ?? []) out.push(r.examGate(s))
      return JSON.stringify(out)
    })()`)
    console.log('        gate:', gate)

    const clocks = await T.ev(`JSON.stringify(window.__room?.clocks ?? null)`)
    console.log('        clocks:', clocks)
    console.log('        estado aluno:', await A.ev(`(async () => {
      const db = await new Promise((res) => { const r = indexedDB.open('oblita'); r.onsuccess = () => res(r.result); r.onerror = () => res(null) })
      if (!db) return 'sem idb'
      const names = [...db.objectStoreNames]
      return JSON.stringify({ stores: names })
    })()`))
    console.log('        texto aluno:', await A.ev(`document.body.innerText.slice(0,120)`))
    const view = await A.ev(`JSON.stringify({ url: location.pathname, txt: document.body.innerText.slice(0, 200) })`)
    console.log('        aluno vê:', view)

    check('os dois chegam ao canvas de topologia', async () => {
      for (const tab of [A, B]) {
        await tab.waitFor('!!document.querySelector(".topo-host")', { timeout: 40_000 })
      }
    })

    check('o starter do professor aparece para os dois', async () => {
      for (const tab of [A, B]) {
        const nodes = await tab.ev('document.querySelectorAll(".topo-node").length')
        assert(nodes === 2, `esperava 2 nós, veio ${nodes}`)
        const links = await tab.ev('document.querySelectorAll(".topo-link").length')
        assert(links === 1, `esperava 1 cabo, veio ${links}`)
      }
    })

    await check('Ana renomeia R1 e Bruno vê', async () => {
      await A.ev(`(() => {
        const n = [...document.querySelectorAll('.topo-node')].find(e => e.textContent.includes('R1'))
        // PointerEvent sintético não gera evento de clique: o nó é selecionado pelo onclick.
        n.click()
      })()`)
      // O React pinta no próximo frame: o campo só existe depois do re-render.
      await A.waitFor('!!document.querySelector(".topo-name")', { timeout: 10_000 })
      await A.ev(`(() => {
        const i = document.querySelector('.topo-name')
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        set.call(i, 'Borda')
        i.dispatchEvent(new Event('input', { bubbles: true }))
      })()`)
      await sleep(1200)
      await eventually(B, '[...document.querySelectorAll(".topo-node")].some(e => e.textContent.includes("Borda"))', { timeout: 30_000 })
    })

    await check('Bruno adiciona um PC e Ana vê', async () => {
      const before = await A.ev('document.querySelectorAll(".topo-node").length')
      await B.ev(`(() => {
        const p = [...document.querySelectorAll('.topo-pal')].find(e => /PC/i.test(e.textContent))
        p.click()
      })()`)
      await eventually(A, `document.querySelectorAll(".topo-node").length === ${before + 1}`, { timeout: 30_000 })
    })

    await check('edição simultânea em nós diferentes preserva as duas', async () => {
      // Ana move o primeiro nó, Bruno move o segundo, ao mesmo tempo.
      const move = (tab, index, dx, dy) => tab.ev(`(() => {
        const n = document.querySelectorAll('.topo-node')[${index}]
        const r = n.getBoundingClientRect()
        n.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.left + 20, clientY: r.top + 20, pointerId: 7 }))
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + ${dx}, clientY: r.top + ${dy}, pointerId: 7 }))
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r.left + ${dx}, clientY: r.top + ${dy}, pointerId: 7 }))
      })()`)
      await Promise.all([move(A, 0, 60, 40), move(B, 1, -50, 30)])
      await sleep(1500)
      const posA = await A.ev('[...document.querySelectorAll(".topo-node")].map(e => e.style.left + "," + e.style.top).join("|")')
      await eventually(B, `[...document.querySelectorAll(".topo-node")].map(e => e.style.left + "," + e.style.top).join("|") === ${JSON.stringify(posA)}`, { timeout: 30_000 })
    })

    await check('cabo criado por um aparece no outro', async () => {
      const before = await A.ev('document.querySelectorAll(".topo-link").length')
      // O React escuta `change` na raiz; usar o setter nativo preserva o comportamento do
      // controle, e o evento precisa borbulhar a partir do próprio select.
      await A.ev(`(() => {
        const sel = document.querySelector('.topo-tools select')
        if (!sel) return 'sem select'
        const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set
        setter.call(sel, 'eCopper')
        sel.dispatchEvent(new Event('change', { bubbles: true }))
        return sel.value
      })()`)
      // Dois cliques separados: o primeiro arma a origem (o React precisa repintar antes do
      // segundo, senão `from` ainda está vazio e o segundo clique só troca a origem).
      await A.ev(`document.querySelectorAll('.topo-node')[0].click()`)
      await sleep(400)
      await A.ev(`(() => { const n = document.querySelectorAll('.topo-node'); n[n.length - 1].click() })()`)
      await eventually(B, `document.querySelectorAll(".topo-link").length === ${before + 1}`, { timeout: 30_000 })
    })

    await check('clique no cabo remove, e o outro vê sumir', async () => {
      const before = await B.ev('document.querySelectorAll(".topo-link").length')
      await B.ev('document.querySelector(".topo-link").dispatchEvent(new MouseEvent("click", { bubbles: true }))')
      await eventually(A, `document.querySelectorAll(".topo-link").length === ${before - 1}`, { timeout: 30_000 })
    })

    check('o motor da sala tem a topologia editada', async () => {
      // O que o painel exporta e corrige sai do documento da equipe; este é o mesmo snapshot.
      const snap = await T.ev(`(() => {
        const r = window.__room
        const teams = [...(r?.teams?.values?.() ?? [])]
        const out = teams.map((t) => {
          const doc = r.docOf(t)
          const nodes = [...(doc.doc.getMap('topo:t1')?.entries?.() ?? [])].map(([id, m]) => ({ id, name: m.get('name') }))
          return { key: t.key, stateLen: doc.encodeState().length, keys: [...doc.doc.share.keys()], nodes, links: [...(doc.doc.getMap('toplinks:t1')?.keys?.() ?? [])].length }
        })
        return JSON.stringify(out)
      })()`)
      // `teams` guarda uma entrada por aluno individual (`s:<id>`) e uma por equipe (`g:<id>`).
      // A colaboração vive na da equipe, que é a que tem documento com conteúdo.
      const all = typeof snap === 'string' ? JSON.parse(snap) : snap
      const teamDoc = all.find((t) => t.key.startsWith('g:') && t.nodes.length > 0)
      assert(teamDoc, `nenhum documento de equipe com nós: ${snap}`)
      const names = teamDoc.nodes.map((n) => n.name)
      // Ana renomeou R1; o professor precisa ver o mesmo documento que os alunos editaram.
      assert(names.includes('Borda'), `sem o nome editado: ${snap}`)
      assert(teamDoc.nodes.length >= 3, `esperava 3+ nós: ${snap}`)
    })

    await A.shot('topology-ana')
    await B.shot('topology-bruno')
    await T.shot('topology-professor')

    check('sem erros de página nos três', async () => {
      const all = [T, A, B].flatMap((t) => t.errors.map((e) => `${t.person.name}: ${e}`))
      assert(all.length === 0, all.slice(0, 3).join(' | '))
    })
  } finally {
    await sleep(300)
    for (const t of [T, A, B]) await t.close().catch(() => {})
    await edge.close().catch(() => {})
    if (servers) await Promise.resolve(servers.stop?.()).catch(() => {})
    rmSync(tmp, { recursive: true, force: true })
  }

  const ok = results.filter((r) => r.ok).length
  console.log(`\n${ok}/${results.length} checks`)
  if (failures.length) {
    console.log('falhas:', failures.join(', '))
    process.exit(1)
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
