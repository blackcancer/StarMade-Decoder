/** @fileoverview Builds the optional Linux Node-API liblz4 bridge. */
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
mkdirSync(new URL('../dist/native/', import.meta.url), { recursive: true });
execFileSync(process.env.CC ?? 'cc', ['-O3', '-Wall', '-Wextra', '-shared', '-fPIC',
  `-I${process.env.NODE_INCLUDE_DIR ?? '/usr/include/node'}`, 'native/smd3-lz4.c',
  '-Wl,-l:liblz4.so.1', '-o', 'dist/native/smd3-lz4.node'], { cwd: root, stdio: 'inherit' });
