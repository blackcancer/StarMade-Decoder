/** @fileoverview Builds the optional Linux Node-API liblz4 bridge. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const bundledHeaders = resolve(dirname(process.execPath), '../include/node');
const headers = process.env.NODE_INCLUDE_DIR ??
  (existsSync(join(bundledHeaders, 'node_api.h')) ? bundledHeaders : '/usr/include/node');
mkdirSync(new URL('../dist/native/', import.meta.url), { recursive: true });
execFileSync(process.env.CC ?? 'cc', ['-O3', '-Wall', '-Wextra', '-shared', '-fPIC',
  `-I${headers}`, 'native/smd3-lz4.c',
  '-Wl,-l:liblz4.so.1', '-o', 'dist/native/smd3-lz4.node'], { cwd: root, stdio: 'inherit' });
