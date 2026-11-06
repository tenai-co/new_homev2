import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// netlify.toml을 TOML 라이브러리 없이 글자로 읽어 [[redirects]] 블록만 뽑는다.
const SUPABASE = 'https://pjulgdlbgaobyvnfjzhe.supabase.co/functions/v1/hanpan-keys'
const text = readFileSync(new URL('../../netlify.toml', import.meta.url), 'utf8')

type Rule = { from?: string; to?: string; status?: string; force?: string }
const rules: Rule[] = text
  .split(/^\[\[redirects\]\]\s*$/m)
  .slice(1)
  .map((block) => {
    const rule: Rule = {}
    for (const line of block.split('\n')) {
      if (/^\s*\[/.test(line)) break // 다음 표(headers 등)가 시작되면 끝
      const m = line.match(/^\s*(from|to|status|force)\s*=\s*"?([^"\n]*?)"?\s*$/)
      if (m) rule[m[1] as keyof Rule] = m[2]
    }
    return rule
  })

const find = (from: string) => rules.find((r) => r.from === from)

test('the key server rules exist with the exact targets', () => {
  assert.deepEqual(find('/api/keys'), {
    from: '/api/keys', to: `${SUPABASE}/keys`, status: '200', force: 'true',
  })
  assert.deepEqual(find('/api/keys/*'), {
    from: '/api/keys/*', to: `${SUPABASE}/keys/:splat`, status: '200', force: 'true',
  })
  assert.deepEqual(find('/hanpan'), {
    from: '/hanpan', to: '/membership#hanpan', status: '302',
  })
})

test('the key server rules come before the catch-all', () => {
  const catchAll = rules.findIndex((r) => r.from === '/*')
  assert.ok(catchAll >= 0)
  for (const from of ['/api/keys', '/api/keys/*', '/hanpan']) {
    const i = rules.findIndex((r) => r.from === from)
    assert.ok(i >= 0 && i < catchAll, `${from} must be above /*`)
  }
  assert.equal(catchAll, rules.length - 1)
})

test('no key server target carries its own query string', () => {
  for (const from of ['/api/keys', '/api/keys/*', '/hanpan']) {
    assert.ok(!find(from)?.to?.includes('?'), `${from} target has a query string`)
  }
})
