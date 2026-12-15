// The parsing fixes taken from upstream, a case each, its data here.
// Run with: npm install, then bare test/parsing.mjs
// Each case checked against its expected answer; a mismatch fails the run.

import * as git from '../src/plumbing.js'
import fs from 'bare-fs'

// A temporary folder of its own, beside this file, made and removed per run
const dir = fs.mkdtempSync(decodeURIComponent(new URL('parsing-', import.meta.url).pathname))
const gitdir = dir + '/.git'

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

// b75230ae (v1.44.2): corrupt zlib data in a loose object reported as a
// DecompressionError, not pako's bare string
const corruptZlib = [
  ['empty', []],
  ['invalid header', [0, 0]],
  ['invalid checksum', [0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00]]
]

async function decompression () {
  const oid = 'a'.repeat(40)
  for (const [name, bytes] of corruptZlib) {
    fs.mkdirSync(`${gitdir}/objects/aa`, { recursive: true })
    fs.writeFileSync(`${gitdir}/objects/aa/${oid.slice(2)}`, Buffer.from(bytes))
    for (const format of ['parsed', 'content', 'wrapped']) {
      const err = await rejection(() => git.readObject({ fs, dir, oid, format }))
      expect(`decompression, ${name}, ${format}`, err && [
        err instanceof Error,
        err.name,
        err.code,
        err.isIsomorphicGitError,
        err.caller,
        /^Invalid compressed buffer: .+/.test(err.message)
      ], [true, 'DecompressionError', 'DecompressionError', true, 'git.readObject', true])
    }
    const raw = await git.readObject({ fs, dir, oid, format: 'deflated' })
    expect(`decompression, ${name}, deflated`, [raw.format, Array.from(raw.object)], ['deflated', bytes])
  }
}

// 22a57b79 (v1.44.10): a commit's tree and parent headers read by position,
// as git; with f21142c1 (v1.44.9): for the other headers the first wins
const firstTree = '3cf6d9b40953228be4656adec4a4982fda2430ca'
const secondTree = 'fd168647422b0e14767013e0fa4bd63bdbeedfc2'
const firstParent = '9144a97b79c162e6d5a08cb490848352c41b9ea1'
const secondParent = 'b7fa5f8d01d995c9b86c0ef2cf18742097fb2255'
const alice = 'Alice <alice@example.com> 1 +0000'
const bob = 'Bob <bob@example.com> 2 +0000'

async function readRaw (text) {
  const oid = await git.writeObject({ fs, dir, type: 'commit', format: 'content', object: Buffer.from(text) })
  return git.readCommit({ fs, dir, oid })
}

async function headers () {
  let c = await readRaw(`tree ${firstTree}\nparent ${firstParent}\nparent ${secondParent}\nauthor ${alice}\ncommitter ${alice}\n\nmessage\n`)
  expect('headers, every parent after the tree', c.commit.parent, [firstParent, secondParent])

  c = await readRaw(`tree ${firstTree}\nparent ${firstParent}\nauthor ${alice}\ncommitter ${alice}\nparent ${secondParent}\n\nmessage\n`)
  expect('headers, a parent after the committer ignored', c.commit.parent, [firstParent])

  c = await readRaw(`tree ${firstTree}\nauthor ${alice}\nparent ${firstParent}\ncommitter ${alice}\n\nmessage\n`)
  expect('headers, a parent not following the tree ignored', c.commit.parent, [])

  const err = await rejection(() => readRaw(`author ${alice}\ntree ${firstTree}\ncommitter ${alice}\n\nmessage\n`))
  expect('headers, the tree not first refused', err && [err.code, err.data && err.data.actual], ['ParseError', 'author'])

  c = await readRaw(`tree ${firstTree}\nauthor ${alice}\ncommitter ${alice}\ntree ${secondTree}\n\nmessage\n`)
  expect('headers, the first tree', c.commit.tree, firstTree)

  c = await readRaw(`tree ${firstTree}\nauthor ${alice}\ncommitter ${alice}\nauthor ${bob}\ncommitter ${bob}\n\nmessage\n`)
  expect('headers, the first author and committer', [c.commit.author.email, c.commit.committer.email], ['alice@example.com', 'alice@example.com'])

  c = await readRaw(`tree ${firstTree}\nauthor ${alice}\ncommitter ${alice}\ngpgsig first signature\ngpgsig second signature\n\nmessage\n`)
  expect('headers, the first gpgsig', c.commit.gpgsig, 'first signature')
}

async function main () {
  await git.init({ fs, dir, defaultBranch: 'main' })
  const failed = []
  for (const [name, run] of [['decompression', decompression], ['headers', headers]]) {
    try {
      await run()
    } catch (e) {
      console.error('FAIL', e.message)
      failed.push(name)
    }
  }
  if (failed.length) throw new Error(`failed: ${failed.join(', ')}`)
  console.log('\nAll parsing cases pass.')
}

main().then(
  () => { fs.rmSync(dir, { recursive: true, force: true }); Bare.exit(0) },
  e => { fs.rmSync(dir, { recursive: true, force: true }); console.error('ERR', e.stack || e.message); Bare.exit(1) }
)
