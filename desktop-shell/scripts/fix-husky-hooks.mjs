// 修 husky 钩子在本机 git 环境下无法执行的问题。
//
// 根因（已实测复现）：
//   husky 9 生成的钩子统一用 `#!/usr/bin/env sh`，
//   而本机的 git 是 niugit（2.56.0.windows.4.niugit），它执行 shebang 时
//   对 `env sh` 这种间接解析会失败，报：
//       env: failed to run command '.husky/_/pre-commit': Permission denied
//   换成 `#!/bin/sh` 立刻正常 —— 说明是 env 间接解析的问题，不是权限位、也不是脚本内容。
//
// 拿最小钩子复现过：
//   #!/usr/bin/env sh  → 失败
//   #!/bin/sh          → 成功
//   绝对路径 sh.exe    → 成功
//
// 修法：把 .husky/_/ 下所有钩子的 shebang 改成 `#!/bin/sh`。
// .husky/_/ 被 .husky/_/.gitignore 的 `*` 整体忽略，是纯本机产物，
// 改了不会进仓库、也不影响上游同步；`husky` 重新生成后会覆盖，
// 所以把它挂在 prepare 之后（见 package.json 的 prepare:machine）。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** ESM 里没有 __dirname，用 import.meta.url 推导。 */
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

const FROM = '#!/usr/bin/env sh';
const TO = '#!/bin/sh';

/**
 * 找到仓库根下的 .husky/_。
 *
 * 本脚本在 desktop-shell/ 下执行（npm run fix:hooks），而 husky 装在仓库根，
 * 所以不能直接用相对路径 '.'，否则会误报「不存在」而跳过。
 */
function resolveHooksDir() {
  const candidates = [
    path.resolve(process.cwd(), '.husky', '_'),
    path.resolve(process.cwd(), '..', '.husky', '_'),
    path.resolve(SCRIPT_DIR, '..', '..', '.husky', '_'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

const HOOKS_DIR = resolveHooksDir();
if (HOOKS_DIR === null) {
  console.log('[fix-hooks] 跳过：没找到 .husky/_（可能还没安装 husky）');
  process.exit(0);
}
console.log(`[fix-hooks] 目标目录：${HOOKS_DIR}`);

let changed = 0;
let scanned = 0;
for (const entry of fs.readdirSync(HOOKS_DIR, { withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const file = path.join(HOOKS_DIR, entry.name);
  let content;
  try {
    content = fs.readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  if (!content.startsWith(FROM)) continue;
  scanned += 1;
  fs.writeFileSync(file, TO + content.slice(FROM.length), 'utf8');
  changed += 1;
}

console.log(`[fix-hooks] 扫描 ${scanned} 个 shebang 为 ${FROM} 的钩子，改写 ${changed} 个 → ${TO}`);

// 验证：真的能跑通一个
try {
  const output = execFileSync('git', ['-c', 'core.hooksPath=.husky/_', 'hook', 'run', 'pre-push'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  console.log('[fix-hooks] 自检：git hook run pre-push 成功');
  void output;
} catch (error) {
  const message = error?.stderr?.toString?.() || error?.message || String(error);
  if (/Permission denied|failed to run command/.test(message)) {
    console.error(`[fix-hooks] 自检失败，钩子仍不可执行：${message.trim()}`);
    process.exit(1);
  }
  // 钩子正常执行但脚本本身退出非 0（例如 lint 报错）—— 说明能跑起来，不算失败。
  console.log('[fix-hooks] 自检：钩子已能执行（脚本自身返回非 0，属正常）');
}
