import path from 'path';
import { StrategyConfig, ComponentMapRegistry } from '../interfaces/component-resolver.interfaces';
import { resolveVersion } from './version-resolver';
import { isVersionGreaterOrEqual, isValidVersionString } from '../utils/version-utils';
import { resolveJsonComponents } from './component/json-component-resolver';
import { resolveClassComponents } from './component/class-component-resolver';
import { resolveLegacyMoodlelibComponents } from './component/legacy-moodlelib-resolver';
import { resolveJsonSubsystems, resolveClassSubsystems, resolveLegacySubsystems } from './component/subsystem-resolver';
import { resolveAllSubplugins } from './component/subcomponent-resolver';
import { findFiles, DEFAULT_IGNORED_DIRS } from '../scanner/scanner';

/** Component registries keyed by Moodle root path: two checkouts of the same release may ship different plugins. */
const componentCache = new Map<string, ComponentMapRegistry>();
const inFlightComponentMap = new Map<string, Promise<ComponentMapRegistry>>();

/**
 * Clears the cached component maps in memory (optionally for a specific Moodle root).
 *
 * @example
 * ```ts
 * clearComponentCache('/var/www/moodle');
 * clearComponentCache();
 * ```
 *
 * @param {string} [moodlePath] - Optional Moodle root to invalidate. If omitted, clears every root.
 */
export function clearComponentCache(moodlePath?: string): void {
    if (moodlePath) {
        componentCache.delete(moodlePath);
        return;
    }
    componentCache.clear();
    inFlightComponentMap.clear();
}

/**
 * Validates version format.
 *
 * @param {string} version - Moodle version string.
 * @throws {Error} When version format is invalid.
 */
function validateVersion(version: string): void {
    if (!isValidVersionString(version)) {
        throw new Error(`Invalid version format: "${version}"`);
    }
}

/**
 * Determines the target file and parsing requirements based on Moodle version boundaries.
 *
 * @example
 * ```ts
 * determineStrategy('4.5.0');  // { target: 'lib/components.json', requiresTrimming: false, type: 'json' }
 * determineStrategy('3.5.0');  // { target: 'lib/classes/component.php', requiresTrimming: false, type: 'ast' }
 * determineStrategy('2.2.0');  // { target: 'lib/moodlelib.php', requiresTrimming: true, type: 'trimmed-ast' }
 * ```
 *
 * @param {string} version - Semantic version string.
 * @returns {StrategyConfig} Strategy configuration for the specified version.
 * @throws {Error} If version format is invalid or earlier than Moodle 2.0.
 */
export function determineStrategy(version: string): StrategyConfig {
    validateVersion(version);

    if (isVersionGreaterOrEqual(version, '3.8')) {
        return {
            target: 'lib/components.json',
            requiresTrimming: false,
            type: 'json'
        };
    }

    if (isVersionGreaterOrEqual(version, '2.6')) {
        return {
            target: 'lib/classes/component.php',
            requiresTrimming: false,
            type: 'ast'
        };
    }

    return {
        target: 'lib/moodlelib.php',
        requiresTrimming: true,
        type: 'trimmed-ast'
    };
}

/**
 * Dispatches plugintype resolution to the concrete strategy implementation.
 *
 * @param {StrategyConfig} strategy - Configured strategy.
 * @param {string} moodlePath - Root path of Moodle repository.
 * @returns {Promise<Map<string, string>>} Resolved plugintypes map.
 */
async function dispatchPlugintypesResolution(
    strategy: StrategyConfig,
    moodlePath: string
): Promise<Map<string, string>> {
    if (strategy.type === 'json') {
        return resolveJsonComponents(moodlePath);
    }
    if (strategy.type === 'ast') {
        return resolveClassComponents(moodlePath);
    }
    return resolveLegacyMoodlelibComponents(moodlePath);
}

/**
 * Dispatches subsystem resolution based on configured strategy.
 *
 * @param {StrategyConfig} strategy - Configured strategy.
 * @param {string} moodlePath - Root path of Moodle repository.
 * @returns {Promise<Map<string, string>>} Resolved subsystems map.
 */
async function dispatchSubsystemsResolution(
    strategy: StrategyConfig,
    moodlePath: string
): Promise<Map<string, string>> {
    if (strategy.type === 'json') {
        return resolveJsonSubsystems(moodlePath);
    }
    if (strategy.type === 'ast') {
        return resolveClassSubsystems(moodlePath);
    }
    return resolveLegacySubsystems();
}

/**
 * Merges discovered subplugins into plugintypes map.
 *
 * @param {Map<string, string>} plugintypes - Target map.
 * @param {Map<string, string>} subMap - Subplugin map to copy.
 */
function mergeDiscoveredSubplugins(
    plugintypes: Map<string, string>,
    subMap: Map<string, string>
): void {
    for (const [key, val] of subMap.entries()) {
        plugintypes.set(key, val);
    }
}

/**
 * Enriches plugintypes map with subplugin branches discovered via Scanner. Every Moodle version declares them in
 * the plugins themselves (db/subplugins.php before 3.8, db/subplugins.json since), never in the core lists.
 *
 * @param {Map<string, string>} plugintypes - Target map to enrich.
 * @param {string} moodlePath - Root path of Moodle repository.
 */
async function enrichWithSubplugins(
    plugintypes: Map<string, string>,
    moodlePath: string
): Promise<void> {
    const subFiles = await findFiles(
        moodlePath,
        // A single pattern covers every depth ('*' spans path separators); stacking deeper variants
        // only multiplied regex backtracking on every scanned path.
        ['*/db/subplugins.json', '*/db/subplugins.php'],
        DEFAULT_IGNORED_DIRS
    );
    const subMap = await resolveAllSubplugins(moodlePath, subFiles);
    mergeDiscoveredSubplugins(plugintypes, subMap);
}

/**
 * Resolves component registry internally and caches it by Moodle root path.
 *
 * @param {string} moodlePath - Root path of Moodle repository.
 * @returns {Promise<ComponentMapRegistry>} Populated component registry.
 */
async function buildComponentRegistry(moodlePath: string): Promise<ComponentMapRegistry> {
    const cached = componentCache.get(moodlePath);
    if (cached) {
        return cached;
    }

    const version = await resolveVersion(moodlePath);
    const strategy = determineStrategy(version);
    const plugintypes = await dispatchPlugintypesResolution(strategy, moodlePath);
    await enrichWithSubplugins(plugintypes, moodlePath);
    const subsystems = await dispatchSubsystemsResolution(strategy, moodlePath);

    const registry: ComponentMapRegistry = { plugintypes, subsystems };
    componentCache.set(moodlePath, registry);
    return registry;
}

/**
 * Resolves physical base directory paths for Moodle components across any Moodle version (>= 2.0).
 *
 * Automatically detects version, delegates to dedicated strategy handlers,
 * aggregates subsystems and plugintypes into a segregated registry, and caches it per Moodle root.
 *
 * @example
 * ```ts
 * const registry = await resolverComponent('/var/www/moodle');
 * registry.plugintypes.get('mod');  // 'mod'
 * registry.subsystems.get('group'); // 'group'
 * ```
 *
 * @param {string} moodlePath - Root path of the Moodle repository.
 * @returns {Promise<ComponentMapRegistry>} Segregated registry containing plugintypes and subsystems.
 */
export async function resolverComponent(moodlePath: string): Promise<ComponentMapRegistry> {
    const inFlight = inFlightComponentMap.get(moodlePath);
    if (inFlight) {
        return inFlight;
    }
    const task = buildComponentRegistry(moodlePath).finally(() => {
        inFlightComponentMap.delete(moodlePath);
    });
    inFlightComponentMap.set(moodlePath, task);
    return task;
}

/**
 * Writes a relative path the way it is relative to $CFG->dirroot: with forward slashes and without
 * the public/ folder of Moodle 5.1+. Plugin types from lib/components.json carry public/, but
 * subplugin types are declared relative to dirroot, which in 5.1+ already is public/.
 *
 * @param {string} relPath - Path relative to the Moodle root.
 * @returns {string} Path relative to dirroot.
 */
function toDirrootPath(relPath: string): string {
    return relPath.split(path.sep).join('/').replace(/\\/g, '/').replace(/^public\//, '');
}

/**
 * Finds the plugin type whose directory is the given one.
 *
 * @param {Map<string, string>} plugintypes - Plugin type directories.
 * @param {string} dir - Directory relative to the Moodle root.
 * @returns {string | undefined} Plugin type, or undefined when no type lives there.
 */
function findPluginTypeOfDir(plugintypes: Map<string, string>, dir: string): string | undefined {
    for (const [type, typeDir] of plugintypes) {
        if (toDirrootPath(typeDir) === dir) {
            return type;
        }
    }
    return undefined;
}

/**
 * Resolves the Frankenstyle component that declares the services of a db/services.php, the way
 * Moodle names it from the file's location: `<type>_<name>` for a plugin folder, and 'core'
 * for lib/db/services.php or any folder that is not a plugin.
 *
 * @example
 * ```ts
 * resolveServicesComponent('/var/www/moodle/admin/tool/admin_presets/db/services.php', '/var/www/moodle', registry);
 * // 'tool_admin_presets'
 * ```
 *
 * @param {string} servicesFile - Path of the db/services.php.
 * @param {string} moodlePath - Root path of the Moodle repository.
 * @param {ComponentMapRegistry} registry - Component registry of that Moodle.
 * @returns {string} Component name.
 */
export function resolveServicesComponent(servicesFile: string, moodlePath: string, registry: ComponentMapRegistry): string {
    const pluginDir = toDirrootPath(path.relative(moodlePath, path.dirname(path.dirname(servicesFile))));
    const type = findPluginTypeOfDir(registry.plugintypes, path.posix.dirname(pluginDir));
    return type ? `${type}_${path.posix.basename(pluginDir)}` : 'core';
}
