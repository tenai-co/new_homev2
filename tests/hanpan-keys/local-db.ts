// 로컬 Supabase 통합 시험 도우미.
// `npx supabase start`로 띄운 이 저장소의 로컬 스택(553xx 포트)에 붙는다.
// 키와 주소는 `npx supabase status -o env`에서 읽는다(옛 이름 ANON_KEY·SERVICE_ROLE_KEY와
// 새 이름 PUBLISHABLE_KEY·SECRET_KEY를 모두 받는다).
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'

// supabase-js 는 HANPAN_IT=1 일 때만 동적으로 불러온다. 단위 시험 glob 이 이 파일을 거쳐도
// node_modules 없는 깨끗한 체크아웃(CI hanpan-guard)에서 ERR_MODULE_NOT_FOUND 가 나지 않게 한다.
// `import type` 은 실행 전에 지워지므로 의존이 생기지 않는다.
const supabaseJs = process.env.HANPAN_IT === '1' ? await import('@supabase/supabase-js') : null

type CreateClient = typeof import('@supabase/supabase-js').createClient

/** supabase-js 의 createClient. HANPAN_IT=1 이 아니면 부를 수 없다 */
export const createClient: CreateClient = ((...args: Parameters<CreateClient>) => {
  if (!supabaseJs) throw new Error('supabase-js 는 HANPAN_IT=1 일 때만 불러온다')
  return supabaseJs.createClient(...args)
}) as CreateClient

export type LocalEnv = { url: string; anonKey: string; serviceKey: string }

let cached: LocalEnv | null = null

/** `KEY="value"` 줄들을 읽어 객체로 만든다 */
export const parseEnv = (text: string): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (!m) continue
    let v = m[2]
    if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1)
    out[m[1]] = v
  }
  return out
}

export const localEnv = (): LocalEnv => {
  if (cached) return cached
  const r = spawnSync('npx supabase status -o env', { shell: true, encoding: 'utf8' })
  if (r.status !== 0) {
    throw new Error(`npx supabase status 실패 — 로컬 스택이 켜져 있는지 확인: ${r.stderr || r.stdout}`)
  }
  const env = parseEnv(r.stdout)
  const url = env.API_URL
  const anonKey = env.ANON_KEY || env.PUBLISHABLE_KEY
  const serviceKey = env.SERVICE_ROLE_KEY || env.SECRET_KEY
  if (!url || !anonKey || !serviceKey) throw new Error('supabase status 출력에 API_URL·키가 없다')
  cached = { url, anonKey, serviceKey }
  return cached
}

const noSession = { auth: { persistSession: false, autoRefreshToken: false } }

/** 관리자 권한(service_role) 클라이언트 — Edge Function이 쓰는 것과 같은 권한 */
export const serviceClient = (): SupabaseClient => {
  const { url, serviceKey } = localEnv()
  return createClient(url, serviceKey, noSession)
}

/** 로그인하지 않은 방문자(anon) 클라이언트 */
export const anonClient = (): SupabaseClient => {
  const { url, anonKey } = localEnv()
  return createClient(url, anonKey, noSession)
}

export type Member = { id: string; accessToken: string; client: SupabaseClient }

/** 로컬 Auth로 가입한 회원. 로컬은 메일 확인이 꺼져 있어 가입 즉시 세션이 나온다.
 *  data 를 주면 가입 메타데이터(user_metadata)로 넘긴다 */
export const newMember = async (email?: string, data?: Record<string, unknown>): Promise<Member> => {
  const { url, anonKey } = localEnv()
  const client = createClient(url, anonKey, noSession)
  const addr = email ?? `hanpan-it-${randomUUID()}@example.test`
  const { data: res, error } = await client.auth.signUp({
    email: addr,
    password: `pw-${randomUUID()}`,
    options: data ? { data } : undefined
  })
  if (error) throw error
  if (!res.user || !res.session) throw new Error('가입 뒤 세션이 없다 — 로컬 메일 확인이 켜져 있는가')
  return { id: res.user.id, accessToken: res.session.access_token, client }
}

/** 시험에서 만든 회원을 지운다(키 행은 on delete cascade로 함께 지워진다) */
export const deleteMember = async (id: string): Promise<void> => {
  const { error } = await serviceClient().auth.admin.deleteUser(id)
  if (error && !/not.?found/i.test(error.message)) throw error
}

/** 로컬 DB 컨테이너에서 SQL 한 문장을 돌려 결과를 글자로 받는다(xmin처럼 API로 못 보는 값용) */
export const psql = (sql: string): string => {
  const r = spawnSync(
    'docker',
    ['exec', '-i', 'supabase_db_new_homev2', 'psql', '-U', 'postgres', '-tA', '-v', 'ON_ERROR_STOP=1'],
    { input: sql, encoding: 'utf8' }
  )
  if (r.status !== 0) throw new Error(`psql 실패: ${r.stderr}`)
  return r.stdout.trim()
}
