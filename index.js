/**
 * Strata status — Host half.
 *
 * Probes the local Strata inference server (an OpenAI-compatible HTTP server
 * started by `strata launch`) and serves one small JSON snapshot on an exact
 * `/api` Fetch route for this bundle's composer badge.
 *
 * The snapshot answers one question with the server's own vocabulary: what is
 * Strata doing right now — `idle`, `reading` (fresh prefill), `generating`
 * (decoding), `queued` (nothing active but requests waiting) — and `error`
 * when the probe itself fails, which also covers a stopped unit. The engine's
 * `/metrics` `live` block is the source: it carries `state`, `queued`,
 * `phase`, token counters and speed; this half folds it into the fields the
 * badge renders and nothing else.
 *
 * The API key is resolved through DSH's own credential layers under the name
 * `apiKeyEnv`: the configured credential store first — the same ref the strata
 * model provider uses (`refs: STRATA_API_KEY` in the credentials store) — then
 * the Host process environment, or a literal `apiKey` on the row. It is never
 * echoed: the snapshot carries state and counters only.
 *
 * Probing idles when no page has polled for `idleTimeoutMs`, so a closed
 * browser costs nothing; the next poll restarts it.
 *
 * Only `node:*` would be imported if anything were needed: this module imports
 * nothing at all, so the bundle works with no dependencies.
 *
 * @module @local/strata-status
 */

/** Loader name used in diagnostics. */
export const name = 'strata-status'

/** Services this plugin needs: the exact Fetch route registry. */
export const inject = ['connection']

/** Exact route below the shared `/api` channel, polled by this bundle's badge. */
export const ROUTE_PATH = '/api/strata-status/snapshot'

/** Configuration defaults, applied to any omitted field. */
const DEFAULTS = {
  /** Strata HTTP origin, without a trailing slash. */
  baseUrl: 'http://127.0.0.1:8080',
  /** Endpoint whose JSON carries the `live` state block. */
  statusPath: '/metrics',
  /** Host environment variable holding the server's API key. */
  apiKeyEnv: 'STRATA_API_KEY',
  /** Literal API key; wins over `apiKeyEnv` when non-empty. */
  apiKey: '',
  /** Milliseconds between probes. */
  pollIntervalMs: 1200,
  /** Milliseconds for one probe before it counts as failed. */
  probeTimeoutMs: 2500,
  /** Stop probing this long after the last route poll; 0 probes always. */
  idleTimeoutMs: 90000,
}

/** Numeric configuration fields with their bounds. */
const NUMBER_FIELDS = {
  pollIntervalMs: [300, 60000],
  probeTimeoutMs: [200, 15000],
  idleTimeoutMs: [0, 86400000],
}

/** States the badge renders as-is; anything else falls back as in `foldState`. */
const KNOWN_STATES = new Set(['idle', 'reading', 'generating'])

/**
 * Read one value as a finite number or null.
 * @param value - candidate value from the engine payload.
 * @returns the number, or null when absent or not finite.
 */
function numOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * Fold one `/metrics` payload into the small badge-facing snapshot.
 * @param payload - raw engine JSON.
 * @param at - epoch ms of the probe.
 * @returns the snapshot the route serves on success.
 */
function foldState(payload, at) {
  const live = payload && typeof payload.live === 'object' && payload.live !== null ? payload.live : {}
  const engine = payload && typeof payload.engine === 'object' && payload.engine !== null ? payload.engine : {}
  const queued = numOrNull(live.queued) ?? 0
  const rawState = typeof live.state === 'string' ? live.state : ''
  let state = KNOWN_STATES.has(rawState) ? rawState : 'idle'
  if (queued > 0 && state !== 'reading' && state !== 'generating') state = 'queued'
  return {
    ok: true,
    state,
    rawState,
    queued,
    phase: typeof live.phase === 'string' ? live.phase : '',
    generated: numOrNull(live.generated),
    maxTokens: numOrNull(live.max_tokens),
    promptTokens: numOrNull(live.prompt_tokens),
    promptRead: numOrNull(live.prompt_read),
    promptTotal: numOrNull(live.prompt_total),
    elapsedS: numOrNull(live.elapsed_s),
    tokS: numOrNull(live.tok_s),
    reused: numOrNull(live.reused),
    model: typeof engine.model === 'string' ? engine.model : '',
    maxContext: numOrNull(engine.max_context),
    engineVersion: typeof engine.version === 'string' ? engine.version : '',
    error: '',
    sampledAt: at,
  }
}

/**
 * Validate the patch-layer configuration without a schema dependency.
 * @param config - raw row config.
 * @returns the merged configuration.
 */
function resolveConfig(config) {
  const merged = { ...DEFAULTS, ...(config ?? {}) }
  for (const key of ['baseUrl', 'statusPath', 'apiKeyEnv', 'apiKey']) {
    if (typeof merged[key] !== 'string') throw new Error(`${name}: config ${key} must be a string`)
  }
  if (!/^https?:\/\/[^/]+$/.test(merged.baseUrl)) {
    throw new Error(`${name}: config baseUrl must be an http(s) origin without a path, got ${JSON.stringify(merged.baseUrl)}`)
  }
  if (!merged.statusPath.startsWith('/')) {
    throw new Error(`${name}: config statusPath must start with "/", got ${JSON.stringify(merged.statusPath)}`)
  }
  for (const [key, [min, max]] of Object.entries(NUMBER_FIELDS)) {
    const value = merged[key]
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      throw new Error(`${name}: config ${key} must be a number between ${min} and ${max}`)
    }
  }
  return merged
}

/** One probe loop plus the snapshot it last produced. */
class Sampler {
  /**
   * @param config - resolved configuration.
   * @param logger - Host logger for transition warnings.
   * @param ctx - Host context, used to reach the optional credentials service.
   */
  constructor(config, logger, ctx) {
    this.config = config
    this.logger = logger
    this.ctx = ctx
    /** The credential resolved so far; cleared on every probe failure. */
    this.cachedKey = ''
    /** Last snapshot; null until the first probe settles. */
    this.snapshot = null
    /** Epoch ms of the last route poll; paces the idle stop. */
    this.lastRequestedAt = 0
    /** Probe interval handle; null while probing idles. */
    this.timer = null
    /** The probe in flight, so overlapping calls share it. */
    this.inFlight = null
  }

  /**
   * Resolve the API key through the credential layers DSH itself uses: the
   * configured store first (`credentials.resolve` covers refs like the model
   * provider's `apiKeyEnv`), then a literal, then the process environment.
   * The value is cached until a probe fails, so key rotation re-resolves.
   * @returns the bearer token, or '' when unconfigured.
   */
  async resolveKey() {
    if (this.config.apiKey !== '') return this.config.apiKey
    if (this.cachedKey !== '') return this.cachedKey
    const credentials = typeof this.ctx.get === 'function' ? this.ctx.get('credentials') : this.ctx.credentials
    if (credentials !== undefined) {
      try {
        const resolved = await credentials.resolve(this.config.apiKeyEnv)
        const value = resolved !== undefined && typeof resolved.value === 'string' ? resolved.value : ''
        if (value !== '') {
          this.cachedKey = value
          return value
        }
      } catch (error) {
        this.logger?.warn?.(`${name}: credential ${this.config.apiKeyEnv} failed to resolve: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const value = process.env[this.config.apiKeyEnv]
    return typeof value === 'string' ? value : ''
  }

  /** One HTTP probe of the configured status endpoint. */
  async probe() {
    const headers = { accept: 'application/json' }
    const key = await this.resolveKey()
    if (key !== '') headers.authorization = `Bearer ${key}`
    const response = await fetch(this.config.baseUrl + this.config.statusPath, {
      headers,
      cache: 'no-store',
      signal: AbortSignal.timeout(this.config.probeTimeoutMs),
    })
    // Cancel only bodies that were never read, and never let cleanup itself
    // fail the probe: cancel() throws synchronously on a consumed (locked)
    // stream, which would otherwise turn every successful json() into an error.
    const drop = () => {
      try {
        void response.body?.cancel?.()?.catch?.(() => {})
      } catch {
        // A locked or already-consumed body needs no cleanup.
      }
    }
    if (response.status === 401) {
      this.cachedKey = ''
      drop()
      throw new Error(`HTTP 401 (credential ${this.config.apiKeyEnv} missing or wrong)`)
    }
    if (!response.ok) {
      drop()
      throw new Error(`HTTP ${response.status}`)
    }
    return await response.json()
  }

  /** Probe once (or join the probe in flight) and fold the result into the snapshot. */
  async sampleOnce() {
    if (this.inFlight !== null) return this.inFlight
    this.inFlight = (async () => {
      try {
        const payload = await this.probe()
        this.snapshot = foldState(payload, Date.now())
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const previous = this.snapshot ?? {}
        // Keep the last good counters for the tooltip, but the state itself is Error.
        this.snapshot = { ...previous, ok: false, state: 'error', error: message, sampledAt: Date.now() }
        if (previous.ok !== false) this.logger?.warn?.(`${name}: Strata probe failed: ${message}`)
      } finally {
        this.inFlight = null
      }
    })()
    return this.inFlight
  }

  /** Start the probe loop unless it already runs. */
  ensureLoop() {
    if (this.timer !== null) return
    this.timer = setInterval(() => {
      void this.sampleOnce()
      if (this.config.idleTimeoutMs > 0 && Date.now() - this.lastRequestedAt > this.config.idleTimeoutMs) this.stop()
    }, this.config.pollIntervalMs)
  }

  /** Stop the probe loop. */
  stop() {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  /**
   * Answer one route poll with the current snapshot.
   * @param request - the incoming Fetch request.
   * @returns the JSON Response.
   */
  async respond(request) {
    this.lastRequestedAt = Date.now()
    this.ensureLoop()
    // Answer with a live reading: after the idle-stop the loop is off, so a
    // route poll on an older snapshot re-probes instead of serving stale state.
    const ageMs = this.snapshot === null ? Infinity : Date.now() - this.snapshot.sampledAt
    if (ageMs > this.config.pollIntervalMs) await this.sampleOnce()
    void request
    const body = {
      ...(this.snapshot ?? { ok: false, state: 'error', error: 'not sampled', sampledAt: 0 }),
      intervalMs: this.config.pollIntervalMs,
    }
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    })
  }
}

/**
 * Register the probe loop and its snapshot route.
 * @param ctx - Host context carrying the Fetch route registry.
 * @param config - the row's config.
 * @returns {void}
 */
export function apply(ctx, config) {
  const resolved = resolveConfig(config)
  const sampler = new Sampler(resolved, ctx.logger, ctx)
  ctx.effect(async () => {
    const disposeRoute = await ctx.connection.fetch.register({
      path: ROUTE_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: request => sampler.respond(request),
    })
    // A small Host face so other plugins, and a debugging agent, can read the
    // same snapshot the badge polls.
    const disposeService = ctx.provide('strataStatus', {
      snapshot: () => sampler.snapshot,
      status: () => ({
        polling: sampler.timer !== null,
        baseUrl: resolved.baseUrl,
        statusPath: resolved.statusPath,
        intervalMs: resolved.pollIntervalMs,
        sampledAt: sampler.snapshot?.sampledAt ?? 0,
        requestedAt: sampler.lastRequestedAt,
        hasKey: sampler.cachedKey !== '' || resolved.apiKey !== '',
      }),
    })
    return () => {
      sampler.stop()
      disposeService()
      return disposeRoute()
    }
  }, 'strata-status: probe loop and snapshot route')
}
