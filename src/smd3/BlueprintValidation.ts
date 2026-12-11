/** @fileoverview Cross-resource checks for a blueprint's stored grids, counts and references. */
import path from 'node:path';
import { boundedInteger, DecodeError } from '../core/DecodeError.js';
import type { BlockConfig } from '../config/BlockConfig.js';
import type { BlockPosition } from '../objects/ElementPosition.js';
import type { BlueprintDocument } from './BlueprintDocument.js';

/** Stable cross-resource diagnostics; unknown blocks remain valid persisted values. */
export interface BlueprintReferenceIssue {
  readonly code: 'header-count' | 'unknown-block' | 'control-source' | 'control-target' | 'docking-target';
  readonly severity: 'warning' | 'error';
  readonly path: string;
  readonly position?: BlockPosition;
  readonly blockType?: number;
  readonly expected?: number;
  readonly actual?: number;
  readonly target?: string;
}

/** Checks a complete document in entity-local coordinates with a bounded diagnostic list. */
export function validateBlueprintReferences(document: BlueprintDocument, options: {
  config?: Pick<BlockConfig, 'getById'>;
  maxIssues?: number;
} = {}): BlueprintReferenceIssue[] {
  const maxIssues = boundedInteger(options.maxIssues ?? 10000, 'maxIssues');
  const issues: BlueprintReferenceIssue[] = [];
  function report(issue: BlueprintReferenceIssue) {
    if (issues.length >= maxIssues) throw new DecodeError('E_LIMIT', 'Blueprint diagnostic budget exceeded', { path: issue.path });
    issues.push(issue);
  }
  for (const node of document.model().nodes()) {
    const { blocks, entity } = node;
    const counts = blocks.countsByType();
    const expected = new Map<number, number>();
    for (const entry of entity.header.blockCountByType) expected.set(entry.type, (expected.get(entry.type) ?? 0) + entry.count);
    for (const type of new Set([...expected.keys(), ...counts.keys()])) {
      const expectedCount = expected.get(type) ?? 0, actual = counts.get(type) ?? 0;
      if (expectedCount !== actual) report({ code: 'header-count', severity: 'error', path: `${node.path}/header.smbph`,
        blockType: type, expected: expectedCount, actual });
      if (actual && options.config && !options.config.getById(type)) {
        report({ code: 'unknown-block', severity: 'warning', path: node.path, blockType: type, actual });
      }
    }
    const logicPath = `${node.path}/logic.smbpl`;
    for (const controller of entity.logic?.controllers ?? []) {
      const source = { x: controller.x, y: controller.y, z: controller.z };
      if (blocks.get(source).isAir) report({ code: 'control-source', severity: 'error', path: logicPath, position: source });
      for (const group of controller.groups) for (const target of group.targets) {
        const actual = blocks.get(target).type;
        if (actual !== group.type || !actual) report({ code: 'control-target', severity: 'error', path: logicPath,
          position: { ...target }, expected: group.type, actual });
      }
    }
    const childNames = new Set(entity.children.map(child => child.name));
    const attachments = entity.meta ? [...entity.meta.dockingEntries, ...entity.meta.railChildren] : [];
    for (const attachment of attachments) {
      const name = path.posix.basename(attachment.name);
      if (!childNames.has(name)) report({ code: 'docking-target', severity: 'error', path: `${node.path}/meta.smbpm`, target: attachment.name });
    }
  }
  return issues;
}
