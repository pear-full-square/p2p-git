// The working tree left out: merge and updateIndex read and write the git
// directory only, never the folder around it.
// Run with: npm install, then bare test/worktree.mjs
// Each case checked against its expected answer; a mismatch fails the run.

import * as git from '../src/plumbing.js'
import fs from 'bare-fs'

// A temporary folder of its own, beside this file, made and removed per run;
// each case's repository one level down, so a path leaving it stays inside
const root = fs.mkdtempSync(decodeURIComponent(new URL('worktree-', import.meta.url).pathname))
let dir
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

async function commit (files, parent) {
  const blob = async text => git.writeBlob({ fs, dir, blob: Buffer.from(text) })
  const up = await git.writeTree({ fs, dir, tree: [{ mode: '100644', path: 'escaped.txt', oid: await blob(files.escaped), type: 'blob' }] })
  // a tree entry named `..`, as a peer's tree may hold one: its raw content,
  // stored unparsed, as a peer's objects are (writeTree refuses the name)
  const entry = (mode, name, oid) => Buffer.concat([Buffer.from(`${mode} ${name}\0`), Buffer.from(oid, 'hex')])
  const tree = await git.writeObject({
    fs,
    dir,
    type: 'tree',
    format: 'content',
    object: Buffer.concat([entry('40000', '..', up), entry('100644', 'readme.txt', await blob(files.readme))])
  })
  return git.writeCommit({ fs, dir, commit: { tree, parent, author, committer: author, message: 'c\n' } })
}

// merge with `dir` and `abortOnConflict: false` over a peer's tree with a
// `..` entry: the tree refused where the merge reads it, nothing staged, no
// file written into `dir` or, through the entry, beside it
async function merge () {
  const base = await commit({ escaped: 'base\n', readme: 'base\n' }, [])
  await git.writeRef({ fs, dir, ref: 'refs/heads/main', value: await commit({ escaped: 'ours\n', readme: 'ours\n' }, [base]), force: true })
  await git.writeRef({ fs, dir, ref: 'refs/heads/feature', value: await commit({ escaped: 'theirs\n', readme: 'theirs\n' }, [base]) })
  const err = await rejection(() => git.merge({ fs, dir, ours: 'main', theirs: 'feature', abortOnConflict: false, author }))
  expect('merge, the unsafe tree refused', err && [err.code || err.message, err.data && err.data.filepath], ['UnsafeFilepathError', '..'])
  expect('merge, nothing staged', await git.listFiles({ fs, dir }), [])
  expect('merge, nothing written beside dir', fs.readdirSync(root), ['merge'])
  expect('merge, nothing written into dir', fs.readdirSync(dir), ['.git'])
}

// updateIndex takes an oid only: without it refused, said why, the file in
// `dir` not read; remove reads the index only
async function updateIndex () {
  fs.writeFileSync(dir + '/a.txt', 'in the folder\n')
  const err = await rejection(() => git.updateIndex({ fs, dir, filepath: 'a.txt', add: true }))
  expect('updateIndex, no oid refused', err && [err.code || err.message, err.data && err.data.parameter], ['MissingParameterError', 'oid'])
  expect('updateIndex, nothing staged from dir', (await git.listFiles({ fs, dir })).includes('a.txt'), false)

  const oid = await git.writeBlob({ fs, dir, blob: Buffer.from('in the store\n') })
  expect('updateIndex, an oid staged', await git.updateIndex({ fs, dir, filepath: 'a.txt', add: true, oid }), oid)
  expect('updateIndex, listed', (await git.listFiles({ fs, dir })).includes('a.txt'), true)

  expect('updateIndex, remove', await git.updateIndex({ fs, dir, filepath: 'a.txt', remove: true }), undefined)
  expect('updateIndex, removed, the file in dir not checked', (await git.listFiles({ fs, dir })).includes('a.txt'), false)
}

async function main () {
  const failed = []
  for (const [name, run] of [['merge', merge], ['updateIndex', updateIndex]]) {
    try {
      dir = `${root}/${name}`
      fs.mkdirSync(dir)
      await git.init({ fs, dir, defaultBranch: 'main' })
      await run()
    } catch (e) {
      console.error('FAIL', e.message)
      failed.push(name)
    }
  }
  if (failed.length) throw new Error(`failed: ${failed.join(', ')}`)
  console.log('\nAll working tree cases pass.')
}

main().then(
  () => { fs.rmSync(root, { recursive: true, force: true }); Bare.exit(0) },
  e => { fs.rmSync(root, { recursive: true, force: true }); console.error('ERR', e.stack || e.message); Bare.exit(1) }
)
