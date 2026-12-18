/**
 * tsc 只产出 dist/ 下的 js，json 数据不会被复制，这里补一步。
 */
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(resolve(root, 'dist/data'), { recursive: true });
copyFileSync(resolve(root, 'src/data/rag-data.json'), resolve(root, 'dist/data/rag-data.json'));
console.log('[build] copied rag-data.json → dist/data');
