// Transcrição da gravação de tela, para o professor revisar sem assistir tudo.
//
// Dois motores, escolhidos pelo que a máquina tem:
//
//   1. Web Speech API (Chrome/Edge). Sem download, multilíngue, mas o áudio sai da máquina para
//      o serviço do navegador — e o modo offline do oblita não garante que ele exista. Some
//      quando não há internet, então serve para revisão depois da prova, nunca durante.
//   2. Parakeet v3 em ONNX/WASM. 100% local, 25 línguas europeias (português incluído). Custa
//      um download único de ~622 MB (encoder int8) e roda a 1x em CPU; o áudio nunca sai.
//
// A escolha é do professor, e a interface diz qual está em uso: prometer "local" e usar a Web
// Speech seria mentira, e prometer "funciona offline" com um download de 622 MB também.

export type Engine = 'speech' | 'parakeet'

export interface TranscriptLine {
  /** Segundos desde o começo do segmento. */
  at: number
  text: string
}

export interface TranscriptResult {
  engine: Engine
  lang: string
  lines: TranscriptLine[]
  /** Vazio quando deu certo. */
  error?: string
}

/** O Chrome expõe a API com prefixo; Safari e Firefox expõem só o prefixo, ou nada. */
export function speechAvailable(): boolean {
  if (typeof window === 'undefined') return false
  return !!(window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown }).SpeechRecognition
    || !!(window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition
}

/** O Parakeet precisa de WASM (sempre há) e de ~700 MB livres para o cache do navegador. */
export async function parakeetCacheReady(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return false
  const { quota = 0, usage = 0 } = await navigator.storage.estimate()
  return quota - usage > 800 * 1024 * 1024
}

const SPEECH_LANG: Record<string, string> = { pt: 'pt-BR', en: 'en-US', es: 'es-ES' }

/**
 * Transcreve um trecho de áudio com a Web Speech API.
 *
 * Ela escuta o microfone, não um arquivo. Para transcrever a gravação, o áudio é tocado num
 * elemento e capturado por `captureStream()`, que o Chrome roteia como entrada de áudio do
 * sistema. É o único caminho sem servidor próprio, e é por isso que esse motor só vale com
 * internet: quem transcreve é o serviço do navegador.
 */
export function transcribeWithSpeech(
  audio: HTMLAudioElement,
  lang: string,
  onLine: (line: TranscriptLine) => void,
  signal?: AbortSignal,
): Promise<TranscriptResult> {
  const Ctor =
    (window as unknown as { SpeechRecognition?: new () => SpeechRecognition }).SpeechRecognition ??
    (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognition }).webkitSpeechRecognition
  const lines: TranscriptLine[] = []
  return new Promise((resolve) => {
    if (!Ctor) {
      return resolve({ engine: 'speech', lang, lines, error: 'Este navegador não tem reconhecimento de fala. Use o Parakeet.' })
    }
    const rec = new Ctor()
    rec.lang = SPEECH_LANG[lang] ?? lang
    rec.continuous = true
    rec.interimResults = true
    const started = performance.now()
    let stopped = false
    const finish = (error?: string) => {
      if (stopped) return
      stopped = true
      try { rec.stop() } catch {}
      audio.pause()
      resolve({ engine: 'speech', lang, lines, error })
    }
    rec.onresult = (event: SpeechRecognitionEvent) => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]
        const text = result[0]?.transcript?.trim()
        if (!text) continue
        if (result.isFinal) {
          const line = { at: Math.round((performance.now() - started) / 1000), text }
          lines.push(line)
          onLine(line)
        }
      }
    }
    rec.onerror = (event: SpeechRecognitionErrorEvent) => {
      // "no-speech" e "aborted" são rotina num trecho silencioso, não falha.
      if (event.error === 'no-speech' || event.error === 'aborted') return
      finish(event.error === 'network' ? 'Sem internet: a Web Speech não funciona offline.' : event.error)
    }
    rec.onend = () => finish()
    signal?.addEventListener('abort', () => finish('cancelado'), { once: true })
    rec.start()
    void audio.play().catch(() => finish('não foi possível tocar o áudio da gravação'))
  })
}

/**
 * Transcreve um trecho com o Parakeet, 100% local.
 *
 * O pacote e o modelo entram por `import()` dinâmico: quem nunca usa não paga o download.
 * O áudio do `<video>` vai para um `AudioContext` e é reamostrado para 16 kHz mono, que é o
 * que o modelo espera.
 */
export async function transcribeWithParakeet(
  blob: Blob,
  lang: string,
  onProgress: (note: string) => void,
  onLine: (line: TranscriptLine) => void,
  signal?: AbortSignal,
): Promise<TranscriptResult> {
  const lines: TranscriptLine[] = []
  try {
    onProgress('carregando o modelo (622 MB na primeira vez)…')
    const mod = await import('parakeet.js')
    const model = await mod.fromHub('parakeet-tdt-0.6b-v3', { backend: 'wasm', encoderQuant: 'int8', decoderQuant: 'int8' })
    onProgress('decodificando o áudio…')
    const pcm = await blobToMono16k(blob)
    if (signal?.aborted) throw new Error('cancelado')
    onProgress('transcrevendo…')
    const started = performance.now()
    const result = await model.transcribeLongAudio(pcm, 16000, { returnTimestamps: true })
    for (const piece of result.segments ?? []) {
      const line = { at: Math.round(piece.start ?? 0), text: String(piece.text ?? '').trim() }
      if (!line.text) continue
      lines.push(line)
      onLine(line)
    }
    if (!lines.length && result.utterance_text) {
      lines.push({ at: 0, text: String(result.utterance_text).trim() })
      onLine(lines[0])
    }
    onProgress(`pronto em ${Math.round((performance.now() - started) / 1000)}s`)
    return { engine: 'parakeet', lang, lines }
  } catch (error) {
    return { engine: 'parakeet', lang, lines, error: error instanceof Error ? error.message : String(error) }
  }
}

/** Decodifica qualquer contêiner que o `<audio>` aceite e devolve mono a 16 kHz. */
async function blobToMono16k(blob: Blob): Promise<Float32Array> {
  const ctx = new OfflineAudioContext(1, 1, 16000)
  const decoded = await ctx.decodeAudioData(await blob.arrayBuffer())
  const source = new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000)
  const node = source.createBufferSource()
  node.buffer = decoded
  node.connect(source.destination)
  node.start()
  const rendered = await source.startRendering()
  return rendered.getChannelData(0)
}
