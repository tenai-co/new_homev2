import test from 'node:test'
import assert from 'node:assert/strict'
import { canonicalJson } from '../../supabase/functions/_shared/canonical.ts'
import {
  isActivationPayload,
  isDeviceId,
  isKeyPayload,
  isStatusPayload,
  isUuid,
  parseActivateBody,
  toIsoMillis,
} from '../../supabase/functions/_shared/contract.ts'

const K = {
  payload: {
    v: 1,
    kid: 'rfc8032-test1',
    memberId: '7f0c2d1e-1111-4a2b-9c3d-000000000001',
    keyId: '3b6a1c9e-2222-4d5e-8f70-000000000002',
    issuedAt: '2026-11-20T01:02:03.456Z',
  },
  kid: 'rfc8032-test1',
  sig: 'Jf9LWm4q7jaLYI0ur6yYwOcDaJJj3faVJ15QfuOjHaOdbUPMnRiUkZm78H0zuDkAK8Wwf8uLsGhwpnyv/DTaDQ==',
}

test('canonicalJson matches the appendix A edge cases', () => {
  assert.equal(canonicalJson({ b: 1, a: undefined }), '{"b":1}')
  assert.equal(canonicalJson({ a: null }), '{"a":null}')
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}')
})

test('canonicalJson builds the appendix A key file string', () => {
  assert.equal(
    canonicalJson(K.payload),
    '{"issuedAt":"2026-11-20T01:02:03.456Z","keyId":"3b6a1c9e-2222-4d5e-8f70-000000000002","kid":"rfc8032-test1","memberId":"7f0c2d1e-1111-4a2b-9c3d-000000000001","v":1}',
  )
})

test('a pc activation needs a consent time and gets it in UTC millis', () => {
  assert.equal(parseActivateBody({ key: K, deviceType: 'pc', deviceId: 'b'.repeat(64) }), null)
  assert.equal(
    parseActivateBody({ key: K, deviceType: 'pc', deviceId: 'b'.repeat(64), pcConsentAt: '2026-11-20T10:04:30+09:00' })?.pcConsentAt,
    '2026-11-20T01:04:30.000Z',
  )
  assert.equal(parseActivateBody({ key: K, deviceType: 'pc', deviceId: 'b'.repeat(64), pcConsentAt: 'not a date' }), null)
})

test('a usb activation drops pcConsentAt', () => {
  const body = parseActivateBody({ key: K, deviceType: 'usb', deviceId: 'a'.repeat(64), pcConsentAt: '2026-11-20T01:04:30Z' })
  assert.ok(body)
  assert.equal(body.deviceType, 'usb')
  assert.equal('pcConsentAt' in body, false)
})

test('rejects an upper-case or short device id', () => {
  assert.equal(parseActivateBody({ key: K, deviceType: 'usb', deviceId: 'A'.repeat(64) }), null)
  assert.equal(parseActivateBody({ key: K, deviceType: 'usb', deviceId: 'a'.repeat(63) }), null)
  assert.equal(isDeviceId('a'.repeat(64)), true)
  assert.equal(isDeviceId('g'.repeat(64)), false)
  assert.equal(isDeviceId(5), false)
})

test('rejects a malformed body', () => {
  assert.equal(parseActivateBody(null), null)
  assert.equal(parseActivateBody({ key: { ...K, sig: '' }, deviceType: 'usb', deviceId: 'a'.repeat(64) }), null)
  assert.equal(parseActivateBody({ key: { ...K, payload: { ...K.payload, v: 2 } }, deviceType: 'usb', deviceId: 'a'.repeat(64) }), null)
  assert.equal(parseActivateBody({ key: K, deviceType: 'tablet', deviceId: 'a'.repeat(64) }), null)
})

const act = {
  v: 1,
  keyId: 'k',
  memberId: 'm',
  deviceType: 'pc',
  deviceId: 'd',
  activatedAt: 't',
}

test('isActivationPayload rejects pcConsentAt null like the app', () => {
  assert.equal(isActivationPayload({ ...act }), true)
  assert.equal(isActivationPayload({ ...act, pcConsentAt: 'x' }), true)
  assert.equal(isActivationPayload({ ...act, pcConsentAt: null }), false)
  assert.equal(isActivationPayload({ ...act, pcConsentAt: '' }), false)
  assert.equal(isActivationPayload({ ...act, keyId: '' }), false)
  assert.equal(isActivationPayload({ ...act, deviceType: 'x' }), false)
})

test('key and status payload rules reject empty strings and wrong versions', () => {
  assert.equal(isKeyPayload(K.payload), true)
  assert.equal(isKeyPayload({ ...K.payload, kid: '' }), false)
  assert.equal(isKeyPayload({ ...K.payload, v: 2 }), false)
  assert.equal(isKeyPayload([]), false)
  const st = { v: 1, keyId: 'k', status: 'active', serverTime: 't' }
  assert.equal(isStatusPayload(st), true)
  assert.equal(isStatusPayload({ ...st, status: 'gone' }), false)
  assert.equal(isStatusPayload({ ...st, serverTime: '' }), false)
})

test('isUuid and toIsoMillis', () => {
  assert.equal(isUuid('7f0c2d1e-1111-4a2b-9c3d-000000000001'), true)
  assert.equal(isUuid('nope'), false)
  assert.equal(isUuid(1), false)
  assert.equal(toIsoMillis(new Date('2026-11-20T10:04:30+09:00')), '2026-11-20T01:04:30.000Z')
})
