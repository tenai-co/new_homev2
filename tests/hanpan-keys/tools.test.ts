import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createSigner } from '../../supabase/functions/_shared/signer.ts'
import { isStatusPayload } from '../../supabase/functions/_shared/contract.ts'
// @ts-expect-error 순수 mjs 도구
import { check } from '../../tools/hanpan-keyserver-check.mjs'

const KEYGEN = resolve('tools/hanpan-keygen.mjs')
const CHECK = resolve('tools/hanpan-keyserver-check.mjs')
const KEY_ID = '3b6a1c9e-2222-4d5e-8f70-000000000002'

const canon = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    const fields = Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canon(o[k])}`)
    return `{${fields.join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}

function makeKeys(kid = 'k1') {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')
  return { kid, privateKey, pubkeys: JSON.stringify({ [kid]: raw }) }
}

function signDoc(privateKey: KeyObject, payload: unknown, kid: string) {
  return { payload, kid, sig: sign(null, Buffer.from(canon(payload)), privateKey).toString('base64') }
}

async function serve(handler: (req: http.IncomingMessage, res: http.ServerResponse) => void) {
  const server = http.createServer(handler)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port
  return { base: `http://127.0.0.1:${port}/api`, close: () =>
      new Promise((r) => {
        server.close(r)
        server.closeAllConnections() // fetch 의 keep-alive 연결이 닫기를 막는다
      }),
  }
}

const statusPayload = (over: Record<string, unknown> = {}) => ({
  v: 1,
  keyId: KEY_ID,
  status: 'active',
  serverTime: new Date().toISOString(),
  ...over,
})

// 가짜 서버가 같은 프로세스에 있으므로 도구 실행은 비동기여야 한다(spawnSync 는 서버를 막는다)
function runCheck(args: string[]): Promise<{ status: number | null; out: string }> {
  return new Promise((done) => {
    const p = spawn(process.execPath, [CHECK, ...args])
    let out = ''
    p.stdout.on('data', (d) => (out += d))
    p.stderr.on('data', (d) => (out += d))
    p.on('close', (status) => done({ status, out }))
  })
}

const NO_STORE ={ 'cache-control': 'no-store' }

test('keygen refuses an output folder inside the repository', () => {
  const inside = resolve('tmp-keygen-should-not-exist')
  const r = spawnSync(process.execPath, [KEYGEN, '--kid', 'k1', '--out', inside], { encoding: 'utf8' })
  assert.equal(r.status, 2)
  assert.equal(existsSync(inside), false)
  // 대소문자만 다른 경로도 막는다(Windows)
  if (process.platform === 'win32') {
    const r2 = spawnSync(process.execPath, [KEYGEN, '--kid', 'k1', '--out', inside.toUpperCase()], { encoding: 'utf8' })
    assert.equal(r2.status, 2)
  }
})

test('keygen output signs documents the contract signer accepts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hanpan-keygen-'))
  try {
    const r = spawnSync(process.execPath, [KEYGEN, '--kid', 'prod-2026', '--out', dir], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    const env: Record<string, string> = Object.fromEntries(
      readFileSync(join(dir, 'hanpan-secrets.env'), 'utf8')
        .split(/\r?\n/)
        .filter(Boolean)
        .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
    )
    assert.deepEqual(Object.keys(env).sort(), ['HANPAN_ISSUE_KID', 'HANPAN_PUBLIC_KEYS', 'HANPAN_SIGNING_KEYS'])
    // 화면에 비밀키가 나오면 안 된다
    for (const v of Object.values(JSON.parse(env.HANPAN_SIGNING_KEYS))) assert.ok(!r.stdout.includes(v as string))
    const line = r.stdout.split(/\r?\n/).find((l) => l.startsWith('HANPAN_KEY_PUBKEYS='))
    assert.ok(line)
    assert.equal(line.slice('HANPAN_KEY_PUBKEYS='.length), env.HANPAN_PUBLIC_KEYS)

    const signer = await createSigner({
      signingKeys: env.HANPAN_SIGNING_KEYS,
      publicKeys: env.HANPAN_PUBLIC_KEYS,
      issueKid: env.HANPAN_ISSUE_KID,
      allowTestKeys: false,
    })
    assert.ok(!('error' in signer), JSON.stringify(signer))
    const doc = await signer.sign('prod-2026', statusPayload())
    assert.ok(await signer.verify(doc, isStatusPayload))
    // 확인 도구도 같은 키로 통과한다
    const res = await check({
      base: 'http://x/api',
      keyId: KEY_ID,
      pubkeys: env.HANPAN_PUBLIC_KEYS,
      fetchImpl: async () => new Response(JSON.stringify(doc), { status: 200, headers: NO_STORE }),
    })
    assert.equal(res.ok, true, res.reason)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('check passes a good answer', async () => {
  const k = makeKeys()
  const s = await serve((req, res) => {
    assert.ok(req.url!.startsWith(`/api/keys/status?keyId=${KEY_ID}`))
    res.writeHead(200, { 'content-type': 'application/json', ...NO_STORE })
    res.end(JSON.stringify(signDoc(k.privateKey, statusPayload(), k.kid)))
  })
  try {
    const r = await check({ base: s.base, keyId: KEY_ID, pubkeys: k.pubkeys })
    assert.equal(r.ok, true, r.reason)
    const cli = await runCheck(['--base', s.base, '--key-id', KEY_ID, '--pubkeys', k.pubkeys])
    assert.equal(cli.status, 0, cli.out)
  } finally {
    await s.close()
  }
})

test('check fails a wrong signature, an unknown kid, a stale serverTime and a cacheable answer', async () => {
  const k = makeKeys()
  const other = makeKeys()
  const stale = new Date(Date.now() - 6 * 60_000).toISOString()
  const cases: Array<[string, () => object, Record<string, string>, RegExp]> = [
    ['wrong signature', () => signDoc(other.privateKey, statusPayload(), 'k1'), NO_STORE, /서명/],
    ['unknown kid', () => signDoc(k.privateKey, statusPayload(), 'zzz'), NO_STORE, /kid/],
    ['stale serverTime', () => signDoc(k.privateKey, statusPayload({ serverTime: stale }), 'k1'), NO_STORE, /serverTime/],
    ['cacheable', () => signDoc(k.privateKey, statusPayload(), 'k1'), { 'cache-control': 'public, max-age=60' }, /no-store/],
    ['wrong keyId', () => signDoc(k.privateKey, statusPayload({ keyId: '00000000-0000-4000-8000-000000000000' }), 'k1'), NO_STORE, /keyId/],
  ]
  for (const [name, body, headers, re] of cases) {
    const s = await serve((_q, res) => {
      res.writeHead(200, { 'content-type': 'application/json', ...headers })
      res.end(JSON.stringify(body()))
    })
    try {
      const r = await check({ base: s.base, keyId: KEY_ID, pubkeys: k.pubkeys })
      assert.equal(r.ok, false, name)
      assert.match(r.reason, re, name)
      const cli = await runCheck(['--base', s.base, '--key-id', KEY_ID, '--pubkeys', k.pubkeys])
      assert.equal(cli.status, 1, name)
      assert.equal(cli.out.trim().split(/\r?\n/).length, 1, name)
    } finally {
      await s.close()
    }
  }
  const s = await serve((_q, res) => {
    res.writeHead(500)
    res.end('x')
  })
  try {
    const r = await check({ base: s.base, keyId: KEY_ID, pubkeys: k.pubkeys })
    assert.equal(r.ok, false)
    assert.match(r.reason, /500/)
  } finally {
    await s.close()
  }
})

test('check --activate registers the canary key as a usb device and verifies the answer', async () => {
  const k = makeKeys()
  const dir = mkdtempSync(join(tmpdir(), 'hanpan-check-'))
  const keyFile = join(dir, 'hanpan.key')
  writeFileSync(keyFile, JSON.stringify({ payload: { v: 1, kid: 'k1', memberId: 'm', keyId: KEY_ID, issuedAt: new Date().toISOString() }, kid: 'k1', sig: 'x' }))
  let seen: { deviceId: string; deviceType: string } | null = null
  const s = await serve((req, res) => {
    res.setHeader('cache-control', 'no-store')
    if (req.method === 'POST') {
      let b = ''
      req.on('data', (c) => (b += c))
      req.on('end', () => {
        seen = JSON.parse(b)
        res.writeHead(200, { 'content-type': 'application/json' })
        const p = { v: 1, keyId: KEY_ID, memberId: 'm', deviceType: 'usb', deviceId: seen!.deviceId, activatedAt: new Date().toISOString() }
        res.end(JSON.stringify(signDoc(k.privateKey, p, 'k1')))
      })
    } else {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(signDoc(k.privateKey, statusPayload(), 'k1')))
    }
  })
  try {
    const r = await check({ base: s.base, keyId: KEY_ID, pubkeys: k.pubkeys, activate: keyFile })
    assert.equal(r.ok, true, r.reason)
    assert.equal(seen!.deviceType, 'usb')
    assert.equal(seen!.deviceId, createHash('sha256').update('hanpan-device:monitor').digest('hex'))
  } finally {
    await s.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
