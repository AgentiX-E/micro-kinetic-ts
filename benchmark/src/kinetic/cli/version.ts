/**
 * The CLI's version, read from the package that declares the command.
 *
 * `program.version('0.0.1')` was hardcoded: the published manifest said `0.2.0` while
 * `--version` answered `0.0.1`, so a bug report quoting the CLI's own version identified
 * nothing. The version is now read from the nearest `package.json` whose `name` matches this
 * package, walking up from this module's own URL — which is correct from `src/` (tests,
 * ts-node) and from `dist/` (the published bundle) without build-time substitution.
 *
 * @module cli/version
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The package whose manifest carries the CLI's version. */
export const CLI_PACKAGE_NAME = '@agentix-e/micro-kinetic';

/** How many directories to walk up before giving up (a monorepo is at most a few deep). */
const MAX_WALK_DEPTH = 8;

/**
 * Resolve the CLI version from the package manifest.
 *
 * No memoisation: the walk touches at most a handful of small files, it happens once per
 * process, and a cache would make this function's result depend on call order in tests.
 *
 * @param moduleUrl - `import.meta.url` of the calling module; injectable for tests.
 * @returns The `version` field of this package's manifest.
 * @throws {Error} When no manifest for {@link CLI_PACKAGE_NAME} can be found.
 */
export function resolveCliVersion(moduleUrl: string = import.meta.url): string {
  let directory = dirname(fileURLToPath(moduleUrl));
  for (let depth = 0; depth < MAX_WALK_DEPTH; depth++) {
    const manifest = join(directory, 'package.json');
    try {
      const parsed = JSON.parse(readFileSync(manifest, 'utf-8')) as {
        name?: unknown;
        version?: unknown;
      };
      if (parsed.name === CLI_PACKAGE_NAME && typeof parsed.version === 'string') {
        return parsed.version;
      }
    } catch {
      // No readable manifest at this level — this is expected while walking up, not an error.
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }

  throw new Error(
    `Unable to locate the ${CLI_PACKAGE_NAME} manifest above ${moduleUrl}; the CLI version is unknown`,
  );
}
