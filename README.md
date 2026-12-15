# p2p-git

A minimal git object engine for embedding: plumbing only, on Bare and
Node.

- **What it does**: git's objects (blobs, trees, commits, tags), refs,
  the index, history, merge and walk, over any `fs` it is given.
- **What it leaves out**: porcelain, the network, packfiles (loose
  objects only), the working tree, shallow clones.

## Origin

- **isomorphic-git** (MIT, `isomorphic-git/isomorphic-git`): its code,
  cut to what `src/plumbing.js` and `hyperdrive-fs.js` import.
- **Through `bare-for-pear/isomorphic-git`**: `hyperdrive-fs.js`, its
  file (`80ee993`), extended here (`d7d154d`: folders, `readlink`,
  `symlink`).
- **Its own**: `src/plumbing.js`, `test/`; ten of upstream's files
  edited:
  - loose objects only: `storage/readObject.js`, `storage/expandOid.js`;
  - stubs: `models/GitPackedRefs.js` (no packed refs),
    `models/GitRefSpecSet.js` (no refspecs);
  - no shallow commits: `commands/log.js`, `commands/isDescendent.js`;
  - no working tree: `utils/mergeTree.js` (a merge's conflict reported,
    no file written into `dir`), `commands/merge.js` (`dir` no longer
    taken), `api/merge.js` (`dir` no longer passed on; its comment),
    `api/updateIndex.js` (an `oid` only, or `remove`; nothing read from
    `dir`).

## Its base

- **Upstream's `main` at `4912ef3`** (2026-06-03, after `v1.38.4`), not
  a release: `src/` is upstream's there, but its own edits above and
  the commits below.
- **Taken from later**, each a commit ported by hand, with what it
  brought:
  - `9feca9d0` (`v1.44.16`): `src/utils/join.js` upstream's MIT
    rewrite, with `1395431b`'s (`v1.38.5`) Windows paths in it; its
    notices in `LICENSE.md`.
  - `b75230ae` (`v1.44.2`): pako's corrupt-data errors kept, as a
    `DecompressionError`, not a bare string; with
    `src/errors/DecompressionError.js` and its export in
    `src/errors/index.js`, and `src/errors/BaseError.js`'s JSDoc casts
    (no change at run time).
  - `22a57b79` (`v1.44.10`): a commit's `tree` and `parent` headers
    read by position, as git, a commit not starting with `tree`
    refused; with `f21142c1`'s (`v1.44.9`) first header winning for the
    others.
- **Not taken**, with why:
  - `a7603250` (`v1.41.6`, an invalid `format` refused before reading):
    its bug was in the packed read; `readObject` here refuses an
    invalid `format` already.
  - `4f66eb2c` (`v1.44.18`), with `823843d1` (`v1.38.6`, its `GitTree`
    part) and `e5dbec68` (`v1.38.7`): reserved tree entry names (`.`,
    `..`, `.git`, 8.3, HFS+, NTFS streams), a working tree's concern;
    checked on write too, they re-check names the embedder validates
    where they enter.
  - `f21142c1`'s tag part (`models/GitAnnotatedTag.js`, a tag's first
    header winning): only two fixes taken; its commit part came with
    `22a57b79`, which builds on it.
  - The rest of upstream since the base: not taken.
- **A later upstream change**: upstream's diff from the base over the
  kept files (`git diff 4912ef3 <commit> -- <files>`), judged by hand
  against the edits above, a commit at a time; each ported commit
  listed here.

## API

`p2p-git` (`src/plumbing.js`), 38 functions, upstream's arguments
(`fs`, `dir` or `gitdir`, ...); `writeBlob`, `writeTree`,
`writeCommit` return the oid:

- **Objects**: `readBlob`, `writeBlob`, `readTree`, `writeTree`,
  `readCommit`, `writeCommit`, `readTag`, `writeTag`, `readObject`,
  `writeObject`, `hashBlob`.
- **Refs**: `resolveRef`, `writeRef`, `expandRef`, `expandOid`,
  `deleteRef`, `listBranches`, `listTags`, `listRefs`, `currentBranch`.
- **Branches and tags**: `branch`, `deleteBranch`, `tag`, `deleteTag`.
- **History**: `log`, `findMergeBase`, `isDescendent`.
- **Merge**: `merge`.
- **Walk**: `walk`, `TREE`.
- **Index**: `updateIndex`.
- **Config**: `getConfig`, `getConfigAll`, `setConfig`.
- **Utility**: `init`, `findRoot`, `listFiles`, `version`.

`p2p-git/hyperdrive-fs`: `createFs(drive)`, a Hyperdrive (v11+) as the
`fs` (its `promises`: `readFile`, `writeFile`, `mkdir`, `rmdir`,
`unlink`, `stat`, `lstat`, `readlink`, `symlink`, `readdir`).

```js
import * as git from 'p2p-git'
import fs from 'bare-fs'

const dir = '/path/to/repo'
await git.init({ fs, dir, defaultBranch: 'main' })
const author = { name: 'a', email: 'a@example', timestamp: 0, timezoneOffset: 0 }
const blob = await git.writeBlob({ fs, dir, blob: Buffer.from('hello\n') })
const tree = await git.writeTree({ fs, dir, tree: [{ mode: '100644', path: 'hello.txt', oid: blob, type: 'blob' }] })
const commit = await git.writeCommit({ fs, dir, commit: { tree, parent: [], author, committer: author, message: 'first\n' } })
await git.writeRef({ fs, dir, ref: 'refs/heads/main', value: commit })
```

On a Hyperdrive:

```js
import * as git from 'p2p-git'
import { createFs } from 'p2p-git/hyperdrive-fs'

const fs = createFs(drive)
await git.init({ fs, dir: '/', defaultBranch: 'main' })
```

## Under Bare

- **The source as is**: `exports` names `src/plumbing.js`, ESM, no
  build, no conditions.
- **Hashing**: `sha.js`, always loaded, used where `crypto.subtle` has
  no SHA-1 (Bare has none); it needs Node's `buffer`: `buffer` a
  dependency for that.
- **Inflating**: `pako`.
- **No other Node built-in**; the code uses the global `Buffer`
  (Bare's, Node's).

## Tests

Bare installed apart (run with Bare 1.36.0), then `npm install`.

- **Its own**: `bare test/plumbing.mjs`: init, the write path, read
  back, log, walk, branch and resolve, each against native git's oids
  for the same content; a temporary folder of its own beside it,
  removed after.
- **The parsing fixes**: `bare test/parsing.mjs`: corrupt zlib data
  in a loose object, and commits with misplaced or repeated headers,
  each against the answer the fix gives; a temporary folder of its own
  beside it, removed after.
- **The working tree left out**: `bare test/worktree.mjs`: a merge with
  a conflict, `dir` given and a tree entry `..`, writing nothing into
  `dir` or beside it; `updateIndex` without an `oid` refused, and
  `remove` not checking `dir`; a temporary folder of its own beside it,
  removed after.
