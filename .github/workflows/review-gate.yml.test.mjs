// Contract test for review-gate.yml: a webhook POST that does not succeed must
// fail the job with a clear ::error:: message, and the secret must never be printed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, delimiter } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
const here = dirname(fileURLToPath(import.meta.url))

const DEFAULT_PR_JSON =
  '{"author":{"login":"pountzas"},"isDraft":false,"state":"OPEN","baseRefName":"dev","headRefName":"feat/x","headRefOid":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","reviews":[],"statusCheckRollup":[{"__typename":"CheckRun","name":"test","status":"COMPLETED","conclusion":"SUCCESS"}]}'

const WAIT_PR_JSON =
  '{"author":{"login":"pountzas"},"isDraft":false,"state":"OPEN","baseRefName":"dev","headRefName":"feat/x","headRefOid":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","reviews":[],"statusCheckRollup":[{"__typename":"CheckRun","name":"windows-latest","status":"IN_PROGRESS","conclusion":null}]}'

function gitToolDirs() {
  const extra = []
  for (const root of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
    if (!root) continue
    const usrBin = join(root, 'Git', 'usr', 'bin')
    const gitBin = join(root, 'Git', 'bin')
    if (existsSync(usrBin)) extra.push(usrBin)
    if (existsSync(gitBin)) extra.push(gitBin)
  }
  return extra
}

function pythonDirsOnWindows() {
  const dirs = []
  const localRoot = join(process.env.LOCALAPPDATA || '', 'Programs', 'Python')
  if (existsSync(localRoot)) {
    for (const name of readdirSync(localRoot)) {
      const dir = join(localRoot, name)
      if (existsSync(join(dir, 'python.exe'))) dirs.push(dir)
    }
  }
  const toolcache = 'C:\\hostedtoolcache\\windows\\Python'
  if (existsSync(toolcache)) {
    for (const ver of readdirSync(toolcache)) {
      const dir = join(toolcache, ver, 'x64')
      if (existsSync(join(dir, 'python.exe'))) dirs.push(dir)
    }
  }
  return dirs
}

function toMsysPath(entry) {
  if (process.platform !== 'win32') return entry
  const normalized = entry.replace(/\//g, '\\')
  const match = /^([A-Za-z]):\\(.*)$/.exec(normalized)
  if (!match) return entry
  return `/${match[1].toLowerCase()}/${match[2].replace(/\\/g, '/')}`
}

function bashExecutable() {
  if (process.platform !== 'win32') return 'bash'
  for (const root of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
    if (!root) continue
    const bash = join(root, 'Git', 'bin', 'bash.exe')
    if (existsSync(bash)) return bash
  }
  return 'bash'
}

function isolatedToolPath(stubBin) {
  const parts = [stubBin]
  if (process.platform === 'win32') {
    const seen = new Set(parts)
    const push = (dir) => {
      if (dir && !seen.has(dir)) {
        seen.add(dir)
        parts.push(dir)
      }
    }
    for (const dir of pythonDirsOnWindows()) push(dir)
    if (process.env.PYTHON) push(dirname(process.env.PYTHON))
    for (const entry of (process.env.PATH || '').split(delimiter)) {
      if (!entry) continue
      if (/python/i.test(entry) || existsSync(join(entry, 'python.exe'))) push(entry)
    }
    return parts.join(';')
  }
  parts.push(...gitToolDirs())
  for (const entry of (process.env.PATH || '').split(':')) {
    if (entry) parts.push(entry)
  }
  return parts.join(':')
}

function ghStubBash() {
  return [
    '#!/usr/bin/env bash',
    'if [ "$1" = "pr" ] && [ "$2" = "view" ]; then',
    `  case "\${PR_SCENARIO:-review}" in`,
    '    wait)',
    `      echo '${WAIT_PR_JSON}'`,
    '      ;;',
    '    *)',
    `      echo '${DEFAULT_PR_JSON}'`,
    '      ;;',
    '  esac',
    '  exit 0',
    'fi',
    'exit 1',
    '',
  ].join('\n')
}

const GH_BAT = [
  '@echo off',
  'if "%1"=="pr" if "%2"=="view" (',
  '  if "%PR_SCENARIO%"=="wait" (',
  `    echo ${WAIT_PR_JSON}`,
  '    exit /b 0',
  '  )',
  `  echo ${DEFAULT_PR_JSON}`,
  '  exit /b 0',
  ')',
  'exit /b 1',
  '',
].join('\r\n')

const CURL_BAT = [
  '@echo off',
  'setlocal EnableDelayedExpansion',
  'set "out="&set "fmt="&set "prev="&set "fail="',
  'for %%A in (%*) do (',
  '  if "!prev!"=="-o" set "out=%%~A"',
  '  if "!prev!"=="-w" set "fmt=%%~A"',
  '  if "%%~A"=="--fail" set "fail=1"',
  '  if "%%~A"=="--fail-with-body" set "fail=1"',
  '  if "%%~A"=="-f" set "fail=1"',
  '  set "prev=%%~A"',
  ')',
  'if "%SCENARIO%"=="ok" goto :emit200',
  'if "%SCENARIO%"=="401" goto :emit401',
  'if "%SCENARIO%"=="403" goto :emit403',
  'if "%SCENARIO%"=="500" goto :emit500',
  'if "%SCENARIO%"=="netfail" exit /b 7',
  'exit /b 1',
  ':emit200',
  'set "body={""success"":true,""runUuid"":""stub""}"&set "code=200"&goto :done',
  ':emit401',
  'set "body={""code"":""error"",""message"":""Invalid API key""}"&set "code=401"&goto :done',
  ':emit403',
  'set "body={""code"":""forbidden""}"&set "code=403"&goto :done',
  ':emit500',
  'set "body=internal error"&set "code=500"&goto :done',
  ':done',
  'if defined out echo(!body!)> "!out!"',
  'if not defined out echo(!body!)',
  'if defined fmt echo|set /p ="!code!"',
  'if "%code%"=="401" if defined fail exit /b 22',
  'if "%code%"=="403" if defined fail exit /b 22',
  'if "%code%"=="500" if defined fail exit /b 22',
  'exit /b 0',
  '',
].join('\r\n')

const PYTHON3_STUB = [
  '#!/usr/bin/env bash',
  'if [ -n "${REVIEW_GATE_TEST_PATH:-}" ]; then',
  '  export PATH="$REVIEW_GATE_TEST_PATH:$PATH"',
  '  export Path="$REVIEW_GATE_TEST_PATH;$Path"',
  'fi',
  'if command -v python >/dev/null 2>&1; then exec python "$@"; fi',
  'if command -v py >/dev/null 2>&1; then exec py -3 "$@"; fi',
  'if command -v python3 >/dev/null 2>&1; then exec python3 "$@"; fi',
  'echo "python not found on PATH for review gate contract test" >&2',
  'exit 127',
  '',
].join('\n')
const yaml = readFileSync(join(here, 'review-gate.yml'), 'utf8')
const STUB_SECRET = 'stub-secret-value-not-real'

function runScript() {
  const lines = yaml.split('\n')
  const start = lines.findIndex((l) => /^\s*run: \|\s*$/.test(l))
  assert.notEqual(start, -1, 'review-gate.yml must have a run: | block')
  const indent = lines[start].match(/^\s*/)[0].length + 2
  const body = []
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== '' && line.match(/^\s*/)[0].length < indent) break
    body.push(line.slice(indent))
  }
  return body.join('\n')
}

const CURL_STUB = [
  '#!/usr/bin/env bash',
  'out=""; fmt=""; prev=""; fail=0',
  'for a in "$@"; do',
  '  [ "$prev" = "-o" ] && out="$a"',
  '  [ "$prev" = "-w" ] && fmt="$a"',
  '  case "$a" in --fail|--fail-with-body|-f) fail=1 ;; esac',
  '  prev="$a"',
  'done',
  'emit() { if [ -n "$out" ]; then printf \'%s\' "$1" > "$out"; else printf \'%s\' "$1"; fi; [ -n "$fmt" ] && printf \'%s\' "$2"; }',
  'case "$SCENARIO" in',
  '  ok) emit \'{"success":true,"runUuid":"stub"}\' 200; exit 0 ;;',
  '  401) emit \'{"code":"error","message":"Invalid API key"}\' 401; [ "$fail" = 1 ] && exit 22; exit 0 ;;',
  '  403) emit \'{"code":"forbidden"}\' 403; [ "$fail" = 1 ] && exit 22; exit 0 ;;',
  '  500) emit \'internal error\' 500; [ "$fail" = 1 ] && exit 22; exit 0 ;;',
  '  netfail) emit \'\' 000; exit 7 ;;',
  'esac',
  '',
].join('\n')

function runGate(scenario, { secret = STUB_SECRET, prScenario = 'review', expectReview = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'review-gate-test-'))
  try {
    const stubBin = join(dir, 'bin')
    mkdirSync(stubBin)
    writeFileSync(join(stubBin, 'curl'), CURL_STUB)
    const usrBin = gitToolDirs().find((p) => p.replace(/\\/g, '/').endsWith('/usr/bin'))
    if (process.platform === 'win32') {
      const opensslExe = usrBin ? join(usrBin, 'openssl.exe') : 'openssl'
      writeFileSync(join(stubBin, 'gh.bat'), GH_BAT)
      writeFileSync(join(stubBin, 'curl.bat'), CURL_BAT)
      writeFileSync(join(stubBin, 'openssl.bat'), `@${opensslExe} %*\r\n`)
      writeFileSync(join(stubBin, 'python3'), PYTHON3_STUB)
      chmodSync(join(stubBin, 'python3'), 0o755)
    } else {
      writeFileSync(join(stubBin, 'gh'), ghStubBash())
      chmodSync(join(stubBin, 'gh'), 0o755)
    }
    chmodSync(join(stubBin, 'curl'), 0o755)
    let stepScript = runScript()
    if (process.platform === 'win32') {
      const ghBat = join(stubBin, 'gh.bat')
      const curlBat = join(stubBin, 'curl.bat')
      stepScript = stepScript.replace(
        'subprocess.check_output(["gh", *args], text=True)',
        `subprocess.check_output([${JSON.stringify(ghBat)}, *args], text=True)`,
      )
      stepScript = stepScript.replaceAll('curl ', `"${curlBat.replace(/\\/g, '/')}" `)
    }
    writeFileSync(join(dir, 'step.sh'), stepScript)
    const stepSh = toMsysPath(join(dir, 'step.sh'))
    const toolPath = isolatedToolPath(stubBin)
    const pathSep = process.platform === 'win32' ? ';' : ':'
    const hostPath = process.env.Path || process.env.PATH || ''
    const mergedPath = hostPath ? `${toolPath}${pathSep}${hostPath}` : toolPath
    const res = spawnSync(bashExecutable(), ['--noprofile', '--norc', '-e', '-o', 'pipefail', stepSh], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: mergedPath,
        Path: mergedPath,
        REVIEW_GATE_TEST_PATH: toolPath,
        SCENARIO: scenario,
        PR_SCENARIO: prScenario,
        REPO: 'pountzas/stub',
        EVENT_NAME: 'pull_request',
        EVENT_ACTION: 'synchronize',
        PR_NUMBER: '7',
        REVIEWER_WEBHOOK_SECRET: secret,
        WEBHOOK_URL: 'https://example.invalid/webhook',
        RUN_URL: 'https://example.invalid/run',
      },
    })
    const output = String(res.stdout) + String(res.stderr)
    if (expectReview) {
      assert.match(output, /REVIEW first/, 'stub PR should reach a REVIEW first verdict')
    }
    assert.ok(!output.includes(STUB_SECRET), 'the webhook secret must never be printed')
    return { code: res.status, output }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('review gate passes when the Reviewer webhook accepts the POST (2xx)', () => {
  const { code } = runGate('ok')
  assert.equal(code, 0)
})

test('review gate fails loudly when the webhook returns 401 (secret mismatch)', () => {
  const { code, output } = runGate('401')
  assert.notEqual(code, 0, 'a 401 must fail the job')
  assert.match(output, /::error::.*HTTP 401/)
  assert.match(output, /::error::.*REVIEWER_WEBHOOK_SECRET/)
})

test('review gate fails loudly when the webhook returns 403 (forbidden)', () => {
  const { code, output } = runGate('403')
  assert.notEqual(code, 0, 'a 403 must fail the job')
  assert.match(output, /::error::.*HTTP 403/)
  assert.match(output, /::error::.*REVIEWER_WEBHOOK_SECRET/)
})

test('review gate fails loudly when the webhook returns 500', () => {
  const { code, output } = runGate('500')
  assert.notEqual(code, 0, 'a 5xx must fail the job')
  assert.match(output, /::error::.*HTTP 500/)
})

test('review gate fails loudly when the webhook cannot be reached', () => {
  const { code, output } = runGate('netfail')
  assert.notEqual(code, 0, 'a network error must fail the job')
  assert.match(output, /::error::.*Reviewer webhook/)
})

test('review gate fails loudly when REVIEWER_WEBHOOK_SECRET is not set on REVIEW', () => {
  const { code, output } = runGate('ok', { secret: '' })
  assert.notEqual(code, 0, 'a missing secret must fail the job when posting')
  assert.match(output, /::error::REVIEWER_WEBHOOK_SECRET is not set/)
})

test('missing REVIEWER_WEBHOOK_SECRET while CI is pending yields WAIT without ::error::', () => {
  const { code, output } = runGate('ok', { secret: '', prScenario: 'wait', expectReview: false })
  assert.equal(code, 0, 'WAIT must not fail the job')
  assert.match(output, /^WAIT /m)
  assert.doesNotMatch(output, /::error::/)
})

test('review gate curl POST includes transient retry flags (plix_tv #350 parity)', () => {
  const script = runScript()
  assert.match(script, /--retry 2\b/)
  assert.match(script, /--retry-delay 5\b/)
  assert.match(script, /--retry-connrefused\b/)
})