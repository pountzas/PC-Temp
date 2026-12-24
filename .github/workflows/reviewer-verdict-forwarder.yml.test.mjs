// Contract tests for reviewer-verdict-forwarder.yml: forward only real verdicts;
// never print the webhook secret.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, delimiter } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const here = dirname(fileURLToPath(import.meta.url))
const yamlPath = join(here, 'reviewer-verdict-forwarder.yml')

function readYaml() {
  try {
    return readFileSync(yamlPath, 'utf8')
  } catch {
    return ''
  }
}

function extractPythonHelper(yaml) {
  const marker = "python3 -c 'import sys, textwrap; sys.stdout.write(textwrap.dedent(sys.stdin.read()))' > \"$helper_py\" <<'PY'"
  const start = yaml.indexOf(marker)
  assert.notEqual(start, -1, 'workflow must embed the forwarder helper Python')
  const pyStart = yaml.indexOf('\n', start) + 1
  const pyEndMatch = /\n {10}PY\r?\n/.exec(yaml.slice(pyStart))
  assert.ok(pyEndMatch, 'workflow helper Python must end with PY')
  const pyEnd = pyStart + pyEndMatch.index
  return yaml.slice(pyStart, pyEnd)
}

function dedentPython(pySource) {
  const res = spawnSync(PYTHON, PYTHON === 'py' ? ['-3', '-c', 'import sys, textwrap; sys.stdout.write(textwrap.dedent(sys.stdin.read()))'] : ['-c', 'import sys, textwrap; sys.stdout.write(textwrap.dedent(sys.stdin.read()))'], {
    encoding: 'utf8',
    input: pySource,
  })
  assert.equal(res.status, 0, res.stderr || 'dedent failed')
  return String(res.stdout)
}

function buildShouldForwardRunner(pySource) {
  const mainStart = pySource.indexOf('def main(')
  assert.notEqual(mainStart, -1, 'helper must define main')
  const core = dedentPython(pySource.slice(0, mainStart))
  const helper = `${core}
if __name__ == "__main__":
    import json, sys
    print(json.dumps({"ok": should_forward(sys.argv[1], sys.argv[2])}))
`
  const dir = mkdtempSync(join(tmpdir(), 'verdict-forwarder-py-'))
  const pyFile = join(dir, 'helper.py')
  writeFileSync(pyFile, helper)
  return (body, state) => {
    const args = PYTHON === 'py' ? ['-3', pyFile, body, state] : [pyFile, body, state]
    const res = spawnSync(PYTHON, args, { encoding: 'utf8' })
    assert.equal(res.status, 0, res.stderr || res.stdout)
    return JSON.parse(String(res.stdout).trim()).ok
  }
}

const yaml = readYaml()
const STUB_SECRET = 'stub-coder-secret-not-real'

function pythonExecutable() {
  const candidates = ['python', 'py', 'python3']
  for (const cmd of candidates) {
    const probe = spawnSync(cmd, cmd === 'py' ? ['-3', '-c', 'print(1)'] : ['-c', 'print(1)'], { encoding: 'utf8' })
    if (probe.status === 0) return cmd
  }
  return 'python'
}

const PYTHON = pythonExecutable()
const shouldForwardFn = yaml ? buildShouldForwardRunner(extractPythonHelper(yaml)) : null

function runScript() {
  const lines = yaml.split('\n')
  const start = lines.findIndex((l) => /^\s*run: \|\s*$/.test(l))
  assert.notEqual(start, -1, 'reviewer-verdict-forwarder.yml must have a run: | block')
  const indent = lines[start].match(/^\s*/)[0].length + 2
  const body = []
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== '' && line.match(/^\s*/)[0].length < indent) break
    body.push(line.slice(indent))
  }
  return body.join('\n')
}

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
  return dirs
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
    for (const dir of pythonDirsOnWindows()) parts.push(dir)
    if (process.env.PYTHON) parts.push(dirname(process.env.PYTHON))
    for (const entry of (process.env.PATH || '').split(delimiter)) {
      if (!entry) continue
      if (/python/i.test(entry) || existsSync(join(entry, 'python.exe'))) parts.push(entry)
    }
    return parts.join(';')
  }
  parts.push(...gitToolDirs())
  for (const entry of (process.env.PATH || '').split(':')) {
    if (entry) parts.push(entry)
  }
  return parts.join(':')
}

const CURL_STUB = [
  '#!/usr/bin/env bash',
  'out=""; fmt=""; prev=""',
  'for a in "$@"; do',
  '  [ "$prev" = "-o" ] && out="$a"',
  '  [ "$prev" = "-w" ] && fmt="$a"',
  '  prev="$a"',
  'done',
  'emit() { if [ -n "$out" ]; then printf \'%s\' "$1" > "$out"; else printf \'%s\' "$1"; fi; [ -n "$fmt" ] && printf \'%s\' "$2"; }',
  'case "$SCENARIO" in',
  '  ok) emit \'{"ok":true}\' 200; exit 0 ;;',
  '  skip) emit \'\' 000; exit 0 ;;',
  'esac',
  'exit 1',
  '',
].join('\n')

const PYTHON3_STUB = [
  '#!/usr/bin/env bash',
  'if command -v python >/dev/null 2>&1; then exec python "$@"; fi',
  'if command -v py >/dev/null 2>&1; then exec py -3 "$@"; fi',
  'if command -v python3 >/dev/null 2>&1; then exec python3 "$@"; fi',
  'exit 127',
  '',
].join('\n')

const CURL_BAT = [
  '@echo off',
  'setlocal EnableDelayedExpansion',
  'set "out="&set "fmt="&set "prev="',
  'for %%A in (%*) do (',
  '  if "!prev!"=="-o" set "out=%%~A"',
  '  if "!prev!"=="-w" set "fmt=%%~A"',
  '  set "prev=%%~A"',
  ')',
  'if "%SCENARIO%"=="ok" goto :emit200',
  'exit /b 1',
  ':emit200',
  'set "body={""ok"":true}"&set "code=200"&goto :done',
  ':done',
  'if defined out (echo(!body!)> "!out!") else echo(!body!)',
  'if defined fmt echo|set /p ="!code!"',
  'exit /b 0',
  '',
].join('\r\n')

function runForwarder({
  body = '',
  state = 'COMMENTED',
  secret = STUB_SECRET,
  webhookUrl = 'https://example.invalid/webhook',
  scenario = 'ok',
  pr = 42,
  reviewId = 9001,
  headSha = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
} = {}) {
  assert.ok(yaml.length > 0, 'reviewer-verdict-forwarder.yml must exist before integration tests')
  const dir = mkdtempSync(join(tmpdir(), 'verdict-forwarder-test-'))
  try {
    const stubBin = join(dir, 'bin')
    mkdirSync(stubBin)
    writeFileSync(join(stubBin, 'curl'), CURL_STUB)
    chmodSync(join(stubBin, 'curl'), 0o755)
    let stepScript = runScript()
    if (process.platform === 'win32') {
      writeFileSync(join(stubBin, 'curl.bat'), CURL_BAT)
      writeFileSync(join(stubBin, 'python3'), PYTHON3_STUB)
      chmodSync(join(stubBin, 'python3'), 0o755)
      const curlBat = join(stubBin, 'curl.bat')
      stepScript = stepScript.replaceAll('curl ', `"${curlBat.replace(/\\/g, '/')}" `)
    }
    writeFileSync(join(dir, 'step.sh'), stepScript)
    const toolPath = isolatedToolPath(stubBin)
    const pathSep = process.platform === 'win32' ? ';' : ':'
    const mergedPath = toolPath + pathSep + (process.env.Path || process.env.PATH || '')
    const bodyJson = JSON.stringify(body)
    const res = spawnSync(bashExecutable(), ['--noprofile', '--norc', '-e', '-o', 'pipefail', join(dir, 'step.sh')], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: mergedPath,
        Path: mergedPath,
        SCENARIO: scenario,
        REPO: 'pountzas/stub',
        PR_NUMBER: String(pr),
        REVIEW_ID: String(reviewId),
        REVIEW_STATE: state,
        HEAD_SHA: headSha,
        REVIEW_BODY_JSON: bodyJson,
        CODER_REVIEW_WEBHOOK_SECRET: secret,
        WEBHOOK_URL: webhookUrl,
      },
    })
    return { code: res.status, output: String(res.stdout) + String(res.stderr) }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('should_forward: empty-body COMMENTED does not forward', () => {
  assert.ok(shouldForwardFn)
  assert.equal(shouldForwardFn('', 'COMMENTED'), false)
  assert.equal(shouldForwardFn('   \n  \n', 'commented'), false)
})

test('should_forward: first line starting with Reviewer forwards (non-verdict too)', () => {
  assert.ok(shouldForwardFn)
  assert.equal(shouldForwardFn('Reviewer note only\n\nbody', 'COMMENTED'), true)
  assert.equal(shouldForwardFn('  Reviewer status\n', 'COMMENTED'), true)
})

test('should_forward: reviewer lowercase does not forward (case-sensitive)', () => {
  assert.ok(shouldForwardFn)
  assert.equal(shouldForwardFn('reviewer verdict: pass', 'COMMENTED'), false)
})

test('should_forward: verdict line with markdown decoration forwards', () => {
  assert.ok(shouldForwardFn)
  assert.equal(shouldForwardFn('**Verdict:** ship it', 'COMMENTED'), true)
  assert.equal(shouldForwardFn('`verdict`_:* ok', 'COMMENTED'), true)
})

test('should_forward: APPROVED and CHANGES_REQUESTED forward even when body empty', () => {
  assert.ok(shouldForwardFn)
  assert.equal(shouldForwardFn('', 'APPROVED'), true)
  assert.equal(shouldForwardFn('', 'CHANGES_REQUESTED'), true)
  assert.equal(shouldForwardFn('', 'changes_requested'), true)
})

test('integration: skip path exits 0 and does not POST', () => {
  const { code, output } = runForwarder({ body: '', state: 'COMMENTED', scenario: 'skip' })
  assert.equal(code, 0)
  assert.match(output, /skip/i)
  assert.ok(!output.includes(STUB_SECRET))
})

test('integration: forward path POSTs JSON and never prints secret', () => {
  const { code, output } = runForwarder({
    body: 'Reviewer verdict\n\nok',
    state: 'COMMENTED',
    scenario: 'ok',
  })
  assert.equal(code, 0)
  assert.match(output, /"pr":\s*42/)
  assert.match(output, /"review_id":\s*9001/)
  assert.ok(!output.includes(STUB_SECRET))
})

test('integration: missing URL or secret logs notice and exits 0', () => {
  const missingUrl = runForwarder({
    body: 'Reviewer ok',
    state: 'COMMENTED',
    webhookUrl: '',
  })
  assert.equal(missingUrl.code, 0)
  assert.match(missingUrl.output, /notice/i)

  const missingSecret = runForwarder({
    body: 'Reviewer ok',
    state: 'COMMENTED',
    secret: '',
  })
  assert.equal(missingSecret.code, 0)
  assert.match(missingSecret.output, /notice/i)
})