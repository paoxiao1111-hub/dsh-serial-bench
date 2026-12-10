/**
 * serial-bench — host half.
 *
 * One serial port owned by the host, shared by:
 *   - the human (Web panel: terminal / execution rail / board view)
 *   - the agent (serial_* tools)
 *
 * The host keeps a single ring buffer of frames, so both sides read and write
 * the same stream. Nothing here starts or stops with a browser tab: closing the
 * panel keeps the port open, exactly like a desktop serial assistant.
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const API_PREFIX = '/dsh-serial-bench/api'
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MAX_EXECS = 120
const DEFAULT_BAUD = 115200
const PLUGIN_VERSION = '0.7.5'

const DEFAULT_CONFIG = {
  baudRate: DEFAULT_BAUD,
  dataBits: 8,
  parity: 'none',
  stopBits: 1,
  encoding: 'utf8',
  confirmAgentWrites: true,
  // Only lines matching this pattern ask the human before the agent sends.
  confirmPattern: '(erase|flash|esptool|write_region|write_flash)',
  maxFrames: 4000,
  profileId: 'esp32',
  // 打开串口后自动探测固件命令表（发 help 并解析），用于 Tab 补全
  probeCommandsOnOpen: true,
  probeCommand: 'help',
  probeTimeoutMs: 1500,
  // 固件启动/USB CDC 就绪需要时间，打开后稍等再探测，失败重试一次
  probeDelayMs: 900,
  // 烧录后 pio 的 RTS 硬复位在部分板子上无效，用 watchdog reset 兜底
  resetAfterFlash: true,
  esptoolPath: '',
  // 默认只允许本机回环访问 HTTP API；串口可驱动执行器，不要默认暴露
  allowRemote: false,
  // 烧录：插件短暂让出串口，跑 PlatformIO，再自动重开
  flashProjectDir: '',
  flashEnv: '',
  pioPath: '',
  reopenAfterFlash: true,
}

function dataHome() {
  const base = process.env.DSH_PROFILE_DIR || process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(base, 'serial-bench')
}

function fail(message) {
  const e = new Error(message)
  e.isSerialBenchError = true
  return e
}

function fmtHex(buf) {
  return buf.toString('hex').replace(/(..)/g, '$1 ').trim().toUpperCase()
}

function printable(text) {
  return text.replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\t/g, '\\t')
}

function sanitizeText(text) {
  // keep \r\n\t for the terminal renderer, hide other control bytes
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '\u00b7')
}

function looksBinary(buf) {
  let bad = 0
  for (const b of buf) {
    if (b === 0x09 || b === 0x0a || b === 0x0d) continue
    if (b < 0x20 || b === 0x7f) bad += 1
  }
  return buf.length > 0 && bad / buf.length > 0.3
}

function jsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      raw += chunk
      if (raw.length > 2_000_000) reject(fail('请求体过大'))
    })
    req.on('end', () => {
      if (!raw.trim()) return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(fail('请求体不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(body)
}

function errText(err) {
  const m = err?.message ?? String(err)
  if (/EBUSY|EACCES|Cannot open|Access denied|busy/i.test(m)) {
    return `${m}（端口很可能被另一个串口助手/烧录工具占用，请先关闭它）`
  }
  return m
}

async function loadSerialPort() {
  const errors = []
  const unwrap = (mod, depth = 0) => {
    if (!mod || depth > 4) return null
    if (typeof mod === 'function' && typeof mod.list === 'function') return mod
    if (mod.SerialPort && typeof mod.SerialPort.list === 'function') return mod.SerialPort
    if (mod.default) return unwrap(mod.default, depth + 1)
    return null
  }
  const describe = (mod) => {
    try {
      return `typeof=${typeof mod} keys=[${Object.keys(mod ?? {}).slice(0, 12).join(',')}]`
    } catch {
      return 'typeof=uninspectable'
    }
  }
  const probes = []
  try {
    probes.push(import.meta.resolve('serialport'))
  } catch (err) {
    errors.push(`resolve: ${errText(err)}`)
  }
  probes.push('serialport')
  for (const spec of probes) {
    try {
      const mod = await import(spec)
      const SerialPort = unwrap(mod)
      if (SerialPort) return { SerialPort }
      errors.push(`import(${spec}): ${describe(mod)} / default ${describe(mod?.default)}`)
    } catch (err) {
      errors.push(`import(${spec}): ${errText(err)}`)
    }
  }
  // Node 22+ can require() an ESM graph; this resolves relative to this file.
  try {
    const require = createRequire(import.meta.url)
    const mod = require('serialport')
    const SerialPort = unwrap(mod)
    if (SerialPort) return { SerialPort }
    errors.push(`require: ${describe(mod)} / default ${describe(mod?.default)}`)
  } catch (err) {
    errors.push(`require: ${errText(err)}`)
  }
  throw fail(`serialport 模块不可用：${errors.join('；')}`)
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

class SerialBench {
  constructor(ctx, config) {
    this.ctx = ctx
    this.config = { ...DEFAULT_CONFIG, ...(config ?? {}) }
    this.port = null
    this.connection = null
    this.frames = []
    this.seq = 0
    this.execs = []
    this.execSeq = 0
    this.pending = []
    this.pendingSeq = 0
    this.waiters = new Set()
    this.ports = []
    this.portsAt = 0
    this.lastError = null
    this.profiles = []
    this.activeProfileId = this.config.profileId || 'esp32'
    // 设备状态解析：人类在面板里手动操作时，agent 也必须能读到
    this.device = {
      out: null,
      tgt: null,
      current: null,
      mode: null,
      running: false,
      lastStatusAt: 0,
      lastStop: null,
      lastHomeMs: null,
      lastLine: null,
    }
    this.lastCommand = null
    this.rxLineBuf = ''
    this.writeChain = Promise.resolve()
    this.motionUntil = 0
    this.commands = []
    this.flashing = false
    this.rxProbeScheduled = false
    this.loadProfiles()
  }

  // -- profiles -------------------------------------------------------------

  loadProfiles() {
    const list = []
    const dirs = [path.join(PACKAGE_ROOT, 'profiles'), dataHome()]
    for (const dir of dirs) {
      try {
        for (const name of fs.readdirSync(dir)) {
          if (!name.endsWith('.json')) continue
          try {
            const raw = fs.readFileSync(path.join(dir, name), 'utf8')
            const profile = JSON.parse(raw)
            if (!profile || typeof profile !== 'object' || !profile.name) continue
            profile.id = profile.id || name.replace(/\.json$/, '')
            const existing = list.findIndex((p) => p.id === profile.id)
            if (existing >= 0) list[existing] = profile
            else list.push(profile)
          } catch {
            /* ignore a broken profile file */
          }
        }
      } catch {
        /* directory absent */
      }
    }
    this.profiles = list
  }

  activeProfile() {
    return this.profiles.find((p) => p.id === this.activeProfileId) ?? null
  }

  async saveProfile(profile) {
    if (!profile || typeof profile !== 'object' || !profile.name) throw fail('档案缺少 name')
    const id = String(profile.id || profile.name).replace(/[^\w.-]+/g, '-')
    const dir = dataHome()
    await fsp.mkdir(dir, { recursive: true })
    await fsp.writeFile(path.join(dir, `${id}.json`), JSON.stringify({ ...profile, id }, null, 2), 'utf8')
    this.loadProfiles()
    this.activeProfileId = id
    return { ok: true, id }
  }

  // -- port control ---------------------------------------------------------

  async listPorts(force = false) {
    const now = Date.now()
    if (!force && now - this.portsAt < 2000) return this.ports
    const { SerialPort } = await loadSerialPort()
    if (!SerialPort || typeof SerialPort.list !== 'function') {
      throw fail(`serialport 未正确加载：SerialPort=${typeof SerialPort}，keys=${Object.keys(SerialPort ?? {}).join(',')}`)
    }
    const rows = await SerialPort.list()
    this.ports = rows.map((row) => ({
      path: row.path,
      manufacturer: row.manufacturer ?? null,
      serialNumber: row.serialNumber ?? null,
      vendorId: row.vendorId ?? null,
      productId: row.productId ?? null,
      friendlyName: row.friendlyName ?? null,
    }))
    this.portsAt = now
    return this.ports
  }

  async open(opts = {}) {
    if (this.flashing) throw fail('正在烧录固件，串口暂不可用（烧录完成后会自动重开）')
    if (this.port?.isOpen) throw fail(`串口 ${this.connection?.path} 已打开，请先关闭`)
    const { SerialPort } = await loadSerialPort()
    const settings = {
      path: String(opts.path ?? opts.port ?? ''),
      baudRate: Number(opts.baudRate ?? this.config.baudRate ?? DEFAULT_BAUD),
      dataBits: Number(opts.dataBits ?? this.config.dataBits ?? 8),
      parity: opts.parity ?? this.config.parity ?? 'none',
      stopBits: Number(opts.stopBits ?? this.config.stopBits ?? 1),
    }
    if (!settings.path) throw fail('缺少串口路径，例如 COM3')
    if (!Number.isFinite(settings.baudRate) || settings.baudRate <= 0) throw fail('非法波特率')

    const port = new SerialPort({ ...settings, autoOpen: false, lock: true })
    await new Promise((resolve, reject) => {
      port.open((err) => (err ? reject(fail(`打开 ${settings.path} 失败：${errText(err)}`)) : resolve()))
    })
    port.on('data', (buf) => this.onData(buf))
    port.on('error', (err) => {
      this.lastError = errText(err)
      this.pushFrame({ dir: 'system', source: 'system', text: `串口错误：${this.lastError}` })
    })
    port.on('close', () => {
      if (this.port === port) {
        this.pushFrame({ dir: 'system', source: 'system', text: '串口已关闭' })
        this.connection = null
        this.port = null
      }
    })

    this.port = port
    this.connection = { ...settings, openedAt: Date.now() }
    this.lastError = null
    this.commands = []
    this.rxProbeScheduled = false
    this.pushFrame({ dir: 'system', source: 'system', text: `已打开 ${settings.path} @ ${settings.baudRate}` })
    if (this.config.probeCommandsOnOpen) {
      const delay = Math.max(0, Number(this.config.probeDelayMs) || 0)
      setTimeout(() => {
        if (!this.port?.isOpen) return
        this.probeCommands({ retries: 1 }).catch(() => {})
      }, delay)
    }
    return this.connection
  }

  // 自动探测固件命令：发 help（可配置），解析返回文本。失败不影响连接。
  async probeCommands({ command = this.config.probeCommand, timeoutMs = this.config.probeTimeoutMs, retries = 0, delayMs = 0 } = {}) {
    if (!this.port?.isOpen) return { ok: false, error: '串口未打开' }
    const cmd = String(command || 'help').trim()
    const waitMs = Math.max(300, Number(timeoutMs) || 1500)
    const attempts = Math.max(0, Number(retries) || 0) + 1
    let text = ''
    let commands = []
    if (Number(delayMs) > 0) await new Promise((resolve) => setTimeout(resolve, Number(delayMs)))
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 700))
      const since = this.seq
      try {
        await this.write(`${cmd}\n`, { source: 'system' })
      } catch (err) {
        return { ok: false, error: errText(err) }
      }
      await new Promise((resolve) => setTimeout(resolve, waitMs))
      text += this.frames
        .filter((f) => f.seq > since && f.dir === 'rx')
        .map((f) => f.text)
        .join('')
      commands = this.parseCommands(text)
      if (commands.length > 0) break
    }
    if (commands.length > 0) this.commands = commands
    this.pushFrame({
      dir: 'system',
      source: 'system',
      text: `命令探测（${cmd}）：识别到 ${commands.length} 条${commands.length ? '：' + commands.map((c) => c.cmd).join(' ') : ''}`,
    })
    return { ok: true, count: commands.length, commands, raw: text.slice(0, 6000) }
  }

  parseCommands(text) {
    const out = []
    const seen = new Set()
    const add = (cmd, args, desc) => {
      const name = String(cmd || '').trim()
      if (!/^[a-zA-Z_][\w-]*$/.test(name)) return
      const key = name.toLowerCase()
      if (seen.has(key)) return
      seen.add(key)
      out.push({ cmd: name, args: String(args || '').trim(), desc: String(desc || '').trim().slice(0, 80), source: 'probe' })
    }
    for (const raw of String(text || '').split(/\r?\n/)) {
      const line = raw.replace(/\t/g, '  ').trim()
      if (!line) continue
      if (line.startsWith('{') || line.startsWith('[')) {
        try {
          const parsed = JSON.parse(line)
          const list = Array.isArray(parsed) ? parsed : parsed.commands || []
          for (const item of list) {
            if (typeof item === 'string') add(item)
            else if (item && typeof item === 'object') add(item.cmd || item.name, item.args, item.desc || item.description)
          }
          continue
        } catch {
          /* not json */
        }
      }
      const listLine = /^commands?\s*:\s*(.+)$/i.exec(line)
      if (listLine) {
        for (const part of listLine[1].split(/[,;]/)) {
          const m = /^([a-zA-Z_][\w-]*)\s*((?:\[[^\]]*\]|<[^>]*>)?)\s*(.*)$/.exec(part.trim())
          if (m) add(m[1], m[2], '')
        }
        continue
      }
      // "save / load / defaults / help" / "save|load|defaults|help" 这类分组
      const ARG_WORDS = new Set(['on', 'off', 'hi', 'lo', 'blink', 'f', 'r'])
      if (/^[a-zA-Z_][\w-]*(?:\s*[|/]\s*[a-zA-Z_][\w-]*)+\s*$/.test(line)) {
        for (const part of line.split(/[|/]/)) add(part.trim(), '', '')
        continue
      }
      // 带说明的分组： "cur / mon on|off   电流"、 "min/max <duty>   死区"
      const pair = /^(\S.*?)\s{2,}(.+)$/.exec(line)
      const pairLeft = pair ? pair[1].replace(/<[^>]*>|\[[^\]]*\]/g, '') : ''
      if (pair && /[|/]/.test(pairLeft)) {
        for (const part of pair[1].split(/\s*[|/]\s*/)) {
          const word = /^([a-zA-Z_][\w-]*)/.exec(part.trim())
          if (word && !ARG_WORDS.has(word[1])) add(word[1], '', pair[2])
        }
        continue
      }
      const table = /^([a-zA-Z_][\w-]*)(?:\s+(.+?))?\s{2,}(.+)$/.exec(line)
      if (table) {
        add(table[1], (table[2] || '').trim(), table[3])
        continue
      }
      const bare = /^([a-zA-Z_][\w-]*)$/.exec(line)
      if (bare) add(bare[1], '', '')
    }
    return out.slice(0, 80)
  }

  async close() {
    const port = this.port
    if (!port?.isOpen) {
      this.port = null
      this.connection = null
      return { ok: true, alreadyClosed: true }
    }
    await new Promise((resolve) => port.close(() => resolve()))
    this.port = null
    this.connection = null
    return { ok: true }
  }

  // -- flash ----------------------------------------------------------------
  // 串口是独占资源：插件短暂让出端口给 PlatformIO，烧完自动按原参数重开。
  resolvePio() {
    if (this.config.pioPath) return this.config.pioPath
    const bundled = path.join(os.homedir(), '.platformio', 'penv', 'Scripts', 'pio.exe')
    try {
      if (fs.existsSync(bundled)) return bundled
    } catch {
      /* ignore */
    }
    return 'pio'
  }

  resolveEsptool() {
    if (this.config.esptoolPath) return this.config.esptoolPath
    const candidates = []
    const pio = this.resolvePio()
    if (pio && pio !== 'pio') {
      const root = path.resolve(path.dirname(pio), '..', '..')
      candidates.push(path.join(root, 'packages', 'tool-esptool', 'esptool.exe'))
      candidates.push(path.join(root, 'packages', 'tool-esptoolpy', 'esptool.py'))
    }
    candidates.push(path.join(os.homedir(), '.platformio', 'packages', 'tool-esptool', 'esptool.exe'))
    if (process.env.PLATFORMIO_CORE_DIR) {
      candidates.push(path.join(process.env.PLATFORMIO_CORE_DIR, 'packages', 'tool-esptool', 'esptool.exe'))
    }
    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) return candidate
      } catch {
        /* ignore */
      }
    }
    return ''
  }

  // pio 的 RTS 硬复位在部分板子上无效，芯片会停在 bootloader；
  // 用 esptool 的 watchdog reset 把芯片带回应用。
  async resetChip(portPath) {
    const tool = this.resolveEsptool()
    if (!tool) return false
    const args = ['--port', portPath, '--baud', String(this.config.baudRate || 115200), '--before', 'no_reset', '--after', 'watchdog-reset', 'chip_id']
    return new Promise((resolve) => {
      const child = spawn(tool, args, { windowsHide: true })
      child.on('error', () => resolve(false))
      child.on('close', (code) => resolve(code === 0))
    })
  }

  async flash({ projectDir, env } = {}) {
    if (this.flashing) throw fail('正在烧录，请稍候')
    const dir = String(projectDir || this.config.flashProjectDir || '').trim()
    if (!dir) throw fail('没有配置固件工程目录（flashProjectDir），请在「设置」里填写')
    if (!fs.existsSync(dir)) throw fail(`固件工程目录不存在：${dir}`)

    const settings = this.connection ? { ...this.connection } : null
    const wasOpen = !!this.port?.isOpen
    this.flashing = true
    const exec = this.beginExec({ title: `烧录固件 ${path.basename(dir)}`, intent: 'serial_flash', source: 'ai' })
    try {
      if (wasOpen) await this.close().catch(() => {})
      this.pushFrame({ dir: 'system', source: 'system', text: `开始烧录：${dir}` })
      const pio = this.resolvePio()
      const args = ['run', '-d', dir, '-t', 'upload']
      const targetEnv = String(env || this.config.flashEnv || '').trim()
      if (targetEnv) args.push('-e', targetEnv)

      const child = spawn(pio, args, { cwd: dir, windowsHide: true, env: { ...process.env } })
      let tail = ''
      const onData = (buf) => {
        const text = buf.toString('utf8')
        tail = (tail + text).slice(-12000)
        for (const raw of text.split(/\r?\n/)) {
          const line = raw.trim()
          if (line) this.pushFrame({ dir: 'system', source: 'system', text: `[pio] ${line.slice(0, 300)}` })
        }
      }
      child.stdout?.on('data', onData)
      child.stderr?.on('data', onData)
      const code = await new Promise((resolve, reject) => {
        child.on('error', reject)
        child.on('close', resolve)
      })

      this.execStep(exec.id, { kind: 'flash', status: code === 0 ? 'ok' : 'failed', exitCode: code })
      this.pushFrame({
        dir: 'system',
        source: 'system',
        text: `烧录${code === 0 ? '成功' : '失败'}（exit ${code}）`,
      })

      // 烧录会复位/重枚举设备，给 USB 一点时间再重连
      this.flashing = false
      if (code === 0 && this.config.resetAfterFlash && settings?.path) {
        const reset = await this.resetChip(settings.path)
        this.pushFrame({
          dir: 'system',
          source: 'system',
          text: reset ? '已触发 watchdog 复位，等待应用启动' : 'watchdog 复位未执行（可手动按 RST）',
        })
        await new Promise((resolve) => setTimeout(resolve, 800))
      }
      let reopened = false
      if (wasOpen && this.config.reopenAfterFlash) {
        for (let attempt = 0; attempt < 12; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 500))
          try {
            await this.open(settings)
            reopened = true
            break
          } catch {
            /* 端口可能还在重枚举 */
          }
        }
      }
      if (wasOpen && !reopened) {
        this.pushFrame({ dir: 'system', source: 'system', text: '自动重开失败：请在面板里手动选择端口打开' })
      } else if (reopened) {
        this.pushFrame({ dir: 'system', source: 'system', text: '烧录完成，串口已自动重开' })
      }

      const ok = code === 0
      this.endExec(exec.id, {
        verdict: ok ? 'done' : 'failed',
        note: ok ? (reopened ? '烧录成功，已重开串口' : '烧录成功') : `烧录失败 exit ${code}`,
      })
      return { ok, exitCode: code, reopened, tail }
    } catch (err) {
      this.endExec(exec.id, { verdict: 'failed', note: errText(err) })
      throw err
    } finally {
      this.flashing = false
    }
  }

  // -- frames ---------------------------------------------------------------

  pushFrame(frame) {
    const seq = ++this.seq
    const entry = {
      seq,
      t: Date.now(),
      dir: frame.dir,
      source: frame.source,
      text: frame.text ?? '',
      hex: frame.hex ?? '',
      bytes: frame.bytes ?? 0,
      execId: frame.execId ?? null,
    }
    this.frames.push(entry)
    const max = Math.max(200, Number(this.config.maxFrames) || 4000)
    if (this.frames.length > max) this.frames.splice(0, this.frames.length - max)
    if (frame.dir === 'tx') {
      this.lastCommand = { t: entry.t, source: frame.source ?? 'human', text: entry.text, hex: entry.hex }
    }
    if (frame.dir === 'rx' && entry.text) this.parseDevice(entry.text)
    // 打开时芯片可能还在 bootloader；等第一帧 RX 出现后再补一次探测
    if (
      frame.dir === 'rx' &&
      this.config.probeCommandsOnOpen &&
      this.commands.length === 0 &&
      !this.rxProbeScheduled &&
      this.connection
    ) {
      const openedAt = Number(this.connection.openedAt) || 0
      if (Date.now() - openedAt > 1200) {
        this.rxProbeScheduled = true
        setTimeout(() => {
          if (this.port?.isOpen && this.commands.length === 0) {
            this.probeCommands({ retries: 1 }).catch(() => {})
          }
        }, 250)
      }
    }
    for (const waiter of this.waiters) {
      try {
        waiter(entry)
      } catch {
        /* a dead waiter must not break the pump */
      }
    }
    return entry
  }

  // 解析固件回报，形成"设备当前状态"；分段到达的行先缓存
  parseDevice(text) {
    this.rxLineBuf = (this.rxLineBuf + text).slice(-8000)
    const lines = this.rxLineBuf.split(/\r?\n/)
    this.rxLineBuf = lines.pop() ?? ''
    for (const raw of lines) {
      const line = raw.trim()
      if (!line) continue
      let m
      if ((m = /^OK STATUS out=(-?\d+) tgt=(-?\d+).*?stroke=(\d+)ms.*?I=([\d.]+)A (IDLE|FWD|REV)/.exec(line))) {
        this.device = {
          ...this.device,
          out: Number(m[1]),
          tgt: Number(m[2]),
          strokeMs: Number(m[3]),
          current: Number(m[4]),
          mode: m[5],
          running: m[5] !== 'IDLE',
          lastStatusAt: Date.now(),
          lastLine: line,
        }
      } else if ((m = /^STOP (STALL|OPEN|ABORT|TIMEOUT)\s*(?:I=([\d.]+)A)?/.exec(line))) {
        this.device = {
          ...this.device,
          running: false,
          lastStop: { reason: m[1], current: m[2] ? Number(m[2]) : null, at: Date.now(), line },
          lastLine: line,
        }
        this.motionUntil = 0
      } else if ((m = /^HOME reached in (\d+) ms/.exec(line))) {
        this.device = { ...this.device, running: false, lastHomeMs: Number(m[1]), lastLine: line }
        this.motionUntil = 0
      } else if (/^OK (fwd|rev|run|home|sweep|stop)\b/i.test(line)) {
        // 运动命令完成（固件在动作结束后才回 OK）：立即解除“忙”窗口
        this.device = { ...this.device, running: false, lastLine: line }
        this.motionUntil = 0
      } else if (/^OK (STATUS|STOP|SAVED|LOADED)/.test(line) || /^ERR /.test(line)) {
        this.device = { ...this.device, lastLine: line }
      }
    }
  }

  onData(buf) {
    const binary = looksBinary(buf)
    const raw = buf.toString('utf8')
    this.pushFrame({
      dir: 'rx',
      source: 'device',
      text: binary ? '' : sanitizeText(raw),
      hex: fmtHex(buf),
      bytes: buf.length,
    })
  }

  async write(data, options = {}) {
    const task = this.writeChain.then(() => this.writeNow(data, options))
    this.writeChain = task.then(
      () => undefined,
      () => undefined,
    )
    return task
  }

  async writeNow(data, { source = 'human', hex = false, execId = null } = {}) {
    if (this.flashing) throw fail('正在烧录固件，串口暂不可用')
    if (!this.port?.isOpen) throw fail('串口未打开')
    let buf
    if (hex) {
      const clean = String(data).replace(/[^0-9a-fA-F]/g, '')
      if (clean.length === 0 || clean.length % 2) throw fail('HEX 数据必须是偶数个十六进制字符')
      buf = Buffer.from(clean, 'hex')
    } else {
      buf = Buffer.from(String(data), this.config.encoding === 'gbk' ? 'latin1' : 'utf8')
    }
    await new Promise((resolve, reject) => {
      this.port.write(buf, (err) => (err ? reject(fail(`写入失败：${errText(err)}`)) : resolve()))
    })
    await new Promise((resolve) => this.port.drain(() => resolve()))
    const frame = this.pushFrame({
      dir: 'tx',
      source,
      text: hex ? '' : sanitizeText(String(data)),
      hex: fmtHex(buf),
      bytes: buf.length,
      execId,
    })
    if (!hex) this.trackMotion(String(data), frame.t)
    return frame
  }

  // 记录设备侧"运动命令"的大致忙碌窗口，避免 AI 在运动中途插话被打断
  trackMotion(text, at = Date.now()) {
    const line = String(text).trim()
    let m
    if (/^stop\b/i.test(line)) {
      this.motionUntil = 0
    } else if ((m = /^run\s+(-?\d+)\s+(\d+)/i.exec(line))) {
      this.motionUntil = at + Number(m[2]) + 1200
    } else if ((m = /^sweep\s+(\d+)\s+(\d+)/i.exec(line))) {
      this.motionUntil = at + Number(m[1]) * 2 * (Number(m[2]) + 1200)
    } else if (/^home\b/i.test(line)) {
      const stroke = this.device?.strokeMs || 8000
      this.motionUntil = at + stroke * 2 + 3500
    } else if (/^(fwd|rev)\b/i.test(line)) {
      this.motionUntil = at + 60_000
    }
  }

  // 紧急停止：绕过写队列，立即发 stop；清空待确认与运动窗口
  async emergencyStop() {
    this.motionUntil = 0
    const pending = this.pending
    this.pending = []
    for (const item of pending) {
      try {
        item.resolve?.(false, '紧急停止')
      } catch {
        /* ignore */
      }
    }
    if (!this.port?.isOpen) return { sent: false, reason: '串口未打开' }
    const buf = Buffer.from('stop\n', 'utf8')
    try {
      await new Promise((resolve, reject) => {
        this.port.write(buf, (err) => (err ? reject(err) : resolve()))
      })
      await new Promise((resolve) => this.port.drain(() => resolve()))
    } catch (err) {
      return { sent: false, reason: errText(err) }
    }
    const frame = this.pushFrame({
      dir: 'tx',
      source: 'human',
      text: 'stop（紧急停止）',
      hex: fmtHex(buf),
      bytes: buf.length,
    })
    return { sent: true, seq: frame.seq, at: frame.t }
  }

  // -- execution rail -------------------------------------------------------

  beginExec({ title, intent = '', source = 'ai' }) {
    const exec = {
      id: `x${++this.execSeq}`,
      title: title || '调试动作',
      intent,
      source,
      startedAt: Date.now(),
      endedAt: null,
      verdict: 'running',
      steps: [],
    }
    this.execs.push(exec)
    if (this.execs.length > MAX_EXECS) this.execs.splice(0, this.execs.length - MAX_EXECS)
    return exec
  }

  endExec(id, { verdict = 'done', note = '' } = {}) {
    const exec = this.execs.find((e) => e.id === id)
    if (!exec) return null
    exec.endedAt = Date.now()
    exec.verdict = verdict
    if (note) exec.note = note
    return exec
  }

  execStep(id, step) {
    const exec = this.execs.find((e) => e.id === id)
    if (!exec) return
    exec.steps.push({ t: Date.now(), ...step })
  }

  // -- human confirmation ---------------------------------------------------

  requestConfirm({ text, hex, execId }) {
    const item = {
      id: `p${++this.pendingSeq}`,
      at: Date.now(),
      text,
      hex: !!hex,
      execId,
      status: 'pending',
      resolve: null,
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        item.status = 'timeout'
        this.pending = this.pending.filter((p) => p.id !== item.id)
        resolve({ approved: false, reason: '确认超时（120 秒内没有人工响应）' })
      }, 120_000)
      item.resolve = (approved, reason) => {
        clearTimeout(timer)
        item.status = approved ? 'approved' : 'denied'
        this.pending = this.pending.filter((p) => p.id !== item.id)
        resolve({ approved, reason: reason ?? '' })
      }
      this.pending.push(item)
    })
  }

  resolvePending(id, approved) {
    const item = this.pending.find((p) => p.id === id)
    if (!item) return { ok: false, reason: '请求已不存在' }
    item.resolve(approved, approved ? '人工已批准' : '人工已拒绝')
    return { ok: true }
  }

  needsConfirm(text, source) {
    if (source !== 'ai') return false
    if (!this.config.confirmAgentWrites) return false
    try {
      // 统一用 i 标志，配置里不再写 (?i)（JS 不支持内联标志）
      return new RegExp(this.config.confirmPattern || '$^', 'i').test(text)
    } catch {
      return true
    }
  }

  // -- waiting --------------------------------------------------------------

  async waitFor(predicate, timeoutMs) {
    if (predicate()) return this.lastMatch ?? null
    return new Promise((resolve) => {
      let done = false
      const finish = (value) => {
        if (done) return
        done = true
        clearTimeout(timer)
        this.waiters.delete(check)
        resolve(value)
      }
      const check = () => {
        const hit = predicate()
        if (hit) {
          this.lastMatch = hit
          finish(hit)
        }
      }
      const timer = setTimeout(() => finish(null), Math.max(50, timeoutMs))
      this.waiters.add(check)
    })
  }

  // -- snapshot -------------------------------------------------------------

  snapshot({ sinceSeq = 0, limit = 600 } = {}) {
    const since = Number(sinceSeq) || 0
    const frames = this.frames.filter((f) => f.seq > since).slice(-limit)
    return {
      now: Date.now(),
      version: PLUGIN_VERSION,
      connection: this.connection,
      ports: this.ports,
      frames,
      lastSeq: this.seq,
      execs: this.execs.slice(-40),
      pending: this.pending.map(({ resolve, ...rest }) => rest),
      config: this.config,
      profile: this.activeProfile(),
      profiles: this.profiles.map((p) => ({ id: p.id, name: p.name, mcu: p.mcu ?? null })),
      error: this.lastError,
      lastMatch: this.lastMatch ?? null,
      device: this.device,
      lastCommand: this.lastCommand,
      humanRecent: this.frames.filter((f) => f.source === 'human').slice(-15),
      flashing: this.flashing,
      commands: this.commands,
    }
  }
}

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

export const name = 'dsh-serial-bench'
export const inject = ['webServer', 'tools']

export function apply(ctx, config) {
  const bench = new SerialBench(ctx, config)
  const disposers = []

  // ---- HTTP API ---------------------------------------------------------
  // 只允许本机回环 + 同源请求：串口能驱动电机，不能暴露给局域网
  const isLoopback = (req) => {
    if (bench.config.allowRemote) return true
    const rawIp = String(req.socket?.remoteAddress ?? '').replace(/^::ffff:/, '')
    if (!['127.0.0.1', '::1', 'localhost'].includes(rawIp)) return false
    const host = String(req.headers.host ?? '')
      .replace(/:\d+$/, '')
      .replace(/^\[|\]$/g, '')
    if (!['127.0.0.1', 'localhost', '::1'].includes(host)) return false
    const origin = req.headers.origin
    if (origin) {
      try {
        const originHost = new URL(origin).hostname.replace(/^\[|\]$/g, '')
        if (!['127.0.0.1', 'localhost', '::1'].includes(originHost)) return false
      } catch {
        return false
      }
    }
    return true
  }

  const route = async (req, res) => {
    if (!isLoopback(req)) {
      return sendJson(res, 403, { ok: false, error: '仅允许本机回环访问（可在配置中开启 allowRemote）' })
    }
    const url = new URL(req.url ?? '/', 'http://local')
    const p = url.pathname.slice(API_PREFIX.length) || '/'
    try {
      if (req.method === 'GET' && p === '/health') return sendJson(res, 200, { ok: true, name, version: PLUGIN_VERSION })
      if (req.method === 'GET' && p === '/diag') {
        const rows = { url: import.meta.url, version: PLUGIN_VERSION, attempts: [] }
        for (const spec of ['serialport']) {
          try {
            const resolved = (() => {
              try {
                return import.meta.resolve(spec)
              } catch {
                return '(resolve failed)'
              }
            })()
            const mod = await import(spec)
            rows.attempts.push({
              spec,
              resolved,
              keys: Object.keys(mod).slice(0, 20),
              serialPortType: typeof mod?.SerialPort,
              hasList: typeof mod?.SerialPort?.list,
              defaultType: typeof mod?.default,
            })
          } catch (err) {
            rows.attempts.push({ spec, error: errText(err) })
          }
        }
        try {
          const require = createRequire(import.meta.url)
          const mod = require('serialport')
          rows.require = { keys: Object.keys(mod).slice(0, 20), hasList: typeof mod?.SerialPort?.list }
        } catch (err) {
          rows.require = { error: errText(err) }
        }
        return sendJson(res, 200, rows)
      }
      if (req.method === 'GET' && p === '/state') {
        try {
          await bench.listPorts(false)
        } catch {
          /* port listing is best effort */
        }
        return sendJson(res, 200, bench.snapshot({ sinceSeq: url.searchParams.get('sinceSeq') ?? 0 }))
      }
      if (req.method === 'GET' && p === '/ports') {
        return sendJson(res, 200, { ok: true, ports: await bench.listPorts(true) })
      }
      if (req.method === 'POST' && p === '/open') {
        const body = await jsonBody(req)
        const connection = await bench.open(body)
        return sendJson(res, 200, { ok: true, connection })
      }
      if (req.method === 'POST' && p === '/close') {
        return sendJson(res, 200, { ok: true, ...(await bench.close()) })
      }
      if (req.method === 'POST' && p === '/flash') {
        const body = await jsonBody(req)
        return sendJson(res, 200, { ok: true, ...(await bench.flash(body)) })
      }
      if (req.method === 'POST' && p === '/estop') {
        return sendJson(res, 200, { ok: true, ...(await bench.emergencyStop()) })
      }
      if (req.method === 'POST' && p === '/write') {
        const body = await jsonBody(req)
        const text = String(body.text ?? body.data ?? '')
        if (bench.needsConfirm(text, 'human')) {
          /* human bypasses its own confirmation */
        }
        const frame = await bench.write(text, { source: 'human', hex: !!body.hex })
        return sendJson(res, 200, { ok: true, frame })
      }
      if (req.method === 'POST' && p === '/config') {
        const body = await jsonBody(req)
        const next = { ...bench.config }
        for (const key of Object.keys(DEFAULT_CONFIG)) {
          if (body[key] !== undefined) next[key] = body[key]
        }
        bench.config = next
        if (body.profileId !== undefined) {
          bench.activeProfileId = String(body.profileId)
          bench.loadProfiles()
        }
        return sendJson(res, 200, { ok: true, config: bench.config })
      }
      if (req.method === 'POST' && p === '/probe-commands') {
        const body = await jsonBody(req).catch(() => ({}))
        return sendJson(res, 200, { ok: true, ...(await bench.probeCommands(body)) })
      }
      if (req.method === 'POST' && p === '/profile') {
        const body = await jsonBody(req)
        return sendJson(res, 200, await bench.saveProfile(body.profile))
      }
      if (req.method === 'POST' && p === '/pending/resolve') {
        const body = await jsonBody(req)
        return sendJson(res, 200, { ok: true, ...bench.resolvePending(String(body.id), !!body.approve) })
      }
      if (req.method === 'POST' && p === '/scan') {
        return sendJson(res, 200, {
          ok: false,
          message: '固件工程扫描将在 P4 提供；当前请在设置里粘贴/编辑板卡档案 JSON。',
        })
      }
      return sendJson(res, 404, { ok: false, error: `未知接口 ${req.method} ${p}` })
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: errText(err) })
    }
  }
  disposers.push(ctx.webServer.register({ kind: 'prefix', path: API_PREFIX, handler: route }))

  // ---- tools ------------------------------------------------------------
  const textOut = (value) => [
    { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) },
  ]

  const tool = (definition) => {
    const run = definition.execute
    disposers.push(
      ctx.tools.register({
        ...definition,
        execute: async (args, exec) => JSON.stringify(await run(args, exec), null, 2),
        output: { schema: { type: 'string' }, render: (_args, value) => textOut(value) },
      }),
    )
  }

  tool({
    name: 'serial_ports',
    description: 'List serial ports currently present on this machine (refresh hardware). Returns COM path and USB ids.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => ({ ok: true, ports: await bench.listPorts(true) }),
  })

  tool({
    name: 'serial_open',
    description:
      'Open a serial port for the shared human/agent debug session. If the port is already open by another program the call fails with a busy hint. Prefer 115200 baud for ESP32 consoles.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'COM port path, e.g. COM3' },
        baudRate: { type: 'number', description: 'Baud rate, default 115200' },
        dataBits: { type: 'number', description: '5..8, default 8' },
        parity: { type: 'string', enum: ['none', 'even', 'odd', 'mark', 'space'] },
        stopBits: { type: 'number', enum: [1, 1.5, 2] },
      },
      required: ['path'],
    },
    execute: async (args) => bench.open(args ?? {}),
  })

  tool({
    name: 'serial_close',
    description: 'Close the shared serial port. The human panel and the agent share it, so closing affects both.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => bench.close(),
  })

  tool({
    name: 'serial_flash',
    description:
      'Flash the configured PlatformIO firmware without closing the workbench: the host releases the serial port, runs pio run -t upload, streams build/flash output into the panel, then reopens the port. Resets the MCU; ask the human first.',
    parameters: {
      type: 'object',
      properties: {
        projectDir: { type: 'string', description: 'PlatformIO project directory; defaults to flashProjectDir in settings' },
        env: { type: 'string', description: 'PlatformIO environment name (optional)' },
      },
      additionalProperties: false,
    },
    execute: async (args) => {
      const dir = String(args?.projectDir || bench.config.flashProjectDir || '')
      if (!dir) {
        return { ok: false, reason: '没有配置固件工程目录（flashProjectDir），请用户在「设置」里填写' }
      }
      const verdict = await bench.requestConfirm({ text: `烧录固件：${dir}`, hex: false, execId: null })
      if (!verdict.approved) return { ok: false, reason: verdict.reason || '人工拒绝烧录' }
      return bench.flash(args ?? {})
    },
  })

  tool({
    name: 'serial_status',
    description: 'Current serial connection, port list, frame counts, active board profile, and whether the agent is waiting for human confirmation.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => {
      await bench.listPorts(false).catch(() => {})
      return {
        version: PLUGIN_VERSION,
        connection: bench.connection,
        ports: bench.ports,
        frames: bench.frames.length,
        execs: bench.execs.length,
        pending: bench.pending.map((p) => ({ id: p.id, text: p.text })),
        profile: bench.activeProfile()?.name ?? null,
        lastError: bench.lastError,
        device: bench.device,
        lastCommand: bench.lastCommand,
        commands: bench.commands,
      }
    },
  })

  tool({
    name: 'serial_context',
    description:
      'Read the shared serial workbench context before advising or acting: the human may have operated the device outside this conversation. Returns the parsed device state (out/tgt/current/mode/running/last STOP), the most recent command with its source (human or ai), the last frames, and the board profile. Call this whenever device state is in doubt.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => {
      const recent = bench.frames.slice(-25).map((f) => ({
        seq: f.seq,
        t: f.t,
        dir: f.dir,
        source: f.source,
        text: f.text,
        hex: f.hex,
      }))
      return {
        version: PLUGIN_VERSION,
        connection: bench.connection,
        device: bench.device,
        lastCommand: bench.lastCommand,
        commands: bench.commands,
        humanRecent: bench.frames
          .filter((f) => f.source === 'human')
          .slice(-10)
          .map((f) => ({ t: f.t, text: f.text, hex: f.hex })),
        recent,
        profile: bench.activeProfile(),
        config: {
          baudRate: bench.config.baudRate,
          confirmAgentWrites: bench.config.confirmAgentWrites,
          confirmPattern: bench.config.confirmPattern,
        },
        note: '人类可能在你不知情时手动操作过设备；以 device/lastCommand/humanRecent 为准，不要沿用对话里的旧状态。',
      }
    },
  })

  tool({
    name: 'serial_write',
    description:
      'Send bytes on the shared serial port as the agent. Records a frame in the terminal and an execution-rail step. Danger-pattern lines may wait for human approval first.',
    parameters: {
      type: 'object',
      properties: {
        data: { type: 'string', description: 'Text to send, or HEX string when hex=true' },
        hex: { type: 'boolean', description: 'Interpret data as HEX bytes' },
        appendNewline: { type: 'boolean', description: 'Append \\r\\n (default true for text)' },
      },
      required: ['data'],
    },
    execute: async (args) => {
      let data = String(args?.data ?? '')
      const hex = !!args?.hex
      if (!hex && args?.appendNewline !== false) data += '\r\n'
      if (!bench.connection) {
        return {
          ok: false,
          sent: false,
          reason: '串口还没有打开。先调用 serial_open（例如 COM5 / 115200），或者请用户在面板里打开。',
          portHint: (await bench.listPorts()).map((p) => p.path),
        }
      }
      if (bench.motionUntil > Date.now() && !/^\s*(stop|status|help)\b/i.test(data)) {
        return {
          ok: false,
          sent: false,
          reason: '设备正在执行运动命令，此时写入会被固件当成中止。等运动结束，或先发 stop。',
          busyUntil: bench.motionUntil,
        }
      }
      const exec = bench.beginExec({ title: `AI 发送 ${hex ? 'HEX' : '文本'}`, intent: 'serial_write' })
      let approved = true
      if (bench.needsConfirm(data, 'ai')) {
        bench.execStep(exec.id, { kind: 'confirm', status: 'pending', text: printable(data) })
        const verdict = await bench.requestConfirm({ text: data, hex, execId: exec.id })
        approved = verdict.approved
        bench.execStep(exec.id, { kind: 'confirm', status: approved ? 'approved' : 'denied', note: verdict.reason })
      }
      if (!approved) {
        bench.endExec(exec.id, { verdict: 'denied', note: '人类拒绝发送' })
        return { ok: false, sent: false, reason: '人工拒绝了这次发送', execId: exec.id }
      }
      const frame = await bench.write(data, { source: 'ai', hex, execId: exec.id })
      bench.execStep(exec.id, { kind: 'write', seq: frame.seq, text: printable(data), hex: frame.hex, bytes: frame.bytes })
      bench.endExec(exec.id, { verdict: 'done' })
      return { ok: true, seq: frame.seq, bytes: frame.bytes, hex: frame.hex, execId: exec.id }
    },
  })

  tool({
    name: 'serial_read',
    description:
      'Read the newest received frames. Waits up to timeoutMs for data when none has arrived yet. Returns text plus HEX and frame timestamps so the agent can reason about timing.',
    parameters: {
      type: 'object',
      properties: {
        sinceSeq: { type: 'number', description: 'Only frames with seq greater than this' },
        timeoutMs: { type: 'number', description: 'Max wait in ms, default 800' },
        limit: { type: 'number', description: 'Max frames, default 120' },
      },
      additionalProperties: false,
    },
    execute: async (args) => {
      const since = Number(args?.sinceSeq ?? bench.seq)
      const timeoutMs = Math.min(30_000, Math.max(0, Number(args?.timeoutMs ?? 800)))
      if (bench.frames.every((f) => f.seq <= since)) {
        await bench.waitFor(() => bench.frames.some((f) => f.seq > since), timeoutMs)
      }
      const frames = bench.frames.filter((f) => f.seq > since && f.dir === 'rx').slice(-(Number(args?.limit ?? 120) || 120))
      if (frames.length === 0) {
        return {
          ok: true,
          empty: true,
          hint: '这段时间没有收到数据。若设备尚未复位，可发送复位命令或按下板载 RST。',
          connection: bench.connection,
          lastSeq: bench.seq,
        }
      }
      return {
        ok: true,
        empty: false,
        text: frames.map((f) => f.text).join(''),
        frames: frames.map((f) => ({ seq: f.seq, t: f.t, text: f.text, hex: f.hex })),
        lastSeq: frames[frames.length - 1].seq,
      }
    },
  })

  tool({
    name: 'serial_expect',
    description:
      'Wait for a regex match in received data (e.g. "ready|boot|OK"). Returns the matched text, latency from call start, and the surrounding frames. Use it to quantify a command round-trip in the execution rail.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'JavaScript regex source, e.g. "rst:0x|ready"' },
        timeoutMs: { type: 'number', description: 'Timeout, default 3000' },
        sinceSeq: { type: 'number', description: 'Start scanning after this sequence number' },
      },
      required: ['pattern'],
    },
    execute: async (args) => {
      const pattern = String(args?.pattern ?? '')
      let re
      try {
        re = new RegExp(pattern)
      } catch (err) {
        return { ok: false, error: `正则不合法：${errText(err)}` }
      }
      const startSeq = Number(args?.sinceSeq ?? bench.seq)
      const startedAt = Date.now()
      const exec = bench.beginExec({ title: `AI 等待 /${pattern}/`, intent: 'serial_expect' })
      bench.execStep(exec.id, { kind: 'expect', pattern, status: 'pending' })
      const hit = await bench.waitFor(() => {
        const fresh = bench.frames.filter((f) => f.seq > startSeq && f.dir === 'rx')
        const text = fresh.map((f) => f.text).join('')
        const m = text.match(re)
        if (!m) return null
        return { match: m[0], index: m.index, frames: fresh, text }
      }, Math.min(60_000, Math.max(50, Number(args?.timeoutMs ?? 3000))))
      const latencyMs = Date.now() - startedAt
      if (!hit) {
        bench.execStep(exec.id, { kind: 'expect', pattern, status: 'timeout', latencyMs })
        bench.endExec(exec.id, { verdict: 'timeout', note: `等待 ${latencyMs}ms 未匹配` })
        return {
          ok: false,
          matched: false,
          pattern,
          latencyMs,
          execId: exec.id,
          hint: '超时。检查波特率、换行符、设备是否已启动，或先 serial_read 看看原始输出。',
          recent: bench.frames.filter((f) => f.dir === 'rx').slice(-10).map((f) => f.text),
        }
      }
      bench.execStep(exec.id, {
        kind: 'expect',
        pattern,
        status: 'matched',
        match: hit.match,
        latencyMs,
        atSeq: hit.frames[hit.frames.length - 1]?.seq ?? null,
      })
      bench.endExec(exec.id, { verdict: 'done' })
      return {
        ok: true,
        matched: true,
        match: hit.match,
        latencyMs,
        execId: exec.id,
        frames: hit.frames.slice(-30).map((f) => ({ seq: f.seq, t: f.t, text: f.text })),
      }
    },
  })

  tool({
    name: 'serial_command',
    description:
      'One-shot debug command: write text (default trailing \\r\\n), then optionally wait for a matching response. Returns latency and frames, and records both steps in one execution-rail card.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        expect: { type: 'string', description: 'Optional regex to wait for after sending' },
        timeoutMs: { type: 'number', description: 'Default 3000' },
        appendNewline: { type: 'boolean', description: 'Default true' },
      },
      required: ['command'],
    },
    execute: async (args) => {
      if (!bench.connection) {
        return {
          ok: false,
          sent: false,
          reason: '串口还没有打开。先调用 serial_open（例如 COM5 / 115200），或者请用户在面板里打开。',
          portHint: (await bench.listPorts()).map((p) => p.path),
        }
      }
      const command = String(args?.command ?? '')
      const withNewline = command + (args?.appendNewline === false ? '' : '\r\n')
      if (bench.motionUntil > Date.now() && !/^\s*(stop|status|help)\b/i.test(command)) {
        return {
          ok: false,
          sent: false,
          reason: '设备正在执行运动命令，此时写入会被固件当成中止。等运动结束，或先发 stop。',
          busyUntil: bench.motionUntil,
        }
      }
      const exec = bench.beginExec({ title: `AI 执行 ${command.slice(0, 40)}`, intent: 'serial_command' })
      if (bench.needsConfirm(withNewline, 'ai')) {
        bench.execStep(exec.id, { kind: 'confirm', status: 'pending', text: printable(withNewline) })
        const verdict = await bench.requestConfirm({ text: withNewline, hex: false, execId: exec.id })
        bench.execStep(exec.id, { kind: 'confirm', status: verdict.approved ? 'approved' : 'denied' })
        if (!verdict.approved) {
          bench.endExec(exec.id, { verdict: 'denied', note: verdict.reason })
          return { ok: false, sent: false, reason: verdict.reason || '人工拒绝', execId: exec.id }
        }
      }
      const frame = await bench.write(withNewline, { source: 'ai', execId: exec.id })
      bench.execStep(exec.id, { kind: 'write', seq: frame.seq, text: printable(withNewline), hex: frame.hex, bytes: frame.bytes })
      if (!args?.expect) {
        bench.endExec(exec.id, { verdict: 'done' })
        return { ok: true, sent: true, seq: frame.seq, execId: exec.id, note: '未指定 expect，可用 serial_read 取回响应' }
      }
      let re
      try {
        re = new RegExp(String(args.expect))
      } catch (err) {
        bench.endExec(exec.id, { verdict: 'error', note: errText(err) })
        return { ok: false, error: `正则不合法：${errText(err)}`, execId: exec.id }
      }
      const startedAt = Date.now()
      const hit = await bench.waitFor(() => {
        const fresh = bench.frames.filter((f) => f.seq > frame.seq && f.dir === 'rx')
        const text = fresh.map((f) => f.text).join('')
        const m = text.match(re)
        return m ? { match: m[0], frames: fresh } : null
      }, Math.min(60_000, Math.max(50, Number(args?.timeoutMs ?? 3000))))
      const latencyMs = Date.now() - startedAt
      if (!hit) {
        bench.execStep(exec.id, { kind: 'expect', pattern: String(args.expect), status: 'timeout', latencyMs })
        bench.endExec(exec.id, { verdict: 'timeout', note: `${latencyMs}ms 未匹配` })
        return { ok: false, matched: false, latencyMs, execId: exec.id, hint: '发送成功但未匹配到响应' }
      }
      bench.execStep(exec.id, {
        kind: 'expect',
        pattern: String(args.expect),
        status: 'matched',
        match: hit.match,
        latencyMs,
      })
      bench.endExec(exec.id, { verdict: 'done' })
      return {
        ok: true,
        sent: true,
        matched: true,
        match: hit.match,
        latencyMs,
        execId: exec.id,
        frames: hit.frames.slice(-30).map((f) => ({ seq: f.seq, t: f.t, text: f.text })),
      }
    },
  })

  tool({
    name: 'serial_profile',
    description:
      'Read the active board profile (MCU, UART instances, TX/RX pins, command→peripheral effects). This is what the board view renders; it is a documented claim, not a measurement.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => ({ ok: true, profile: bench.activeProfile(), profiles: bench.profiles.map((p) => p.id) }),
  })

  tool({
    name: 'serial_debug_begin',
    description: 'Start one named debug episode so subsequent writes/expects can share a single execution-rail card (mainly for narrative grouping).',
    parameters: {
      type: 'object',
      properties: { title: { type: 'string' }, intent: { type: 'string' } },
      required: ['title'],
    },
    execute: async (args) => {
      const exec = bench.beginExec({ title: String(args?.title), intent: String(args?.intent ?? '') })
      return { ok: true, execId: exec.id }
    },
  })

  tool({
    name: 'serial_debug_end',
    description: 'Close a debug episode with a verdict: done | failed | timeout | denied, plus an optional note shown on the execution rail.',
    parameters: {
      type: 'object',
      properties: {
        execId: { type: 'string' },
        verdict: { type: 'string', enum: ['done', 'failed', 'timeout', 'denied'] },
        note: { type: 'string' },
      },
      required: ['execId'],
    },
    execute: async (args) => {
      const exec = bench.endExec(String(args?.execId), {
        verdict: String(args?.verdict ?? 'done'),
        note: args?.note ? String(args.note) : '',
      })
      return exec ? { ok: true, exec } : { ok: false, error: 'exec 不存在' }
    },
  })

  // ---- prompt hint ------------------------------------------------------
  try {
    disposers.push(
      ctx.systemPrompt.section({
        name: 'dsh-serial-bench',
        order: 65,
        text: () =>
          [
            '串口调试台已启用（serial-bench）。串口由 DSH 宿主独占，人类面板与你的 serial_* 工具共享同一收发缓冲。',
            '调试顺序建议：serial_ports → serial_open → serial_read（确认启动日志）→ serial_command/serial_expect（带超时与期望）→ serial_close（用完释放）。',
            '每次 write/expect 都会记录到执行轨，人可以在面板里看到你发了什么、设备回了什么、耗时多少，所以命令要短、期望要可匹配。',
            '人类会在面板里直接发命令、甚至在你不知情时操作设备。动手前或状态可疑时先调用 serial_context 读取设备解析状态、最近一条命令（source=human 表示人发的）和人手动发过的帧，不要沿用对话中的旧状态。',
            '危险命令（erase/flash 等）可能暂停等待人工确认；被拒绝时不要重试，先向用户说明。',
          ].join('\n'),
      }),
    )
  } catch {
    /* systemPrompt is optional */
  }

  ctx.effect(() => async () => {
    for (const dispose of disposers.reverse()) {
      try {
        dispose()
      } catch {
        /* unload must not throw */
      }
    }
    try {
      await bench.close()
    } catch {
      /* ignore */
    }
  })
}

export default { name, inject, apply }
