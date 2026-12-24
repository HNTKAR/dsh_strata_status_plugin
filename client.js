/**
 * Strata status — Client half.
 *
 * Registers one ambient entry in the composer dock — the row below the chat
 * box that already carries the context-usage meter — and renders the Strata
 * engine's live state there: a colored dot plus a short word, `Idle`,
 * `Reading`, `Generating`, `Queued` or `Error`. The entry sets flex `order`
 * above the host meter's default, so it lands to the meter's right. The
 * tooltip carries what the engine adds: phase, queue depth, generated/max
 * tokens, decode speed, and the model with its context capacity.
 *
 * Written for the browser module table: React comes from `require('react')`
 * and the styles are a component-local element, so unmounting removes them.
 * Colors use the host's `--dsw-alias-state-*` theme tokens.
 *
 * @module @local/strata-status/client
 */
window.__ModuleLoader__.load({
  id: '@local/strata-status',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** NAMESPACE of the registered copy. */
    const NAMESPACE = 'strataStatus'
    /** Same exact route the Host half registers, relative to the page. */
    const ROUTE = 'api/strata-status/snapshot'
    /** Milliseconds between polls of the Host snapshot, until the Host names its own beat. */
    const POLL_MS = 1200

    /** Feature copy. */
    const DICTIONARY = {
      ja: {
        title: 'Strata',
        idle: 'アイドル',
        reading: '読み込み中',
        generating: '生成中',
        queued: '待機',
        error: 'エラー',
        offline: 'ホストに接続できません',
        modelLine: 'モデル {model} ・ コンテキスト {context}',
        engineLine: 'エンジン {version}',
        phaseLine: 'フェーズ: {phase}',
        genLine: '生成 {generated} / {max} トークン',
        readingLine: '読み込み {read} / {total} トークン',
        speedLine: '生成速度 {speed} tok/s',
        queuedLine: '待機 {count} 件',
        elapsedLine: '経過 {value} 秒',
        updatedLine: '{value} 秒前に更新',
      },
      en: {
        title: 'Strata',
        idle: 'Idle',
        reading: 'Reading',
        generating: 'Generating',
        queued: 'Queued',
        error: 'Error',
        offline: 'No host connection',
        modelLine: 'model {model} · context {context}',
        engineLine: 'engine {version}',
        phaseLine: 'phase: {phase}',
        genLine: '{generated} / {max} tokens generated',
        readingLine: 'reading {read} / {total} tokens',
        speedLine: '{speed} tok/s',
        queuedLine: '{count} queued',
        elapsedLine: '{value}s elapsed',
        updatedLine: 'updated {value}s ago',
      },
    }

    /** Component-local stylesheet: state colors from the host theme tokens. */
    const CSS = `
.sst-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 1px 2px;
  border-radius: 4px;
  /* Match the host dock readings (StatsPills .anchor, ContextMeter .trigger) so the badge scales with the user's text setting. */
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: 20px;
  white-space: nowrap;
  color: var(--dsw-alias-label-secondary);
  user-select: none;
}
.sst-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--sst-state, var(--dsw-alias-state-idle-primary));
}
.sst-state { color: var(--sst-state, var(--dsw-alias-label-secondary)); }
.sst-idle { --sst-state: var(--dsw-alias-state-idle-primary); }
.sst-reading { --sst-state: var(--dsw-alias-brand-primary); }
.sst-generating { --sst-state: var(--dsw-alias-state-success-primary); }
.sst-queued { --sst-state: var(--dsw-alias-state-warn-primary); }
.sst-error { --sst-state: var(--dsw-alias-state-error-primary); }
.sst-unknown { --sst-state: var(--dsw-alias-label-secondary); }
.sst-live .sst-dot { animation: sst-pulse 1.1s ease-in-out infinite; }
.sst-queued-count { color: var(--dsw-alias-state-warn-primary); }
@keyframes sst-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}
@media (prefers-reduced-motion: reduce) {
  .sst-live .sst-dot { animation: none; }
}
`

    /**
     * Format a token count compactly.
     * @param value - token count or null.
     * @returns the digits, or '—' when unknown.
     */
    function tokens(value) {
      if (typeof value !== 'number') return '—'
      if (value < 10000) return String(Math.round(value))
      if (value < 1000000) return `${(value / 1000).toFixed(1)}k`
      return `${(value / 1000000).toFixed(1)}M`
    }

    /**
     * Format a decimal or null.
     * @param value - the number or null.
     * @param digits - kept decimals.
     * @returns the digits, or '—' when unknown.
     */
    function decimals(value, digits) {
      return typeof value === 'number' ? value.toFixed(digits) : '—'
    }

    /**
     * Poll the Host snapshot while the badge is mounted.
     * @returns {{ data: any, routeError: string }} the latest snapshot and any route failure.
     */
    function useSnapshot() {
      const [data, setData] = React.useState(null)
      const [routeError, setRouteError] = React.useState('')
      // The Host's own probe beat paces the poll, so a slower config stays slower.
      const intervalRef = React.useRef(null)
      const mounted = React.useRef(true)
      /** The request in flight, so unmounting can drop it. */
      const inFlight = React.useRef(null)

      const load = React.useCallback(async () => {
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        inFlight.current = controller
        try {
          const response = await fetch(ROUTE, { cache: 'no-store', signal: controller === null ? undefined : controller.signal })
          if (!response.ok) {
            setRouteError(`HTTP ${response.status}`)
            return
          }
          const payload = await response.json()
          intervalRef.current = typeof payload.intervalMs === 'number' ? payload.intervalMs : null
          if (mounted.current) {
            setRouteError('')
            setData(payload)
          }
        } catch (error) {
          if (!mounted.current || (error && /** @type {{ name?: string }} */ (error).name === 'AbortError')) return
          setRouteError(error instanceof Error ? error.message : String(error))
        } finally {
          if (inFlight.current === controller) inFlight.current = null
        }
      }, [])

      React.useEffect(() => {
        mounted.current = true
        let stopped = false
        let timer = 0
        const step = async () => {
          await load()
          if (!stopped) timer = setTimeout(step, Math.max(500, intervalRef.current ?? POLL_MS))
        }
        void step()
        return () => {
          mounted.current = false
          stopped = true
          clearTimeout(timer)
          if (inFlight.current !== null) inFlight.current.abort()
        }
      }, [load])

      return { data, routeError }
    }

    /**
     * Build the tooltip lines from one snapshot.
     * @param data - Host snapshot.
     * @param t - bound copy translator.
     * @returns the tooltip text.
     */
    function tipFor(data, t) {
      const lines = []
      if (data.model !== '') {
        lines.push(t('modelLine', { model: data.model, context: tokens(data.maxContext) }))
      }
      if (data.engineVersion !== '') lines.push(t('engineLine', { version: data.engineVersion }))
      if (typeof data.phase === 'string' && data.phase !== '') lines.push(t('phaseLine', { phase: data.phase }))
      if (typeof data.promptRead === 'number' && typeof data.promptTotal === 'number' && data.promptTotal > 0) {
        lines.push(t('readingLine', { read: tokens(data.promptRead), total: tokens(data.promptTotal) }))
      }
      if (typeof data.generated === 'number' && data.generated > 0) {
        lines.push(t('genLine', { generated: tokens(data.generated), max: tokens(data.maxTokens) }))
      }
      if (typeof data.tokS === 'number' && data.tokS > 0) lines.push(t('speedLine', { speed: decimals(data.tokS, 1) }))
      if (typeof data.queued === 'number' && data.queued > 0) lines.push(t('queuedLine', { count: String(data.queued) }))
      if (typeof data.elapsedS === 'number' && data.elapsedS > 0) lines.push(t('elapsedLine', { value: decimals(data.elapsedS, 1) }))
      if (typeof data.error === 'string' && data.error !== '') lines.push(data.error)
      if (typeof data.sampledAt === 'number' && data.sampledAt > 0) {
        lines.push(t('updatedLine', { value: String(Math.max(0, Math.round((Date.now() - data.sampledAt) / 1000))) }))
      }
      return lines.join('\n')
    }

    /**
     * The dock badge: a colored dot and the state word.
     * @param {{ t: (key: string, values?: Record<string, string | number>) => string }} props - owner copy.
     * @returns {import('react').ReactElement} the badge.
     */
    function StrataBadge({ t }) {
      const { data, routeError } = useSnapshot()
      // A dead route means this bundle's Host half is not answering: report it
      // as Error with the offline word, keeping any last good tooltip.
      const offline = routeError !== ''
      const state = offline ? 'error' : (data === null ? 'idle' : (data.state ?? 'idle'))
      const known = state === 'idle' || state === 'reading' || state === 'generating' || state === 'queued' || state === 'error'
      // An unknown engine word (a future version) shows neutrally, not as Error.
      const label = offline ? t('offline') : known ? t(state) : String((data === null || data.rawState === '') ? state : data.rawState)
      const stateClass = offline ? 'error' : known ? state : 'unknown'
      const active = !offline && (state === 'reading' || state === 'generating')
      const snapshotForTip = offline
        ? { ...(data ?? {}), error: routeError }
        : (data ?? {})
      const loading = data === null && !offline
      // Flex order above the host context meter (default 0) puts the badge to its right.
      return h('span', {
        className: `sst-badge sst-${stateClass}${active ? ' sst-live' : ''}`,
        style: { order: 10 },
        'data-strata-state': offline ? 'offline' : state,
        role: 'status',
        title: loading ? t('title') : tipFor(snapshotForTip, t),
      },
        h('style', null, CSS),
        h('span', { className: 'sst-dot', 'aria-hidden': true }),
        // A neutral placeholder dot while the first poll is in flight; the dock row reserves the height.
        loading ? null : h('span', { className: 'sst-state' }, label),
        !offline && typeof data?.queued === 'number' && data.queued > 0 && state !== 'queued'
          ? h('span', { className: 'sst-queued-count' }, `+${data.queued}`)
          : null,
      )
    }

    return {
      inject: ['slots', 'locale'],
      /**
       * Register the copy and the dock entry. The dock below the composer card
       * already carries the context meter; this entry takes order 10 in flex,
       * so it renders after it, on its right.
       * @param {any} ctx - browser context.
       * @returns {void}
       */
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NAMESPACE, DICTIONARY), 'strata-status: copy')
        const t = ctx.locale.bind(NAMESPACE)
        ctx.effect(() => ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'strata-status',
          order: 5,
          locale: NAMESPACE,
          label: () => t('title'),
        }, () => StrataBadge({ t }))), 'strata-status: composer dock badge')
      },
    }
  },
})
