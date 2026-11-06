// 배포·CI 설정 시험: Edge Function 의 supabase-js 고정 판, 매일 점검 워크플로의 변수 없음 처리.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')

test('the edge function pins supabase-js to the exact version in package-lock.json', () => {
  const deno = JSON.parse(read('supabase/functions/hanpan-keys/deno.json'))
  const lock = JSON.parse(read('package-lock.json'))
  const locked = lock.packages['node_modules/@supabase/supabase-js'].version as string
  assert.match(locked, /^2\.\d+\.\d+$/)
  assert.equal(deno.imports['@supabase/supabase-js'], `npm:@supabase/supabase-js@${locked}`)
})

/** 워크플로에서 "저장소 변수 확인" 단계의 run 글을 꺼낸다 */
const varsStep = (): string => {
  const lines = read('.github/workflows/hanpan-keyserver-check.yml').split(/\r?\n/)
  const at = lines.findIndex((l) => l.includes('name: 저장소 변수 확인'))
  assert.ok(at >= 0)
  const run = lines.findIndex((l, i) => i > at && /^\s*run: \|\s*$/.test(l))
  const body: string[] = []
  for (const l of lines.slice(run + 1)) {
    if (/^\s*- /.test(l)) break
    body.push(l.replace(/^ {10}/, ''))
  }
  return body.join('\n')
}

test('the daily check skips with a notice when the repository variables are empty', (t) => {
  const bash = spawnSync('bash', ['-c', 'exit 0'])
  if (bash.status !== 0) return t.skip('bash 없음')
  const dir = mkdtempSync(join(tmpdir(), 'hanpan-wf-'))
  try {
    const run = (pub: string, kid: string) => {
      const out = join(dir, `out-${pub ? 1 : 0}${kid ? 1 : 0}`)
      const r = spawnSync('bash', ['-c', varsStep()], {
        encoding: 'utf8',
        env: { ...process.env, HANPAN_KEY_PUBKEYS: pub, HANPAN_CANARY_KEY_ID: kid, GITHUB_OUTPUT: out },
      })
      assert.equal(r.status, 0, r.stderr)
      return { stdout: r.stdout, output: readFileSync(out, 'utf8').trim() }
    }
    for (const [pub, kid] of [['', ''], ['{"k":"x"}', ''], ['', 'id']]) {
      const r = run(pub, kid)
      assert.equal(r.output, 'ready=false')
      assert.match(r.stdout, /^::notice /)
    }
    assert.equal(run('{"k":"x"}', 'id').output, 'ready=true')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  // 점검 단계들은 ready 일 때만 돈다
  const wf = read('.github/workflows/hanpan-keyserver-check.yml')
  assert.equal(wf.match(/if: steps\.vars\.outputs\.ready == 'true'/g)?.length, 3)
})
