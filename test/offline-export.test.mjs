#!/usr/bin/env  node
/**
 * Automated acceptance test for offline WAV export.
 *
 * It bundles the library with esbuild, serves the repo over HTTP, drives a
 * headless Chromium through the Web Audio API and asserts on the rendered WAV
 * header and samples. It is intentionally self-contained so it can run in CI
 * without a test framework.
 *
 * Usage:
 *   node test/offline-export.test.mjs                 # run all suites
 *   node test/offline-export.test.mjs --browser=<path># use another Chromium build
 *   node test/offline-export.test.mjs --baseline      # run against the original HEAD sources
 *
 * Requirements: the repo has node_modules installed (esbuild + playwright-core),
 * and a Chromium-based browser is available.
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'modern-audio-test-'))

function findBrowser() {
  const explicit = process.argv.find(a => a.startsWith('--browser='))
  if (explicit) return explicit.slice('--browser='.length)
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ]
  return candidates.find(p => fs.existsSync(p))
}

function toWinPath(p) {
  return p.replace(/\//g, '\\')
}

async function bundle(entry) {
  const { build } = await import('esbuild')
  const outfile = path.join(OUT, path.basename(entry, '.ts') + '.mjs')
  await build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    outfile,
    logLevel: 'silent',
  })
  return outfile
}

function startServer(payloadDir) {
  return new Promise((resolve, reject) => {
    const script = `
      const http = require('http')
      const fs = require('fs')
      const path = require('path')
      const roots = JSON.parse(process.env.ROOTS)
      const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1')
        for (const root of roots) {
          if (url.pathname.startsWith(root.prefix)) {
            const file = path.join(root.dir, url.pathname.slice(root.prefix.length))
            if (fs.existsSync(file) && fs.statSync(file).isFile()) {
              const ext = path.extname(file)
              const type = ext === '.html' ? 'text/html' : ext === '.mjs' ? 'text/javascript'
                : ext === '.mp3' ? 'audio/mpeg' : 'application/octet-stream'
              res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' })
              res.end(fs.readFileSync(file))
              return
            }
          }
        }
        res.writeHead(404); res.end('not found')
      })
      server.listen(0, '127.0.0.1', () => console.log('PORT=' + server.address().port))
    `
    const routes = [
      { prefix: '/test/', dir: path.join(ROOT, 'test') },
      { prefix: '/out/', dir: payloadDir },
    ]
    const proc = spawn(process.execPath, ['-e', script], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ROOTS: JSON.stringify(routes) },
    })
    proc.stderr.on('data', d => process.stderr.write('[server] ' + d))
    proc.stdout.on('data', d => {
      const m = String(d).match(/PORT=(\d+)/)
      if (m) resolve({ port: Number(m[1]), proc })
    })
    proc.on('error', reject)
  })
}

function startBrowser(browserPath, profileDir) {
  return new Promise((resolve, reject) => {
    fs.rmSync(profileDir, { recursive: true, force: true })
    fs.mkdirSync(profileDir, { recursive: true })
    const proc = spawn(browserPath, [
      '--headless=new',
      '--no-first-run',
      '--no-default-browser-check',
      '--no-sandbox',
      '--disable-gpu',
      '--autoplay-policy=no-user-gesture-required',
      process.platform === 'win32' ? `--user-data-dir=${toWinPath(profileDir)}` : `--user-data-dir=${profileDir}`,
      '--remote-debugging-port=0',
      'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] })
    let settled = false
    const timer = setTimeout(() => {
      if (!settled) { settled = true; reject(new Error('browser did not expose a DevTools endpoint')) }
    }, 30000)
    const onData = d => {
      const m = String(d).match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (m && !settled) {
        settled = true
        clearTimeout(timer)
        resolve({ proc, ws: m[1] })
      }
    }
    proc.stderr.on('data', onData)
    proc.stdout.on('data', onData)
    proc.on('error', e => {
      if (!settled) { settled = true; clearTimeout(timer); reject(e) }
    })
  })
}

function killTree(proc) {
  return new Promise(resolve => {
    if (!proc || proc.exitCode !== null) return resolve()
    // Only terminate the process this test spawned (and its children).
    const taskkill = process.platform === 'win32' ? 'C:/Windows/System32/taskkill.exe' : 'kill'
    const args = process.platform === 'win32'
      ? ['/PID', String(proc.pid), '/T', '/F']
      : ['-TERM', '-' + proc.pid]
    const child = spawn(taskkill, args, { stdio: 'ignore' })
    child.on('exit', () => resolve())
    child.on('error', () => { try { proc.kill() } catch (e) {}; resolve() })
  })
}

function waitForExit(proc) {
  return new Promise(resolve => {
    if (!proc || proc.exitCode !== null) return resolve()
    proc.on('exit', () => resolve())
  })
}

/**
 * Browsers keep their profile files open for a moment after being killed, so
 * removal can fail transiently. Retry a few times instead of leaving a stale
 * temp directory behind.
 */
async function cleanupDir(dir, attempts = 10) {
  for (let i = 0; i < attempts; i++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
      return
    } catch (e) {
      await new Promise(r => setTimeout(r, 200))
    }
  }
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch (e) {}
}

function git(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn('git', args, { cwd: ROOT })
    let out = ''
    let err = ''
    proc.stdout.on('data', d => { out += d })
    proc.stderr.on('data', d => { err += d })
    proc.on('error', reject)
    proc.on('exit', code => {
      if (code === 0) resolve(out)
      else reject(new Error(`git ${args.join(' ')} failed: ${err.trim()}`))
    })
  })
}

async function extractBaseline(base) {
  const files = (await git(['ls-tree', '-r', '--name-only', 'HEAD', 'src']))
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
  for (const file of files) {
    if (!file.startsWith('src/')) continue
    const content = await git(['show', `HEAD:${file}`])
    const target = path.join(base, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content)
  }
  return path.join(base, 'src', 'index.ts')
}

async function main() {
  const browserPath = findBrowser()
  if (!browserPath) {
    console.error('No Chromium-based browser found. Pass --browser=<path>.')
    process.exit(2)
  }
  const useBaseline = process.argv.includes('--baseline')

  let entry
  if (useBaseline) {
    const base = fs.mkdtempSync(path.join(OUT, 'baseline-'))
    entry = await extractBaseline(base)
  } else {
    entry = path.join(ROOT, 'src', 'index.ts')
  }

  const bundlePath = await bundle(entry)
  const bundleName = path.basename(bundlePath)

  const harness = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>
<script type="module">
  import * as MA from '/out/${bundleName}'
  window.MA = MA
  window.harnessReady = true
</script></body></html>`
  fs.writeFileSync(path.join(OUT, 'harness.html'), harness)

  const scenarios = fs.readFileSync(path.join(ROOT, 'test', 'offline-export-scenarios.js'), 'utf8')

  const { port, proc: serverProc } = await startServer(OUT)
  const profileDir = path.join(OUT, 'profile')
  const { proc: browserProc, ws } = await startBrowser(browserPath, profileDir)

  const { chromium } = await import('playwright-core')
  const browser = await chromium.connectOverCDP(ws)
  let failures = 0
  try {
    const page = await browser.newPage()
    page.on('pageerror', e => console.error('[pageerror]', e.message))
    await page.goto(`http://127.0.0.1:${port}/out/harness.html`)
    await page.waitForFunction('window.harnessReady === true', null, { timeout: 20000 })
    await page.evaluate(`(async () => {\n${scenarios}\n})()`)

    const suites = ['acceptance', 'mp3Mix', 'startBeforeLoad', 'bufferInput', 'loadFailure', 'autoStart', 'emptyContext', 'publicApi', 'releaseIsolation']
    for (const suite of suites) {
      const fn = 'window.run' + suite[0].toUpperCase() + suite.slice(1)
      let checks
      try {
        checks = await page.evaluate(`${fn}()`)
      } catch (e) {
        failures++
        console.error(`\n✗ ${suite}: ${e.message}`)
        continue
      }
      console.log(`\n${suite}`)
      for (const c of checks) {
        if (!c.ok) failures++
        console.log(`  ${c.ok ? '✓' : '✗'} ${c.name}${c.ok ? '' : '  ' + JSON.stringify(c.detail)}`)
      }
    }
  } finally {
    await browser.close().catch(() => {})
    await killTree(browserProc)
    await waitForExit(browserProc)
    serverProc.kill()
    await cleanupDir(OUT)
  }

  if (failures) {
    console.error(`\n${failures} check(s) failed${useBaseline ? ' (baseline build)' : ''}.`)
    process.exit(1)
  }
  console.log(`\nAll checks passed${useBaseline ? ' (baseline build)' : ''}.`)
}

main().catch(e => { console.error(e); process.exit(1) })
