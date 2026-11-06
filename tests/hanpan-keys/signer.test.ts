import test from 'node:test'
import assert from 'node:assert/strict'
import { createSigner } from '../../supabase/functions/_shared/signer.ts'
import type { Signer } from '../../supabase/functions/_shared/signer.ts'
import { isActivationPayload, isKeyPayload, isStatusPayload } from '../../supabase/functions/_shared/contract.ts'

const RFC = {
  kid: 'rfc8032-test1',
  pkcs8: 'MC4CAQAwBQYDK2VwBCIEIJ1hsZ3v/VpguoRK9JLsLMREScVpezJpGXA7rAMcrn9g',
  pub: '11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=',
}
const cfg = (o = {}) => ({
  signingKeys: JSON.stringify({ [RFC.kid]: RFC.pkcs8 }),
  publicKeys: JSON.stringify({ [RFC.kid]: RFC.pub }),
  issueKid: RFC.kid,
  allowTestKeys: true,
  ...o,
})

const keyPayload = {
  v: 1 as const,
  kid: RFC.kid,
  memberId: '7f0c2d1e-1111-4a2b-9c3d-000000000001',
  keyId: '3b6a1c9e-2222-4d5e-8f70-000000000002',
  issuedAt: '2026-11-20T01:02:03.456Z',
}
const base = { v: 1 as const, keyId: keyPayload.keyId, memberId: keyPayload.memberId, activatedAt: '2026-11-20T01:05:00.000Z' }

test('signs the appendix A key file byte for byte', async () => {
  const s = (await createSigner(cfg())) as Signer
  const doc = await s.sign(RFC.kid, keyPayload)
  assert.equal(doc.sig, 'Jf9LWm4q7jaLYI0ur6yYwOcDaJJj3faVJ15QfuOjHaOdbUPMnRiUkZm78H0zuDkAK8Wwf8uLsGhwpnyv/DTaDQ==')
  assert.equal(doc.kid, RFC.kid)
})

test('signs the appendix A usb activation, pc activation and status', async () => {
  const s = (await createSigner(cfg())) as Signer
  const usb = await s.sign(RFC.kid, { ...base, deviceType: 'usb' as const, deviceId: 'a'.repeat(64) })
  assert.equal(usb.sig, 'YEDHT/5t5WCG18Lzof7gl/Jub/J7woTV5i4JbJK+zkiHSUuGl8OitElu6UvXo/9cAsPWlgTYvlVHwOM0nhMrDw==')
  const pc = await s.sign(RFC.kid, {
    ...base,
    deviceType: 'pc' as const,
    deviceId: 'b'.repeat(64),
    pcConsentAt: '2026-11-20T01:04:30.000Z',
  })
  assert.equal(pc.sig, 'oCnO0Z8Z5VQ+yW7oN35Z4h/RnZcsvZJYN3r2zqvmhAJ5C72JH1VYwXqtUe7M540VCZc3sl3RWSjAyD9a5T2JDQ==')
  const st = await s.sign(RFC.kid, { v: 1 as const, keyId: keyPayload.keyId, status: 'active' as const, serverTime: '2026-11-21T00:00:00.000Z' })
  assert.equal(st.sig, 'HyLJIm+ZTwzhNIZ1ZPCW1rDo1XyXbdGvPA0HVOrRy0SB5xTh5KzupiLuCv2vSdsQ59at9XRtS7ejgHCmd4j7Bw==')
})

test('refuses a test key unless allowed', async () =>
  assert.deepEqual(await createSigner(cfg({ allowTestKeys: false })), { error: 'test-key' }))

test('refuses a public key list that does not match the private key', async () => {
  const other = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])
  const jwk = await crypto.subtle.exportKey('jwk', other.publicKey)
  const b64 = jwk.x!.replace(/-/g, '+').replace(/_/g, '/') + '='
  assert.deepEqual(
    await createSigner(cfg({ publicKeys: JSON.stringify({ [RFC.kid]: b64 }) })),
    { error: 'pubkey-mismatch' },
  )
})

test('refuses an issue kid that cannot sign', async () => {
  assert.deepEqual(await createSigner(cfg({ issueKid: 'nope' })), { error: 'issue-kid' })
})

test('refuses unparsable config', async () => {
  assert.deepEqual(await createSigner(cfg({ signingKeys: '{' })), { error: 'bad-config' })
  assert.deepEqual(await createSigner(cfg({ signingKeys: JSON.stringify({ [RFC.kid]: 'AAAA' }) })), { error: 'bad-config' })
})

test('verifies its own documents and rejects one changed character', async () => {
  const s = (await createSigner(cfg())) as Signer
  const doc = await s.sign(RFC.kid, keyPayload)
  assert.deepEqual(await s.verify(doc, isKeyPayload), keyPayload)
  const badPayload = { ...doc, payload: { ...doc.payload, memberId: doc.payload.memberId.replace('1', '2') } }
  assert.equal(await s.verify(badPayload, isKeyPayload), null)
  const flipped = (doc.sig[0] === 'A' ? 'B' : 'A') + doc.sig.slice(1)
  assert.equal(await s.verify({ ...doc, sig: flipped }, isKeyPayload), null)
  assert.equal(await s.verify({ ...doc, sig: doc.sig.slice(0, 40) }, isKeyPayload), null)
  assert.equal(await s.verify(doc, isStatusPayload), null)
  assert.equal(await s.verify(null, isKeyPayload), null)
  assert.equal(await s.verify({ ...doc, sig: 5 }, isKeyPayload), null)
  assert.equal(isActivationPayload(doc.payload), false)
})

test('rejects an unknown kid and a key file whose payload kid differs', async () => {
  const s = (await createSigner(cfg())) as Signer
  const doc = await s.sign(RFC.kid, keyPayload)
  assert.equal(await s.verify({ ...doc, kid: 'other' }, isKeyPayload), null)
  assert.equal(await s.verify({ ...doc, kid: '__proto__' }, isKeyPayload), null)
  // 서명은 맞지만 payload.kid가 문서 kid와 다른 키 파일
  const mismatched = await s.sign(RFC.kid, { ...keyPayload, kid: 'dev1' })
  assert.equal(await s.verify(mismatched, isKeyPayload), null)
})

test('exposes issue kid, public keys and canSign', async () => {
  const s = (await createSigner(cfg())) as Signer
  assert.equal(s.issueKid, RFC.kid)
  assert.deepEqual({ ...s.publicKeys }, { [RFC.kid]: RFC.pub })
  assert.equal(s.canSign(RFC.kid), true)
  assert.equal(s.canSign('nope'), false)
  await assert.rejects(s.sign('nope', keyPayload))
})
