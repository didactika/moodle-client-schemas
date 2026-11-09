import fs from 'fs/promises';
import path from 'path';
import AstParser from '../../parser/ast-parser';
import { trimPhpFunction } from '../../scanner/scanner';
import { isProgram, extractEntryKey, normalizeRelativePath, getNodeName } from '../../parser/ast-utils';
import { collectArrayVariableEntries } from '../../parser/array-variable-collector';
import {
    Node,
    Function as PhpFunction,
    Entry,
    Block
} from 'php-parser';

/**
 * Checks if a node is an AST function matching target name.
 *
 * @param {Node} child - AST node.
 * @param {string} fnName - Target function name.
 * @returns {boolean} True if matching function.
 */
function isTargetFunction(child: Node, fnName: string): boolean {
    const fn = child as PhpFunction;
    return child.kind === 'function' && getNodeName(fn.name) === fnName;
}

/**
 * Finds a function node by name from program children.
 *
 * @param {Node[]} children - Array of program children.
 * @param {string} fnName - Target function name.
 * @returns {PhpFunction | null} Found function node or null.
 */
function findFunctionNode(children: Node[], fnName: string): PhpFunction | null {
    for (const child of children) {
        if (isTargetFunction(child, fnName)) {
            return child as PhpFunction;
        }
    }
    return null;
}

/**
 * Processes a single entry from $info array and adds to map.
 *
 * @param {Map<string, string>} map - Target map.
 * @param {Entry} entry - Entry node.
 */
function addInfoEntry(map: Map<string, string>, entry: Entry): void {
    const key = extractEntryKey(entry);
    const pathVal = normalizeRelativePath(entry.value);
    if (key && pathVal) {
        map.set(key, pathVal);
    }
}

/**
 * Populates map with the plugin types `get_plugin_types()` puts in `$info`, wherever it builds the
 * array (inside `if (!$info)` up to 2.4, in the `else` of the cache check in 2.5) and with
 * `$info['local']`, which is added after the array. Subplugin types, added in a loop, come from
 * the subcomponent resolver.
 *
 * @param {Map<string, string>} map - Target map.
 * @param {PhpFunction} fnNode - The get_plugin_types function node.
 */
function populateInfoEntries(map: Map<string, string>, fnNode: PhpFunction): void {
    for (const entry of collectArrayVariableEntries(fnNode.body as Block, 'info')) {
        addInfoEntry(map, entry);
    }
}

/**
 * Parses trimmed PHP function source code into an AST root Program node.
 *
 * @param {string} trimmedSource - Sliced PHP source.
 * @returns {unknown} Parsed AST.
 */
function parseTrimmedSnippet(trimmedSource: string): unknown {
    const parser = new AstParser();
    return parser.parse(trimmedSource);
}

import { findFirstFile } from '../../scanner/scanner';

/**
 * Reads source code of legacy moodlelib.php file directly or via dynamic pattern search.
 *
 * @param {string} moodlePath - Path to Moodle repository.
 * @returns {Promise<{ raw: string; filePath: string }>} File content and resolved path.
 */
async function readMoodlelibSource(moodlePath: string): Promise<{ raw: string; filePath: string }> {
    const directPath = path.join(moodlePath, 'lib/moodlelib.php');
    try {
        const raw = await fs.readFile(directPath, 'utf-8');
        return { raw, filePath: directPath };
    } catch {
        const found = await findFirstFile(moodlePath, 'lib/moodlelib.php');
        if (found) {
            const raw = await fs.readFile(found, 'utf-8');
            return { raw, filePath: found };
        }
        throw new Error(`Unable to load legacy moodlelib from ${directPath}`);
    }
}

/**
 * Extracts get_plugin_types function node from parsed program AST.
 *
 * @param {unknown} ast - Program AST.
 * @param {string} filePath - File path context.
 * @returns {PhpFunction} Function node.
 */
function getFunctionNodeFromAst(ast: unknown, filePath: string): PhpFunction {
    if (!isProgram(ast)) {
        throw new Error(`Failed to parse get_plugin_types AST in ${filePath}`);
    }
    const fn = findFunctionNode(ast.children, 'get_plugin_types');
    if (!fn) {
        throw new Error(`Unable to locate get_plugin_types function in moodlelib.php at ${filePath}`);
    }
    return fn;
}

/**
 * Resolves component map from legacy Moodle 2.0 - 2.5 lib/moodlelib.php using textual trimming.
 *
 * Slices the `get_plugin_types()` function block to prevent Node.js memory exhaustion
 * on the 10,000+ line monolith file.
 *
 * @example
 * ```ts
 * const map = await resolveLegacyMoodlelibComponents('/var/www/moodle');
 * map.get('mod');    // 'mod'
 * map.get('report'); // 'admin/report'
 * ```
 *
 * @param {string} moodlePath - Root path of Moodle repository.
 * @returns {Promise<Map<string, string>>} Component to directory mapping.
 */
export async function resolveLegacyMoodlelibComponents(moodlePath: string): Promise<Map<string, string>> {
    const { raw, filePath } = await readMoodlelibSource(moodlePath);

    const trimmed = trimPhpFunction(raw, 'get_plugin_types');
    if (!trimmed) {
        throw new Error(`Unable to locate get_plugin_types function in moodlelib.php at ${filePath}`);
    }

    const ast = parseTrimmedSnippet(trimmed);
    const fnNode = getFunctionNodeFromAst(ast, filePath);

    const map = new Map<string, string>();
    populateInfoEntries(map, fnNode);

    return map;
}
