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

// 823843d1 (v1.38.6), its GitTree part: the entry names git's verify_path()
// refuses (".", "..", ".git" as NTFS and HFS+ read it, its 8.3 alias),
// refused where a tree is first read
const entryOid = Buffer.alloc(20, 1)

function treeEntry (mode, name) {
  return Buffer.concat([Buffer.from(`${mode} ${name}`), Buffer.from([0]), entryOid])
}

async function readRawTree (bytes) {
  const oid = await git.writeObject({ fs, dir, type: 'tree', format: 'content', object: bytes })
  return git.readTree({ fs, dir, oid })
}

async function treeRefused (step, names) {
  for (const name of names) {
    const err = await rejection(() => readRawTree(treeEntry('40000', name)))
    expect(`${step}, ${JSON.stringify(name)} refused`, err && [err.code, err.data && err.data.filepath], ['UnsafeFilepathError', name])
  }
}

async function treeAccepted (step, names) {
  for (const name of names) {
    const t = await readRawTree(treeEntry('100644', name))
    expect(`${step}, ${JSON.stringify(name)} accepted`, t.tree.map(e => e.path), [name])
  }
}

async function reservedNames () {
  await treeRefused('reserved names', ['..', '.', '.git', '.GIT', '.git.', '.git '])
  await treeRefused('reserved names, 8.3 aliases', ['git~1', 'GIT~1', 'git~2', 'git~9', 'git~1.', 'git~1 '])
  await treeRefused('reserved names, HFS+ ignorables', ['.g‌it', '.‍git', '.gi‎t', '.git﻿', '.‌', '.‌.'])
  await treeAccepted('reserved names', ['git~10', 'git~0', 'normal.txt', '.gitignore'])
}

// e5dbec68 (v1.38.7): NTFS alternate data streams of ".git" and its 8.3
// alias refused, only the part before the first colon naming the entry
async function dataStreams () {
  await treeRefused('data streams', ['.git::$INDEX_ALLOCATION', '.git:$INDEX_ALLOCATION', '.git:foo', '.git...:alternate-stream', '.GIT:$DATA', '.git.:stream', '.git :stream'])
  await treeRefused('data streams, 8.3 alias', ['git~1::$INDEX_ALLOCATION', 'git~1:foo', 'GIT~1:$DATA'])
  await treeAccepted('data streams', ['foo:bar', '.gitignore:bar'])
}

// The config cases: the repository's config file given as the text, read
// and written through getConfig and setConfig, put back as init wrote it
async function withConfig (text, fn) {
  const kept = fs.readFileSync(`${gitdir}/config`)
  fs.writeFileSync(`${gitdir}/config`, text)
  try {
    await fn()
  } finally {
    fs.writeFileSync(`${gitdir}/config`, kept)
  }
}

const getConfig = path => git.getConfig({ fs, dir, path })
const setConfig = (path, value) => git.setConfig({ fs, dir, path, value })
const configText = () => fs.readFileSync(`${gitdir}/config`).toString()

// 90c5773f (v1.43.2): variable names with digits, tabs around the equal sign
async function configNames () {
  await withConfig('[foo]\n      key1 = val1\n      key2aaa = val2', async () => {
    expect('config names, with digits', [await getConfig('foo.key1'), await getConfig('foo.key2aaa')], ['val1', 'val2'])
  })
  await withConfig('[foo]\n      keyaaa\t=\tvalaaa', async () => {
    expect('config names, tabs around the equal sign', await getConfig('foo.keyaaa'), 'valaaa')
  })
  await withConfig('[foo]\n      keyaaa = valaaa', async () => {
    await setConfig('foo.key2', 'val2')
    expect('config names, one with digits set', configText(), '[foo]\n\tkey2 = val2\n      keyaaa = valaaa')
  })
}

// 815284f9 (v1.44.4): values unescaped and escaped as git's parse_value and
// write_pair, a comment after a quoted value with ; or # dropped
async function configValues () {
  await withConfig('[foo]\n      keyaaa = "val;aaa" # comment\n      keybbb = "val#bbb" ; comment', async () => {
    expect('config values, a comment after a quoted value', [await getConfig('foo.keyaaa'), await getConfig('foo.keybbb')], ['val;aaa', 'val#bbb'])
  })
  await withConfig('[foo]\n      keyaaa = C:\\\\Users\\\\me\\\\.gitignore', async () => {
    expect('config values, backslashes', await getConfig('foo.keyaaa'), 'C:\\Users\\me\\.gitignore')
  })
  await withConfig('[foo]\n      keyaaa = log\\t--oneline\n      keybbb = line1\\nline2\n      keyccc = val\\bccc', async () => {
    expect('config values, tab, newline and backspace', [await getConfig('foo.keyaaa'), await getConfig('foo.keybbb'), await getConfig('foo.keyccc')], ['log\t--oneline', 'line1\nline2', 'val\bccc'])
  })
  await withConfig('[core]\n      sshCommand = ssh -i \\"C:\\\\keys\\\\id_rsa\\"', async () => {
    expect('config values, quotes and backslashes', await getConfig('core.sshCommand'), 'ssh -i "C:\\keys\\id_rsa"')
  })
  await withConfig('[core]', async () => {
    await setConfig('core.excludesFile', 'C:\\Users\\me\\.gitignore')
    await setConfig('core.sshCommand', 'ssh -i "C:\\keys\\id_rsa"')
    expect('config values, set with backslashes and quotes', configText(), '[core]\n\tsshCommand = ssh -i \\"C:\\\\keys\\\\id_rsa\\"\n\texcludesFile = C:\\\\Users\\\\me\\\\.gitignore')
    expect('config values, set with backslashes and quotes, read back', [await getConfig('core.excludesFile'), await getConfig('core.sshCommand')], ['C:\\Users\\me\\.gitignore', 'ssh -i "C:\\keys\\id_rsa"'])
  })
  await withConfig('[foo]', async () => {
    await setConfig('foo.bar', ' hello world ')
    expect('config values, set with surrounding spaces', configText(), '[foo]\n\tbar = " hello world "')
    expect('config values, set with surrounding spaces, read back', await getConfig('foo.bar'), ' hello world ')
  })
  await withConfig('[foo]', async () => {
    await setConfig('foo.bar', 'a\tb\nc # "d"')
    expect('config values, set with tab, newline, # and quotes', configText(), '[foo]\n\tbar = "a\\tb\\nc # \\"d\\""')
    expect('config values, set with tab, newline, # and quotes, read back', await getConfig('foo.bar'), 'a\tb\nc # "d"')
  })
  await withConfig('[core]', async () => {
    const values = { 'core.excludesFile': 'C:\\Users\\me\\.gitignore', 'core.sshCommand': 'ssh -i "C:\\keys\\id_rsa"', 'user.name': ' John "JJ" Doe ' }
    for (const [path, value] of Object.entries(values)) await setConfig(path, value)
    const read = []
    for (const path of Object.keys(values)) read.push(await getConfig(path))
    expect('config values, set and read back', read, Object.values(values))
  })
}

// dea0848b (v1.44.5): section headers with a comment after them, spaces or
// a tab before the subsection, escapes in the subsection
async function configSections () {
  await withConfig('[foo] # comment\n      keyaaa = valaaa\n      [remote "bar"] ; comment\n      url = https://bar.com/project.git', async () => {
    expect('config sections, a comment after the header', [await getConfig('foo.keyaaa'), await getConfig('remote.bar.url')], ['valaaa', 'https://bar.com/project.git'])
  })
  await withConfig('[remote  "foo"]\n      url = https://foo.com/project.git\n      [remote\t"bar"]\n      url = https://bar.com/project.git', async () => {
    expect('config sections, spaces or a tab before the subsection', [await getConfig('remote.foo.url'), await getConfig('remote.bar.url')], ['https://foo.com/project.git', 'https://bar.com/project.git'])
  })
  await withConfig('[foo "a\\"b\\\\c\\d"]\n      keyaaa = valaaa', async () => {
    expect('config sections, an escaped subsection', await getConfig('foo.a"b\\cd.keyaaa'), 'valaaa')
  })
}

// f21142c1 (v1.44.9), its tag part: a tag's first object, type, tag and
// tagger headers win, as git reads them
async function tagHeaders () {
  const text = `object ${firstParent}\ntype commit\ntag v1.0.0\ntagger ${alice}\nobject ${secondParent}\ntype tree\ntag v2.0.0\ntagger ${bob}\n\nmessage\n`
  const oid = await git.writeObject({ fs, dir, type: 'tag', format: 'content', object: Buffer.from(text) })
  const { tag } = await git.readTag({ fs, dir, oid })
  expect('tag headers, the first of each', [tag.object, tag.type, tag.tag, tag.tagger.email], [firstParent, 'commit', 'v1.0.0', 'alice@example.com'])
}

// 4f66eb2c (v1.44.18): every name of dots and spaces only refused (Win32
// drops the trailing ones), ADS of "." and "..", the trailing run stripped
// in linear time; the same check where a tree is written, so a tree written
// is never refused when read back
async function writeTreeOf (names) {
  return git.writeTree({ fs, dir, tree: names.map(path => ({ mode: '100644', path, oid: entryOid.toString('hex'), type: 'blob' })) })
}

async function entryNames () {
  await treeRefused('entry names, dots and spaces', ['.. ', '..  ', '.. .', '...', '. ', ' '])
  await treeRefused('entry names, ADS of . and ..', ['..::$INDEX_ALLOCATION', '..:foo', '.. :foo', '.:$DATA'])
  await treeAccepted('entry names, ending in a dot or a space', ['foo ', 'foo.', '..\t'])
  const long = '.'.repeat(200000) + 'a'
  const start = Date.now()
  await treeAccepted('entry names, a long run of trailing dots', [long])
  expect('entry names, a long run of trailing dots in linear time', Date.now() - start < 1500, true)
  for (const name of ['.', '..', '.git', '.GIT', 'git~1', '.. ', '..  ', '.. .', '...', '. ', '.git::$INDEX_ALLOCATION', '..:foo', '.g‌it', 'a/b', 'a\\b']) {
    const err = await rejection(() => writeTreeOf([name]))
    expect(`entry names, ${JSON.stringify(name)} refused on write`, err && [err.code, err.data && err.data.filepath], ['UnsafeFilepathError', name])
  }
  let t = await git.readTree({ fs, dir, oid: await writeTreeOf(['foo ', 'foo.']) })
  expect('entry names, ending in a dot or a space, written', t.tree.map(e => e.path).sort(), ['foo ', 'foo.'])
  t = await git.readTree({ fs, dir, oid: await writeTreeOf(['normal.txt']) })
  expect('entry names, an ordinary name written and read back', t.tree, [{ mode: '100644', path: 'normal.txt', oid: entryOid.toString('hex'), type: 'blob' }])
  t = await git.readTree({ fs, dir, oid: await writeTreeOf([]) })
  expect('entry names, an empty tree written', t.tree, [])
}

// cd301867 (v1.45.6): a commit's verification payload its stored content
// without the signature headers (gpgsig, gpgsig-sha256), whatever the armor
async function signaturePayload () {
  const headers = `tree ${firstTree}\nauthor ${alice}\ncommitter ${alice}`
  const armored = format => `gpgsig -----BEGIN ${format} SIGNATURE-----\n c2lnbmF0dXJl\n -----END ${format} SIGNATURE-----`
  for (const message of ['\n\nVerbatim message\n\nMore details\n', 'Trailing blank lines\n\n\n', 'CRLF message\r\nwith a carriage return\rinside\r\n\r\n', 'No terminal newline', '']) {
    const payload = `${headers}\n\n${message}`
    expect(`signature payload, unsigned, ${JSON.stringify(message)}`, (await readRaw(payload)).payload, payload)
    for (const format of ['PGP', 'SSH']) {
      expect(`signature payload, ${format}, ${JSON.stringify(message)}`, (await readRaw(`${headers}\n${armored(format)}\n\n${message}`)).payload, payload)
    }
  }

  let extra = 'encoding UTF-8\nx-extra metadata\r\n continued metadata\ngpgsig-sha256-extra retained'
  const sha1Signature = 'gpgsig signature\n continuation\n another continuation'
  const sha256Signature = 'gpgsig-sha256 signature\n continuation\n another continuation'
  let message = '\nMessage\r\n\ngpgsig-sha256 part of the message\n\n'
  let payload = `${headers}\n${extra}\n\n${message}`
  for (const signed of [
    [headers, sha256Signature, extra],
    [headers, sha1Signature, sha256Signature, extra],
    [headers, sha256Signature, extra, sha1Signature],
    [headers, extra, sha1Signature, sha256Signature]
  ]) {
    expect('signature payload, both hash signatures removed, other headers kept', (await readRaw(`${signed.join('\n')}\n\n${message}`)).payload, payload)
  }

  extra = 'encoding UTF-8\nx-extra metadata\n continued metadata'
  message = 'Signed café\n\ngpgsig part of the message\n-----END PGP SIGNATURE-----\n'
  payload = `${headers}\n${extra}\n\n${message}`
  expect('signature payload, any armor, unsigned', (await readRaw(payload)).payload, payload)
  for (const format of ['PGP', 'SSH', 'SIGNED MESSAGE']) {
    for (const signed of [`${headers}\n${armored(format)}\n${extra}`, `${headers}\n${extra}\n${armored(format)}`]) {
      expect(`signature payload, any armor, ${format}`, (await readRaw(`${signed}\n\n${message}`)).payload, payload)
    }
  }
}

async function main () {
  await git.init({ fs, dir, defaultBranch: 'main' })
  const failed = []
  for (const [name, run] of [['decompression', decompression], ['headers', headers], ['reserved names', reservedNames], ['data streams', dataStreams], ['config names', configNames], ['config values', configValues], ['config sections', configSections], ['tag headers', tagHeaders], ['entry names', entryNames], ['signature payload', signaturePayload]]) {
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
