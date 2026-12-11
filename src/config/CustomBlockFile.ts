/** @fileoverview Revision checks and staged replacement for custom block XML. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DecodeError } from '../core/DecodeError.js';

/** A missing file has a null revision; existing content is hashed byte for byte. */
export interface CustomBlockSnapshot {
  readonly bytes: Buffer | null;
  readonly revision: string | null;
  readonly mode: number;
}

/** Resolves the configured custom directory and rejects redirection through links. */
export function customBlockPath(directory: string): string {
  return path.join(path.resolve(directory), 'BlockConfigImport.xml');
}

/** Reads a regular, nonlinked file under the configured directory. */
export function readCustomBlockFile(target: string): CustomBlockSnapshot {
  const directory = path.dirname(target);
  const parent = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (parent && (!parent.isDirectory() || fs.realpathSync(directory) !== directory)) {
    throw new DecodeError('E_IO', 'Custom block directory is not a regular installation directory', { path: directory });
  }
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!stat) return { bytes: null, revision: null, mode: 0o600 };
  if (!stat.isFile()) throw new DecodeError('E_IO', 'Custom block XML is not a regular file', { path: target });
  const fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    const bytes = fs.readFileSync(fd);
    const current = fs.lstatSync(target, { bigint: true });
    if (opened.ino !== current.ino || opened.dev !== current.dev || opened.size !== current.size ||
        opened.mtimeNs !== current.mtimeNs || opened.ctimeNs !== current.ctimeNs || BigInt(bytes.length) !== opened.size) {
      throw conflict(target);
    }
    return { bytes, revision: hash(bytes), mode: Number(opened.mode) & 0o777 };
  } finally { fs.closeSync(fd); }
}

/** Hashes encoded output or on-disk bytes. */
function hash(bytes: string | Buffer): string { return createHash('sha256').update(bytes).digest('hex'); }

/** Reports that a caller must reload the custom catalogue before retrying. */
function conflict(target: string): DecodeError {
  return new DecodeError('E_CONFLICT', 'BlockConfigImport.xml changed. Reload before saving.', { path: target });
}

/** Serializes SDK writers and publishes only fully written XML. */
export function writeCustomBlockFile(target: string, xml: string, expected: string | null): string {
  const directory = path.dirname(target);
  readCustomBlockFile(target);
  fs.mkdirSync(directory, { recursive: true });
  const lock = `${target}.lock`;
  try { fs.mkdirSync(lock, { mode: 0o700 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw conflict(target);
    throw error;
  }
  const temporary = path.join(lock, `${randomUUID()}.xml`);
  try {
    const before = readCustomBlockFile(target);
    if (before.revision !== expected) throw conflict(target);
    const fd = fs.openSync(temporary, 'wx', before.mode);
    try {
      fs.fchmodSync(fd, before.mode);
      fs.writeFileSync(fd, xml, 'utf8');
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    if (readCustomBlockFile(target).revision !== expected) throw conflict(target);
    if (expected === null) {
      try { fs.linkSync(temporary, target); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw conflict(target);
        throw error;
      }
    } else fs.renameSync(temporary, target);
    return hash(xml);
  } finally { fs.rmSync(lock, { recursive: true, force: true }); }
}
