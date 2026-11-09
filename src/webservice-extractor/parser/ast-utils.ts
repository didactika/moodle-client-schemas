import {
    Program,
    Array as PhpArray,
    Entry,
    String as PhpString,
    StaticLookup,
    Name,
    UseGroup,
    UseItem,
    Node,
    PropertyLookup,
    Bin as PhpBin,
    Identifier
} from 'php-parser';

/** Name resolutions PHP applies `use` imports to: unqualified (`Foo`) and qualified (`Foo\Bar`). */
const IMPORTABLE_RESOLUTIONS = new Set(['uqn', 'qn']);

/**
 * Helper to check if an unknown value is a non-null object.
 */
function isNonNullObject(ast: unknown): boolean {
    if (typeof ast !== 'object') {
        return false;
    }
    return ast !== null;
}

/**
 * Helper to check the core structure of a Program AST.
 */
function isProgramStructure(ast: Partial<Program>): boolean {
    if (ast.kind !== 'program') {
        return false;
    }
    return Array.isArray(ast.children);
}

/**
 * Validates whether an unknown AST node is a valid php-parser Program root node.
 *
 * @example
 * ```ts
 * const ast = phpParserEngine.parseCode('<?php $functions = [];', 'services.php');
 * if (isProgram(ast)) {
 *     console.log(ast.children); // TypeScript now safely knows ast is a Program node
 * }
 * ```
 *
 * @param {unknown} ast - Unknown node or structure to check.
 * @returns {ast is Program} True if the node is a Program with a valid children array.
 */
export function isProgram(ast: unknown): ast is Program {
    if (!isNonNullObject(ast)) {
        return false;
    }
    return isProgramStructure(ast as Partial<Program>);
}

/**
 * Helper to read the syntax errors php-parser recovered from while building a Program AST.
 */
function readSyntaxErrors(ast: unknown): Program['errors'] {
    if (!isProgram(ast) || !Array.isArray(ast.errors)) {
        return [];
    }
    return ast.errors;
}

/**
 * Throws the first syntax error found in a parsed file. The parser runs with `suppressErrors`, which
 * records errors in `program.errors` and keeps going, so without this check a broken file silently
 * yields only the declarations parsed before the error.
 *
 * @example
 * ```ts
 * const ast = parser.parse("<?php $functions = ['a' => ['classname' => 'x' 'type' => 'read']];");
 * assertNoSyntaxErrors(ast); // throws "Parse Error : syntax error, unexpected ... on line 1"
 * ```
 *
 * @param {unknown} ast - Parsed AST root node.
 * @throws {Error} With the parser message, which names the line, when the source has a syntax error.
 */
export function assertNoSyntaxErrors(ast: unknown): void {
    const [firstError] = readSyntaxErrors(ast);
    if (firstError) {
        throw new Error(firstError.message);
    }
}

/**
 * Safely verifies if an unknown value is an object containing a 'name' key.
 */
function hasNameProperty(obj: unknown): boolean {
    if (!obj) {
        return false;
    }
    if (typeof obj !== 'object') {
        return false;
    }
    return 'name' in obj;
}

/**
 * Safely extracts the 'name' property from an unknown object.
 */
function extractNameProperty(obj: unknown): string | null {
    if (!hasNameProperty(obj)) {
        return null;
    }
    const nameValue = (obj as { name: unknown }).name;
    if (typeof nameValue !== 'string') {
        return null;
    }
    return nameValue;
}

/**
 * Extracts the class name identifier from the target of a StaticLookup node (::class syntax).
 *
 * @param {Node | string | null | undefined} what - Target lookup expression.
 * @returns {string | null} Extracted class name, or null if unresolvable.
 */
function extractLookupName(what: Node | string | null | undefined): string | null {
    if (!isNonNullObject(what)) {
        return null;
    }
    return extractNameProperty(what);
}

/**
 * Checks whether a StaticLookup reads the `class` constant: `X::class`, in any case like PHP,
 * and not a constant such as `X::NAME`.
 *
 * @param {StaticLookup} lookup - StaticLookup node.
 * @returns {boolean} True for `X::class`.
 */
function isClassConstantLookup(lookup: StaticLookup): boolean {
    return extractNameProperty(lookup.offset)?.toLowerCase() === 'class';
}

/**
 * Applies the `use` imports of a file to a class name, as PHP does for `X::class`: an unqualified
 * (`get_thing`) or qualified (`ext\other`) name whose first segment is imported starts with the
 * imported name instead. Fully qualified names are left as written.
 *
 * @param {string} name - Class name as written.
 * @param {string | undefined} resolution - php-parser name resolution ('uqn', 'qn', 'fqn' or 'rn').
 * @param {Map<string, string>} imports - Imports from {@link collectClassImports}.
 * @returns {string} Resolved class name.
 */
function applyClassImports(name: string, resolution: string | undefined, imports: Map<string, string>): string {
    if (!IMPORTABLE_RESOLUTIONS.has(resolution as string)) {
        return name;
    }
    const [first, ...rest] = name.split('\\');
    const imported = imports.get(first.toLowerCase());
    return imported === undefined ? name : [imported, ...rest].join('\\');
}

/**
 * Resolves the class named by the target of an `X::class` lookup.
 *
 * @param {Node} what - Lookup target.
 * @param {Map<string, string>} imports - Imports from {@link collectClassImports}.
 * @returns {string | null} Class name, or null if unresolvable.
 */
function resolveLookupClass(what: Node, imports: Map<string, string>): string | null {
    const name = extractLookupName(what);
    if (name === null) {
        return null;
    }
    return applyClassImports(name, (what as Name).resolution, imports);
}

/**
 * Helper to handle specific StaticLookup processing.
 */
function handleStaticLookup(node: Node, imports: Map<string, string>): string | null {
    if (node.kind !== 'staticlookup' || !isClassConstantLookup(node as StaticLookup)) {
        return null;
    }
    return resolveLookupClass((node as StaticLookup).what, imports);
}

/**
 * Extracts a string literal value from a String node or resolves a StaticLookup (::class) expression.
 *
 * @example
 * Example 1 - Plain String literal in PHP:
 * ```php
 * 'classname' => 'core_user_external'
 * ```
 * ```ts
 * extractStringLiteral(node) // returns 'core_user_external'
 * ```
 *
 * Example 2 - Modern PHP Class reference (StaticLookup):
 * ```php
 * 'classname' => \mod_forum\external\get_forums::class
 * ```
 * ```ts
 * extractStringLiteral(node) // returns '\mod_forum\external\get_forums'
 * ```
 *
 * Example 3 - Class imported with `use local_forum\external\get_forums;`:
 * ```php
 * 'classname' => get_forums::class
 * ```
 * ```ts
 * extractStringLiteral(node, collectClassImports(ast)) // returns 'local_forum\external\get_forums'
 * ```
 *
 * @param {Node | null | undefined} node - Node to extract string from.
 * @param {Map<string, string>} [imports] - Imports from {@link collectClassImports} to resolve `X::class`.
 * @returns {string | null} String value or null if node is not a recognized string representation.
 */
export function extractStringLiteral(
    node: Node | null | undefined,
    imports: Map<string, string> = new Map()
): string | null {
    return node ? readStringOrClass(node, imports) : null;
}

/**
 * Reads a String node, or the class named by an `X::class` lookup.
 *
 * @param {Node} node - Node to read.
 * @param {Map<string, string>} imports - Imports from {@link collectClassImports}.
 * @returns {string | null} String value, or null for any other node.
 */
function readStringOrClass(node: Node, imports: Map<string, string>): string | null {
    return node.kind === 'string' ? (node as PhpString).value : handleStaticLookup(node, imports);
}

/**
 * Checks whether a `use` statement or item imports classes; `use function` and `use const` do not.
 *
 * @param {string | null} type - php-parser use type: null for classes, 'function' or 'const'.
 * @returns {boolean} True for class imports.
 */
function isClassUse(type: string | null): boolean {
    return !type;
}

/**
 * Builds the fully qualified name of one item of a `use` statement, including the prefix of a
 * group `use a\b\{c, d}`.
 *
 * @param {string | null} prefix - Group prefix, or null.
 * @param {UseItem} item - Use item.
 * @returns {string} Imported name without a leading backslash.
 */
function importedName(prefix: string | null, item: UseItem): string {
    const name = prefix ? `${prefix}\\${item.name}` : item.name;
    return name.replace(/^\\/, '');
}

/**
 * Reads the alias a `use` item is known by: its `as` name, or the last segment of the imported name.
 *
 * @param {UseItem} item - Use item.
 * @param {string} name - Imported name.
 * @returns {string} Alias.
 */
function importAlias(item: UseItem, name: string): string {
    return item.alias?.name ?? name.slice(name.lastIndexOf('\\') + 1);
}

/**
 * Adds one item of a `use` statement to the imports.
 *
 * @param {string | null} prefix - Group prefix, or null.
 * @param {UseItem} item - Use item.
 * @param {Map<string, string>} imports - Imports being collected.
 */
function addUseItem(prefix: string | null, item: UseItem, imports: Map<string, string>): void {
    if (isClassUse(item.type)) {
        const name = importedName(prefix, item);
        imports.set(importAlias(item, name).toLowerCase(), name);
    }
}

/**
 * Adds the class imports of a top-level statement, if it is a `use` statement.
 *
 * @param {Node} statement - Top-level statement.
 * @param {Map<string, string>} imports - Imports being collected.
 */
function addUseGroup(statement: Node, imports: Map<string, string>): void {
    if (statement.kind !== 'usegroup' || !isClassUse((statement as UseGroup).type)) {
        return;
    }
    const group = statement as UseGroup;
    group.items.forEach((item) => addUseItem(group.name, item, imports));
}

/**
 * Collects the class imports (`use` statements) of a file, keyed by lowercase alias because PHP
 * class names are case-insensitive. `use function` and `use const` import no classes.
 *
 * @example
 * ```php
 * use local_a\external\get_thing;                  // 'get_thing' => 'local_a\external\get_thing'
 * use local_a\external as ext;                     // 'ext'       => 'local_a\external'
 * use local_b\external\{first, second as renamed}; // 'renamed'   => 'local_b\external\second'
 * ```
 *
 * @param {Program | Node} program - Root Program AST node.
 * @returns {Map<string, string>} Imported names by lowercase alias.
 */
export function collectClassImports(program: Program | Node): Map<string, string> {
    const imports = new Map<string, string>();
    if (isProgram(program)) {
        program.children.forEach((statement) => addUseGroup(statement, imports));
    }
    return imports;
}

/**
 * Extracts the string key from an associative array Entry node.
 *
 * @example
 * Given PHP entry:
 * ```php
 * 'moodle_enrol_manual_enrol_users' => array(...)
 * ```
 * In TypeScript:
 * ```ts
 * const keyName = extractEntryKey(entryNode);
 * // returns 'moodle_enrol_manual_enrol_users'
 * ```
 *
 * @param {Entry} entry - Associative Entry node.
 * @returns {string | null} String key or null if missing/invalid.
 */
export function extractEntryKey(entry: Entry): string | null {
    if (!entry.key) {
        return null;
    }
    if (entry.key.kind !== 'string') {
        return null;
    }
    return (entry.key as PhpString).value;
}

/**
 * Helper to validate an Entry node.
 */
function isEntryNode(item: Node | unknown): boolean {
    if (!item) {
        return false;
    }
    return (item as Node).kind === 'entry';
}

/**
 * Helper to process and insert an entry into the map.
 */
function insertValidEntry(map: Map<string, Node>, entry: Entry): void {
    const key = extractEntryKey(entry);
    if (!key) {
        return;
    }
    if (entry.value) {
        map.set(key, entry.value);
    }
}

/**
 * Adds a single associative Entry node to the target Map.
 *
 * @param {Map<string, Node>} map - Target key-node map.
 * @param {Node | unknown} item - Potential Entry node.
 */
function addEntryToMap(map: Map<string, Node>, item: Node | unknown): void {
    if (!isEntryNode(item)) {
        return;
    }
    insertValidEntry(map, item as Entry);
}

/**
 * Helper to iterate and populate the map.
 */
function populateMapWithItems(map: Map<string, Node>, items: unknown[]): void {
    for (const item of items) {
        addEntryToMap(map, item);
    }
}

/**
 * Transforms an AST Array node into a Map of key strings to their corresponding AST value Nodes.
 *
 * @example
 * Given PHP associative array AST:
 * ```php
 * array(
 *     'classname' => 'core_course_external',
 *     'type' => 'read',
 *     'description' => 'Get course contents'
 * )
 * ```
 * In TypeScript:
 * ```ts
 * const fieldsMap = extractArrayEntriesMap(arrayNode);
 * fieldsMap.get('classname');   // String AST Node with value 'core_course_external'
 * fieldsMap.get('type');        // String AST Node with value 'read'
 * fieldsMap.get('description'); // String AST Node with value 'Get course contents'
 * ```
 *
 * @param {PhpArray} arrayNode - AST Array node to convert.
 * @returns {Map<string, Node>} Map of key-value associations.
 */
export function extractArrayEntriesMap(arrayNode: PhpArray): Map<string, Node> {
    const map = new Map<string, Node>();
    if (!arrayNode) {
        return map;
    }
    if (Array.isArray(arrayNode.items)) {
        populateMapWithItems(map, arrayNode.items);
    }
    return map;
}

/**
 * Resolves a field value from an AST node, returning null for nullkeywords or the string content.
 *
 * @example
 * ```ts
 * // 1. Literal string node:
 * extractFieldValue(stringNode); // returns 'read'
 *
 * // 2. Explicit PHP null keyword ('description' => null):
 * extractFieldValue(nullKeywordNode); // returns null
 *
 * // 3. Undefined or absent node:
 * extractFieldValue(undefined); // returns null
 * ```
 *
 * @param {Node | null | undefined} node - AST node to extract value from.
 * @returns {string | null} String value, null for explicit null values, or null if missing.
 */
export function extractFieldValue(node: Node | null | undefined): string | null {
    if (!node) {
        return null;
    }
    if (node.kind === 'nullkeyword') {
        return null;
    }
    return extractStringLiteral(node);
}

/**
 * Extracts property name from a PropertyLookup offset object.
 *
 * @param {PropertyLookup} node - Property lookup node.
 * @returns {string} Property name string.
 */
function extractOffsetName(node: PropertyLookup): string {
    const offset = node.offset as { name?: unknown };
    return offset?.name ? String(offset.name) : '';
}

/**
 * Resolves property lookup identifiers (e.g. $CFG->admin -> 'admin', $CFG->dirroot -> '').
 *
 * @param {PropertyLookup} node - Property lookup node.
 * @returns {string} Resolved identifier string.
 */
function resolvePropertyLookup(node: PropertyLookup): string {
    const name = extractOffsetName(node);
    return name === 'admin' ? 'admin' : '';
}

/**
 * Resolves binary concatenation node into string pieces.
 *
 * @param {PhpBin} bin - Binary expression.
 * @returns {string} Concatenated string.
 */
function resolveBinFragment(bin: PhpBin): string {
    return resolvePathFragment(bin.left) + resolvePathFragment(bin.right);
}

/**
 * Resolves string literal or property lookup node into string value.
 *
 * @param {Node} node - AST node.
 * @returns {string} Resolved string.
 */
function resolveStringOrLookup(node: Node): string {
    if (node.kind === 'string') {
        return (node as PhpString).value;
    }
    if (node.kind === 'propertylookup') {
        return resolvePropertyLookup(node as PropertyLookup);
    }
    return '';
}

/**
 * Resolves recognized AST node kinds into path string values.
 *
 * @param {Node} node - AST node.
 * @returns {string} Resolved string.
 */
function resolveNodeKind(node: Node): string {
    if (node.kind === 'bin') {
        return resolveBinFragment(node as PhpBin);
    }
    return resolveStringOrLookup(node);
}

/**
 * Recursively resolves AST nodes into a normalized relative path string.
 *
 * @param {Node | null | undefined} node - AST node representing path expression.
 * @returns {string} Resolved partial path string.
 */
function resolvePathFragment(node: Node | null | undefined): string {
    if (!node) {
        return '';
    }
    return resolveNodeKind(node);
}

/**
 * Cleans leading, trailing, and duplicate slashes from a path string.
 *
 * @param {string} raw - Raw path string.
 * @returns {string | null} Cleaned path or null.
 */
function cleanPathString(raw: string): string | null {
    const cleaned = raw.replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/');
    return cleaned.length > 0 ? cleaned : null;
}

/**
 * Normalizes an AST path value node into a clean relative directory path.
 *
 * @param {Node | null | undefined} node - AST node value.
 * @returns {string | null} Clean relative path or null for explicit null values.
 */
export function normalizeRelativePath(node: Node | null | undefined): string | null {
    if (!node || node.kind === 'nullkeyword') {
        return null;
    }
    return cleanPathString(resolvePathFragment(node));
}

/**
 * Safely resolves identifier name string from string or Identifier node.
 *
 * @param {string | Identifier | null | undefined} name - Target identifier.
 * @returns {string} Extracted name.
 */
export function getNodeName(name: string | Identifier | null | undefined): string {
    if (!name) {
        return '';
    }
    return typeof name === 'string' ? name : name.name;
}
