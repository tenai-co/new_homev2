// hanpan-keys Edge Function 입구. 환경값 읽기, supabase-js 연결, 로그만 한다(설계 5장).
// 요청 처리는 _shared/handlers.ts에 있다.
import { createClient } from '@supabase/supabase-js'
import { handle, readGate, routeShape } from '../_shared/handlers.ts'
import type { Auth } from '../_shared/handlers.ts'
import { createSigner } from '../_shared/signer.ts'
import { createKeyDb } from './db.ts'

const env = (name: string): string => Deno.env.get(name) ?? ''

/** 관리자 키: 새 체계 SUPABASE_SECRET_KEYS의 default, 없으면 옛 SUPABASE_SERVICE_ROLE_KEY */
function adminKey(): string {
  try {
    const keys = JSON.parse(env('SUPABASE_SECRET_KEYS')) as Record<string, unknown>
    if (typeof keys.default === 'string' && keys.default !== '') return keys.default
  } catch {
    // 아래 옛 이름으로 넘어간다
  }
  return env('SUPABASE_SERVICE_ROLE_KEY')
}

const admin = createClient(env('SUPABASE_URL'), adminKey(), {
  auth: { persistSession: false, autoRefreshToken: false },
})

// 서명기는 함수가 처음 뜰 때 한 번 만든다. 실패하면 모든 요청이 503(설계 8-3)
const signer = await createSigner({
  signingKeys: env('HANPAN_SIGNING_KEYS'),
  publicKeys: env('HANPAN_PUBLIC_KEYS'),
  issueKid: env('HANPAN_ISSUE_KID'),
  allowTestKeys: env('HANPAN_ALLOW_TEST_KEYS') === '1',
})
if ('error' in signer) console.error(`hanpan-keys signer unavailable: ${signer.error}`)

// 공개 시각·약관 판이 없으면 발급만 503
const gate = readGate({
  openAt: Deno.env.get('HANPAN_OPEN_AT'),
  earlyMembers: Deno.env.get('HANPAN_EARLY_MEMBERS'),
  termsVersion: Deno.env.get('HANPAN_TERMS_VERSION'),
})
if ('error' in gate) console.error(`hanpan-keys issue gate unavailable: ${gate.error}`)

// getUser는 Auth 서버에 묻는다. 로그아웃한 토큰도 거절된다(설계 5장)
const auth: Auth = async (bearer) => {
  if (!bearer) return null
  const { data, error } = await admin.auth.getUser(bearer)
  if (error || !data.user) return null
  return { id: data.user.id }
}

const deps = { db: createKeyDb(admin), signer, auth, gate, now: () => new Date() }

Deno.serve(async (req) => {
  const started = performance.now()
  const res = await handle(req, deps)
  // 메서드·경로 모양·상태·걸린 시간만 남긴다. 본문·쿼리·토큰은 남기지 않는다(설계 6-2)
  const ms = Math.round(performance.now() - started)
  console.log(`${req.method} ${routeShape(new URL(req.url).pathname)} ${res.status} ${ms}ms`)
  return res
})
