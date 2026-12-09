// Local harness: load the host half outside DSH and exercise the tool surface.
// Run from the package root: node test/harness.mjs
// Point SB_ENTRY at an installed copy to test it inside its own node_modules.
import { pathToFileURL } from 'node:url'

const entry = process.env.SB_ENTRY || new URL('../lib/index.js', import.meta.url).href
const { apply } = await import(entry)

const tools = new Map()
const routes = []
const disposers = []

const ctx = {
  webServer: {
    register(route) {
      routes.push(route)
      return () => {}
    },
  },
  tools: {
    register(definition) {
      tools.set(definition.name, definition)
      return () => {}
    },
  },
  systemPrompt: {
    section() {
      return () => {}
    },
  },
  effect(fn) {
    disposers.push(fn())
  },
}

apply(ctx, {})

const call = async (name, args) => {
  const tool = tools.get(name)
  if (!tool) throw new Error(`missing tool ${name}`)
  try {
    return JSON.parse(await tool.execute(args ?? {}, {}))
  } catch (err) {
    return { error: err.message }
  }
}

console.log('tools:', [...tools.keys()].join(', '))
console.log('ports:', JSON.stringify(await call('serial_ports')))
console.log('status:', JSON.stringify(await call('serial_status')))
console.log('profile:', (await call('serial_profile')).profile?.name)
console.log('open missing port:', JSON.stringify(await call('serial_open', { path: 'COM_NOPE' })))
console.log('write while closed:', JSON.stringify(await call('serial_write', { data: 'ping' })))
console.log('read empty:', JSON.stringify(await call('serial_read', { timeoutMs: 60 })))
console.log('expect timeout:', JSON.stringify(await call('serial_expect', { pattern: 'x', timeoutMs: 100 })))

// exercise the HTTP surface with a mock req/res
const route = routes.find((r) => r.kind === 'prefix')
const hit = async (url, headers = {}) =>
  new Promise((resolve) => {
    const req = {
      url,
      method: 'GET',
      on() {},
      setEncoding() {},
      headers: { host: '127.0.0.1:3080', ...headers },
      socket: { remoteAddress: '127.0.0.1' },
    }
    const res = {
      statusCode: 0,
      setHeader() {},
      end(body) {
        resolve({ status: this.statusCode, body: JSON.parse(body) })
      },
    }
    route.handler(req, res)
  })
console.log('http /health:', JSON.stringify(await hit('/dsh-serial-bench/api/health')))
const state = await hit('/dsh-serial-bench/api/state?sinceSeq=0')
console.log('http /state: version=%s profile=%s', state.body.version, state.body.profile?.name)
const blocked = await hit('/dsh-serial-bench/api/health', { host: 'evil.example' })
console.log('http evil host blocked: %s %s', blocked.status, blocked.body?.error)

for (const dispose of disposers.reverse()) dispose()
console.log('OK')
