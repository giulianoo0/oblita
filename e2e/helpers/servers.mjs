// Sobe o site e o hub, e deixa derrubar o hub no meio da prova, como quem fecha o programa.
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { killTree, sleep } from './cdp.mjs'

// O site precisa da porta em loopback; um listener em outro IP da máquina (VPN, container)
// faz o bind em 0.0.0.0 falhar sem que a porta esteja realmente ocupada para o teste.
const portFree = async (port) => {
  const tryBind = (host) =>
    new Promise((res) => {
      const srv = createServer()
      srv.once('error', () => res(false))
      srv.listen(port, host, () => srv.close(() => res(true)))
    })
  if (await tryBind('0.0.0.0')) return true
  // 0.0.0.0 falhou por um listener em IP específico; o teste usa localhost, então basta o IPv4.
  return tryBind('127.0.0.1')
}

// Só faixa privada: o endereço de VPN (100.x) não conta como rede local para o navegador.
export function lanIp() {
  const all = Object.values(networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address)
  return all.find((a) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a)) ?? null
}

export class Servers {
  constructor(root) {
    this.root = root
    this.bun = join(root, 'node_modules', 'bun', 'bin', 'bun.exe')
    this.site = null
    this.hub = null
    this.log = ''
  }

  spawn(args, env = {}) {
    const p = spawn(this.bun, args, { cwd: this.root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } })
    p.stdout.on('data', (d) => (this.log += d))
    p.stderr.on('data', (d) => (this.log += d))
    return p
  }

  async waitUp(url, ms = 15000) {
    const start = Date.now()
    while (Date.now() - start < ms) {
      try {
        if ((await fetch(url, { signal: AbortSignal.timeout(1000) })).ok) return
      } catch {}
      await sleep(100)
    }
    throw new Error(`não subiu: ${url}\n${this.log.slice(-800)}`)
  }

  async start() {
    // O hub só entrega o token às origens conhecidas: 3000, 5173 e 3067. As duas primeiras são
    // as do dev comum; a 3067 é o modo HTTPS documentado e serve de saída quando as outras estão
    // ocupadas por outro projeto na máquina.
    // A 3067 é FRONT_PORT: nela o app se considera servido pelo programa do professor e pula o
    // passo do IP, então não serve para testar a entrada do aluno. Só 3000 e 5173 valem.
    const forced = Number(process.env.OBLITA_TEST_PORT || 0)
    if (forced === 3067) throw new Error('3067 é FRONT_PORT: o formulário de entrada do aluno não aparece nela')
    const candidates = forced ? [forced] : [3000, 5173]
    this.sitePort = null
    for (const port of candidates) if (await portFree(port)) { this.sitePort = port; break }
    if (!this.sitePort) throw new Error(`portas ${candidates.join(', ')} ocupadas: o hub recusaria o painel em qualquer outra`)
    this.origin = `http://127.0.0.1:${this.sitePort}`
    this.hubPort = 7787
    this.combined = this.sitePort === 3000 && (await portFree(7787))
    if (this.combined) {
      await this.startCombined()
      return this
    }
    if (!(await portFree(7787))) {
      this.hubPort = 17787
      for (let p = 17787; p < 17800; p++) {
        if (await portFree(p)) {
          this.hubPort = p
          break
        }
      }
    }
    // HOST_BIND em loopback IPv4: a máquina pode ter outro dev server em ::1 ou num IP de VPN
    // usando a mesma porta, e o teste só precisa de localhost.
    this.site = this.spawn(['server/index.ts'], { PORT: String(this.sitePort), HOST_BIND: '127.0.0.1' })
    await this.waitUp(`${this.origin}/healthz`)
    await this.startHub()
    return this
  }

  async startCombined() {
    this.site = this.spawn(['server/index.ts', '--hub'], { HOST_BIND: '127.0.0.1' })
    await this.waitUp(`${this.origin}/healthz`)
    await this.waitUp(`http://127.0.0.1:${this.hubPort}/ping`)
  }

  get altHub() {
    return this.hubPort !== 7787
  }

  async startHub() {
    if (this.combined) return this.startCombined()
    this.hub = this.spawn(['e2e/helpers/hub.ts', String(this.hubPort)])
    await this.waitUp(`http://127.0.0.1:${this.hubPort}/ping`)
  }

  // Na forma combinada o site cai junto, o que é ainda mais duro: as páginas vêm do service worker.
  async killHub() {
    if (this.combined) {
      killTree(this.site)
      this.site = null
    } else {
      killTree(this.hub)
      this.hub = null
    }
    for (let i = 0; i < 50; i++) {
      try {
        await fetch(`http://127.0.0.1:${this.hubPort}/ping`, { signal: AbortSignal.timeout(300) })
        await sleep(100)
      } catch {
        return
      }
    }
    throw new Error('o hub não caiu')
  }

  stop() {
    killTree(this.site)
    killTree(this.hub)
    this.site = this.hub = null
  }
}
