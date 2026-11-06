// Edge Function 요청 처리(handlers.ts) 단위 시험: 경로, 상태 코드, 서명, 머리글(설계 6장).
// 가짜 KeyDb와 고정 시계, 부록 A 시험 키로 돈다.
//   node --test "tests/hanpan-keys/handlers.test.ts"
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { handle, readGate, routeShape } from '../../supabase/functions/_shared/handlers.ts'
import type { Auth, GateConfig, KeyDb, KeyRow } from '../../supabase/functions/_shared/handlers.ts'
import { createSigner } from '../../supabase/functions/_shared/signer.ts'
import type { Signer } from '../../supabase/functions/_shared/signer.ts'
import { isActivationPayload, isKeyPayload, isStatusPayload } from '../../supabase/functions/_shared/contract.ts'
import type { KeyPayload, Signed } from '../../supabase/functions/_shared/contract.ts'

const RFC = {
  kid: 'rfc8032-test1',
  pkcs8: 'MC4CAQAwBQYDK2VwBCIEIJ1hsZ3v/VpguoRK9JLsLMREScVpezJpGXA7rAMcrn9g',
  pub: '11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=',
}
const signer = (await createSigner({
  signingKeys: JSON.stringify({ [RFC.kid]: RFC.pkcs8 }),
  publicKeys: JSON.stringify({ [RFC.kid]: RFC.pub }),
  issueKid: RFC.kid,
  allowTestKeys: true,
})) as Signer
assert.ok('sign' in signer)

const CLOCK = '2026-11-20T00:00:00.000Z'
const TERMS = '2026-11-20'
const MEMBER = '7f0c2d1e-1111-4a2b-9c3d-000000000001'
const EARLY = '7f0c2d1e-1111-4a2b-9c3d-0000000000ee'
const TOKEN = 'token-of-member'
const BASE = 'http://localhost/hanpan-keys/keys'
const DEVICE = 'a'.repeat(64)
const OTHER_DEVICE = 'b'.repeat(64)

/** 메모리 위의 가짜 DB. SQL 함수(설계 7-3)와 같은 판정을 흉내 낸다. force로 결과를 억지로 정할 수 있다. */
function fakeDb(now: () => Date) {
  const rows = new Map<string, KeyRow>()
  const force: Partial<Record<'issue' | 'activate' | 'status' | 'revoke', string>> = {}
  const db: KeyDb = {
    async issue(memberId, kid, termsVersion) {
      if (force.issue) return { outcome: force.issue as 'limit' }
      const row: KeyRow = {
        key_id: randomUUID(),
        member_id: memberId,
        kid,
        status: 'issued',
        issued_at: now().toISOString().replace('Z', '+00:00'),
        terms_version: termsVersion,
        device_type: null,
        device_hash: null,
        pc_consent_at: null,
        activated_at: null,
      }
      rows.set(row.key_id, row)
      return { outcome: 'ok', row: { ...row } }
    },
    async activate(a) {
      if (force.activate) return { outcome: force.activate as 'used' }
      const r = rows.get(a.keyId)
      if (!r || r.member_id !== a.memberId) return { outcome: 'not-found' }
      if (r.status === 'revoked') return { outcome: 'revoked' }
      if (r.status === 'active' && (r.device_type !== a.deviceType || r.device_hash !== a.deviceHash)) {
        return { outcome: 'used' }
      }
      Object.assign(r, {
        status: 'active',
        device_type: a.deviceType,
        device_hash: a.deviceHash,
        pc_consent_at: a.pcConsentAt,
        activated_at: now().toISOString(),
      })
      return { outcome: 'ok', row: { ...r } }
    },
    async status(keyId) {
      if (force.status) return { outcome: force.status as 'active', kid: 'removed-kid' }
      const r = rows.get(keyId)
      if (!r) return { outcome: 'not-found' }
      return { outcome: r.status === 'revoked' ? 'revoked' : 'active', kid: r.kid }
    },
    async revoke(keyId, memberId) {
      const r = rows.get(keyId)
      if (!r || r.member_id !== memberId) return { outcome: 'not-found' }
      r.status = 'revoked'
      r.device_hash = null
      return { outcome: 'ok' }
    },
  }
  return { db, rows, force }
}

const auth: Auth = async (bearer) => {
  if (bearer === TOKEN) return { id: MEMBER }
  if (bearer === 'token-of-early') return { id: EARLY }
  return null
}

function setup(o: { clock?: string; gate?: Partial<GateConfig>; signerError?: boolean } = {}) {
  let clock = new Date(o.clock ?? CLOCK)
  const now = () => clock
  const fake = fakeDb(now)
  const gate: GateConfig = {
    openAt: new Date('2026-11-20T00:00:00+09:00'),
    earlyMembers: new Set([EARLY]),
    termsVersion: TERMS,
    ...o.gate,
  }
  const deps = { db: fake.db, signer: o.signerError ? { error: 'bad-config' } : signer, auth, gate, now }
  const call = (method: string, path: string, init: { body?: unknown; raw?: string; token?: string } = {}) => {
    const headers: Record<string, string> = {}
    if (init.token) headers.authorization = `Bearer ${init.token}`
    let body: string | undefined
    if (init.raw !== undefined) body = init.raw
    else if (init.body !== undefined) body = JSON.stringify(init.body)
    if (body !== undefined) headers['content-type'] = 'application/json'
    return handle(new Request(`${BASE}${path}`, { method, headers, body }), deps)
  }
  return { ...fake, deps, call, setClock: (iso: string) => (clock = new Date(iso)) }
}

type Env = ReturnType<typeof setup>

const issueKey = async (env: Env, token = TOKEN): Promise<Signed<KeyPayload>> => {
  const res = await env.call('POST', '', { token, body: { termsVersion: TERMS } })
  assert.equal(res.status, 201)
  return (await res.json()) as Signed<KeyPayload>
}
const activate = (env: Env, key: unknown, device = DEVICE, extra: Record<string, unknown> = {}) =>
  env.call('POST', '/activate', { body: { key, deviceType: 'usb', deviceId: device, ...extra } })

// node:test에는 test.each가 없다. 표를 for로 돌려 사례마다 test()를 만든다: [이름, 상태 코드, error 값]
const cases: [string, number, string, (env: Env) => Promise<Response>][] = [
  ['POST /keys without a token', 401, 'unauthorized', (e) => e.call('POST', '', { body: { termsVersion: TERMS } })],
  [
    'POST /keys without termsVersion or with an old one',
    400,
    'terms',
    async (e) => {
      const missing = await e.call('POST', '', { token: TOKEN, body: {} })
      assert.equal(missing.status, 400)
      assert.deepEqual(await missing.json(), { error: 'terms' })
      return e.call('POST', '', { token: TOKEN, body: { termsVersion: '2026-01-01' } })
    },
  ],
  [
    'POST /keys before openAt by a member not in earlyMembers',
    403,
    'not-open',
    (e) => {
      e.setClock('2026-11-19T14:59:59.999Z')
      return e.call('POST', '', { token: TOKEN, body: { termsVersion: TERMS } })
    },
  ],
  [
    'POST /keys with 3 live keys',
    429,
    'limit',
    (e) => {
      e.force.issue = 'limit'
      return e.call('POST', '', { token: TOKEN, body: { termsVersion: TERMS } })
    },
  ],
  [
    'POST /keys 11th in a day',
    429,
    'too-many',
    (e) => {
      e.force.issue = 'too-many'
      return e.call('POST', '', { token: TOKEN, body: { termsVersion: TERMS } })
    },
  ],
  [
    'POST /keys/activate bad body',
    400,
    'bad-request',
    async (e) => {
      const notJson = await e.call('POST', '/activate', { raw: '{not json' })
      assert.equal(notJson.status, 400)
      assert.deepEqual(await notJson.json(), { error: 'bad-request' })
      const key = await issueKey(e)
      // pc인데 pcConsentAt이 없다
      return e.call('POST', '/activate', { body: { key, deviceType: 'pc', deviceId: DEVICE } })
    },
  ],
  [
    'POST /keys/activate body over 8KB',
    413,
    'too-large',
    async (e) => {
      const key = await issueKey(e)
      return activate(e, key, DEVICE, { pad: 'x'.repeat(8 * 1024) })
    },
  ],
  [
    'POST /keys/activate tampered key',
    400,
    'bad-key',
    async (e) => {
      const key = await issueKey(e)
      return activate(e, { ...key, payload: { ...key.payload, memberId: randomUUID() } })
    },
  ],
  [
    'POST /keys/activate unknown key',
    404,
    'not-found',
    async (e) => {
      const key = await issueKey(e)
      e.rows.clear()
      return activate(e, key)
    },
  ],
  [
    'POST /keys/activate revoked key',
    403,
    'revoked',
    async (e) => {
      const key = await issueKey(e)
      e.rows.get(key.payload.keyId)!.status = 'revoked'
      return activate(e, key)
    },
  ],
  [
    'POST /keys/activate other device',
    409,
    'used',
    async (e) => {
      const key = await issueKey(e)
      assert.equal((await activate(e, key)).status, 200)
      return activate(e, key, OTHER_DEVICE)
    },
  ],
  [
    'POST /keys/activate fourth active',
    429,
    'limit',
    async (e) => {
      const key = await issueKey(e)
      e.force.activate = 'limit'
      return activate(e, key)
    },
  ],
  ['GET /keys/status bad id', 400, 'bad-request', (e) => e.call('GET', '/status?keyId=not-a-uuid')],
  ['GET /keys/status unknown', 404, 'not-found', (e) => e.call('GET', `/status?keyId=${randomUUID()}`)],
  [
    'GET /keys/status kid removed',
    410,
    'gone',
    (e) => {
      e.force.status = 'active'
      return e.call('GET', `/status?keyId=${randomUUID()}`)
    },
  ],
  [
    'POST /keys/<id>/revoke not mine',
    404,
    'not-found',
    async (e) => {
      const key = await issueKey(e, 'token-of-early')
      return e.call('POST', `/${key.payload.keyId}/revoke`, { token: TOKEN })
    },
  ],
  [
    'any route when the signer failed',
    503,
    'unavailable',
    async () => {
      const e = setup({ signerError: true })
      for (const [m, p] of [
        ['POST', ''],
        ['POST', '/activate'],
        ['POST', `/${randomUUID()}/revoke`],
      ] as const) {
        const r = await e.call(m, p, { token: TOKEN, body: { termsVersion: TERMS } })
        assert.equal(r.status, 503, `${m} ${p}`)
        assert.deepEqual(await r.json(), { error: 'unavailable' })
      }
      return e.call('GET', `/status?keyId=${randomUUID()}`)
    },
  ],
]

for (const [name, code, error, run] of cases) {
  test(name, async () => {
    const res = await run(setup())
    assert.equal(res.status, code)
    assert.deepEqual(await res.json(), { error })
  })
}

test('issues a key file the app accepts', async () => {
  const e = setup()
  const res = await e.call('POST', '', { token: TOKEN, body: { termsVersion: TERMS } })
  assert.equal(res.status, 201)
  const doc = (await res.json()) as Record<string, unknown>
  // 감싸지 않은 Signed 문서 그대로
  assert.deepEqual(Object.keys(doc).sort(), ['kid', 'payload', 'sig'])
  const p = await signer.verify(doc, isKeyPayload)
  assert.ok(p)
  assert.equal(p.kid, RFC.kid)
  assert.equal(doc.kid, RFC.kid)
  assert.equal(p.memberId, MEMBER)
  assert.equal(p.issuedAt, CLOCK)
  assert.equal(e.rows.get(p.keyId)?.terms_version, TERMS)
  assert.deepEqual(Object.keys(p).sort(), ['issuedAt', 'keyId', 'kid', 'memberId', 'v'])
})

test('the same device gets a fresh activation', async () => {
  const e = setup()
  const key = await issueKey(e)
  const first = await activate(e, key)
  assert.equal(first.status, 200)
  e.setClock('2026-12-25T03:04:05.006Z')
  const second = await activate(e, key)
  assert.equal(second.status, 200)
  const a = await signer.verify(await first.json(), isActivationPayload)
  const b = await signer.verify(await second.json(), isActivationPayload)
  assert.ok(a && b)
  assert.equal(a.activatedAt, CLOCK)
  assert.equal(b.activatedAt, '2026-12-25T03:04:05.006Z')
  for (const p of [a, b]) {
    assert.equal(p.keyId, key.payload.keyId)
    assert.equal(p.memberId, key.payload.memberId)
    assert.equal(p.deviceId, DEVICE)
    assert.equal(p.deviceType, 'usb')
  }
})

test('a pc activation signs pcConsentAt in UTC milliseconds', async () => {
  const e = setup()
  const key = await issueKey(e)
  const res = await activate(e, key, DEVICE, { deviceType: 'pc', pcConsentAt: '2026-11-20T09:30:00+09:00' })
  assert.equal(res.status, 200)
  const p = await signer.verify(await res.json(), isActivationPayload)
  assert.ok(p)
  assert.equal(p.deviceType, 'pc')
  assert.equal(p.pcConsentAt, '2026-11-20T00:30:00.000Z')
})

test('an early member can issue before openAt', async () => {
  const e = setup({ clock: '2026-11-10T00:00:00.000Z' })
  const res = await e.call('POST', '', { token: 'token-of-early', body: { termsVersion: TERMS } })
  assert.equal(res.status, 201)
  const late = await e.call('POST', '', { token: TOKEN, body: { termsVersion: TERMS } })
  assert.equal(late.status, 403)
})

test('a usb activation has no pcConsentAt field at all', async () => {
  const e = setup()
  const key = await issueKey(e)
  // usb면 보낸 pcConsentAt도 버린다
  const res = await activate(e, key, DEVICE, { pcConsentAt: '2026-11-20T00:00:00.000Z' })
  assert.equal(res.status, 200)
  const body = (await res.json()) as { payload: Record<string, unknown> }
  assert.ok(!('pcConsentAt' in body.payload))
  assert.ok(await signer.verify(body, isActivationPayload))
})

test('status answers issued keys as active and signs serverTime', async () => {
  const e = setup()
  const key = await issueKey(e)
  const res = await e.call('GET', `/status?keyId=${key.payload.keyId}`)
  assert.equal(res.status, 200)
  const doc = await res.json()
  const p = await signer.verify(doc, isStatusPayload)
  assert.ok(p)
  assert.deepEqual(p, { v: 1, keyId: key.payload.keyId, status: 'active', serverTime: CLOCK })
  // 폐기하면 revoked
  const rv = await e.call('POST', `/${key.payload.keyId}/revoke`, { token: TOKEN })
  assert.equal(rv.status, 200)
  assert.deepEqual(await rv.json(), { keyId: key.payload.keyId, status: 'revoked' })
  const after = await signer.verify(await (await e.call('GET', `/status?keyId=${key.payload.keyId}`)).json(), isStatusPayload)
  assert.equal(after?.status, 'revoked')
})

test('every answer is no-store for the browser and the Netlify CDN', async () => {
  const e = setup()
  const key = await issueKey(e)
  const answers = [
    await e.call('POST', '', { token: TOKEN, body: { termsVersion: TERMS } }),
    await e.call('POST', '', { body: {} }),
    await activate(e, key),
    await e.call('GET', `/status?keyId=${key.payload.keyId}`),
    await e.call('POST', `/${key.payload.keyId}/revoke`, { token: TOKEN }),
    await e.call('GET', '/nowhere'),
    await e.call('DELETE', ''),
    await setup({ signerError: true }).call('GET', '/status'),
  ]
  for (const r of answers) {
    assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8')
    assert.equal(r.headers.get('cache-control'), 'no-store')
    assert.equal(r.headers.get('netlify-cdn-cache-control'), 'no-store')
    assert.equal(r.headers.get('access-control-allow-origin'), null)
  }
})

test('routes ignore a trailing slash and the function-name prefix', async () => {
  const e = setup()
  const call = (method: string, url: string, body?: unknown, token?: string) =>
    handle(
      new Request(url, {
        method,
        headers: token ? { authorization: `Bearer ${token}` } : {},
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      e.deps
    )
  const issued = await call('POST', 'http://x/hanpan-keys/keys/', { termsVersion: TERMS }, TOKEN)
  assert.equal(issued.status, 201)
  const key = (await issued.json()) as Signed<KeyPayload>
  const st = await call('GET', `http://x/functions/v1/hanpan-keys/keys/status/?keyId=${key.payload.keyId}`)
  assert.equal(st.status, 200)
  const st2 = await call('GET', `http://x/keys/status?keyId=${key.payload.keyId}`)
  assert.equal(st2.status, 200)
  // 다른 경로·메서드는 404
  for (const [m, u] of [
    ['GET', 'http://x/hanpan-keys/keys'],
    ['GET', 'http://x/hanpan-keys/keys/activate'],
    ['POST', 'http://x/hanpan-keys/keys/status'],
    ['POST', 'http://x/hanpan-keys/other'],
    ['POST', 'http://x/hanpan-keys/keys/abc/revoke/more'],
    ['GET', `http://x/hanpan-keys/keys/${key.payload.keyId}/revoke`],
  ]) {
    const r = await call(m, u)
    assert.equal(r.status, 404, `${m} ${u}`)
    assert.deepEqual(await r.json(), { error: 'not-found' })
  }
})

test('a signed-out token cannot issue', async () => {
  const e = setup()
  const res = await e.call('POST', '', { token: 'token-signed-out', body: { termsVersion: TERMS } })
  assert.equal(res.status, 401)
  assert.deepEqual(await res.json(), { error: 'unauthorized' })
})

test('revoke needs a token', async () => {
  const e = setup()
  const key = await issueKey(e)
  const res = await e.call('POST', `/${key.payload.keyId}/revoke`)
  assert.equal(res.status, 401)
})

test('issue is unavailable when the gate settings are missing, other routes still work', async () => {
  const e = setup()
  const key = await issueKey(e)
  const deps = { ...e.deps, gate: readGate({ openAt: undefined, earlyMembers: '', termsVersion: TERMS }) }
  const req = (m: string, p: string, init: RequestInit = {}) => handle(new Request(`${BASE}${p}`, { method: m, ...init }), deps)
  const issued = await req('POST', '', { headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ termsVersion: TERMS }) })
  assert.equal(issued.status, 503)
  assert.deepEqual(await issued.json(), { error: 'unavailable' })
  assert.equal((await req('GET', `/status?keyId=${key.payload.keyId}`)).status, 200)
})

test('readGate reads the open time, early members and terms version', () => {
  const g = readGate({ openAt: '2026-11-20T00:00:00+09:00', earlyMembers: ` ${EARLY.toUpperCase()} , ,${MEMBER}`, termsVersion: ' 2026-11-20 ' })
  assert.ok(!('error' in g))
  assert.equal(g.openAt.toISOString(), '2026-11-19T15:00:00.000Z')
  assert.deepEqual([...g.earlyMembers].sort(), [EARLY, MEMBER].sort())
  assert.equal(g.termsVersion, '2026-11-20')
  // 시간대가 없는 시각, 읽히지 않는 시각, 빈 판은 거부
  for (const bad of [
    { openAt: '2026-11-20T00:00:00', earlyMembers: '', termsVersion: TERMS },
    { openAt: 'soon', earlyMembers: '', termsVersion: TERMS },
    { openAt: '2026-11-20T00:00:00Z', earlyMembers: '', termsVersion: '' },
    { openAt: '2026-11-20T00:00:00Z', earlyMembers: undefined, termsVersion: undefined },
  ]) {
    assert.ok('error' in readGate(bad), JSON.stringify(bad))
  }
})

test('routeShape hides key ids for the log', () => {
  assert.equal(routeShape(`/hanpan-keys/keys/${randomUUID()}/revoke/`), '/keys/:id/revoke')
  assert.equal(routeShape('/hanpan-keys/keys/status'), '/keys/status')
  assert.equal(routeShape('/hanpan-keys/keys'), '/keys')
  assert.equal(routeShape('/hanpan-keys/whatever/secret'), '(other)')
  assert.equal(routeShape('/hanpan-keys/keys/a/b/c'), '(other)')
})

test('a database error answers 500 internal and logs only the first line of the error', async () => {
  const env = setup()
  const SECRET = 'body-secret-' + randomUUID()
  // 다음 줄에 요청 내용이 섞인 오류라도 첫 줄만 남아야 한다
  env.db.activate = async () => {
    throw new Error(`hanpan_activate_key failed\ndetail: ${SECRET}`)
  }
  env.db.status = async () => {
    throw { body: SECRET } // Error 가 아닌 값
  }
  const logged: string[] = []
  const original = console.error
  console.error = (...args: unknown[]) => void logged.push(args.map(String).join(' '))
  try {
    const key = await issueKey(env)
    const res = await env.call('POST', '/activate', { body: { key, deviceType: 'usb', deviceId: DEVICE, note: SECRET } })
    assert.equal(res.status, 500)
    assert.deepEqual(await res.json(), { error: 'internal' })
    const res2 = await env.call('GET', `/status?keyId=${key.payload.keyId}`)
    assert.equal(res2.status, 500)
    assert.deepEqual(await res2.json(), { error: 'internal' })
  } finally {
    console.error = original
  }
  assert.deepEqual(logged, ['hanpan-keys internal: hanpan_activate_key failed', 'hanpan-keys internal: object'])
  assert.ok(logged.every((l) => !l.includes(SECRET) && !l.includes(DEVICE)))
})
