import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// ZIP epoch: 1980-01-01T00:00:00Z. VSCE only sorts entries and pins mtimes
// when SOURCE_DATE_EPOCH is set, so package bytes vary run to run otherwise.
export const SOURCE_DATE_EPOCH = '315532800';

export function packageEnvironment(env = process.env) {
  return { ...env, SOURCE_DATE_EPOCH };
}

export function packageArguments(args) {
  return ['package', '--no-dependencies', ...args];
}

export function runPackage(args, env = process.env) {
  const vsce = new URL('../node_modules/@vscode/vsce/vsce', import.meta.url);
  return spawnSync(process.execPath, [vsce.pathname, ...packageArguments(args)], {
    stdio: 'inherit',
    env: packageEnvironment(env),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = runPackage(process.argv.slice(2));
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}
