import fs from 'fs';
import path from 'path';

/**
 * Searches candidate locations and returns the first existing path.
 *
 * @param {string[]} candidates - Array of possible filesystem paths.
 * @returns {string | null} First existing path or null.
 */
function findExistingPath(candidates: string[]): string | null {
    for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
            return candidate;
        }
    }
    return null;
}

/**
 * Lists the locations where a PHP adapter script may live across source and dist builds.
 *
 * @param {string} scriptName - Script file name inside src/php-adapter.
 * @returns {string[]} Candidate absolute paths, in search order.
 */
function adapterScriptCandidates(scriptName: string): string[] {
    return [
        path.resolve(__dirname, '../src/php-adapter', scriptName),
        path.resolve(__dirname, '../../php-adapter', scriptName),
        path.resolve(__dirname, './src/php-adapter', scriptName),
        path.resolve(__dirname, 'php-adapter', scriptName)
    ];
}

/**
 * Resolves the absolute path of a PHP adapter script across source and dist builds.
 *
 * @example
 * ```ts
 * resolveAdapterScript('batch-cli-executor.php');
 * ```
 *
 * @param {string} scriptName - Script file name inside src/php-adapter.
 * @returns {string} Absolute path to the script.
 */
export function resolveAdapterScript(scriptName: string): string {
    const candidates = adapterScriptCandidates(scriptName);
    return findExistingPath(candidates) ?? candidates[0];
}

/**
 * Describes the entry scripts of the PHP adapter that cannot be found, with every location
 * searched, so a package installed without its php-adapter folder (e.g. a bundler that copies
 * only the compiled JavaScript) fails once instead of once per service.
 *
 * @example
 * ```ts
 * findMissingAdapterScripts(); // [] when the package is complete
 * ```
 *
 * @returns {string[]} One description per missing script; empty when all exist.
 */
export function findMissingAdapterScripts(): string[] {
    return ['batch-cli-executor.php', 'cli-executor.php']
        .filter((scriptName) => findExistingPath(adapterScriptCandidates(scriptName)) === null)
        .map((scriptName) => `${scriptName} (searched: ${adapterScriptCandidates(scriptName).join(', ')})`);
}
