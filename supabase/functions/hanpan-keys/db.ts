// Postgres 함수 4개(설계 7-3)를 KeyDb로 감싼다. Deno 전용(supabase-js).
// 관리자(service_role) 권한 클라이언트로만 부른다. 표를 직접 고치지 않는다.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { KeyDb, KeyRow } from '../_shared/handlers.ts'

type Answer = { outcome: string; row?: KeyRow; kid?: string }

export function createKeyDb(admin: SupabaseClient): KeyDb {
  const rpc = async (fn: string, args: Record<string, unknown>): Promise<Answer> => {
    const { data, error } = await admin.rpc(fn, args)
    // 오류 내용에 인자가 섞일 수 있으므로 함수 이름만 남긴다
    if (error) throw new Error(`${fn} failed`)
    if (typeof data !== 'object' || data === null || typeof (data as Answer).outcome !== 'string') {
      throw new Error(`${fn} answered an unexpected shape`)
    }
    return data as Answer
  }
  return {
    async issue(memberId, kid, termsVersion) {
      const r = await rpc('hanpan_issue_key', { p_member: memberId, p_kid: kid, p_terms_version: termsVersion })
      return r as Awaited<ReturnType<KeyDb['issue']>>
    },
    async activate(a) {
      const r = await rpc('hanpan_activate_key', {
        p_key: a.keyId,
        p_member: a.memberId,
        p_device_type: a.deviceType,
        p_device_hash: a.deviceHash,
        p_pc_consent_at: a.pcConsentAt,
      })
      return r as Awaited<ReturnType<KeyDb['activate']>>
    },
    async status(keyId) {
      const r = await rpc('hanpan_key_status', { p_key: keyId })
      return r as Awaited<ReturnType<KeyDb['status']>>
    },
    async revoke(keyId, memberId) {
      const r = await rpc('hanpan_revoke_key', { p_key: keyId, p_member: memberId, p_by: 'member' })
      return { outcome: r.outcome === 'ok' ? 'ok' : 'not-found' }
    },
  }
}
