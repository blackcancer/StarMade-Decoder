/** @fileoverview Read-only inspection, validation, diff and roundtrip commands. */
import { DecodeError, decodeDiagnostic } from '../core/DecodeError.js';
import { toObject } from '../core/TagSerializer.js';
import { TagDocument } from '../core/TagParser.js';
import { BlueprintDocument } from '../smd3/BlueprintDocument.js';
import { Smd3Document } from '../smd3/Smd3Document.js';
import { SkinDocument } from '../skin/SkinDocument.js';
import { ServerConfig } from '../config/ServerConfig.js';
import { BlockConfig } from '../config/BlockConfig.js';
import { validateBlueprintReferences } from '../smd3/BlueprintValidation.js';
import { openDocument, readDocumentBytes, type DocumentFormat } from './Documents.js';
import { documentRevision } from './Patches.js';

/** Stable synopsis for help and usage errors. */
const HELP = 'Usage: starmade-decoder <inspect|validate|diff|roundtrip> <file> [other-file] [--format <format>]';

/** Executes commands without global process state, for embedding and testing. */
export function runDecoderCli(args: readonly string[], output: (text: string) => void): number {
  const respond = (value: unknown) => output(JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item));
  const [command, ...input] = args;
  let validatingArguments = true;
  try {
    if (command === '--help') { respond({ usage: HELP }); return 0; }
    if (!['inspect', 'validate', 'diff', 'roundtrip'].includes(command)) throw new DecodeError('E_RANGE', HELP);
    let format: DocumentFormat | undefined;
    const files: string[] = [];
    for (let index = 0; index < input.length; index++) {
      const value = input[index];
      if (value === '--format') {
        if (format || !input[index + 1] || input[index + 1].startsWith('--')) throw new DecodeError('E_RANGE', HELP);
        format = input[++index] as DocumentFormat;
      } else if (value.startsWith('--')) throw new DecodeError('E_RANGE', HELP);
      else files.push(value);
    }
    if (files.length !== (command === 'diff' ? 2 : 1)) throw new DecodeError('E_RANGE', HELP);
    validatingArguments = false;
    const opened = openDocument(files[0], { format });
    const { document } = opened;
    if (command === 'validate') {
      const diagnostics = document instanceof BlueprintDocument ? validateBlueprintReferences(document) : [];
      const ok = !diagnostics.some(issue => issue.severity === 'error');
      respond({ format: opened.format, ok, diagnostics });
      return ok ? 0 : 1;
    }
    if (command === 'inspect') {
      let detail: unknown;
      if (document instanceof TagDocument) detail = { version: document.version, compressed: document.compressed, root: toObject(document.root) };
      else if (document instanceof BlueprintDocument) detail = document.model().nodes()
        .map(node => ({ path: node.path, parentPath: node.parentPath, blocks: node.blocks.blockCount, header: node.entity.header }));
      else if (document instanceof Smd3Document) detail = { slots: document.file.usedSlots, segments: document.file.segments.length };
      else if (document instanceof SkinDocument) detail = { files: [...document.files.keys()] };
      else if (document instanceof ServerConfig) detail = Object.fromEntries(document.entries());
      else if (document instanceof BlockConfig) detail = { blocks: document.size };
      else detail = document;
      respond({ format: opened.format, detail });
      return 0;
    }
    if (opened.format === 'blueprint-folder') throw new DecodeError('E_UNSUPPORTED', 'Byte comparison requires regular files');
    const original = readDocumentBytes(files[0], 256 * 1024 * 1024);
    const candidate = command === 'diff' ? readDocumentBytes(files[1], 256 * 1024 * 1024) : opened.toBuffer();
    let firstDifference = 0;
    while (firstDifference < Math.min(original.length, candidate.length) && original[firstDifference] === candidate[firstDifference]) firstDifference++;
    const equal = firstDifference === original.length && original.length === candidate.length;
    respond({ format: opened.format, equal, firstDifference: equal ? null : firstDifference,
      before: { bytes: original.length, revision: documentRevision(original) },
      after: { bytes: candidate.length, revision: documentRevision(candidate) } });
    return equal ? 0 : 1;
  } catch (error) {
    const diagnostic = decodeDiagnostic(error, {}, 'E_IO');
    respond({ diagnostic });
    return validatingArguments ? 2 : 1;
  }
}
