#!/usr/bin/env node
// 한판 보안키 서명 키쌍 생성기.
// 사용: node tools/hanpan-keygen.mjs --kid <kid> --out <폴더>
// 비밀키는 <폴더>/hanpan-secrets.env 에만 쓰고 화면에는 내지 않는다.
import { generateKeyPairSync } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

function arg(name) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

const kid = arg('kid')
const out = arg('out')
if (!kid || !out || !/^[A-Za-z0-9._-]+$/.test(kid)) {
  console.error('사용법: node tools/hanpan-keygen.mjs --kid <kid(영문·숫자·._-)> --out <폴더>')
  process.exit(2)
}

// 이 저장소 루트는 도구 자신의 위치에서 구한다. 저장소 안에는 비밀키를 쓰지 않는다.
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p)
const target = norm(resolve(out))
const root = norm(repoRoot)
if (target === root || target.startsWith(root.endsWith(sep) ? root : root + sep)) {
  console.error('거부: --out 이 이 저장소 안입니다. 저장소 밖 폴더를 지정하세요.')
  process.exit(2)
}

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
const rawPub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')

const signingKeys = JSON.stringify({ [kid]: pkcs8 })
const publicKeys = JSON.stringify({ [kid]: rawPub })

// `supabase secrets set --env-file` 은 dotenv(godotenv) 규칙으로 읽는다. 홑따옴표 안은 글자 그대로라
// JSON 의 큰따옴표·중괄호가 해석되지 않는다. 값(base64, kid 영문·숫자·._-)에는 홑따옴표가 나올 수 없다.
const quoted = (v) => `'${v}'`
mkdirSync(resolve(out), { recursive: true })
const file = join(resolve(out), 'hanpan-secrets.env')
writeFileSync(
  file,
  `HANPAN_SIGNING_KEYS=${quoted(signingKeys)}\nHANPAN_PUBLIC_KEYS=${quoted(publicKeys)}\nHANPAN_ISSUE_KID=${quoted(kid)}\n`,
  { encoding: 'utf8', mode: 0o600, flag: 'wx' },
)

console.log(`kid: ${kid}`)
console.log(`공개키: ${rawPub}`)
console.log(`HANPAN_KEY_PUBKEYS=${publicKeys}`)
console.error(`비밀키 파일: ${file} (화면에는 출력하지 않음. supabase secrets set --env-file 후 안전한 곳에 보관)`)
