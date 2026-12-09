window.__ModuleLoader__.load({
  id: 'dsh-serial-bench',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    const React = require('react')
    // 面板需要盖过 DSH 自己的标题栏/工具按钮：用 portal 挂到 body 顶层，
    // 否则 shell.overlay 的层叠上下文会被主界面 chrome 压住。
    const createPortal = (() => {
      try {
        return require('react-dom').createPortal
      } catch {
        return null
      }
    })()
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback, useMemo } = React

    const API = '/dsh-serial-bench/api'
    const CLIENT_VERSION = '0.7.3'
    const OPEN_KEY = 'dsh-serial-bench:panel-open'
    const MIN_KEY = 'dsh-serial-bench:panel-min'
    const POS_KEY = 'dsh-serial-bench:panel-pos'
    const DOCK_KEY = 'dsh-serial-bench:panel-docked'
    const SIZE_KEY = 'dsh-serial-bench:panel-size'
    const TABS = [
      { id: 'terminal', label: '终端' },
      { id: 'rail', label: '执行轨' },
      { id: 'board', label: '板级' },
      { id: 'settings', label: '设置' },
    ]

    const HISTORY_KEY = 'dsh-serial-bench:history'
    const DEFAULT_COMMANDS = [
      { cmd: 'status', desc: '查看输出、参数、电流' },
      { cmd: 'help', desc: '固件命令帮助' },
      { cmd: 'fwd', args: ' <pct>', desc: '伸出（占空比 1~100）' },
      { cmd: 'rev', args: ' <pct>', desc: '缩回（占空比 1~100）' },
      { cmd: 'run', args: ' <pct> <ms>', desc: '定时运动，负 pct 为反向' },
      { cmd: 'home', args: ' f|r', desc: '顶到端点，堵转/超时自动停' },
      { cmd: 'stop', desc: '软停' },
      { cmd: 'cur', desc: '读一次电流' },
      { cmd: 'mon', args: ' on|off', desc: '每 0.5s 打印电流与占空比' },
      { cmd: 'sweep', args: ' <n> <ms>', desc: '往返老化测试' },
      { cmd: 'min', args: ' <duty>', desc: '死区下限 0~1023' },
      { cmd: 'max', args: ' <duty>', desc: '占空比上限 0~1023' },
      { cmd: 'ramp', args: ' <ms>', desc: '斜坡时间' },
      { cmd: 'stall', args: ' <A>', desc: '堵转电流阈值' },
      { cmd: 'stroke', args: ' <ms>', desc: '全行程时间' },
      { cmd: 'cal', desc: 'ADC 原始 mV' },
      { cmd: 'save', desc: '保存参数到 flash' },
      { cmd: 'load', desc: '重新载入参数' },
      { cmd: 'defaults', desc: '恢复默认参数' },
      { cmd: 'pwmtest', args: ' <gpio> [pct]', desc: '单独输出一路 PWM' },
      { cmd: 'pin', args: ' hi|lo|blink <gpio>', desc: '静态控制某个 GPIO' },
      { cmd: 'pinscan', desc: '依次扫描常用 GPIO' },
    ]

    const C = {
      bg: 'var(--dsw-alias-bg-base, #1b1d21)',
      layer1: 'var(--dsw-alias-bg-layer-1, #22252a)',
      layer2: 'var(--dsw-alias-bg-layer-2, #2a2e34)',
      border: 'var(--dsw-alias-border-l1, #383c44)',
      border2: 'var(--dsw-alias-border-l2, #4a4f58)',
      text: 'var(--dsw-alias-label-primary, #eceef2)',
      dim: 'var(--dsw-alias-label-secondary, #9aa1ad)',
      brand: 'var(--dsw-alias-brand-primary, #4f8cff)',
      ok: 'var(--dsw-alias-state-success-primary, #3fbf7f)',
      warn: 'var(--dsw-alias-state-warn-primary, #e0a63a)',
      err: 'var(--dsw-alias-state-error-primary, #f26d6d)',
      idle: 'var(--dsw-alias-state-idle-primary, #7d8590)',
    }

    const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Cascadia Mono", "Microsoft YaHei Mono", monospace'

    // ---------------------------------------------------------------- helpers

    async function api(path, options) {
      const init = { ...options }
      init.headers = { 'content-type': 'application/json', ...(options && options.headers) }
      const res = await fetch(API + path, init)
      let data = {}
      try {
        data = await res.json()
      } catch {
        data = { ok: false, error: `HTTP ${res.status}` }
      }
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || data.message || `HTTP ${res.status}`)
      }
      return data
    }

    function pad(n, width) {
      return String(n).padStart(width, '0')
    }

    function clock(t) {
      const d = new Date(t)
      return `${pad(d.getHours(), 2)}:${pad(d.getMinutes(), 2)}:${pad(d.getSeconds(), 2)}.${pad(d.getMilliseconds(), 3)}`
    }

    function duration(ms) {
      if (ms == null) return ''
      if (ms < 1000) return `${ms}ms`
      return `${(ms / 1000).toFixed(2)}s`
    }

    function readJson(key, fallback) {
      try {
        const raw = localStorage.getItem(key)
        return raw ? JSON.parse(raw) : fallback
      } catch {
        return fallback
      }
    }

    function writeJson(key, value) {
      try {
        localStorage.setItem(key, JSON.stringify(value))
      } catch {
        /* private mode */
      }
    }

    // Shared open state so the footer button and the panel stay in sync.
    const openListeners = new Set()
    function readOpen() {
      try {
        return localStorage.getItem(OPEN_KEY) === '1'
      } catch {
        return false
      }
    }
    function setOpen(value) {
      try {
        localStorage.setItem(OPEN_KEY, value ? '1' : '0')
      } catch {
        /* ignore */
      }
      for (const fn of openListeners) fn(value)
    }
    function usePanelOpen() {
      const [open, setLocal] = useState(readOpen)
      useEffect(() => {
        const fn = (v) => setLocal(v)
        openListeners.add(fn)
        return () => openListeners.delete(fn)
      }, [])
      return [open, () => setOpen(!readOpen())]
    }

    const minListeners = new Set()
    function readMin() {
      try {
        return localStorage.getItem(MIN_KEY) === '1'
      } catch {
        return false
      }
    }
    function setMin(value) {
      try {
        localStorage.setItem(MIN_KEY, value ? '1' : '0')
      } catch {
        /* ignore */
      }
      for (const fn of minListeners) fn(value)
    }
    function usePanelMin() {
      const [min, setLocal] = useState(readMin)
      useEffect(() => {
        const fn = (v) => setLocal(v)
        minListeners.add(fn)
        return () => minListeners.delete(fn)
      }, [])
      return [min, setMin]
    }

    // ------------------------------------------------------------- data hook

    function useBench() {
      const [state, setState] = useState(null)
      const [error, setError] = useState(null)
      const seqRef = useRef(0)
      const framesRef = useRef([])

      useEffect(() => {
        let alive = true
        let timer = 0
        const tick = async () => {
          try {
            const data = await api(`/state?sinceSeq=${seqRef.current}`)
            if (!alive) return
            if (Array.isArray(data.frames) && data.frames.length > 0) {
              const lastSeq = framesRef.current.length ? framesRef.current[framesRef.current.length - 1].seq : 0
            framesRef.current = framesRef.current.concat(data.frames.filter((f) => f.seq > lastSeq)).slice(-4000)
            }
            if (typeof data.lastSeq === 'number') seqRef.current = data.lastSeq
            setError(data.error || null)
            setState({ ...data, frames: framesRef.current })
          } catch (err) {
            if (alive) setError(String(err.message || err))
          }
          if (alive) timer = setTimeout(tick, 400)
        }
        tick()
        return () => {
          alive = false
          clearTimeout(timer)
        }
      }, [])

      const clearFrames = useCallback(() => {
        framesRef.current = []
        setState((prev) => (prev ? { ...prev, frames: [] } : prev))
      }, [])

      const refreshNow = useCallback(async () => {
        try {
          const data = await api(`/state?sinceSeq=${seqRef.current}`)
          if (Array.isArray(data.frames) && data.frames.length > 0) {
            const lastSeq = framesRef.current.length ? framesRef.current[framesRef.current.length - 1].seq : 0
            framesRef.current = framesRef.current.concat(data.frames.filter((f) => f.seq > lastSeq)).slice(-4000)
          }
          if (typeof data.lastSeq === 'number') seqRef.current = data.lastSeq
          setState({ ...data, frames: framesRef.current })
        } catch {
          /* the poller will report it */
        }
      }, [])

      return { state, error, clearFrames, refreshNow }
    }

    // ------------------------------------------------------------- primitives

    function Btn({ children, onClick, tone, disabled, title, active, small }) {
      const bg = active ? C.brand : tone === 'danger' ? 'rgba(242,109,109,.12)' : C.layer2
      const fg = active ? '#fff' : tone === 'danger' ? C.err : C.text
      return h(
        'button',
        {
          type: 'button',
          title,
          disabled,
          onClick,
          style: {
            padding: small ? '2px 8px' : '4px 12px',
            fontSize: small ? 11 : 12,
            lineHeight: '18px',
            borderRadius: 6,
            border: `1px solid ${active ? C.brand : C.border}`,
            background: bg,
            color: fg,
            cursor: disabled ? 'not-allowed' : 'pointer',
            opacity: disabled ? 0.5 : 1,
            whiteSpace: 'nowrap',
            fontFamily: 'inherit',
          },
        },
        children,
      )
    }

    function Tag({ children, color }) {
      return h(
        'span',
        {
          style: {
            display: 'inline-block',
            padding: '0 5px',
            borderRadius: 4,
            fontSize: 10,
            lineHeight: '15px',
            border: `1px solid ${color}`,
            color,
            marginLeft: 6,
            verticalAlign: 'middle',
            whiteSpace: 'nowrap',
          },
        },
        children,
      )
    }

    function Field({ label, children, hint }) {
      return h(
        'label',
        { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, fontSize: 12 } },
        h('span', { style: { color: C.dim, minWidth: 108 } }, label),
        children,
        hint ? h('span', { style: { color: C.dim, fontSize: 11 } }, hint) : null,
      )
    }

    const inputStyle = {
      background: C.layer2,
      color: C.text,
      border: `1px solid ${C.border}`,
      borderRadius: 6,
      padding: '3px 8px',
      fontSize: 12,
      fontFamily: 'inherit',
      outline: 'none',
    }

    // ----------------------------------------------------------- entry button

    function EntryButton(props) {
      const [, toggle] = usePanelOpen()
      const [, setMinState] = usePanelMin()
      const wide = !!props?.wide
      const label = wide ? '串口台' : '串'
      return h(
        'button',
        {
          type: 'button',
          title: '串口调试台（人机共用同一串口）',
          onClick: () => {
            setMinState(false)
            toggle()
          },
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            width: wide ? 'auto' : 32,
            height: 32,
            padding: wide ? '0 12px' : 0,
            borderRadius: 8,
            border: `1px solid ${C.border}`,
            background: C.layer2,
            color: C.text,
            cursor: 'pointer',
            fontSize: 12,
            fontFamily: 'inherit',
          },
        },
        h(
          'svg',
          { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8 },
          h('path', { d: 'M4 5h16v5H4z' }),
          h('path', { d: 'M8 10v4M16 10v4' }),
          h('path', { d: 'M6 14h12v5H6z' }),
        ),
        wide ? label : null,
      )
    }

    // ---------------------------------------------------------------- overlay

    function SerialPanel() {
      const [open] = usePanelOpen()
      const [min] = usePanelMin()
      if (!open) return null
      if (min) {
        const pill = h(MinimizedPill)
        return createPortal ? createPortal(pill, document.body) : pill
      }
      return h(PanelShell)
    }

    function MinimizedPill() {
      const [state, setState] = useState(null)
      const [, setMinState] = usePanelMin()
      useEffect(() => {
        let alive = true
        let timer = 0
        const tick = async () => {
          try {
            const data = await api('/state?sinceSeq=999999999')
            if (alive) setState(data)
          } catch {
            /* the expanded panel reports API errors */
          }
          if (alive) timer = setTimeout(tick, 2500)
        }
        tick()
        return () => {
          alive = false
          clearTimeout(timer)
        }
      }, [])
      const conn = state?.connection
      return h(
        'button',
        {
          type: 'button',
          title: '展开串口调试台（串口保持打开）',
          onClick: () => setMinState(false),
          style: {
            position: 'fixed',
            right: 24,
            bottom: 24,
            zIndex: 9996,
            pointerEvents: 'auto',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            padding: '7px 12px',
            borderRadius: 999,
            border: `1px solid ${C.border2}`,
            background: C.bg,
            color: C.text,
            boxShadow: '0 8px 24px rgba(0,0,0,.35)',
            cursor: 'pointer',
            fontSize: 12,
            fontFamily: 'inherit',
          },
        },
        h('span', {
          style: {
            width: 8,
            height: 8,
            borderRadius: 999,
            background: conn ? C.ok : C.idle,
            boxShadow: conn ? `0 0 6px ${C.ok}` : 'none',
          },
        }),
        h('span', { style: { fontWeight: 600 } }, '串口台'),
        conn
          ? h('span', { style: { fontFamily: MONO, color: C.dim } }, `${conn.path} · ${conn.baudRate}`)
          : h('span', { style: { color: C.dim } }, '未连接'),
        h('span', { style: { color: C.dim } }, '点此展开'),
      )
    }

    function PanelShell() {
      const [, setPanelMin] = usePanelMin()
      const [pos, setPos] = useState(() => readJson(POS_KEY, null))
      const [docked, setDocked] = useState(() => readJson(DOCK_KEY, false))
      const [tab, setTab] = useState('terminal')
      const { state, error, clearFrames, refreshNow } = useBench()
      const dragRef = useRef(null)
      const rootRef = useRef(null)
      const rafRef = useRef(0)

      const [size, setSize] = useState(() => {
        const saved = readJson(SIZE_KEY, null)
        return { w: saved?.w || 760, h: saved?.h || 520 }
      })
      const resizeRef = useRef(null)

      const width = size.w
      const height = size.h

      useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape' && !docked) setPanelMin(true)
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [docked])

      useEffect(() => {
        writeJson(DOCK_KEY, docked)
        const body = document.body
        if (docked) body.classList.add('sb-docked')
        else body.classList.remove('sb-docked')
        return () => body.classList.remove('sb-docked')
      }, [docked])

      const style = docked
        ? {
            position: 'fixed',
            // 从 DSH 顶部栏下方开始，避免盖住会话头/窗口按钮
            top: 48,
            right: 0,
            bottom: 0,
            width: 420,
            zIndex: 2147483000,
            display: 'flex',
            flexDirection: 'column',
            background: C.bg,
            borderLeft: `1px solid ${C.border2}`,
            boxShadow: '-8px 0 30px rgba(0,0,0,.35)',
            overflow: 'hidden',
            pointerEvents: 'auto',
            color: C.text,
            fontFamily: 'inherit',
          }
        : {
            position: 'fixed',
            width,
            height,
            maxWidth: 'calc(100vw - 24px)',
            maxHeight: 'calc(100vh - 24px)',
            left: pos
              ? Math.min(Math.max(-(width - 80), pos.x), Math.max(8, window.innerWidth - 80))
              : Math.max(8, window.innerWidth - width - 24),
            top: pos
              ? Math.min(Math.max(44, pos.y), Math.max(44, window.innerHeight - 40))
              : 86,
            zIndex: 2147483000,
            display: 'flex',
            flexDirection: 'column',
            background: C.bg,
            border: `1px solid ${C.border2}`,
            borderRadius: 12,
            boxShadow: '0 18px 50px rgba(0,0,0,.45)',
            overflow: 'hidden',
            pointerEvents: 'auto',
            color: C.text,
            fontFamily: 'inherit',
          }

      // 顶部至少留 44px：避免标题栏滑到 DSH 菜单栏/窗口按钮下面导致拖不动
      const TOP_SAFE = 44
      const clampPos = (x, y) => ({
        x: Math.min(Math.max(-(width - 80), x), Math.max(8, window.innerWidth - 80)),
        y: Math.min(Math.max(TOP_SAFE, y), Math.max(TOP_SAFE, window.innerHeight - 40)),
      })

      const onPointerDown = (event) => {
        if (docked || event.button !== 0) return
        if (event.target?.closest?.('[data-sb-no-drag]')) return
        event.stopPropagation()
        event.preventDefault()
        const rect = rootRef.current?.getBoundingClientRect()
        if (!rect) return
        dragRef.current = { dx: event.clientX - rect.left, dy: event.clientY - rect.top }
        event.currentTarget.setPointerCapture(event.pointerId)
      }
      const onPointerCancel = () => {
        dragRef.current = null
        if (rafRef.current) {
          cancelAnimationFrame(rafRef.current)
          rafRef.current = 0
        }
      }
      const onPointerMove = (event) => {
        if (!dragRef.current) return
        const next = clampPos(event.clientX - dragRef.current.dx, event.clientY - dragRef.current.dy)
        dragRef.current.last = next
        if (rafRef.current) return
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = 0
          const el = rootRef.current
          if (el && dragRef.current?.last) {
            el.style.left = `${dragRef.current.last.x}px`
            el.style.top = `${dragRef.current.last.y}px`
          }
        })
      }
      const onPointerUp = () => {
        if (!dragRef.current) return
        const next = dragRef.current.last
        dragRef.current = null
        if (rafRef.current) {
          cancelAnimationFrame(rafRef.current)
          rafRef.current = 0
        }
        if (next) {
          setPos(next)
          writeJson(POS_KEY, next)
        }
      }

      // ---- resize handles -------------------------------------------------
      const startResize = (edge) => (event) => {
        if (docked || event.button !== 0) return
        event.stopPropagation()
        event.preventDefault()
        const rect = rootRef.current?.getBoundingClientRect()
        if (!rect) return
        resizeRef.current = { edge, x: event.clientX, y: event.clientY, w: rect.width, h: rect.height }
        event.currentTarget.setPointerCapture(event.pointerId)
      }
      const onResizeMove = (event) => {
        const r = resizeRef.current
        if (!r) return
        let w = r.w
        let h = r.h
        if (r.edge.includes('e')) w = Math.max(420, Math.min(window.innerWidth - 16, r.w + (event.clientX - r.x)))
        if (r.edge.includes('s')) h = Math.max(280, Math.min(window.innerHeight - 16, r.h + (event.clientY - r.y)))
        const el = rootRef.current
        if (el) {
          el.style.width = `${w}px`
          el.style.height = `${h}px`
          el.style.maxWidth = 'none'
          el.style.maxHeight = 'none'
        }
        r.last = { w, h }
      }
      const endResize = () => {
        const r = resizeRef.current
        if (!r) return
        resizeRef.current = null
        if (r.last) {
          setSize(r.last)
          writeJson(SIZE_KEY, r.last)
        }
      }

      const handleStyle = (extra) => ({
        position: 'absolute',
        zIndex: 30,
        pointerEvents: 'auto',
        ...extra,
      })

      const node = h(
        'div',
        { 'data-sb-root': '1', ref: rootRef, style },
        h(
          'div',
          {
            onPointerDown,
            onPointerMove,
            onPointerUp,
            onPointerCancel,
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '8px 10px',
              borderBottom: `1px solid ${C.border}`,
              cursor: docked ? 'default' : 'move',
              userSelect: 'none',
              background: C.layer1,
            },
          },
          h('span', { style: { fontSize: 12, fontWeight: 600, letterSpacing: 0.3 } }, `串口调试台 v${CLIENT_VERSION}`),
          state?.connection
            ? h(Tag, { color: C.ok }, `${state.connection.path} @ ${state.connection.baudRate}`)
            : h(Tag, { color: C.idle }, '未连接'),
          state?.pending?.length ? h(Tag, { color: C.warn }, `待确认 ${state.pending.length}`) : null,
          state?.flashing ? h(Tag, { color: C.warn }, '烧录中…') : null,
          state?.device?.mode
            ? h(
                Tag,
                { color: state.device.mode === 'IDLE' ? C.idle : C.brand },
                `${state.device.mode}${state.device.current != null ? ' ' + Number(state.device.current).toFixed(2) + 'A' : ''}`,
              )
            : null,
          h('div', { style: { flex: 1 } }),
          h(
            'div',
            {
              'data-sb-no-drag': '1',
            onPointerDown: (event) => event.stopPropagation(),
            onClick: (event) => event.stopPropagation(),
              style: { display: 'flex', alignItems: 'center', gap: 8 },
            },
            docked ? null : h('span', { style: { fontSize: 11, color: C.dim } }, '人机共享 · 关面板不断开'),
            h(
              Btn,
              {
                small: true,
                onClick: () => setDocked((v) => !v),
                title: docked ? '回到浮动窗口' : '停靠到 DSH 右侧，与对话并排',
              },
              docked ? '↗ 浮窗' : '⇥ 停靠',
            ),
            h(
              'button',
              {
                type: 'button',
                title: '紧急停止：立即向设备发送 stop（绕过队列）',
                onClick: async () => {
                  try {
                    await api('/estop', { method: 'POST', body: '{}' })
                  } catch {
                    /* 面板会从状态轮询里看到结果 */
                  }
                },
                style: {
                  padding: '2px 10px',
                  fontSize: 12,
                  lineHeight: '18px',
                  borderRadius: 6,
                  border: `1px solid ${C.err}`,
                  background: 'rgba(242,109,109,.18)',
                  color: C.err,
                  cursor: 'pointer',
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                  fontFamily: 'inherit',
                },
              },
              '■ 急停',
            ),
            h(Btn, { small: true, onClick: () => setPanelMin(true), title: '最小化为悬浮胶囊（串口保持打开）' }, '—'),
            h(
              Btn,
              {
                small: true,
                onClick: () => {
                  setPanelMin(false)
                  setOpen(false)
                },
                title: '关闭面板（串口保持打开，可从侧栏重新打开）',
              },
              '✕',
            ),
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', gap: 2, padding: '6px 8px 0', borderBottom: `1px solid ${C.border}` } },
          ...TABS.map((item) =>
            h(
              'button',
              {
                key: item.id,
                type: 'button',
                onClick: () => setTab(item.id),
                style: {
                  padding: '5px 12px',
                  fontSize: 12,
                  border: 'none',
                  borderBottom: `2px solid ${tab === item.id ? C.brand : 'transparent'}`,
                  background: 'transparent',
                  color: tab === item.id ? C.text : C.dim,
                  cursor: 'pointer',
                  fontFamily: 'inherit',
                },
              },
              item.label,
            ),
          ),
        ),
        error ? h('div', { style: { padding: '4px 10px', fontSize: 11, color: C.err } }, error) : null,
        h(
          'div',
          { style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } },
          tab === 'terminal'
            ? h(TerminalTab, { state, clearFrames, refreshNow })
            : tab === 'rail'
              ? h(RailTab, { state })
              : tab === 'board'
                ? h(BoardTab, { state })
                : h(SettingsTab, { state }),
        ),
        docked
          ? null
          : [
              h('div', {
                key: 'resize-e',
                onPointerDown: startResize('e'),
                onPointerMove: onResizeMove,
                onPointerUp: endResize,
                onPointerCancel: endResize,
                style: handleStyle({ right: 0, top: 10, bottom: 10, width: 6, cursor: 'ew-resize' }),
              }),
              h('div', {
                key: 'resize-s',
                onPointerDown: startResize('s'),
                onPointerMove: onResizeMove,
                onPointerUp: endResize,
                onPointerCancel: endResize,
                style: handleStyle({ bottom: 0, left: 10, right: 10, height: 6, cursor: 'ns-resize' }),
              }),
              h('div', {
                key: 'resize-se',
                onPointerDown: startResize('se'),
                onPointerMove: onResizeMove,
                onPointerUp: endResize,
                onPointerCancel: endResize,
                style: handleStyle({ right: 0, bottom: 0, width: 14, height: 14, cursor: 'nwse-resize' }),
              }),
            ],
      )
      return createPortal ? createPortal(node, document.body) : node
    }

    // --------------------------------------------------------------- terminal

    function TerminalTab({ state, clearFrames, refreshNow }) {
      const listRef = useRef(null)
      const stickRef = useRef(true)
      const [input, setInput] = useState('')
      const [hex, setHex] = useState(false)
      const [newline, setNewline] = useState(true)
      const [busy, setBusy] = useState(false)
      const [note, setNote] = useState('')
      const [history, setHistory] = useState(() => readJson(HISTORY_KEY, []))
      const [histIdx, setHistIdx] = useState(-1)
      const [sugIdx, setSugIdx] = useState(-1)
      const [sugOpen, setSugOpen] = useState(false)
      const inputRef = useRef(null)
      const sugs = useMemo(() => {
        const q = input.trim().toLowerCase()
        if (q.includes(' ')) return []
        // 固件探测到的命令优先，其次板卡档案，最后内置兜底
        const probed = (state?.commands ?? []).map((c) => ({
          cmd: String(c.cmd ?? ''),
          args: c.args ?? '',
          desc: c.desc || '固件命令',
        }))
        const extra = (state?.profile?.commands ?? [])
          .map((c) => ({
            cmd: String(c.match ?? c.prefix ?? '').replace(/[^a-zA-Z0-9_]/g, ''),
            args: '',
            desc: c.description ?? '档案命令',
          }))
          .filter((c) => c.cmd)
        const all = [...probed, ...extra, ...DEFAULT_COMMANDS]
        const seen = new Set()
        return all
          .filter((c) => {
            if (!c.cmd || seen.has(c.cmd)) return false
            seen.add(c.cmd)
            return c.cmd.toLowerCase().startsWith(q)
          })
          .slice(0, 8)
      }, [input, state?.profile])
      const frames = state?.frames ?? []
      const conn = state?.connection ?? null

      useEffect(() => {
        const node = listRef.current
        if (!node) return
        if (stickRef.current) node.scrollTop = node.scrollHeight
      }, [frames.length])

      const onScroll = () => {
        const node = listRef.current
        if (!node) return
        stickRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 40
      }

      const doOpen = async (path, baudRate) => {
        setBusy(true)
        setNote('')
        try {
          await api('/open', { method: 'POST', body: JSON.stringify({ path, baudRate }) })
          await refreshNow()
        } catch (err) {
          setNote(String(err.message || err))
        } finally {
          setBusy(false)
        }
      }

      const doClose = async () => {
        setBusy(true)
        try {
          await api('/close', { method: 'POST', body: '{}' })
          await refreshNow()
        } catch (err) {
          setNote(String(err.message || err))
        } finally {
          setBusy(false)
        }
      }

      const doSend = async () => {
        if (!input) return
        setBusy(true)
        try {
          const entry = input.trim()
          let text = input
          if (hex) {
            text = text.replace(/[^0-9a-fA-F]/g, '')
          } else if (newline) {
            text += '\r\n'
          }
          await api('/write', { method: 'POST', body: JSON.stringify({ text, hex }) })
          if (entry) {
            const next = [entry, ...history.filter((h) => h !== entry)].slice(0, 100)
            setHistory(next)
            writeJson(HISTORY_KEY, next)
          }
          setInput('')
          setHistIdx(-1)
          setSugOpen(false)
          setSugIdx(-1)
          stickRef.current = true
          await refreshNow()
        } catch (err) {
          setNote(String(err.message || err))
        } finally {
          setBusy(false)
        }
      }

      const applySug = (index) => {
        const c = sugs[index]
        if (!c) return
        setInput(c.cmd + (c.args ? ' ' : ''))
        setSugOpen(false)
        setSugIdx(-1)
        inputRef.current?.focus()
      }

      const closeSug = () => {
        setSugOpen(false)
        setSugIdx(-1)
      }

      const onInputKeyDown = (event) => {
        if (event.ctrlKey && (event.key === 'l' || event.key === 'L')) {
          event.preventDefault()
          clearFrames()
          return
        }
        if (event.key === 'Tab') {
          event.preventDefault()
          if (sugs.length === 0) return
          if (!sugOpen) {
            setSugOpen(true)
            setSugIdx(0)
          } else {
            setSugIdx((i) => (i + 1) % sugs.length)
          }
          return
        }
        if (event.key === 'Escape') {
          closeSug()
          return
        }
        if (event.key === 'ArrowDown' && sugOpen && sugs.length > 0) {
          event.preventDefault()
          setSugIdx((i) => (i + 1) % sugs.length)
          return
        }
        if (event.key === 'ArrowUp' && sugOpen && sugs.length > 0) {
          event.preventDefault()
          setSugIdx((i) => (i - 1 + sugs.length) % sugs.length)
          return
        }
        if (event.key === 'ArrowUp' && !sugOpen && history.length > 0) {
          event.preventDefault()
          const idx = histIdx < 0 ? history.length - 1 : Math.max(0, histIdx - 1)
          setHistIdx(idx)
          setInput(history[idx])
          return
        }
        if (event.key === 'ArrowDown' && !sugOpen && histIdx >= 0) {
          event.preventDefault()
          const idx = histIdx + 1
          if (idx >= history.length) {
            setHistIdx(-1)
            setInput('')
          } else {
            setHistIdx(idx)
            setInput(history[idx])
          }
          return
        }
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault()
          if (sugOpen && sugIdx >= 0 && sugs[sugIdx]) {
            applySug(sugIdx)
            return
          }
          doSend()
        }
      }

      const doExport = () => {
        const lines = frames.map((f) => `${clock(f.t)} ${String(f.dir).toUpperCase()} ${f.source} ${f.text || f.hex}`)
        const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' })
        const a = document.createElement('a')
        a.href = URL.createObjectURL(blob)
        a.download = `serial-bench-${Date.now()}.txt`
        a.click()
        setTimeout(() => URL.revokeObjectURL(a.href), 1000)
      }

      const [flashArmed, setFlashArmed] = useState(0)
      const doFlash = async () => {
        const dir = state?.config?.flashProjectDir
        if (!dir) {
          setNote('先在「设置」里填写固件工程目录（flashProjectDir）')
          return
        }
        if (Date.now() - flashArmed > 4000) {
          setFlashArmed(Date.now())
          setNote('再次点击「烧录」确认：会短暂断开串口并复位设备')
          return
        }
        setFlashArmed(0)
        setNote('烧录中…（面板可能短暂显示未连接）')
        try {
          const r = await api('/flash', { method: 'POST', body: JSON.stringify({ projectDir: dir }) })
          setNote(r.ok ? `烧录成功${r.reopened ? '，串口已自动重开' : ''}` : `烧录失败（exit ${r.exitCode}）`)
          await refreshNow()
        } catch (err) {
          setNote(String(err.message || err))
        }
      }

      const ports = state?.ports ?? []
      const current = ports.find((p) => p.path === conn?.path)

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px', flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 11, color: C.dim } }, '端口'),
          conn
            ? h('span', { style: { fontSize: 12, fontFamily: MONO } }, conn.path)
            : h(
                'select',
                {
                  value: '',
                  disabled: busy,
                  onChange: (event) => {
                    if (event.target.value) doOpen(event.target.value, state?.config?.baudRate ?? 115200)
                  },
                  style: { ...inputStyle, minWidth: 130 },
                },
                h('option', { value: '' }, ports.length ? '选择端口…' : '未发现端口'),
                ...ports.map((p) =>
                  h('option', { key: p.path, value: p.path }, `${p.path}${p.manufacturer ? ' · ' + p.manufacturer : ''}`),
                ),
              ),
          conn
            ? h(Btn, { small: true, onClick: () => setNote('请先关闭当前串口再打开另一个') }, '切换')
            : null,
          h('span', { style: { fontSize: 11, color: C.dim, marginLeft: 6 } }, '波特率'),
          h(
            'select',
            {
              value: String(conn?.baudRate ?? state?.config?.baudRate ?? 115200),
              disabled: !!conn || busy,
              onChange: (event) => {
                const value = Number(event.target.value)
                if (conn) return
                api('/config', { method: 'POST', body: JSON.stringify({ baudRate: value }) }).catch((err) => setNote(String(err.message || err)))
              },
              style: inputStyle,
            },
            ...[9600, 19200, 38400, 57600, 74880, 115200, 230400, 460800, 921600].map((rate) =>
              h('option', { key: rate, value: String(rate) }, String(rate)),
            ),
          ),
          conn
            ? h(Btn, { small: true, tone: 'danger', disabled: busy, onClick: doClose }, '关闭')
            : h(Btn, {
                small: true,
                active: true,
                disabled: busy || ports.length === 0,
                onClick: () => doOpen(current?.path ?? ports[0]?.path, state?.config?.baudRate ?? 115200),
              }, ports.length ? '打开' : '无端口'),
          h(Btn, {
            small: true,
            onClick: async () => {
              try {
                await api('/ports', { method: 'GET' })
                await refreshNow()
                setNote('端口列表已刷新')
              } catch (err) {
                setNote(String(err.message || err))
              }
            },
          }, '刷新'),
          h('div', { style: { flex: 1 } }),
          h(Btn, { small: true, onClick: clearFrames, title: 'Ctrl+L' }, '清屏'),
          h(Btn, { small: true, onClick: doExport, title: '导出当前帧为 txt' }, '导出'),
          h(
            Btn,
            {
              small: true,
              title: '向固件发送 help 并重新识别命令表',
              onClick: async () => {
                try {
                  const r = await api('/probe-commands', { method: 'POST', body: '{}' })
                  setNote(`命令识别：${r.count ?? 0} 条`)
                  await refreshNow()
                } catch (err) {
                  setNote(String(err.message || err))
                }
              },
            },
            '识别命令',
          ),
          h(
            Btn,
            {
              small: true,
              title: '烧录固件：插件自动让出串口、运行 pio upload、完成后重开',
              onClick: doFlash,
            },
            '烧录',
          ),
        ),
        note ? h('div', { style: { padding: '0 10px 4px', fontSize: 11, color: C.warn } }, note) : null,
        h(
          'div',
          {
            ref: listRef,
            onScroll,
            style: {
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              padding: '2px 10px 8px',
              fontFamily: MONO,
              fontSize: 12,
              lineHeight: '18px',
              background: 'rgba(0,0,0,.18)',
            },
          },
          frames.length === 0
            ? h('div', { style: { color: C.dim, fontSize: 12, padding: '12px 0' } }, '还没有数据。打开串口后，设备输出与双方发送会同时出现在这里。')
            : null,
          ...frames.map((f) => h(FrameRow, { key: f.seq, frame: f })),
        ),
        h(
          'div',
          {
            style: {
              position: 'relative',
              display: 'flex',
              gap: 6,
              padding: '8px 10px',
              borderTop: `1px solid ${C.border}`,
              alignItems: 'center',
            },
          },
          sugOpen && sugs.length > 0
            ? h(
                'div',
                {
                  style: {
                    position: 'absolute',
                    left: 10,
                    right: 10,
                    bottom: 'calc(100% + 4px)',
                    maxHeight: 220,
                    overflowY: 'auto',
                    background: C.bg,
                    border: `1px solid ${C.border2}`,
                    borderRadius: 8,
                    boxShadow: '0 10px 30px rgba(0,0,0,.4)',
                    padding: 4,
                    zIndex: 20,
                  },
                },
                ...sugs.map((c, index) =>
                  h(
                    'div',
                    {
                      key: c.cmd,
                      onMouseDown: (event) => {
                        event.preventDefault()
                        applySug(index)
                      },
                      onMouseEnter: () => setSugIdx(index),
                      style: {
                        display: 'flex',
                        alignItems: 'baseline',
                        gap: 6,
                        padding: '4px 8px',
                        borderRadius: 5,
                        cursor: 'pointer',
                        background: index === sugIdx ? 'rgba(79,140,255,.18)' : 'transparent',
                        fontSize: 12,
                      },
                    },
                    h('span', { style: { fontFamily: MONO, color: C.text } }, c.cmd),
                    h('span', { style: { fontFamily: MONO, color: C.dim, fontSize: 11 } }, c.args || ''),
                    h('span', { style: { color: C.dim, fontSize: 11, marginLeft: 'auto' } }, c.desc || ''),
                  ),
                ),
              )
            : null,
          h('input', {
            ref: inputRef,
            value: input,
            onChange: (event) => {
              setInput(event.target.value)
              setSugIdx(-1)
              if (!event.target.value.trim()) setSugOpen(false)
            },
            onKeyDown: onInputKeyDown,
            onFocus: () => {
              if (!input.trim() && sugs.length > 0) {
                setSugOpen(true)
                setSugIdx(0)
              }
            },
            placeholder: hex
              ? 'HEX，例如 41 54 0D 0A'
              : '输入命令，Tab 补全，↑↓ 历史，Ctrl+L 清屏，Enter 发送',
            style: { ...inputStyle, flex: 1, fontFamily: MONO },
          }),
          h(
            'label',
            { style: { fontSize: 11, color: C.dim, display: 'flex', alignItems: 'center', gap: 3 } },
            h('input', { type: 'checkbox', checked: hex, onChange: (e) => setHex(e.target.checked) }),
            'HEX',
          ),
          !hex
            ? h(
                'label',
                { style: { fontSize: 11, color: C.dim, display: 'flex', alignItems: 'center', gap: 3 } },
                h('input', { type: 'checkbox', checked: newline, onChange: (e) => setNewline(e.target.checked) }),
                '\\r\\n',
              )
            : null,
          h(Btn, { active: true, disabled: !conn || busy || !input, onClick: doSend }, '发送'),
        ),
      )
    }

    function FrameRow({ frame }) {
      const color =
        frame.dir === 'rx' ? C.ok : frame.dir === 'tx' ? (frame.source === 'ai' ? '#b48cff' : C.brand) : C.idle
      const label =
        frame.dir === 'rx' ? 'RX' : frame.dir === 'tx' ? (frame.source === 'ai' ? 'AI' : 'TX') : '--'
      let body = frame.text
      if (!body && frame.hex) body = `[HEX] ${frame.hex}`
      if (body.length === 0) body = '(空)'
      return h(
        'div',
        { style: { display: 'flex', gap: 8, padding: '1px 0', borderBottom: '1px solid rgba(255,255,255,.03)' } },
        h('span', { style: { color: C.dim, flex: 'none', fontSize: 11, paddingTop: 1 } }, clock(frame.t)),
        h('span', { style: { color, flex: 'none', width: 22, fontSize: 11, fontWeight: 600 } }, label),
        h(
          'span',
          {
            style: {
              color: frame.dir === 'system' ? C.dim : C.text,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-all',
              flex: 1,
              fontStyle: frame.dir === 'system' ? 'italic' : 'normal',
            },
          },
          body,
        ),
        frame.bytes > 1 ? h('span', { style: { color: C.dim, fontSize: 10, flex: 'none' } }, `${frame.bytes}B`) : null,
      )
    }

    // ------------------------------------------------------------------ rail

    function verdictColor(verdict) {
      switch (verdict) {
        case 'done':
          return C.ok
        case 'failed':
        case 'error':
          return C.err
        case 'timeout':
          return C.warn
        case 'denied':
          return C.err
        default:
          return C.brand
      }
    }

    function RailTab({ state }) {
      const [busy, setBusy] = useState('')
      const execs = (state?.execs ?? []).slice().reverse()
      const pending = state?.pending ?? []

      const resolve = async (id, approve) => {
        setBusy(id)
        try {
          await api('/pending/resolve', { method: 'POST', body: JSON.stringify({ id, approve }) })
        } catch {
          /* the poller refreshes truth */
        } finally {
          setBusy('')
        }
      }

      return h(
        'div',
        { style: { flex: 1, overflowY: 'auto', padding: '8px 10px' } },
        pending.length > 0
          ? h(
              'div',
              {
                style: {
                  border: `1px solid ${C.warn}`,
                  background: 'rgba(224,166,58,.08)',
                  borderRadius: 8,
                  padding: 8,
                  marginBottom: 10,
                },
              },
              h('div', { style: { fontSize: 12, fontWeight: 600, color: C.warn, marginBottom: 4 } }, 'AI 请求发送危险命令，等你确认'),
              ...pending.map((p) =>
                h(
                  'div',
                  { key: p.id, style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 } },
                  h('code', { style: { flex: 1, fontSize: 11, fontFamily: MONO, wordBreak: 'break-all' } }, p.text),
                  h(Btn, { small: true, active: true, disabled: busy === p.id, onClick: () => resolve(p.id, true) }, '允许'),
                  h(Btn, { small: true, tone: 'danger', disabled: busy === p.id, onClick: () => resolve(p.id, false) }, '拒绝'),
                ),
              ),
            )
          : null,
        execs.length === 0
          ? h('div', { style: { color: C.dim, fontSize: 12, padding: 8 } }, '暂无执行记录。AI 每次发送 / 等待响应都会在这里留一张卡。')
          : null,
        ...execs.map((exec) =>
          h(
            'div',
            {
              key: exec.id,
              style: {
                border: `1px solid ${C.border}`,
                borderLeft: `3px solid ${verdictColor(exec.verdict)}`,
                borderRadius: 8,
                padding: '7px 9px',
                marginBottom: 8,
                background: C.layer1,
              },
            },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 } },
              h('span', { style: { fontWeight: 600 } }, exec.title),
              h(Tag, { color: verdictColor(exec.verdict) }, exec.verdict),
              exec.source === 'ai' ? h(Tag, { color: C.brand }, 'AI') : h(Tag, { color: C.idle }, '人'),
              h('div', { style: { flex: 1 } }),
              h(
                'span',
                { style: { color: C.dim, fontSize: 11 } },
                exec.endedAt ? duration(exec.endedAt - exec.startedAt) : '运行中…',
              ),
            ),
            exec.note ? h('div', { style: { color: C.dim, fontSize: 11, marginTop: 3 } }, exec.note) : null,
            ...exec.steps.map((step, index) =>
              h(
                'div',
                {
                  key: index,
                  style: {
                    display: 'flex',
                    gap: 6,
                    alignItems: 'baseline',
                    marginTop: 4,
                    fontFamily: MONO,
                    fontSize: 11,
                    color: C.dim,
                  },
                },
                h('span', { style: { flex: 'none', color: step.status === 'matched' || step.status === 'approved' ? C.ok : step.status === 'timeout' || step.status === 'denied' ? C.err : C.dim } }, step.kind),
                h('span', { style: { flex: 1, color: C.text, wordBreak: 'break-all' } },
                  step.kind === 'write'
                    ? step.text || `[HEX] ${step.hex}`
                    : step.kind === 'expect'
                      ? `/${step.pattern}/ → ${step.match ?? step.status}`
                      : step.kind === 'confirm'
                        ? step.status
                        : JSON.stringify(step),
                ),
                step.latencyMs != null ? h('span', { style: { flex: 'none' } }, `${step.latencyMs}ms`) : null,
              ),
            ),
          ),
        ),
      )
    }

    // ----------------------------------------------------------------- board

    function BoardTab({ state }) {
      const profile = state?.profile
      const frames = state?.frames ?? []
      const lastRx = [...frames].reverse().find((f) => f.dir === 'rx')
      const lastTx = [...frames].reverse().find((f) => f.dir === 'tx')
      const active = (frame) => frame && Date.now() - frame.t < 1200

      if (!profile) {
        return h('div', { style: { padding: 16, color: C.dim, fontSize: 12 } }, '尚未选择板卡档案。到「设置」里启用内置 ESP32 档案，或粘贴自己的 JSON。')
      }

      return h(
        'div',
        { style: { flex: 1, overflowY: 'auto', padding: 12 } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } },
          h('div', { style: { fontSize: 13, fontWeight: 600 } }, profile.name),
          h(Tag, { color: C.idle }, profile.mcu || '未知 MCU'),
          h(Tag, { color: C.warn }, '引脚为档案声明，非实测'),
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, flexWrap: 'wrap' } },
          h(BoardBox, { title: profile.mcu || 'MCU', lines: (profile.uart ?? []).map((u) => `${u.id ?? 'UART'} ${u.role ? '· ' + u.role : ''}`), tone: C.brand }),
          h('span', { style: { color: C.dim } }, '⇄'),
          h(BoardBox, { title: 'USB-UART 桥', lines: [state?.connection?.path ?? '未连接'], tone: C.idle }),
          h('span', { style: { color: C.dim } }, '⇄'),
          h(BoardBox, { title: 'DSH 串口台', lines: ['人 + AI 共用'], tone: active(lastTx) ? C.brand : C.idle }),
        ),
        ...(profile.uart ?? []).map((uart, index) =>
          h(
            'div',
            {
              key: index,
              style: {
                border: `1px solid ${C.border}`,
                borderRadius: 8,
                padding: 10,
                marginBottom: 8,
                background: C.layer1,
              },
            },
            h(
              'div',
              { style: { display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 } },
              h('span', { style: { fontSize: 12, fontWeight: 600, color: C.brand } }, uart.id ?? `UART${index}`),
              uart.role ? h('span', { style: { fontSize: 11, color: C.dim } }, uart.role) : null,
              h('div', { style: { flex: 1 } }),
              h('span', { style: { fontSize: 11, color: C.dim, fontFamily: MONO } }, `${uart.baud ?? state?.config?.baudRate ?? 115200} 8N1`),
            ),
            h(
              'div',
              { style: { display: 'flex', gap: 18, fontFamily: MONO, fontSize: 12 } },
              h(PinRow, { label: 'TX', pin: uart.tx, active: active(lastTx) }),
              h(PinRow, { label: 'RX', pin: uart.rx, active: active(lastRx) }),
            ),
            (uart.notes ?? uart.note)
              ? h('div', { style: { fontSize: 11, color: C.dim, marginTop: 6 } }, uart.notes ?? uart.note)
              : null,
          ),
        ),
        (profile.pins ?? []).length > 0
          ? h(
              'div',
              {
                style: {
                  border: `1px solid ${C.border}`,
                  borderRadius: 8,
                  padding: 10,
                  marginBottom: 8,
                  background: C.layer1,
                },
              },
              h('div', { style: { fontSize: 12, fontWeight: 600, marginBottom: 6 } }, '控制引脚（档案声明）'),
              ...(profile.pins ?? []).map((pin, index) =>
                h(
                  'div',
                  { key: index, style: { display: 'flex', gap: 8, fontFamily: MONO, fontSize: 12, padding: '2px 0' } },
                  h('span', { style: { color: C.brand, width: 56 } }, pin.name ?? '?'),
                  h('span', { style: { color: C.text, width: 72 } }, pin.gpio ?? ''),
                  h('span', { style: { color: C.dim, flex: 1 } }, pin.role ?? ''),
                ),
              ),
            )
          : null,
        (profile.commands ?? []).length > 0
          ? h(
              'div',
              { style: { marginTop: 4 } },
              h('div', { style: { fontSize: 12, fontWeight: 600, marginBottom: 6 } }, '命令 → 外设（来自档案）'),
              ...(profile.commands ?? []).map((cmd, index) =>
                h(
                  'div',
                  { key: index, style: { fontSize: 11, fontFamily: MONO, color: C.dim, padding: '2px 0' } },
                  h('span', { style: { color: C.text } }, cmd.match ?? cmd.prefix ?? '?'),
                  ' → ',
                  cmd.effect ? JSON.stringify(cmd.effect) : cmd.description ?? '',
                ),
              ),
            )
          : null,
        h(
          'div',
          { style: { marginTop: 12, fontSize: 11, color: C.dim, lineHeight: '16px' } },
          '说明：串口只能证明线上字节与方向；UART 实例、TX/RX 引脚、外设联动来自板卡档案，属于声明/推断。要升级为实测需要 SWD/JTAG（ESP-Prog + OpenOCD），计划在 v2。',
        ),
      )
    }

    function BoardBox({ title, lines, tone }) {
      return h(
        'div',
        {
          style: {
            border: `1px solid ${tone}`,
            borderRadius: 8,
            padding: '6px 10px',
            minWidth: 150,
            background: 'rgba(255,255,255,.02)',
          },
        },
        h('div', { style: { fontSize: 12, fontWeight: 600 } }, title),
        ...lines.map((line, index) =>
          h('div', { key: index, style: { fontSize: 11, color: C.dim, fontFamily: MONO } }, line),
        ),
      )
    }

    function PinRow({ label, pin, active }) {
      return h(
        'span',
        { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
        h('span', { style: { color: C.dim, fontSize: 11 } }, label),
        h(
          'span',
          {
            style: {
              padding: '1px 8px',
              borderRadius: 5,
              border: `1px solid ${active ? C.ok : C.border}`,
              background: active ? 'rgba(63,191,127,.16)' : 'transparent',
              color: active ? C.ok : C.text,
            },
          },
          pin ?? '未声明',
        ),
        active ? h('span', { style: { fontSize: 10, color: C.ok } }, '●') : null,
      )
    }

    // -------------------------------------------------------------- settings

    function SettingsTab({ state }) {
      const [form, setForm] = useState(null)
      const [text, setText] = useState('')
      const [note, setNote] = useState('')
      const config = state?.config
      const profile = state?.profile

      useEffect(() => {
        if (config && !form) setForm({ ...config })
      }, [config, form])

      useEffect(() => {
        if (profile) setText(JSON.stringify(profile, null, 2))
      }, [profile])

      if (!form) return h('div', { style: { padding: 16, color: C.dim, fontSize: 12 } }, '加载中…')

      const save = async (patch) => {
        try {
          await api('/config', { method: 'POST', body: JSON.stringify(patch) })
          setNote('已保存')
        } catch (err) {
          setNote(String(err.message || err))
        }
      }

      const saveProfile = async () => {
        try {
          const parsed = JSON.parse(text)
          await api('/profile', { method: 'POST', body: JSON.stringify({ profile: parsed }) })
          setNote('板卡档案已保存，板级视图已更新')
        } catch (err) {
          setNote(`档案保存失败：${String(err.message || err)}`)
        }
      }

      return h(
        'div',
        { style: { flex: 1, overflowY: 'auto', padding: 12, fontSize: 12 } },
        note ? h('div', { style: { color: C.ok, marginBottom: 8 } }, note) : null,
        h('div', { style: { fontWeight: 600, marginBottom: 8 } }, '板卡 / 台架'),
        h(
          Field,
          { label: '档案', hint: '决定板级视图和 Tab 里的档案命令' },
          h(
            'select',
            {
              value: form.profileId ?? '',
              onChange: (event) => {
                const value = event.target.value
                setForm({ ...form, profileId: value })
                save({ profileId: value })
              },
              style: { ...inputStyle, minWidth: 160 },
            },
            ...(state?.profiles ?? []).map((p) => h('option', { key: p.id, value: p.id }, p.name ?? p.id)),
          ),
        ),
        h('div', { style: { fontWeight: 600, marginBottom: 8 } }, 'AI 写入安全'),
        h(
          Field,
          { label: '发送前确认', hint: '关闭后 AI 的所有发送立即执行' },
          h('input', {
            type: 'checkbox',
            checked: !!form.confirmAgentWrites,
            onChange: (event) => {
              const next = { ...form, confirmAgentWrites: event.target.checked }
              setForm(next)
              save({ confirmAgentWrites: event.target.checked })
            },
          }),
        ),
        h(
          Field,
          { label: '危险命令正则' },
          h('input', {
            value: form.confirmPattern ?? '',
            onChange: (event) => setForm({ ...form, confirmPattern: event.target.value }),
            onBlur: () => save({ confirmPattern: form.confirmPattern }),
            style: { ...inputStyle, flex: 1, fontFamily: MONO },
          }),
        ),
        h('div', { style: { fontWeight: 600, margin: '14px 0 8px' } }, '缓冲'),
        h(
          Field,
          { label: '保留帧数' },
          h('input', {
            type: 'number',
            value: form.maxFrames ?? 4000,
            onChange: (event) => setForm({ ...form, maxFrames: Number(event.target.value) }),
            onBlur: () => save({ maxFrames: Number(form.maxFrames) }),
            style: { ...inputStyle, width: 110 },
          }),
        ),
        h('div', { style: { fontWeight: 600, margin: '14px 0 8px' } }, '烧录（PlatformIO）'),
        h(
          Field,
          { label: '固件工程目录', hint: 'pio run -d 的目标目录' },
          h('input', {
            value: form.flashProjectDir ?? '',
            onChange: (event) => setForm({ ...form, flashProjectDir: event.target.value }),
            onBlur: () => save({ flashProjectDir: form.flashProjectDir }),
            placeholder: 'F:\\path\\to\\firmware',
            style: { ...inputStyle, flex: 1, fontFamily: MONO },
          }),
        ),
        h(
          Field,
          { label: 'PlatformIO 环境', hint: '可留空' },
          h('input', {
            value: form.flashEnv ?? '',
            onChange: (event) => setForm({ ...form, flashEnv: event.target.value }),
            onBlur: () => save({ flashEnv: form.flashEnv }),
            placeholder: 'esp32-s3-devkitc-1',
            style: { ...inputStyle, flex: 1, fontFamily: MONO },
          }),
        ),
        h(
          Field,
          { label: 'pio 路径', hint: '留空自动探测 ~/.platformio/penv/Scripts/pio.exe' },
          h('input', {
            value: form.pioPath ?? '',
            onChange: (event) => setForm({ ...form, pioPath: event.target.value }),
            onBlur: () => save({ pioPath: form.pioPath }),
            style: { ...inputStyle, flex: 1, fontFamily: MONO },
          }),
        ),
        h('div', { style: { fontWeight: 600, margin: '14px 0 8px' } }, '板卡档案（JSON）'),
        h('textarea', {
          value: text,
          onChange: (event) => setText(event.target.value),
          spellCheck: false,
          style: {
            width: '100%',
            height: 210,
            resize: 'vertical',
            fontFamily: MONO,
            fontSize: 11,
            lineHeight: '16px',
            background: C.layer2,
            color: C.text,
            border: `1px solid ${C.border}`,
            borderRadius: 6,
            padding: 8,
            boxSizing: 'border-box',
          },
        }),
        h(
          'div',
          { style: { display: 'flex', gap: 8, marginTop: 8, alignItems: 'center' } },
          h(Btn, { active: true, onClick: saveProfile }, '保存档案'),
          h(Btn, {
            onClick: async () => {
              try {
                await api('/scan', { method: 'POST', body: '{}' })
                setNote('固件扫描在 P4 提供')
              } catch (err) {
                setNote(String(err.message || err))
              }
            },
          }, '扫描固件工程'),
          h('span', { style: { color: C.dim, fontSize: 11 } }, '档案来源：内置模板 / 手动编辑 / 以后可从 PlatformIO、ESP-IDF 工程生成'),
        ),
      )
    }

    // ------------------------------------------------------------- error guard

    class Boundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }
      static getDerivedStateFromError(error) {
        return { error: String(error?.message || error) }
      }
      render() {
        if (this.state.error) {
          return h('div', { style: { padding: 10, fontSize: 12, color: '#f26d6d' } }, `串口台渲染失败：${this.state.error}`)
        }
        return this.props.children
      }
    }

    function guard(Component) {
      return function Guarded(props) {
        return h(Boundary, null, h(Component, props))
      }
    }

    // ---------------------------------------------------------------- register

    exports.apply = (ctx) => {
      ctx.effect(() => {
        if (!document.getElementById('dsh-serial-bench-dock-style')) {
          const style = document.createElement('style')
          style.id = 'dsh-serial-bench-dock-style'
          style.textContent = [
            'body.sb-docked [data-conversation-scroll]{padding-right:424px !important;transition:padding-right .15s ease}',
            'body.sb-docked [data-composer-seat]{margin-right:424px !important;transition:margin-right .15s ease}',
          ].join('\n')
          document.head.appendChild(style)
        }
        return () => {
          document.body.classList.remove('sb-docked')
        }
      }, 'dsh-serial-bench: dock style')
      ctx.slots.inject('sidebar.footer.action', () =>
        ctx.slots.register(
          { name: 'sidebar.footer.action', id: 'dsh-serial-bench.entry', order: 40 },
          guard(EntryButton),
        ),
      )
      ctx.slots.inject('shell.overlay', () =>
        ctx.slots.register(
          { name: 'shell.overlay', id: 'dsh-serial-bench.panel', order: 90 },
          guard(SerialPanel),
        ),
      )
    }

    exports.inject = ['slots']
    return module.exports
  },
})
