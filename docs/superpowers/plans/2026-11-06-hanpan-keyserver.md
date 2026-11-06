# 한판 보안키 서버(D)와 회원 페이지 구현 계획 (초안)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **초안:** 설계 문서 승인 전에 쓴 초안이다. 설계 16장의 결정(D1~D13)이 나오면 해당 Task를 고친 뒤 시작한다. 승인 전에는 어떤 Task도 시작하지 않는다.

**Goal:** tenai.kr에 한판 보안키 요청 4개(발급·등록·상태·폐기)를 앱 계약대로 운영하고, 회원 페이지에서 한판을 받고 보안키를 받고·보고·폐기하며, 광고성 정보 수신 동의를 선택으로 받게 한다.

**Architecture:**

- 앱과 사이트는 `https://tenai.kr/api/keys/*`를 부르고, Netlify가 Supabase Edge Function `hanpan-keys`로 프록시한다.
- 함수는 Web 표준만 쓰는 공용 모듈(`supabase/functions/_shared/`)에서 경로·검사·Ed25519 서명을 하고, DB 일은 `security definer` Postgres 함수 4개에 맡긴다.
- 회원 화면은 새 모듈 `hanpan-member.js`에 두고, `data-store.js`의 `TenStore`에 API 함수만 더한다. 다른 개발자가 자주 고치는 `site.js`는 되도록 건드리지 않는다.

**Tech Stack:** Supabase(Postgres, RLS, Edge Functions/Deno, Auth), WebCrypto Ed25519, Netlify redirects, Vite 정적 멀티페이지, Node 24 `node --test`(형 지우기로 `.ts` 실행), Supabase CLI(`npx supabase`), Docker(로컬 Supabase)

**Spec:** `docs/superpowers/specs/2026-11-06-hanpan-keyserver-design.md` (6장 계약, 7장 데이터, 8장 서명 키, 9·10장 화면, 12장 감시, 13장 배포 순서, 부록 A 벡터). 앱 쪽 계약 코드: tenaico/hanpan `apps/shell/src/main/securekey/format.ts`(커밋 `e60b6f56`).

## Global Constraints

- 가지: 문서는 `docs/hanpan-keyserver`. 구현은 그 위에 `feat/hanpan-keyserver`를 만들어 한다. push, PR, `main` 병합은 사용자가 정한다.
- 커밋: 글은 영어. 저장소 git 설정에 개인 메일이 있으므로 커밋마다 `git -c user.email=37573099+grapevine26@users.noreply.github.com commit`을 쓴다. 끝에 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- 코드 식별자는 영어. 주석과 SQL 머리말은 이 저장소 관례대로 한국어.
- 공개 저장소다. 비밀키·secret 값·`.env` 파일을 커밋하지 않는다. 시험 키는 부록 A의 RFC 8032 키와 메모리에서 만든 키만 쓴다.
- 새 npm 의존성을 넣지 않는다. 함수는 Deno의 `npm:@supabase/supabase-js@2`를 쓴다. `package.json`에 `"type"`을 넣지 않는다(`node --test`의 MODULE_TYPELESS 경고는 무시한다).
- 내려받기(Docker 이미지, `npx supabase`, `npm ci`)는 처음 하기 전에 사용자에게 알린다.
- 운영에 닿는 일(운영 SQL 실행, secret, 함수 배포, `main` 병합)은 Task 8에서 사용자 확인 뒤에만 한다. 그 전 Task는 로컬에서만 한다.
- 계약 값(설계 6장): 앱 주소 `https://tenai.kr/api`, 고정 진입 주소 `https://tenai.kr/hanpan`, 운영 첫 kid `prod-2026-11`, 회원당 폐기하지 않은 키 3개, 24시간 발급 10번, 요청 본문 8KB, 마지막 사용일은 `Asia/Seoul` 날짜, 응답 머리글 `Cache-Control: no-store`와 `Netlify-CDN-Cache-Control: no-store`.
- 기존 동작을 깨지 않는다: `handle_new_user`를 고치지 않는다. Task마다 `npm run build`가 통과해야 한다.
- 시험 명령: 단위 `node --test "tests/hanpan-keys/*.test.ts"`. 로컬 통합 `HANPAN_IT=1 node --test "tests/hanpan-keys/*.it.test.ts"`(로컬 Supabase가 떠 있어야 함). 통합 시험 파일(`*.it.test.ts`)은 단위 명령의 glob에도 걸리므로, `HANPAN_IT=1`이 없으면 모든 사례를 `skip`한다.

## Review Focus

1. **운영 Netlify가 `Authorization`과 409·429를 그대로 넘기는지**: 로컬에서는 시험할 수 없다. → Task 8 Step 6의 운영 연기 시험이 고정한다.
2. **[보안키 받기]를 두 번 빨리 누름**: 키가 하나만 생겨야 한다(서버 3개 제한과 별개로 화면이 막는다). → Task 5 `issue button is disabled while a request is pending`
3. **다른 탭에서 로그아웃한 뒤 남은 토큰으로 발급·폐기**: 401이어야 한다. → Task 3 `a signed-out token cannot issue`
4. **한국 날짜 경계(UTC 15:00)의 마지막 사용일**: 14:59:59Z는 그날, 15:00:00Z는 다음 날이어야 한다. → Task 2 `kst date flips at 15:00 UTC`
5. **Windows를 다시 깔아 PC 번호가 바뀐 회원**: 같은 키 파일 등록이 409로 막히고, 회원 페이지에서 어느 키를 폐기할지 알아볼 수 있어야 한다(기기 종류·등록일·마지막 확인). → Task 5 손 확인 항목 "reinstalled PC"

---

### Task 1: 계약 코어 — canonicalJson, 형 검사, 서명기 (11/9)

**Files:**

- Create: `supabase/functions/_shared/canonical.ts`, `supabase/functions/_shared/contract.ts`, `supabase/functions/_shared/signer.ts`
- Test: `tests/hanpan-keys/contract.test.ts`, `tests/hanpan-keys/signer.test.ts`

**Interfaces:**

- Produces (`canonical.ts`): `canonicalJson(value: unknown): string` — 앱 `format.ts`와 같은 규칙(설계 6-3).
- Produces (`contract.ts`)
  - 형: `KeyPayload`, `ActivationPayload`, `StatusPayload`, `Signed<T>`, `PublicKeys` — 앱 `format.ts`와 같은 모양
  - `isKeyPayload`, `isActivationPayload`, `isStatusPayload` — 앱과 같은 규칙(빈 문자열 거부, `pcConsentAt`은 없거나 비어 있지 않은 문자열)
  - `isUuid(s: unknown): s is string`, `isDeviceId(s: unknown): s is string`(소문자 hex 64자)
  - `toIsoMillis(d: Date): string` — `toISOString()`
  - `type ActivateBody = { key: Signed<KeyPayload>; deviceType: 'usb' | 'pc'; deviceId: string; pcConsentAt?: string }`
  - `parseActivateBody(raw: unknown): ActivateBody | null` — `pc`면 `pcConsentAt` 필수, 날짜로 읽혀야 하고 `toIsoMillis`로 바꾼다. `usb`면 `pcConsentAt`을 버린다.
- Produces (`signer.ts`)
  - `TEST_KIDS = ['test1', 'dev1', 'rfc8032-test1']`, `TEST_PUBLIC_KEYS = ['11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=']`
  - `interface SignerConfig { signingKeys: string; publicKeys: string; issueKid: string; allowTestKeys: boolean }` — 앞의 둘은 secret의 JSON 글 그대로
  - `interface Signer { issueKid: string; publicKeys: PublicKeys; canSign(kid: string): boolean; sign<T>(kid: string, payload: T): Promise<Signed<T>>; verify<T>(doc: unknown, isPayload: (p: unknown) => p is T): Promise<T | null> }`
  - `createSigner(cfg: SignerConfig): Promise<Signer | { error: string }>` — 설계 8-3의 시작 확인을 한다. 비밀키는 `crypto.subtle.importKey('pkcs8', der, { name: 'Ed25519' }, true, ['sign'])`, 공개키는 JWK로 내보낸 `x`(base64url → base64)로 계산해 `publicKeys`와 비교한다.
  - `verify`: `doc.kid`가 `publicKeys`에 있고, `sig`가 64바이트이고, 서명이 맞고, 형이 맞을 때만 payload. `KeyPayload`면 `payload.kid === doc.kid`도 본다.

- [ ] **Step 1: 실패하는 테스트** — 값은 설계 부록 A에서 그대로 가져온다.

```ts
// tests/hanpan-keys/signer.test.ts
const RFC = { kid: 'rfc8032-test1', pkcs8: 'MC4CAQAwBQYDK2VwBCIEIJ1hsZ3v/VpguoRK9JLsLMREScVpezJpGXA7rAMcrn9g', pub: '11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=' }
const cfg = (o = {}) => ({ signingKeys: JSON.stringify({ [RFC.kid]: RFC.pkcs8 }), publicKeys: JSON.stringify({ [RFC.kid]: RFC.pub }), issueKid: RFC.kid, allowTestKeys: true, ...o })
test('signs the appendix A key file byte for byte', async () => {
  const s = await createSigner(cfg()) as Signer
  const doc = await s.sign(RFC.kid, { v: 1, kid: RFC.kid, memberId: '7f0c2d1e-1111-4a2b-9c3d-000000000001', keyId: '3b6a1c9e-2222-4d5e-8f70-000000000002', issuedAt: '2026-11-20T01:02:03.456Z' })
  assert.equal(doc.sig, 'Jf9LWm4q7jaLYI0ur6yYwOcDaJJj3faVJ15QfuOjHaOdbUPMnRiUkZm78H0zuDkAK8Wwf8uLsGhwpnyv/DTaDQ==')
})
test('signs the appendix A usb activation, pc activation and status', async () => {}) // three more sigs from appendix A
test('refuses a test key unless allowed', async () => assert.deepEqual(await createSigner(cfg({ allowTestKeys: false })), { error: 'test-key' }))
test('refuses a public key list that does not match the private key', async () => {}) // pub of another key → { error: 'pubkey-mismatch' }
test('refuses an issue kid that cannot sign', async () => {}) // issueKid 'nope' → { error: 'issue-kid' }
test('verifies its own documents and rejects one changed character', async () => {})
test('rejects an unknown kid and a key file whose payload kid differs', async () => {})
```

```ts
// tests/hanpan-keys/contract.test.ts
test('canonicalJson matches the appendix A edge cases', () => {
  assert.equal(canonicalJson({ b: 1, a: undefined }), '{"b":1}')
  assert.equal(canonicalJson({ a: null }), '{"a":null}')
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}')
})
test('a pc activation needs a consent time and gets it in UTC millis', () => {
  assert.equal(parseActivateBody({ key: K, deviceType: 'pc', deviceId: 'b'.repeat(64) }), null)
  assert.equal(parseActivateBody({ key: K, deviceType: 'pc', deviceId: 'b'.repeat(64), pcConsentAt: '2026-11-20T10:04:30+09:00' })?.pcConsentAt, '2026-11-20T01:04:30.000Z')
})
test('a usb activation drops pcConsentAt', () => {})
test('rejects an upper-case or short device id', () => {})
test('isActivationPayload rejects pcConsentAt null like the app', () => {})
```

- [ ] **Step 2:** Run `node --test "tests/hanpan-keys/*.test.ts"` → FAIL (모듈 없음)
- [ ] **Step 3:** 세 파일을 만든다. Web 표준 API만 쓴다(`node:` 가져오기, `Deno`, `Buffer` 금지 — base64는 `atob`/`btoa`).
- [ ] **Step 4:** 같은 명령 → PASS
- [ ] **Step 5: 커밋** `feat(keyserver): contract core with Ed25519 signer and appendix A vectors`

### Task 2: DB — 표, RLS, Postgres 함수, 로컬 Supabase (11/9~10)

**Files:**

- Create: `supabase-hanpan-keys.sql`, `supabase/config.toml`(`npx supabase init`이 만든 것), `tests/hanpan-keys/local-db.ts`(시험 도우미), `tests/hanpan-keys/db.it.test.ts`
- Modify: `.gitignore`(필요하면 `supabase/.temp`, `supabase/.branches`)

**Interfaces:**

- Produces (SQL, 설계 7장)
  - 표 `public.hanpan_keys`(설계 7-1의 열과 제약), 색인 `hanpan_keys_member_idx`
  - RLS 정책 `"hanpan_keys own read"`: `for select to authenticated using (member_id = (select auth.uid()) or is_admin())`. 쓰기 정책 없음. `anon`·`authenticated`의 insert·update·delete 거둠.
  - `public.hanpan_key_kst_date(ts timestamptz) returns date` — `(ts at time zone 'Asia/Seoul')::date`
  - `public.hanpan_issue_key(p_member uuid, p_kid text, p_terms_version text) returns jsonb` → `{outcome:'ok'|'limit'|'too-many', row?}` (`terms_version` 열에 남긴다)
  - `public.hanpan_activate_key(p_key uuid, p_member uuid, p_device_type text, p_device_hash text, p_pc_consent_at timestamptz) returns jsonb` → `{outcome:'ok'|'not-found'|'revoked'|'used'|'limit', row?}`. 같은 기기면 `activated_at`을 지금으로, `pc_consent_at`을 새 값으로 고치고 `ok`
  - `public.hanpan_key_status(p_key uuid) returns jsonb` → `{outcome:'active'|'revoked'|'not-found', kid?}`
  - `public.hanpan_revoke_key(p_key uuid, p_member uuid, p_by text) returns jsonb` → `{outcome:'ok'|'not-found'}`
  - 네 함수 모두 `security definer`, `set search_path = public`, `revoke execute ... from public, anon, authenticated`, `grant execute ... to service_role`
  - `row`는 `hanpan_keys` 행 전체(jsonb). 시각 열은 `date_trunc('milliseconds', now())`로 쓴다.
- Produces (`local-db.ts`): `localEnv(): { url: string; anonKey: string; serviceKey: string }` — `npx supabase status -o env`의 출력을 읽는다. `newMember(email?: string): Promise<{ id: string; accessToken: string; client: SupabaseClient }>` — 로컬 Auth로 가입·로그인한 회원(로컬은 메일 확인이 꺼져 있다).

- [ ] **Step 1: 로컬 Supabase 준비** (사용자에게 Docker 이미지 수 GB 내려받기를 알린 뒤)
  - `npx supabase init` → `supabase/config.toml`에 `[functions.hanpan-keys]` `verify_jwt = false`를 넣는다.
  - `npx supabase start`
  - 기존 SQL을 운영에 들어간 순서대로 로컬 DB에 넣는다: `supabase-setup.sql`, `supabase-security.sql`, `supabase-membership.sql`, `supabase-google-login.sql`, `supabase-hardening.sql`. 이 중 오류가 나는 파일은 멈추고 사용자에게 알린다(운영과 로컬이 다르다는 뜻이다). 명령: `docker exec -i supabase_db_new_homev2 psql -U postgres -v ON_ERROR_STOP=1 < <파일>`(컨테이너 이름은 `config.toml`의 `project_id`를 따른다).
  - 확인: `npx supabase status`가 API·DB·Studio 주소를 보인다.
- [ ] **Step 2: 실패하는 테스트** (`db.it.test.ts`, `HANPAN_IT=1`일 때만 돈다. 관리자 클라이언트로 함수를 부르고, 회원 클라이언트로 RLS를 본다)

```ts
test('issues three keys and refuses the fourth until one is revoked', async () => {})  // ok,ok,ok,limit → revoke → ok
test('five concurrent issues give exactly three keys', async () => {})                 // Promise.all of 5 → 3 ok, 2 limit
test('more than ten issues in 24 hours is too-many', async () => {})                   // issue+revoke ×10 → 11th too-many
test('the same device activates again with a fresh activated_at', async () => {})       // 2nd call ok, activated_at later than the 1st, status stays active
test('issuing records the terms version', async () => {})                               // row.terms_version === '2026-11-20'
test('another device is used, a revoked key is revoked, another member is not-found', async () => {})
test('a fourth active key is refused at activation', async () => {})                   // 4th row inserted directly as service role, activate → limit
test('status writes last_seen_on once a day', async () => {})                          // xmin unchanged on the 2nd call the same day
test('kst date flips at 15:00 UTC', async () => {
  // select hanpan_key_kst_date('2026-11-20T14:59:59Z') → 2026-11-20, hanpan_key_kst_date('2026-11-20T15:00:00Z') → 2026-11-21
})
test('revoke clears the device hash, is idempotent and only for the owner', async () => {})
test('members see only their own keys and cannot write or call the functions', async () => {}) // insert/update denied, rpc permission denied, anon sees []
test('deleting the member deletes the keys', async () => {})                            // auth.admin.deleteUser → status not-found
```

- [ ] **Step 3:** Run `docker exec -i supabase_db_new_homev2 psql -U postgres -v ON_ERROR_STOP=1 < supabase-hanpan-keys.sql` → 오류(파일 없음). 테스트 → FAIL
- [ ] **Step 4:** `supabase-hanpan-keys.sql`을 쓴다. 저장소 관례: 머리말에 실행 위치, "이 스크립트가 데이터에 미치는 영향" 표, 맨 끝 확인 쿼리. `if not exists`·`create or replace`·`drop policy if exists`로 여러 번 실행해도 안전하게.
- [ ] **Step 5:** SQL을 두 번 실행해도 오류가 없다. `HANPAN_IT=1 node --test "tests/hanpan-keys/db.it.test.ts"` → PASS
- [ ] **Step 6: 커밋** `feat(keyserver): hanpan_keys table, RLS and locking SQL functions`

### Task 3: Edge Function `hanpan-keys` (11/10)

**Files:**

- Create: `supabase/functions/_shared/handlers.ts`, `supabase/functions/hanpan-keys/index.ts`, `supabase/functions/hanpan-keys/db.ts`, `supabase/functions/hanpan-keys/deno.json`, `supabase/.env.example`
- Test: `tests/hanpan-keys/handlers.test.ts`, `tests/hanpan-keys/api.it.test.ts`

**Interfaces:**

- Consumes: Task 1 전부, Task 2의 SQL 함수 4개
- Produces (`handlers.ts`)
  - `type KeyRow = { key_id: string; member_id: string; kid: string; status: 'issued' | 'active' | 'revoked'; issued_at: string; terms_version: string; device_type: 'usb' | 'pc' | null; device_hash: string | null; pc_consent_at: string | null; activated_at: string | null }`
  - `interface GateConfig { openAt: Date; earlyMembers: ReadonlySet<string>; termsVersion: string }` — 환경값 `HANPAN_OPEN_AT`, `HANPAN_EARLY_MEMBERS`(쉼표 구분), `HANPAN_TERMS_VERSION`
  - `interface KeyDb { issue(memberId: string, kid: string, termsVersion: string): Promise<{ outcome: 'ok' | 'limit' | 'too-many'; row?: KeyRow }>; activate(a: { keyId: string; memberId: string; deviceType: 'usb' | 'pc'; deviceHash: string; pcConsentAt: string | null }): Promise<{ outcome: 'ok' | 'not-found' | 'revoked' | 'used' | 'limit'; row?: KeyRow }>; status(keyId: string): Promise<{ outcome: 'active' | 'revoked' | 'not-found'; kid?: string }>; revoke(keyId: string, memberId: string): Promise<{ outcome: 'ok' | 'not-found' }> }`
  - `type Auth = (bearer: string | null) => Promise<{ id: string } | null>`
  - `handle(req: Request, deps: { db: KeyDb; signer: Signer | { error: string }; auth: Auth; gate: GateConfig; now: () => Date }): Promise<Response>`
  - 발급 순서: 로그인 확인(401) → `termsVersion` 확인(400 terms) → 공개 시각 확인(`now < openAt`이고 회원이 `earlyMembers`에 없으면 403 not-open) → `db.issue`
  - 경로: 경로 조각 중 정확히 `keys`인 첫 조각 뒤만 본다. 끝의 `/`는 무시한다(설계 6-1).
  - 상태 코드·오류 코드: 설계 6-4 그대로. 그 밖의 경로·메서드는 `404 not-found`. 본문이 8KB를 넘으면 `413 too-large`.
  - 활성화 정보는 `row`에서 만든다: `activatedAt = toIsoMillis(new Date(row.activated_at))`, `pc_consent_at`이 있으면 `pcConsentAt`, 없으면 필드를 뺀다.
- Produces (`index.ts`): `Deno.serve`. 환경값 `HANPAN_SIGNING_KEYS`, `HANPAN_PUBLIC_KEYS`, `HANPAN_ISSUE_KID`, `HANPAN_OPEN_AT`, `HANPAN_EARLY_MEMBERS`, `HANPAN_TERMS_VERSION`, `HANPAN_ALLOW_TEST_KEYS`. `HANPAN_OPEN_AT`이나 `HANPAN_TERMS_VERSION`이 없거나 읽히지 않으면 발급만 `503 unavailable`(등록·상태·폐기는 그대로). 관리자 클라이언트는 `JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS')!).default`, 없으면 `SUPABASE_SERVICE_ROLE_KEY`(로컬 CLI 판에 따라). `auth`는 `admin.auth.getUser(token)`. 서명기는 함수가 처음 뜰 때 한 번 만든다. 로그는 메서드·경로 모양·상태·걸린 시간만 남긴다.
- Produces (`supabase/.env.example`): 위 일곱 이름과 "운영 값은 여기에 쓰지 않는다" 주석. 로컬은 `supabase/.env.local`(git 무시)에 부록 A 키와 `HANPAN_ALLOW_TEST_KEYS=1`.

- [ ] **Step 1: 실패하는 테스트** (`handlers.test.ts`: 가짜 `KeyDb`, 고정 시계 `2026-11-20T00:00:00.000Z`, 부록 A 키의 서명기)

```ts
// node:test에는 test.each가 없다. 아래 표를 for로 돌려 사례마다 test()를 만든다: [이름, 상태 코드, error 값]
const cases = [
  ['POST /keys without a token', 401, 'unauthorized'],
  ['POST /keys without termsVersion or with an old one', 400, 'terms'],
  ['POST /keys before openAt by a member not in earlyMembers', 403, 'not-open'],
  ['POST /keys with 3 live keys', 429, 'limit'],
  ['POST /keys 11th in a day', 429, 'too-many'],
  ['POST /keys/activate bad body', 400, 'bad-request'],
  ['POST /keys/activate body over 8KB', 413, 'too-large'],
  ['POST /keys/activate tampered key', 400, 'bad-key'],
  ['POST /keys/activate unknown key', 404, 'not-found'],
  ['POST /keys/activate revoked key', 403, 'revoked'],
  ['POST /keys/activate other device', 409, 'used'],
  ['POST /keys/activate fourth active', 429, 'limit'],
  ['GET /keys/status bad id', 400, 'bad-request'],
  ['GET /keys/status unknown', 404, 'not-found'],
  ['GET /keys/status kid removed', 410, 'gone'],
  ['POST /keys/<id>/revoke not mine', 404, 'not-found'],
  ['any route when the signer failed', 503, 'unavailable'],
]
test('issues a key file the app accepts', async () => {})        // 201, verify with app rules (Task 1 verify + isKeyPayload), body has no wrapper
test('the same device gets a fresh activation', async () => {})   // 2nd 200 has the same keyId/memberId/deviceId and activatedAt === the clock at the 2nd call
test('an early member can issue before openAt', async () => {})   // member in earlyMembers → 201
test('a usb activation has no pcConsentAt field at all', async () => {}) // !('pcConsentAt' in body.payload)
test('status answers issued keys as active and signs serverTime', async () => {}) // serverTime === fixed clock ISO
test('every answer is no-store for the browser and the Netlify CDN', async () => {})
test('routes ignore a trailing slash and the function-name prefix', async () => {}) // '/hanpan-keys/keys/' and '/functions/v1/hanpan-keys/keys/status' both route
test('a signed-out token cannot issue', async () => {})           // auth returns null → 401
```

- [ ] **Step 2:** Run `node --test "tests/hanpan-keys/handlers.test.ts"` → FAIL
- [ ] **Step 3:** `handlers.ts`, `db.ts`(supabase-js `rpc` 네 개를 `KeyDb`로 감쌈), `index.ts`, `deno.json`(`{"imports": {"@supabase/supabase-js": "npm:@supabase/supabase-js@2"}}`)을 만든다.
- [ ] **Step 4:** 같은 명령 → PASS
- [ ] **Step 5: 로컬 통합** — `npx supabase functions serve hanpan-keys --env-file supabase/.env.local --no-verify-jwt`를 띄우고 `api.it.test.ts`를 돌린다.

```ts
test('a member issues, the app activates, status is active, revoke makes it revoked', async () => {}) // over HTTP at http://127.0.0.1:54321/functions/v1/hanpan-keys/keys
test('a request without any header reaches the function', async () => {}) // GET status with no apikey/Authorization → 404 not 401
test('a signed-out token cannot issue', async () => {}) // signOut({ scope: 'global' }) then POST /keys with the old token → 401
```

  Run `HANPAN_IT=1 node --test "tests/hanpan-keys/api.it.test.ts"` → PASS
- [ ] **Step 6: 앱 함수로 호환 확인 (커밋하지 않음)** — tenaico/hanpan `feat/security-key`의 `activateKey`·`fetchStatus`(앱 Task 4·6이 끝났을 때)를 로컬 함수 주소와 부록 A 공개키로 부르는 임시 스크립트를 스크래치 폴더에서 돌린다. 기대: `{ ok: true }`, 상태 `active`. 앱 Task가 아직이면 Task 7의 확인 도구로 대신하고, 11/16 앱 Task 13에서 다시 본다.
- [ ] **Step 7: 커밋** `feat(keyserver): hanpan-keys edge function with routing and status codes`

### Task 4: Netlify 규칙, 개발 프록시, 규칙 지킴이 (11/11)

**Files:**

- Modify: `netlify.toml`(설계 6-1의 규칙 세 개를 맨 끝 `/*` 규칙 위에, 주석 포함 그대로), `vite.config.js`(`server.proxy`)
- Create: `.github/workflows/hanpan-guard.yml`
- Test: `tests/hanpan-keys/netlify-rules.test.ts`

**Interfaces:**

- Produces (`vite.config.js`): `server.proxy['/api/keys'] = { target: process.env.HANPAN_API_TARGET || 'http://127.0.0.1:54321', changeOrigin: true, rewrite: (p) => p.replace(/^\/api\/keys/, '/functions/v1/hanpan-keys/keys') }`
- Produces (`hanpan-guard.yml`): `pull_request`와 `push`(main)에서 Node 24로 `node --test "tests/hanpan-keys/*.test.ts"`만 돈다(`HANPAN_IT` 없이 돌므로 통합 시험은 건너뛴다).

- [ ] **Step 1: 실패하는 테스트**

```ts
test('the key server rules exist with the exact targets', () => {}) // from/to/status/force of the three rules in spec 6-1
test('the key server rules come before the catch-all', () => {})    // index of from = "/api/keys" < index of from = "/*"
test('no key server target carries its own query string', () => {}) // no '?' in the to values
```

- [ ] **Step 2:** Run `node --test "tests/hanpan-keys/netlify-rules.test.ts"` → FAIL
- [ ] **Step 3:** 규칙과 프록시, 워크플로를 넣는다.
- [ ] **Step 4:** 같은 테스트 → PASS. `npm run build` → 성공(빌드는 `netlify.toml`을 읽지 않지만 `vite.config.js`를 읽는다).
- [ ] **Step 5:** 확인: `npm run dev`와 `npx supabase functions serve`를 띄운 상태에서 `curl -i "http://localhost:8080/api/keys/status?keyId=00000000-0000-4000-8000-000000000000"` → `404`, 본문 `{"error":"not-found"}`, `cache-control: no-store`.
- [ ] **Step 6: 커밋** `feat(keyserver): proxy /api/keys to the edge function and guard the rules`

### Task 5: 회원 페이지 한판 영역 (11/11)

**Files:**

- Create: `hanpan-member.js`(화면 모듈), `tests/hanpan-keys/member-view.test.ts`
- Modify: `membership.html`(한판 영역 `<section class="hanpan" id="hanpan">`, 모듈 `<script type="module" src="/hanpan-member.js">`), `data-store.js`(`window.TenStore`에 함수 추가), `tenai.css`, `public/i18n/en/membership.json`

**Interfaces:**

- Produces (`data-store.js`의 `TenStore`)
  - `listHanpanKeys(): Promise<HanpanKeyRow[]>` — `hanpan_keys`에서 `key_id, status, issued_at, device_type, activated_at, revoked_at, last_seen_on`만 고른다. 폐기된 키는 뒤로.
  - `issueHanpanKey(termsVersion: string): Promise<{ ok: true; file: object } | { ok: false; status: number; error: string }>` — `POST /api/keys`, 머리글 `Authorization: Bearer <session.access_token>`, 본문 `{"termsVersion": termsVersion}`
  - `revokeHanpanKey(keyId: string): Promise<{ ok: boolean; status: number }>`
- Produces (`hanpan-member.js`, 순수 함수는 export해 시험한다)
  - `HANPAN_OPEN_FROM = '2026-11-20T00:00:00+09:00'`(서버 `HANPAN_OPEN_AT`과 같은 값), `isHanpanOpen(now: Date, search: string): boolean`(`?preview=hanpan`이면 참)
  - `HANPAN_TERMS_VERSION = '2026-11-20'`, `HANPAN_TERMS_URL = '/hanpan-terms'` — [보안키 받기] 옆 필수 동의 칸(설계 9-5 0번)
  - `keyRowView(row: HanpanKeyRow): { label: string; dates: string[]; canRevoke: boolean }` — 설계 9-4 표 그대로
  - `pickWindowsAsset(release: unknown): { url: string; version: string; sizeMb: number } | null` — `/^Hanpan-Setup-.*\.exe$/`, `.blockmap` 제외
  - `issueErrorText(status: number, error: string): string` — 설계 9-5 표의 문구 그대로
  - `RELEASES_PAGE = 'https://github.com/tenaico/hanpan/releases/latest'`
- 화면 규칙: 설계 9-2~9-8. [보안키 받기]는 요청 중에 막는다. 저장은 Blob `application/octet-stream`, 이름 `hanpan.key`. [폐기]는 설계 9-6 확인 문구. D13을 하기로 했으면 설계 9-7의 고지와 [위 내용에 동의하고 한판 받기].

- [ ] **Step 1: 실패하는 테스트** (`member-view.test.ts`, 순수 함수만)

```ts
test('keys open on 20 Nov KST or with the preview flag', () => {
  assert.equal(isHanpanOpen(new Date('2026-11-19T14:59:59Z'), ''), false)
  assert.equal(isHanpanOpen(new Date('2026-11-19T15:00:00Z'), ''), true)
  assert.equal(isHanpanOpen(new Date('2026-11-10T00:00:00Z'), '?preview=hanpan'), true)
})
test('row labels follow the spec table', () => {}) // issued → '등록 전' + canRevoke; active usb → 'USB · 사용 중'; revoked → '폐기됨', !canRevoke
test('picks the setup exe and skips the blockmap', () => {}) // assets of v0.15.0 → Hanpan-Setup-0.15.0.exe, 198 MB
test('no exe in the release falls back to null', () => {})
test('issue errors read like the spec', () => {}) // 429 limit / 429 too-many / 400 terms / 403 not-open / 401 / 500 → the six texts
```

- [ ] **Step 2:** Run `node --test "tests/hanpan-keys/member-view.test.ts"` → FAIL
- [ ] **Step 3:** 모듈, 표시, 스타일, `TenStore` 함수, 영어 사전(`text`에 새 문장, `patterns`에 `^보안키 (\\d) / 3$`)을 만든다.
- [ ] **Step 4:** 같은 테스트 → PASS. `npm run build` → 성공.
- [ ] **Step 5: 손 확인** (`preview_start`의 `vite-dev`, 로컬 Supabase, 회원 둘)
  - 로그인 전: 소개와 [로그인하고 한판 받기]만
  - 11/20 전 날짜에는 자리표시, `?preview=hanpan`이면 실제 화면
  - 키 0·1·3개, 4번째 발급의 문구, 폐기 확인 창과 목록 갱신
  - `issue button is disabled while a request is pending`: 단추를 두 번 빨리 눌러도 키가 하나만 생김
  - 한판 이용 조건 칸을 체크하기 전에는 [보안키 받기]가 꺼져 있음. 받은 키 행의 `terms_version`이 `2026-11-20`
  - 11/20 전에 `HANPAN_EARLY_MEMBERS`에 없는 회원이 `?preview=hanpan`으로 받으면 "11월 20일부터" 문구(403)
  - "reinstalled PC": 같은 키를 다른 기기 해시로 등록 → 409 → 목록에서 그 키의 기기 종류·등록일·마지막 확인을 보고 폐기할 수 있음
  - EN 전환, 휴대폰 폭(375px), 저장된 `hanpan.key`가 Task 1 `verify`를 통과
  - 다른 회원의 키가 보이지 않음
- [ ] **Step 6: 커밋** `feat(membership): Hanpan download, security keys and revoke on the member page`

### Task 6: 광고성 정보 수신 동의 (11/12)

**Files:**

- Create: `supabase-marketing-consent.sql`, `tests/hanpan-keys/consent.it.test.ts`
- Modify: `membership.html`(가입 폼 동의 칸 둘, 동의 카드, 결과 팝업, '내 정보'의 동의 칸 둘), `hanpan-member.js`(동의 화면), `data-store.js`(`signUpMember` 메타데이터, 동의 함수), `tenai.css`, `public/i18n/en/membership.json`
- 규칙: 두 동의는 가입 폼·카드·'내 정보' 어디서나 **따로** 고른다. 한 단추로 둘을 함께 받지 않는다(설계 10-1).
- Test: `tests/hanpan-keys/member-view.test.ts`(사례 추가)

**Interfaces:**

- Produces (SQL, 설계 10-2)
  - 표 `marketing_consents`, `marketing_consent_log`(열은 설계 10-2), RLS 본인 읽기만
  - `public.set_marketing_consent(p_promo_use boolean, p_email_ads boolean, p_text_version text) returns jsonb` → `{ processedAt }`. `security definer`, 본인(`auth.uid()`)만, `source = 'member-page'`, `authenticated`에만 실행 권한
  - 트리거 함수 `public.handle_new_user_marketing()`과 트리거 `on_auth_user_created_marketing`(`after insert on auth.users`). 메타데이터 `marketing_promo_use`, `marketing_email_ads`, `marketing_text_version`이 있을 때만 `source = 'signup'`으로 쓴다.
- Produces (`TenStore`)
  - `signUpMember({ ..., promoUse, emailAds })` — 메타데이터로 넘긴다. 둘 다 거짓이면 넘기지 않는다.
  - `getMarketingConsent(): Promise<{ promoUse: boolean; promoUseAt: string | null; emailAds: boolean; emailAdsAt: string | null; updatedAt: string } | null>` — 행이 없으면 `null`(아직 고른 적 없음 → 카드)
  - `setMarketingConsent(promoUse: boolean, emailAds: boolean): Promise<{ processedAt: string }>`
- Produces (`hanpan-member.js`): `MARKETING_TEXT_VERSION = '2026-11-20'`, `consentResultText(action: 'agree' | 'refuse' | 'withdraw', processedAt: string): string` — 전송자 "TEN AI", 한국어 날짜("2026년 11월 20일"), 처리 결과를 담는다(설계 10-1).

- [ ] **Step 1: 실패하는 테스트**

```ts
// consent.it.test.ts (HANPAN_IT=1)
test('a signup with both boxes writes the state and one log line', async () => {})
test('a signup with no box writes nothing', async () => {})
test('a member changes only their own consent and every change is logged', async () => {})
test('one consent can be on while the other is off', async () => {}) // set(true,false) → promo_use true, email_ads false, email_ads_at null
test('saving both off records a refusal row', async () => {})        // set(false,false) on a member with no row → row exists, both false
test('anon cannot call set_marketing_consent and members cannot write the tables', async () => {})
// member-view.test.ts
test('the result text names the sender, the action and the date', () => {
  assert.match(consentResultText('agree', '2026-11-20T03:00:00.000Z'), /TEN AI.*2026년 11월 20일/s)
})
```

- [ ] **Step 2:** 실패 확인 (SQL 없음, 함수 없음)
- [ ] **Step 3:** SQL을 쓰고 로컬에 넣는다. 화면을 만든다: 두 칸은 처음에 체크 해제, 첫째 칸의 목적 줄은 굵게·밑줄, 이용약관 안내와 떨어뜨린다(설계 10-1 글 그대로). 구글 가입자·기존 회원에게는 행이 없을 때만 카드([저장]·[닫기], [닫기]는 이 브라우저에서 7일 숨김). 바꿀 때마다 결과 팝업.
- [ ] **Step 4:** 테스트 → PASS. `npm run build` → 성공. 손 확인: 이메일 가입(둘 다·하나만·없음), 구글 가입 뒤 카드([저장]으로 하나만, 둘 다 비우고 저장, [닫기]), '내 정보'의 두 칸을 따로 켜고 끄기, 팝업 문구, EN.
- [ ] **Step 5: 커밋** `feat(membership): optional consent to promotional email with result notice`

### Task 7: 키 생성 도구, 확인 도구, 매일 확인 작업 (11/12)

**Files:**

- Create: `tools/hanpan-keygen.mjs`, `tools/hanpan-keyserver-check.mjs`, `.github/workflows/hanpan-keyserver-check.yml`
- Test: `tests/hanpan-keys/tools.test.ts`

**Interfaces:**

- Produces: `node tools/hanpan-keygen.mjs --kid <kid> --out <폴더>`
  - `--out`이 이 저장소 안이면 종료 코드 2로 거부한다.
  - `<폴더>/hanpan-secrets.env`에 `HANPAN_SIGNING_KEYS`, `HANPAN_PUBLIC_KEYS`, `HANPAN_ISSUE_KID` 세 줄을 쓴다(`npx supabase secrets set --env-file`용).
  - 화면에는 kid, 공개키, 앱 빌드 값 `HANPAN_KEY_PUBKEYS=…` 한 줄만 낸다. 비밀키는 화면에 내지 않는다.
- Produces: `node tools/hanpan-keyserver-check.mjs --base <https://tenai.kr/api> --key-id <uuid> --pubkeys '<json>' [--activate <hanpan.key>]`
  - 확인: 200, 서명(앱 `verifySigned`와 같은 방식, `node:crypto`), kid가 목록에 있음, `keyId`, `|serverTime − 지금| ≤ 5분`, `cache-control`에 `no-store`. 하나라도 틀리면 종료 코드 1과 이유 한 줄.
  - `--activate`: 키 파일을 `sha256("hanpan-device:monitor")`의 hex로 USB 등록한다(카나리용).
- Produces (`hanpan-keyserver-check.yml`): `schedule: '0 0 * * *'`(09:00 KST)와 `workflow_dispatch`. 저장소 변수 `HANPAN_KEY_PUBKEYS`, `HANPAN_CANARY_KEY_ID`를 쓴다.

- [ ] **Step 1: 실패하는 테스트** (`node:http`로 띄운 가짜 서버)

```ts
test('keygen refuses an output folder inside the repository', () => {}) // exit code 2
test('keygen output signs documents the contract signer accepts', async () => {}) // env file → createSigner ok
test('check passes a good answer', async () => {})          // exit 0
test('check fails a wrong signature, an unknown kid, a stale serverTime and a cacheable answer', async () => {}) // exit 1 each, reason text
```

- [ ] **Step 2:** Run `node --test "tests/hanpan-keys/tools.test.ts"` → FAIL
- [ ] **Step 3:** 두 도구와 워크플로를 만든다(Node 내장만).
- [ ] **Step 4:** 같은 테스트 → PASS. 로컬 함수에 `check`를 돌려 통과.
- [ ] **Step 5: 커밋** `feat(keyserver): key generation and daily signature check`

### Task 8: 운영 배포와 운영 문서 (11/13, 사용자 확인 뒤)

**Files:**

- Create: `docs/hanpan-keyserver-runbook.md`(설계 8-5·8-6·12장을 운영 순서로: 감시, 멈췄을 때, 키 교체, 유출, 회원 안내문 초안, 매주 볼 사용 현황 SQL — 등록된 키 수와 최근 2일·7일 안에 확인한 키 수, 카나리 계정 제외)

설계 13장 "11/13 운영 배포 순서"를 그대로 따른다. 단계마다 결과를 이 Task 아래에 적는다.

- [ ] **Step 1:** 사전 조건 확인: 설계 16장 D1(도메인 연장), D2(SMTP), D4·D5(요금제), D7(백업 자리), D8(구성원)이 끝났거나 사용자가 미루기로 했다.
- [ ] **Step 2:** 사용자가 운영 SQL 두 파일을 SQL Editor에서 실행한다. 확인 쿼리 결과를 기록한다.
- [ ] **Step 3:** 사용자가 자기 PC에서 `node tools/hanpan-keygen.mjs --kid prod-2026-11 --out <저장소 밖>`을 돌리고, 백업 2곳에 넣고, `npx supabase secrets set --env-file <그 파일> --project-ref pjulgdlbgaobyvnfjzhe`로 넣은 뒤 파일을 지운다. 나머지 셋도 넣는다: `HANPAN_OPEN_AT=2026-11-20T00:00:00+09:00`, `HANPAN_EARLY_MEMBERS=<카나리 계정·시험 직원 회원 번호>`, `HANPAN_TERMS_VERSION=2026-11-20`. `npx supabase secrets list`에 여섯 이름이 보인다.
- [ ] **Step 4:** `npx supabase functions deploy hanpan-keys --no-verify-jwt --project-ref pjulgdlbgaobyvnfjzhe`. 대시보드에서 Verify JWT가 꺼졌는지 본다. supabase.co 주소로 `GET …/keys/status?keyId=<없는 UUID>` → 404, 로그인 없는 `POST …/keys` → 401.
- [ ] **Step 5:** `feat/hanpan-keyserver`를 push하고 PR을 연다(사용자 확인 뒤). 배포 미리보기에서 카나리 계정으로 `?preview=hanpan` 키를 받고 `check --activate`로 등록한다. 병합(사용자).
- [ ] **Step 6:** `https://tenai.kr/api`로 운영 연기 시험: 발급 201(로그인 토큰이 닿음), 4번째 발급 429, 다른 기기 등록 409, 상태 응답에 `Cache-Status`의 `hit` 없음, `check` 통과.
- [ ] **Step 7:** 외부 감시(5분, 키워드 `"status":"active"`)와 매일 확인 작업을 켜고, 일부러 한 번 실패시켜 알림이 오는지 본다.
- [ ] **Step 8:** 운영 문서를 쓰고 커밋 `docs(keyserver): runbook for monitoring, outages and key rotation`

### Task 9: 개인정보처리방침·이용약관·한판 이용 조건 반영 (11/13 공지, 대표 승인 글이 있을 때만)

**Files:**

- Modify: `privacy.html`, `terms.html`, `public/i18n/en/privacy.json`, `public/i18n/en/terms.json`, `membership.html`(설계 9-10의 기존 문구), `vite.config.js`(입력에 `hanpanTerms`), `netlify.toml`(`/hanpan-terms` → `/hanpan-terms.html` 200, 다른 깔끔한 주소 규칙과 같은 모양으로 `/*` 위에)
- Create(D3에서 별도 조건으로 정했을 때): `hanpan-terms.html`, `public/i18n/en/hanpan-terms.json`

- [ ] **Step 1:** 승인된 글을 받는다. 없으면 멈추고 사용자에게 알린다(설계 11-3: 승인이 늦으면 시행일이 밀린다). D3에서 30일 공지로 정했으면 시행일을 그에 맞춘다.
- [ ] **Step 2:** 설계 11-1·11-2의 항목이 모두 들어갔는지 표로 대조한다. 기존 방침의 맨 위 "추가 — 시행일" 안내 모양을 따라 시행일 2026-11-20을 적는다. 한판 이용 조건 맨 위에 판 `2026-11-20`을 적는다(서버 `HANPAN_TERMS_VERSION`, 화면 `HANPAN_TERMS_VERSION`과 같은 값).
- [ ] **Step 3:** `npm run build` → 성공. KO·EN 화면 확인. `tests/hanpan-keys/netlify-rules.test.ts`가 여전히 통과(새 규칙도 `/*` 위).
- [ ] **Step 4: 커밋** `docs(site): privacy policy, terms and Hanpan conditions for security keys and promotional email`

### Task 10: 앱 연결, 리허설, 공개 (11/16~11/20)

- [ ] **Step 1 (11/16):** 앱 쪽에 `HANPAN_KEY_SERVER=https://tenai.kr/api`와 운영 `HANPAN_KEY_PUBKEYS`를 넘긴다(앱 Task 13). 이 저장소의 Actions 변수 `HANPAN_KEY_PUBKEYS`도 같은 값인지 본다.
- [ ] **Step 2 (11/16):** 앱 Task 12 Step 5 손 시험을 실제 서버로 함께 한다: USB 2~3종 등록, PC 등록과 동의, 폐기 뒤 다음 확인에서 잠김.
- [ ] **Step 3 (11/19):** 처음부터 끝까지: 새 회원 가입(메일 확인) → 동의 칸 → 키 받기 → 앱 등록 → 상태 → 폐기 → 잠김. 걸린 시간과 막힌 곳을 적는다.
- [ ] **Step 4 (11/20):** 00시(KST) 뒤 `?preview` 없이 한판 영역이 보이는지, 방침·약관 시행일 글, 외부 감시 정상. 사용 현황 SQL을 첫 화요일 리뷰에 가져간다.
