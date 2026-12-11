const blockSize = 128 * 1024

function encodeBlock(bytes) {
  let binary = ''
  for (let start = 0; start < bytes.length; start += 8192) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 8192))
  }
  return btoa(binary)
}

function cancelled() {
  return new DOMException('La pista cambió.', 'AbortError')
}

const emptyState = { time: 0, duration: NaN, paused: true, ended: false, error: null }

class NativeAudio extends EventTarget {
  #plugin
  #source
  #state = emptyState
  #sourceId
  #playRequest = 0
  #pendingRate = 1
  #ready = Promise.resolve()
  #listener

  constructor(plugin) {
    super()
    this.#plugin = plugin
    this.#listener = Promise.resolve(plugin.addListener('state', state => this.#receive(state)))
  }

  get currentSrc() { return this.#sourceId || '' }
  get currentTime() { return this.#state.time }
  set currentTime(value) {
    if (!Number.isFinite(value) || value < 0) return
    this.#state = { ...this.#state, time: value, ended: false }
    this.#command('seek', value)
  }
  get duration() { return this.#state.duration }
  get paused() { return this.#state.paused }
  get ended() { return this.#state.ended }
  get error() { return this.#state.error }
  get playbackRate() { return this.#pendingRate }
  set playbackRate(value) {
    if (this.#pendingRate === value) return
    this.#pendingRate = value
    this.#command('rate', value)
  }

  setBookSource(source, metadata, position) {
    this.#source = { source, metadata, position }
    this.load()
    return this.#sourceId
  }

  hasAttribute(name) { return name === 'src' && !!this.#source }
  removeAttribute(name) {
    if (name !== 'src' || !this.#sourceId) return
    const sourceId = this.#sourceId
    this.#source = undefined
    this.#sourceId = undefined
    this.#state = emptyState
    this.#playRequest++
    this.#plugin.transport({ sourceId, command: 'close' }).catch(() => {})
  }

  load() {
    if (!this.#source) return
    const sourceId = 'native-' + (globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2))
    this.#sourceId = sourceId
    this.#state = emptyState
    this.#ready = this.#open(sourceId, this.#source)
    this.#ready.catch(error => {
      if (this.#sourceId === sourceId) this.#receive({ sourceId, ...emptyState, error: error.message })
    })
  }

  async play() {
    const sourceId = this.#sourceId
    const request = ++this.#playRequest
    await this.#ready
    if (!sourceId || sourceId !== this.#sourceId || request !== this.#playRequest) throw cancelled()
    await this.#plugin.transport({ sourceId, command: 'play', value: this.#pendingRate })
  }

  pause() {
    this.#playRequest++
    this.#command('pause')
  }

  async #open(sourceId, { source, metadata, position }) {
    await this.#listener
    if (sourceId !== this.#sourceId) throw cancelled()
    const local = source instanceof Blob
    if (local && !source.size) throw new Error('El archivo de audio está vacío.')
    const extension = local
      ? source.name?.match(/\.[0-9a-z]+$/i)?.[0]?.slice(1) || (source.type === 'audio/wav' ? 'wav' : 'm4a')
      : ''
    await this.#plugin.open({ sourceId, ...metadata, position, extension, url: local ? '' : source })
    if (!local) return
    for (let start = 0; start < source.size; start += blockSize) {
      const end = Math.min(start + blockSize, source.size)
      const bytes = new Uint8Array(await source.slice(start, end).arrayBuffer())
      if (sourceId !== this.#sourceId) throw cancelled()
      await this.#plugin.append({ sourceId, base64: encodeBlock(bytes), complete: end === source.size })
    }
  }

  #command(command, value) {
    const sourceId = this.#sourceId
    if (!sourceId) return
    this.#ready.then(() => {
      if (sourceId === this.#sourceId) return this.#plugin.transport({ sourceId, command, value })
    }).catch(() => {})
  }

  #receive(state) {
    if (state.sourceId !== this.#sourceId) return
    const previous = this.#state
    this.#state = state
    if (state.error) {
      this.dispatchEvent(new Event('error'))
      return
    }
    if (state.duration > 0 && !(previous.duration > 0)) this.dispatchEvent(new Event('loadedmetadata'))
    if (state.time !== previous.time) this.dispatchEvent(new Event('timeupdate'))
    if (state.paused !== previous.paused) this.dispatchEvent(new Event(state.paused ? 'pause' : 'playing'))
    if (state.ended && !previous.ended) this.dispatchEvent(new Event('ended'))
  }
}

export function createAudioTransport(element, plugin = globalThis.Capacitor?.Plugins?.LumbreAudio) {
  return plugin ? new NativeAudio(plugin) : element
}
