#!/usr/bin/env node
import { runDecoderCli } from '../dist/sdk/Cli.js';

process.exitCode = runDecoderCli(process.argv.slice(2), line => process.stdout.write(line + '\n'));
