// Quick test: does the plumbing entry point work for our core operations?
// Run with: npm install, then bare test/plumbing.mjs
// Each step checked against its expected answer (the oids native git gives
// for the same content); a mismatch fails the run.

import * as git from '../src/plumbing.js'
import fs from 'bare-fs'

// A temporary folder of its own, beside this file, made and removed per run
const dir = fs.mkdtempSync(decodeURIComponent(new URL('plumbing-', import.meta.url).pathname))

const BLOB = 'dc0b82b2d884c6932ae1639024d6241a57124bdf'
const TREE = 'e5f999a7578b3aa8ccf784123f484c20ce17a1cc'
const COMMIT = 'b95aa6de03eb4e4c84ab991639d5efc952e5d999'

function expect (step, actual, expected) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) throw new Error(`${step}: expected ${e}, got ${a}`)
  console.log(`${step}: ok`, a)
}

async function main () {
  // init, HEAD on main
  await git.init({ fs, dir, defaultBranch: 'main' })
  expect('init', await git.currentBranch({ fs, dir }), 'main')

  // plumbing write path
  const blobOid = await git.writeBlob({ fs, dir, blob: new Uint8Array(Buffer.from('hello plumbing\n')) })
  expect('writeBlob', blobOid, BLOB)

  const treeOid = await git.writeTree({
    fs, dir,
    tree: [{ mode: '100644', path: 'test.txt', oid: blobOid, type: 'blob' }]
  })
  expect('writeTree', treeOid, TREE)

  const commitOid = await git.writeCommit({
    fs, dir,
    commit: {
      tree: treeOid,
      parent: [],
      author: { name: 'spl', email: 's@splectrum', timestamp: 1000000, timezoneOffset: 0 },
      committer: { name: 'spl', email: 's@splectrum', timestamp: 1000000, timezoneOffset: 0 },
      message: 'plumbing test\n'
    }
  })
  expect('writeCommit', commitOid, COMMIT)

  await git.writeRef({ fs, dir, ref: 'refs/heads/main', value: commitOid })
  expect('writeRef', await git.resolveRef({ fs, dir, ref: 'refs/heads/main' }), COMMIT)

  // read back
  const { oid: readBlobOid, blob } = await git.readBlob({ fs, dir, oid: blobOid })
  expect('readBlob', [readBlobOid, Buffer.from(blob).toString()], [BLOB, 'hello plumbing\n'])

  const { oid: readTreeOid, tree } = await git.readTree({ fs, dir, oid: treeOid })
  expect('readTree', [readTreeOid, tree], [TREE, [{ mode: '100644', path: 'test.txt', oid: BLOB, type: 'blob' }]])

  const { oid: readCommitOid, commit } = await git.readCommit({ fs, dir, oid: commitOid })
  expect('readCommit', [readCommitOid, commit.tree, commit.parent, commit.message], [COMMIT, TREE, [], 'plumbing test\n'])

  // log
  const logs = await git.log({ fs, dir, ref: 'main' })
  expect('log', logs.map(l => l.oid), [COMMIT])

  // walk
  const files = await git.walk({ fs, dir, trees: [git.TREE({ ref: 'main' })], map: async (filepath, [entry]) => filepath })
  expect('walk', files.filter(f => f !== '.'), ['test.txt'])

  // branch, from main's commit
  await git.branch({ fs, dir, ref: 'test-branch' })
  expect('branch', await git.resolveRef({ fs, dir, ref: 'test-branch' }), COMMIT)
  expect('listBranches', (await git.listBranches({ fs, dir })).sort(), ['main', 'test-branch'])

  // resolve
  expect('resolveRef', await git.resolveRef({ fs, dir, ref: 'main' }), COMMIT)

  console.log('\nAll plumbing operations work.')
}

main().then(
  () => { fs.rmSync(dir, { recursive: true, force: true }); Bare.exit(0) },
  e => { fs.rmSync(dir, { recursive: true, force: true }); console.error('ERR', e.stack || e.message); Bare.exit(1) }
)
