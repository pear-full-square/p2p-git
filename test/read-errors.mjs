// Read errors other than a missing file rethrown, not taken for a missing
// file; on a failing fs and on a Hyperdrive (`hyperdrive-fs.js`).
// Run with: npm install, then bare test/read-errors.mjs
// Each case checked against its expected answer; a mismatch fails the run.

import * as git from '../src/plumbing.js'
import { createFs } from '../hyperdrive-fs.js'
import fs from 'bare-fs'
import Corestore from 'corestore'
import Hyperdrive from 'hyperdrive'

// A temporary folder of its own, beside this file, made and removed per run;
// each case's repository one level down
const root = fs.mkdtempSync(decodeURIComponent(new URL('read-errors-', import.meta.url).pathname))
let dir
let gitdir
const author = { name: 'a', email: 'a@example', timestamp: 0, timezoneOffset: 0 }

function expect (step, actual, expected) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) throw new Error(`${step}: expected ${e}, got ${a}`)
  console.log(`${step}: ok`, a)
}

async function rejection (fn) {
  try {
    await fn()
  } catch (err) {
    return err
  }
  return null
}

// 2e87526b (v1.44.3): upstream's `__helpers__/makeFailingFS.js`; readFile
// and readdir fail for the paths `shouldFail` selects, as a disk or network
// error would, an EIO unless `makeError` says otherwise
const eio = filepath => Object.assign(new Error(`EIO: i/o error, '${filepath}'`), { code: 'EIO' })

function makeFailingFS (shouldFail, makeError = eio) {
  const promises = fs.promises
  const failing = method => async (filepath, ...args) => {
    if (typeof filepath === 'string' && shouldFail(filepath)) throw makeError(filepath)
    return promises[method](filepath, ...args)
  }
  const pass = method => (...args) => promises[method](...args)
  return {
    promises: {
      readFile: failing('readFile'),
      readdir: failing('readdir'),
      writeFile: pass('writeFile'),
      mkdir: pass('mkdir'),
      rmdir: pass('rmdir'),
      unlink: pass('unlink'),
      stat: pass('stat'),
      lstat: pass('lstat'),
      readlink: pass('readlink'),
      symlink: pass('symlink'),
      ...(promises.rm ? { rm: pass('rm') } : {})
    }
  }
}

// A directory read resolved to undefined instead of EISDIR, as LightningFS does
function makeUndefinedDirectoryReadsFS () {
  const failing = makeFailingFS(() => false)
  const readFile = failing.promises.readFile
  failing.promises.readFile = async (filepath, ...args) => {
    const stats = await fs.promises.stat(filepath).catch(() => null)
    if (stats && stats.isDirectory()) return undefined
    return readFile(filepath, ...args)
  }
  return failing
}

// A repository with one commit on main, HEAD at main
async function makeRepo (repoFs = fs) {
  await git.init({ fs: repoFs, dir, defaultBranch: 'main' })
  const blob = await git.writeBlob({ fs: repoFs, dir, blob: Buffer.from('a') })
  const tree = await git.writeTree({ fs: repoFs, dir, tree: [{ mode: '100644', path: 'a.txt', oid: blob, type: 'blob' }] })
  const oid = await git.writeCommit({ fs: repoFs, dir, commit: { tree, parent: [], author, committer: author, message: 'first\n' } })
  await git.writeRef({ fs: repoFs, dir, ref: 'refs/heads/main', value: oid })
  return oid
}

const code = err => err && err.code

async function branchRef () {
  const oid = await makeRepo()
  const failing = makeFailingFS(p => p === `${gitdir}/refs/heads/main`)
  const err = await rejection(() => git.branch({ fs: failing, dir, ref: 'other', object: 'main' }))
  expect('branch, the existing ref unread: refused', code(err), 'EIO')
  expect('branch, the existing ref unread: main kept', await git.resolveRef({ fs, dir, ref: 'main' }), oid)
  expect('branch, the existing ref unread: nothing written', code(await rejection(() => git.resolveRef({ fs, dir, ref: 'other' }))), 'NotFoundError')
}

async function branchPackedRefs () {
  await makeRepo()
  const failing = makeFailingFS(p => p === `${gitdir}/packed-refs`)
  const err = await rejection(() => git.branch({ fs: failing, dir, ref: 'other' }))
  expect('branch, packed-refs unread: refused', code(err), 'EIO')
  expect('branch, packed-refs unread: nothing written', code(await rejection(() => git.resolveRef({ fs, dir, ref: 'other' }))), 'NotFoundError')
}

async function currentBranch () {
  await makeRepo()
  const failing = makeFailingFS(p => p === `${gitdir}/refs/heads/main`)
  const err = await rejection(() => git.currentBranch({ fs: failing, dir, test: true }))
  expect('currentBranch, the branch ref unread: refused', code(err), 'EIO')
}

async function setConfig () {
  await makeRepo()
  const url = 'https://example.com/repo.git'
  await git.setConfig({ fs, dir, path: 'remote.origin.url', value: url })
  const failing = makeFailingFS(p => p === `${gitdir}/config`)
  const err = await rejection(() => git.setConfig({ fs: failing, dir, path: 'user.name', value: 'x' }))
  expect('setConfig, the config unread: refused', code(err), 'EIO')
  expect('setConfig, the config unread: nothing written', await git.getConfig({ fs, dir, path: 'remote.origin.url' }), url)
}

async function listBranches () {
  await makeRepo()
  const failing = makeFailingFS(p => p === `${gitdir}/packed-refs`)
  // the loose refs listed after the packed-refs read has failed, so a
  // rejection nobody awaits yet would surface as unhandled
  const readdir = failing.promises.readdir
  failing.promises.readdir = async (...args) => {
    await new Promise(resolve => setTimeout(resolve, 50))
    return readdir(...args)
  }
  const err = await rejection(() => git.listBranches({ fs: failing, dir }))
  expect('listBranches, packed-refs unread: refused through its promise', code(err), 'EIO')
}

async function numericCode () {
  await makeRepo()
  const abort = Object.assign(new Error('The transaction was aborted.'), { name: 'AbortError', code: 20 })
  const failing = makeFailingFS(p => p === `${gitdir}/config`, () => abort)
  const err = await rejection(() => git.getConfig({ fs: failing, dir, path: 'user.name' }))
  expect('getConfig, an error with a numeric code: rethrown as is', err === abort, true)
}

async function stillMissing () {
  const oid = await makeRepo()
  fs.mkdirSync(`${gitdir}/refs/remotes/origin`, { recursive: true })
  fs.writeFileSync(`${gitdir}/refs/remotes/origin/main`, `${oid}\n`)
  expect('missing, a ref path a directory', code(await rejection(() => git.resolveRef({ fs, dir, ref: 'origin' }))), 'NotFoundError')
  expect('missing, beside it the ref', await git.resolveRef({ fs, dir, ref: 'origin/main' }), oid)
  expect('missing, a ref path through a file', code(await rejection(() => git.resolveRef({ fs, dir, ref: 'main/x' }))), 'NotFoundError')
  fs.writeFileSync(`${gitdir}/refs/remotes/origin/HEAD`, 'ref: refs/remotes/origin/main\n')
  expect('missing, a directory read undefined', await git.resolveRef({ fs: makeUndefinedDirectoryReadsFS(), dir, ref: 'origin' }), oid)
}

// hyperdrive-fs.js: what a Hyperdrive lacks raised as ENOENT, read as
// missing; Hyperdrive's own errors passed on, rethrown, not read as missing
async function hyperdrive () {
  const store = new Corestore(`${root}/hyperdrive-store`)
  const drive = new Hyperdrive(store)
  await drive.ready()
  const hfs = createFs(drive)
  const saved = dir
  dir = '/'
  try {
    const oid = await makeRepo(hfs)
    expect('hyperdrive, the current branch', await git.currentBranch({ fs: hfs, dir, test: true }), 'main')
    expect('hyperdrive, a missing ref', code(await rejection(() => git.resolveRef({ fs: hfs, dir, ref: 'other' }))), 'NotFoundError')
    expect('hyperdrive, a ref path a directory', code(await rejection(() => git.resolveRef({ fs: hfs, dir, ref: 'refs' }))), 'NotFoundError')
    expect('hyperdrive, a ref path through a file', code(await rejection(() => git.resolveRef({ fs: hfs, dir, ref: 'main/x' }))), 'NotFoundError')
    expect('hyperdrive, the ref', await git.resolveRef({ fs: hfs, dir, ref: 'main' }), oid)
    expect('hyperdrive, an unset config', await git.getConfig({ fs: hfs, dir, path: 'user.name' }), undefined)
    await drive.close()
    const err = await rejection(() => git.getConfig({ fs: hfs, dir, path: 'user.name' }))
    expect('hyperdrive, its own error rethrown', code(err), 'SESSION_CLOSED')
  } finally {
    dir = saved
    await drive.close()
    await store.close()
  }
}

async function main () {
  const failed = []
  const cases = [
    ['branchRef', branchRef],
    ['branchPackedRefs', branchPackedRefs],
    ['currentBranch', currentBranch],
    ['setConfig', setConfig],
    ['listBranches', listBranches],
    ['numericCode', numericCode],
    ['stillMissing', stillMissing],
    ['hyperdrive', hyperdrive]
  ]
  for (const [name, run] of cases) {
    try {
      dir = `${root}/${name}`
      gitdir = `${dir}/.git`
      fs.mkdirSync(dir)
      await run()
    } catch (e) {
      console.error('FAIL', e.message)
      failed.push(name)
    }
  }
  if (failed.length) throw new Error(`failed: ${failed.join(', ')}`)
  console.log('\nAll read error cases pass.')
}

main().then(
  () => { fs.rmSync(root, { recursive: true, force: true }); Bare.exit(0) },
  e => { fs.rmSync(root, { recursive: true, force: true }); console.error('ERR', e.stack || e.message); Bare.exit(1) }
)
