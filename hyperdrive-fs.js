/**
 * Hyperdrive fs adapter for p2p-git.
 *
 * Maps p2p-git's fs interface (10 methods) to Hyperdrive v11+ operations.
 * Provides a `promises` property so p2p-git uses the promise API.
 *
 * Usage:
 *   import * as git from 'p2p-git'
 *   import { createFs } from 'p2p-git/hyperdrive-fs'
 *
 *   const fs = createFs(drive)
 *   await git.init({ fs, dir: '/', defaultBranch: 'main' })
 */

class Stats {
  constructor (entry) {
    this._entry = entry
    this._isFile = entry && entry.value && entry.value.blob != null
    this._isSymlink = entry && entry.value && entry.value.linkname != null
    // No entry: an implicit folder (a Hyperdrive keeps no entries for them)
    this._isDir = !this._isFile && !this._isSymlink
  }

  isFile () { return this._isFile }
  isDirectory () { return this._isDir }
  isSymbolicLink () { return this._isSymlink }

  get mode () {
    if (this._isSymlink) return 0o120000
    if (this._isDir) return 0o40755
    if (this._entry.value.executable) return 0o100755
    return 0o100644
  }

  get size () {
    if (this._isFile && this._entry.value.blob) {
      return this._entry.value.blob.byteLength
    }
    return 0
  }

  get uid () { return 1 }
  get gid () { return 1 }
  get ino () { return this._entry ? this._entry.seq : 0 }
  get dev () { return 0 }

  get mtimeMs () { return 0 }
  get ctimeMs () { return 0 }
}

function enoent (path) {
  const err = new Error(`ENOENT: no such file or directory, '${path}'`)
  err.code = 'ENOENT'
  err.errno = -2
  return err
}

function eexist (path) {
  const err = new Error(`EEXIST: file already exists, '${path}'`)
  err.code = 'EEXIST'
  err.errno = -17
  return err
}

export function createFs (drive) {
  const promises = {
    async readFile (path, opts) {
      const buf = await drive.get(path)
      if (buf === null) throw enoent(path)
      if (opts && (opts.encoding || opts === 'utf8')) {
        return buf.toString(typeof opts === 'string' ? opts : opts.encoding)
      }
      return buf
    },

    async writeFile (path, data) {
      if (typeof data === 'string') data = Buffer.from(data)
      await drive.put(path, data)
    },

    async mkdir (path, opts) {
      // Hyperdrive directories are implicit — created when files are written.
      // mkdir is a no-op. No error on existing directory.
    },

    async rmdir (path) {
      // Hyperdrive directories disappear when empty.
      // rmdir is a no-op.
    },

    async unlink (path) {
      await drive.del(path)
    },

    async stat (path) {
      const entry = await drive.entry(path, { follow: true })
      if (!entry) {
        // Check if it's an implicit directory by trying readdir
        const entries = []
        for await (const e of drive.readdir(path)) {
          entries.push(e)
          break // one entry is enough to prove it exists
        }
        if (entries.length > 0) {
          return new Stats(null) // directory stats
        }
        throw enoent(path)
      }
      return new Stats(entry)
    },

    async lstat (path) {
      const entry = await drive.entry(path, { follow: false })
      if (!entry) {
        const entries = []
        for await (const e of drive.readdir(path)) {
          entries.push(e)
          break
        }
        if (entries.length > 0) {
          return new Stats(null)
        }
        throw enoent(path)
      }
      return new Stats(entry)
    },

    async readlink (path) {
      const entry = await drive.entry(path)
      if (!entry || entry.value.linkname == null) throw enoent(path)
      return entry.value.linkname
    },

    async symlink (target, path) {
      await drive.symlink(path, target)
    },

    async readdir (path) {
      const entries = []
      for await (const entry of drive.readdir(path)) {
        entries.push(entry)
      }
      return entries
    }
  }

  return { promises }
}
