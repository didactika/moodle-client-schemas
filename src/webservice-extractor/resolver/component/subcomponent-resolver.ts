import fs from 'fs/promises';
import path from 'path';
import { Node } from 'php-parser';
import { MoodleSubpluginsJson } from '../../interfaces/component-resolver.interfaces';
import { getAst } from '../../cache/ast-manager';
import { extractEntryKey, extractFieldValue } from '../../parser/ast-utils';
import { collectArrayVariableEntries } from '../../parser/array-variable-collector';

/**
 * Safely parses raw JSON content from a subplugins.json file.
 *
 * @example
 * ```ts
 * parseSubpluginsJson('{"plugintypes": {"tiny": "lib/editor/tiny/plugins"}}');
 * ```
 *
 * @param {string} raw - JSON file content string.
 * @returns {MoodleSubpluginsJson | null} Parsed object or null if invalid.
 */
function parseSubpluginsJson(raw: string): MoodleSubpluginsJson | null {
    try {
        return JSON.parse(raw) as MoodleSubpluginsJson;
    } catch {
        return null;
    }
}

/**
 * Reads and parses a subplugins.json file from disk.
 *
 * @example
 * ```ts
 * await readSubpluginsFile('/path/to/mod/quiz/db/subplugins.json');
 * ```
 *
 * @param {string} filePath - Absolute path to subplugins.json.
 * @returns {Promise<MoodleSubpluginsJson | null>} Parsed contents or null.
 */
async function readSubpluginsFile(filePath: string): Promise<MoodleSubpluginsJson | null> {
    try {
        const content = await fs.readFile(filePath, 'utf-8');
        return parseSubpluginsJson(content);
    } catch {
        return null;
    }
}

/**
 * Directory of the plugin that owns a db/subplugins.* file, relative to the Moodle root and with forward slashes.
 *
 * @example
 * ```ts
 * ownerPluginDir('/var/www/moodle/mod/assign/db/subplugins.json', '/var/www/moodle'); // 'mod/assign'
 * ```
 *
 * @param {string} filePath - Path to the subplugins file.
 * @param {string} moodlePath - Root path of Moodle repository.
 * @returns {string} Owner plugin directory.
 */
function ownerPluginDir(filePath: string, moodlePath: string): string {
    const pluginDir = path.dirname(path.dirname(path.resolve(moodlePath, filePath)));
    return path.relative(moodlePath, pluginDir).split(path.sep).join('/');
}

/**
 * Prefixes the directories of `subplugintypes`, which are relative to the plugin, with the plugin directory.
 *
 * @param {Record<string, string>} subplugintypes - Subplugin type to directory inside the plugin.
 * @param {string} pluginDir - Owner plugin directory.
 * @returns {Record<string, string>} Subplugin type to directory relative to the Moodle root.
 */
function underPluginDir(subplugintypes: Record<string, string>, pluginDir: string): Record<string, string> {
    const dirs: Record<string, string> = {};
    for (const [type, dir] of Object.entries(subplugintypes)) {
        dirs[type] = `${pluginDir}/${dir}`;
    }
    return dirs;
}

/**
 * Selects the subplugin directories of a subplugins.json. `plugintypes` is the key every Moodle that reads the file
 * understands, and Moodle 5.x warns when it differs from `subplugintypes`; a file with only `subplugintypes`
 * (relative to the plugin) is read from that key.
 *
 * @param {MoodleSubpluginsJson} data - Parsed subplugins.json.
 * @param {string} pluginDir - Owner plugin directory.
 * @returns {Record<string, string>} Subplugin type to directory.
 */
function declaredSubpluginDirs(data: MoodleSubpluginsJson, pluginDir: string): Record<string, string> {
    if (data.plugintypes) {
        return data.plugintypes;
    }
    return underPluginDir(data.subplugintypes ?? {}, pluginDir);
}

/**
 * Populates key-value entries into plugintypes map.
 *
 * @param {Map<string, string>} plugintypes - Target map.
 * @param {Record<string, string>} entries - Key-value pair entries.
 */
function populateSubpluginEntries(
    plugintypes: Map<string, string>,
    entries: Record<string, string>
): void {
    for (const [type, dir] of Object.entries(entries)) {
        plugintypes.set(type, String(dir));
    }
}

/**
 * Sets a single subplugin entry if its value is valid.
 *
 * @example
 * ```ts
 * setSubpluginEntry(map, 'quizaccess', node);
 * ```
 *
 * @param {Map<string, string>} map - Target map.
 * @param {string} key - Subplugin key.
 * @param {Node} valueNode - AST value node.
 */
function setSubpluginEntry(map: Map<string, string>, key: string, valueNode: Node): void {
    const val = extractFieldValue(valueNode);
    if (val) {
        map.set(key, val);
    }
}

/**
 * Parses modern subplugins.json file and returns its declared plugintypes.
 *
 * @example
 * ```ts
 * const map = await resolveJsonSubplugins('/var/www/moodle/lib/editor/tiny/db/subplugins.json', '/var/www/moodle');
 * map.get('tiny'); // 'lib/editor/tiny/plugins'
 * ```
 *
 * @param {string} filePath - Absolute path to subplugins.json.
 * @param {string} moodlePath - Root path of Moodle repository.
 * @returns {Promise<Map<string, string>>} Extracted plugintypes map.
 */
export async function resolveJsonSubplugins(filePath: string, moodlePath: string): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const data = await readSubpluginsFile(filePath);
    if (data) {
        populateSubpluginEntries(map, declaredSubpluginDirs(data, ownerPluginDir(filePath, moodlePath)));
    }
    return map;
}

/**
 * Parses legacy subplugins.php file using cached AST and returns its declared plugintypes. `$subplugins` is
 * followed like `$functions`; a file that computes it (e.g. by loading subplugins.json) yields nothing.
 *
 * @example
 * ```ts
 * const map = await resolveAstSubplugins('mod/quiz/db/subplugins.php', '/var/www/moodle');
 * map.get('quizaccess'); // 'mod/quiz/accessrule'
 * ```
 *
 * @param {string} filePath - Path to subplugins.php, absolute or relative to the Moodle root.
 * @param {string} moodlePath - Root path of Moodle repository.
 * @returns {Promise<Map<string, string>>} Extracted plugintypes map.
 */
export async function resolveAstSubplugins(
    filePath: string,
    moodlePath: string
): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const ast = await getAst(filePath, moodlePath).catch(() => null);
    for (const entry of collectArrayVariableEntries(ast as Node, 'subplugins')) {
        setSubpluginEntry(map, extractEntryKey(entry) as string, entry.value);
    }
    return map;
}

/**
 * Merges source map entries into target map.
 *
 * @example
 * ```ts
 * mergeSubpluginMaps(target, source);
 * ```
 *
 * @param {Map<string, string>} target - Destination map.
 * @param {Map<string, string>} source - Source map to copy from.
 */
function mergeSubpluginMaps(target: Map<string, string>, source: Map<string, string>): void {
    for (const [key, val] of source.entries()) {
        target.set(key, val);
    }
}

/**
 * Checks whether a subplugins file is the JSON format.
 *
 * @param {string} filePath - Path to a db/subplugins.* file.
 * @returns {boolean} True for subplugins.json.
 */
function isJsonFile(filePath: string): boolean {
    return filePath.endsWith('.json');
}

/**
 * Checks whether a subplugins file should be the one read for its plugin: the first found, or the JSON file.
 *
 * @param {Map<string, string>} byPlugin - File selected so far for each plugin directory.
 * @param {string} pluginDir - Plugin directory of the file.
 * @param {string} file - Candidate subplugins file.
 * @returns {boolean} True when the file replaces the current selection.
 */
function isPreferredSubpluginFile(byPlugin: Map<string, string>, pluginDir: string, file: string): boolean {
    return !byPlugin.has(pluginDir) || isJsonFile(file);
}

/**
 * Keeps one subplugins file per plugin, the one Moodle reads: subplugins.json, or subplugins.php when the plugin has
 * no JSON file (the only format before Moodle 3.8 and a fallback up to 4.5). Plugins that support Moodle < 3.8 and
 * ship both usually make subplugins.php load the JSON file, so both declare the same types.
 *
 * @param {string[]} subpluginFiles - Discovered db/subplugins.json and db/subplugins.php files.
 * @returns {string[]} One file per plugin.
 */
function selectSubpluginFiles(subpluginFiles: string[]): string[] {
    const byPlugin = new Map<string, string>();
    for (const file of subpluginFiles) {
        const pluginDir = path.dirname(path.dirname(file));
        if (isPreferredSubpluginFile(byPlugin, pluginDir, file)) {
            byPlugin.set(pluginDir, file);
        }
    }
    return [...byPlugin.values()];
}

/**
 * Reads the subplugin types of one db/subplugins.json or db/subplugins.php file.
 *
 * @param {string} filePath - Path to the subplugins file.
 * @param {string} moodlePath - Root path of Moodle repository.
 * @returns {Promise<Map<string, string>>} Declared plugintypes map.
 */
function resolveSubpluginFile(filePath: string, moodlePath: string): Promise<Map<string, string>> {
    return isJsonFile(filePath)
        ? resolveJsonSubplugins(filePath, moodlePath)
        : resolveAstSubplugins(filePath, moodlePath);
}

/**
 * Aggregates all provided subplugin file definitions into a combined plugintypes map.
 *
 * @example
 * ```ts
 * const map = await resolveAllSubplugins('/var/www/moodle', [
 *     '/var/www/moodle/lib/editor/tiny/db/subplugins.json',
 *     '/var/www/moodle/mod/quiz/db/subplugins.php'
 * ]);
 * ```
 *
 * @param {string} moodlePath - Root path of Moodle repository.
 * @param {string[]} subpluginFiles - Array of discovered db/subplugins.json and db/subplugins.php files.
 * @returns {Promise<Map<string, string>>} Combined plugintypes map.
 */
export async function resolveAllSubplugins(
    moodlePath: string,
    subpluginFiles: string[] = []
): Promise<Map<string, string>> {
    const combined = new Map<string, string>();
    for (const file of selectSubpluginFiles(subpluginFiles)) {
        const subMap = await resolveSubpluginFile(file, moodlePath);
        mergeSubpluginMaps(combined, subMap);
    }
    return combined;
}
