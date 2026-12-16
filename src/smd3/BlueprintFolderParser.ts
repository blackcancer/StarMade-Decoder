/**
 * @fileoverview Blueprint Folder Parser
 *
 * Parses unpacked StarMade blueprint folders and aggregates entity, segment, and header metadata.
 *
 * @author InitSysRev
 * @version 1.0.0
 */

/**
 * BlueprintFolderParser — parser for folder-based StarMade blueprints.
 *
 * A folder blueprint has the same structure as an extracted .sment:
 *   {entityName}/
 *     header.smbph
 *     meta.smbpm
 *     logic.smbpl
 *     modmappings.smbmm
 *     DATA/*.smd3
 *     ATTACHED_N/   (recursive, same files)
 *
 * This reuses SmentParser logic while reading from the filesystem.
 */

import fs from 'fs';
import { DecodeError } from '../core/DecodeError.js';
import { BlueprintReadContext } from './BlueprintReadContext.js';
import type { BlueprintParseOptions } from './BlueprintReadContext.js';
import path from 'path';
import { parseSmd3 } from './Smd3Parser.js';
import { BlueprintArchive, BlueprintEntity, BlueprintHeader, _parseHeaderBuffer } from './SmentParser.js';
import { parseSmbpm } from './SmbpmParser.js';
import type { BlueprintChildOffset, BlueprintMeta } from './SmbpmParser.js';
import { parseSmbpl } from './SmbplParser.js';
import type { BlueprintLogic } from './SmbplParser.js';
import type { SmentEntity } from './SmentParser.js';

/**
 * Parses a StarMade blueprint from a filesystem folder.
 * @param folderPath Absolute path of the blueprint root folder
 */
export function parseBlueprintFolder(folderPath: string, options: BlueprintParseOptions = {}): BlueprintArchive {
  const context = new BlueprintReadContext(options);
  const rootName = path.basename(folderPath);
  const root = _parseEntityFolder(folderPath, rootName, 0, ZERO_OFFSET, ZERO_OFFSET, context);
  return new BlueprintArchive(root, context.diagnostics);
}

/**
 * Parses EntityFolder for StarMade blueprint and segment file parsing.
 *
 * @param folderPath - Input value for the _parseEntityFolder operation.
 * @param name - Input value for the _parseEntityFolder operation.
 * @param depth - Input value for the _parseEntityFolder operation.
 * @param offset - Input value for the _parseEntityFolder operation.
 * @param worldOffset - Input value for the _parseEntityFolder operation.
 * @param context - Shared read budget and options.
 * @param relative - Logical path from the blueprint root.
 * @returns The computed StarMade-Decoder value.
 */
function _parseEntityFolder(
  folderPath: string,
  name: string,
  depth: number,
  offset: BlueprintChildOffset,
  worldOffset: BlueprintChildOffset,
  context: BlueprintReadContext, relative = name
): BlueprintEntity {
  context.enterEntity(depth);
  if (fs.lstatSync(folderPath).isSymbolicLink()) throw new DecodeError('E_FORMAT', 'Blueprint directory symlinks are not followed');
  // Header
  const headerPath = path.join(folderPath, 'header.smbph');
  const header = context.attempt(headerPath, () => _parseHeaderBuffer(readBoundedFile(headerPath, context)), _emptyHeader());
  const metaPath = path.join(folderPath, 'meta.smbpm');
  const logicPath = path.join(folderPath, 'logic.smbpl');
  const meta = context.attempt(metaPath, () => _readMeta(metaPath, context), null);
  const logic = context.attempt(logicPath, () => _readLogic(logicPath, context), null);

  // Include legacy resources so unsupported data cannot be silently discarded.
  const segments: ReturnType<typeof parseSmd3>[] = [];
  const dataDir = path.join(folderPath, 'DATA');
  if (fs.existsSync(dataDir)) {
    if (fs.lstatSync(dataDir).isSymbolicLink()) throw new DecodeError('E_FORMAT', 'DATA directory symlinks are not followed');
    for (const f of fs.readdirSync(dataDir).filter(n => /\.smd[0-3]$/.test(n)).sort()) {
      const filePath = path.join(dataDir, f);
      const file = context.attempt(filePath, () => {
        if (!f.endsWith('.smd3')) {
          context.chargeFile();
          throw new DecodeError('E_UNSUPPORTED', 'Unsupported legacy segment resource; explicit migration is required');
        }
        return context.readSegments(readBoundedFile(filePath, context), filePath, `${relative}/DATA/${f}`);
      }, null);
      if (file) segments.push(file);
    }
  }

  // ATTACHED_N children
  const children: SmentEntity[] = [];
  {
    const childOffsets = _readChildOffsets(meta);
    const childNames = fs.readdirSync(folderPath)
      .filter(n => /^ATTACHED_\d+$/.test(n) && (fs.lstatSync(path.join(folderPath, n)).isDirectory() || fs.lstatSync(path.join(folderPath, n)).isSymbolicLink()))
      .sort((a, b) => {
        const na = parseInt(a.replace('ATTACHED_', ''));
        const nb = parseInt(b.replace('ATTACHED_', ''));
        return na - nb;
      });
    for (const childName of childNames) {
      const childOffset = childOffsets.get(childName) ?? ZERO_OFFSET;
      children.push(_parseEntityFolder(
        path.join(folderPath, childName),
        childName,
        depth + 1,
        childOffset,
        _addOffset(worldOffset, childOffset),
        context, `${relative}/${childName}`
      ));
    }
  }

  return new BlueprintEntity({ name, header, offset, worldOffset, meta, logic, segments, children });
}

/**
 * Handles the emptyHeader operation used by StarMade blueprint and segment file parsing.
 *
 * @returns The computed StarMade-Decoder value.
 */
function _emptyHeader(): BlueprintHeader {
  return new BlueprintHeader({
    headerVersion: -1,
    entityType: 'UNKNOWN',
    boundingBox: { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 },
    blockCountByType: [],
    totalBlockCount: 0,
  });
}

/**
 * Defines ZERO_OFFSET for StarMade blueprint and segment file parsing.
 */
const ZERO_OFFSET: BlueprintChildOffset = Object.freeze({ x: 0, y: 0, z: 0 });

/**
 * Reads Meta from the StarMade binary representation.
 *
 * @param metaPath - Input value for the _readMeta operation.
 * @returns The computed StarMade-Decoder value.
 */
function _readMeta(metaPath: string, context: BlueprintReadContext): BlueprintMeta | null {
  if (!fs.existsSync(metaPath)) {
    return null;
  }

  return parseSmbpm(readBoundedFile(metaPath, context), context.tagOptions);
}

/**
 * Reads Logic from the StarMade binary representation.
 *
 * @param logicPath - Input value for the _readLogic operation.
 * @returns The computed StarMade-Decoder value.
 */
function _readLogic(logicPath: string, context: BlueprintReadContext): BlueprintLogic | null {
  if (!fs.existsSync(logicPath)) {
    return null;
  }

  return parseSmbpl(readBoundedFile(logicPath, context));
}

/**
 * Reads ChildOffsets from the StarMade binary representation.
 *
 * @param meta - Input value for the _readChildOffsets operation.
 * @returns The computed StarMade-Decoder value.
 */
function _readChildOffsets(meta: BlueprintMeta | null): Map<string, BlueprintChildOffset> {
  const offsets = new Map<string, BlueprintChildOffset>();

  if (!meta) {
    return offsets;
  }

  for (const transform of meta.childTransforms) {
    offsets.set(_basenameBlueprintEntityName(transform.name), transform.offset);
  }

  return offsets;
}

/**
 * Handles the basenameBlueprintEntityName operation used by StarMade blueprint and segment file parsing.
 *
 * @param name - Input value for the _basenameBlueprintEntityName operation.
 * @returns The computed StarMade-Decoder value.
 */
function _basenameBlueprintEntityName(name: string): string {
  return name.split('/').filter(Boolean).slice(-1)[0] ?? name;
}

/**
 * Handles the addOffset operation used by StarMade blueprint and segment file parsing.
 *
 * @param left - Input value for the _addOffset operation.
 * @param right - Input value for the _addOffset operation.
 * @returns The computed StarMade-Decoder value.
 */
function _addOffset(left: BlueprintChildOffset, right: BlueprintChildOffset): BlueprintChildOffset {
  return {
    x: left.x + right.x,
    y: left.y + right.y,
    z: left.z + right.z,
  };
}

/**
 * Reads a regular file after charging its size to the shared operation budget.
 * @param filePath - Exact filesystem path.
 * @param context - Shared byte/depth/block budget.
 * @returns File bytes.
 * @throws {DecodeError} For symlinks, non-regular files, changing sizes or budget exhaustion.
 */
function readBoundedFile(filePath: string, context: BlueprintReadContext): Buffer {
  context.chargeFile();
  const initial = fs.lstatSync(filePath);
  if (!initial.isFile() || initial.isSymbolicLink()) throw new DecodeError('E_FORMAT', 'Expected a regular blueprint file', { path: filePath });
  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.ino !== initial.ino || stat.dev !== initial.dev) throw new DecodeError('E_IO', 'Blueprint file changed before reading');
    context.chargeBytes(stat.size);
    const data = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < data.length) {
      const count = fs.readSync(fd, data, offset, data.length - offset, null);
      if (count === 0) throw new DecodeError('E_IO', 'Blueprint file was truncated while being read');
      offset += count;
    }
    const extra = Buffer.alloc(1), after = fs.fstatSync(fd);
    if (fs.readSync(fd, extra, 0, 1, null) !== 0 || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) {
      throw new DecodeError('E_IO', 'Blueprint file changed while being read', { path: filePath });
    }
    return data;
  } finally { fs.closeSync(fd); }
}
