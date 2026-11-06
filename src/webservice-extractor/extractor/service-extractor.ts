import { Entry, Array as PhpArray, Node } from 'php-parser';
import { collectArrayVariableEntries } from '../parser/array-variable-collector';
import { MoodleService, ServiceDeclarations } from '../interfaces/service-extractor.interfaces';
import {
    collectClassImports,
    extractArrayEntriesMap,
    extractEntryKey,
    extractFieldValue,
    extractStringLiteral
} from '../parser/ast-utils';
import { sanitizeDescription } from '../utils/description-utils';

/**
 * Assigns optional classpath property to the service if present in the definition map.
 *
 * @example
 * ```php
 * 'classpath' => 'enrol/manual/externallib.php'
 * ```
 * Populates `service.classpath = 'enrol/manual/externallib.php'`.
 *
 * @param {MoodleService} service - Web service instance being constructed.
 * @param {Map<string, Node>} fields - Associative properties map.
 */
function assignClasspath(service: MoodleService, fields: Map<string, Node>): void {
    if (fields.has('classpath')) {
        service.classpath = extractFieldValue(fields.get('classpath'));
    }
}

/**
 * Resolves cleaned description string or null from raw field value.
 *
 * @param {string | null} raw - Raw description string.
 * @returns {string | null} Sanitized description or null.
 */
function resolveServiceDescription(raw: string | null): string | null {
    if (raw === null) {
        return null;
    }
    return sanitizeDescription(raw) ?? null;
}

/**
 * Assigns optional description property to the service if present in the definition map.
 *
 * @example
 * ```php
 * 'description' => 'Manual enrol users'
 * ```
 * Populates `service.description = 'Manual enrol users'`.
 *
 * @param {MoodleService} service - Web service instance being constructed.
 * @param {Map<string, Node>} fields - Associative properties map.
 */
function assignDescription(service: MoodleService, fields: Map<string, Node>): void {
    if (fields.has('description')) {
        const raw = extractFieldValue(fields.get('description'));
        service.description = resolveServiceDescription(raw);
    }
}

/**
 * Assigns optional type property to the service if present in the definition map.
 *
 * @example
 * ```php
 * 'type' => 'write'
 * ```
 * Populates `service.type = 'write'`.
 *
 * @param {MoodleService} service - Web service instance being constructed.
 * @param {Map<string, Node>} fields - Associative properties map.
 */
function assignType(service: MoodleService, fields: Map<string, Node>): void {
    if (fields.has('type')) {
        service.type = extractFieldValue(fields.get('type'));
    }
}

const NOT_AN_ARRAY = 'its definition is not an array literal';
const NO_CLASSNAME = 'it declares no classname';
const CLASSNAME_NOT_LITERAL = 'its classname is not a string or ::class literal';
const METHODNAME_NOT_LITERAL = 'its methodname is not a string literal';

/**
 * Checks if the value of an Entry node is a valid array.
 *
 * @param {Entry} entry - Associative Entry to check.
 * @returns {boolean} True if the value is a valid array node.
 */
function isValidEntryValue(entry: Entry): boolean {
    if (!entry.value) {
        return false;
    }
    return entry.value.kind === 'array';
}

/**
 * Checks whether a field is absent or explicitly null (`'methodname' => null`).
 *
 * @param {Node | undefined} node - Field value node.
 * @returns {boolean} True when the field gives no value.
 */
function isAbsentField(node: Node | undefined): boolean {
    return !node || node.kind === 'nullkeyword';
}

/**
 * Resolves the method name from the fields map or defaults to 'execute'.
 * Returns 'execute' when methodname is absent, null, empty string, or whitespace-only, and null when
 * it is an expression only PHP can evaluate.
 *
 * @example
 * ```ts
 * // 1. When 'methodname' => 'get_users' is present in PHP:
 * getMethodName(fields); // returns 'get_users'
 *
 * // 2. When 'methodname' => null, 'methodname' => '', or omitted:
 * getMethodName(fields); // returns 'execute'
 *
 * // 3. When 'methodname' => 'get_' . 'users':
 * getMethodName(fields); // returns null
 * ```
 *
 * @param {Map<string, Node>} fields - Associative properties map.
 * @returns {string | null} The resolved method name, defaulting to 'execute', or null if unreadable.
 */
function getMethodName(fields: Map<string, Node>): string | null {
    const node = fields.get('methodname');
    return isAbsentField(node) ? 'execute' : readMethodName(node as Node);
}

/**
 * Reads a declared methodname; an empty or whitespace-only string means 'execute'.
 *
 * @param {Node} node - Methodname value node.
 * @returns {string | null} Method name, or null if it is not a string literal.
 */
function readMethodName(node: Node): string | null {
    const rawName = extractStringLiteral(node);
    return rawName === null ? null : rawName.trim() || 'execute';
}

/**
 * Explains why the classname of a service could not be read.
 *
 * @param {Map<string, Node>} fields - Associative properties map.
 * @returns {string} Reason reported for the service.
 */
function classnameProblem(fields: Map<string, Node>): string {
    return fields.has('classname') ? CLASSNAME_NOT_LITERAL : NO_CLASSNAME;
}

/**
 * Builds a service from its readable fields.
 *
 * @param {string} name - Service name.
 * @param {string} classname - Resolved class name.
 * @param {string} methodname - Resolved method name.
 * @param {Map<string, Node>} fields - Associative properties map.
 * @returns {MoodleService} Parsed service.
 */
function buildService(name: string, classname: string, methodname: string, fields: Map<string, Node>): MoodleService {
    const service: MoodleService = { name, classname, methodname };
    assignClasspath(service, fields);
    assignDescription(service, fields);
    assignType(service, fields);
    return service;
}

/**
 * Reads the fields of one service definition into a service, or reports it as unreadable.
 *
 * @param {string} name - Service name.
 * @param {Map<string, Node>} fields - Associative properties map.
 * @param {Map<string, string>} imports - Class imports of the file.
 * @param {ServiceDeclarations} declarations - Declarations being collected.
 */
function collectServiceFields(
    name: string,
    fields: Map<string, Node>,
    imports: Map<string, string>,
    declarations: ServiceDeclarations
): void {
    const classname = extractStringLiteral(fields.get('classname'), imports);
    if (!classname) {
        declarations.unreadable.push({ name, reason: classnameProblem(fields) });
        return;
    }
    const methodname = getMethodName(fields);
    if (methodname === null) {
        declarations.unreadable.push({ name, reason: METHODNAME_NOT_LITERAL });
        return;
    }
    declarations.services.push(buildService(name, classname, methodname, fields));
}

/**
 * Parses a single associative array Entry node representing a Moodle Web Service definition.
 * An entry PHP would register but that cannot be read without running PHP (a computed classname, a
 * definition held in a variable...) is reported in `unreadable` instead of being dropped.
 *
 * @example
 * Given an associative array entry in PHP:
 * ```php
 * 'mod_forum_get_forums' => array(
 *     'classname'   => 'mod_forum_external',
 *     'methodname'  => 'get_forums',
 *     'classpath'   => 'mod/forum/externallib.php',
 *     'description' => 'Returns list of forums',
 *     'type'        => 'read'
 * )
 * ```
 * Adds to `declarations.services`:
 * ```ts
 * {
 *     name: 'mod_forum_get_forums',
 *     classname: 'mod_forum_external',
 *     methodname: 'get_forums',
 *     classpath: 'mod/forum/externallib.php',
 *     description: 'Returns list of forums',
 *     type: 'read'
 * }
 * ```
 *
 * @param {string} name - Service name (the entry key).
 * @param {Entry} entry - Associative Entry representing a service in $functions.
 * @param {Map<string, string>} imports - Class imports of the file.
 * @param {ServiceDeclarations} declarations - Declarations being collected.
 */
function parseServiceEntry(
    name: string,
    entry: Entry,
    imports: Map<string, string>,
    declarations: ServiceDeclarations
): void {
    if (!isValidEntryValue(entry)) {
        declarations.unreadable.push({ name, reason: NOT_AN_ARRAY });
        return;
    }
    collectServiceFields(name, extractArrayEntriesMap(entry.value as PhpArray), imports, declarations);
}

/**
 * Checks if an unknown item is a valid AST entry node.
 *
 * @param {unknown} item - Item to inspect.
 * @returns {boolean} True if the item is an Entry node.
 */
function isEntryNode(item: unknown): boolean {
    if (!item) {
        return false;
    }
    return (item as Node).kind === 'entry';
}

/**
 * Processes an AST item into the declarations. Entries without a string key have no service name,
 * so there is nothing to report them by.
 *
 * @param {unknown} item - AST node to process.
 * @param {Map<string, string>} imports - Class imports of the file.
 * @param {ServiceDeclarations} declarations - Declarations being collected.
 */
function processAndPushService(item: unknown, imports: Map<string, string>, declarations: ServiceDeclarations): void {
    const name = isEntryNode(item) ? extractEntryKey(item as Entry) : null;
    if (name) {
        parseServiceEntry(name, item as Entry, imports, declarations);
    }
}

/**
 * Iterates through AST array items and collects the services and the unreadable declarations.
 *
 * @param {unknown[]} items - List of AST nodes from the $functions array.
 * @param {Map<string, string>} imports - Class imports of the file.
 * @returns {ServiceDeclarations} Services and unreadable declarations.
 */
function collectServices(items: unknown[], imports: Map<string, string>): ServiceDeclarations {
    const declarations: ServiceDeclarations = { services: [], unreadable: [] };
    for (const item of items) {
        processAndPushService(item, imports, declarations);
    }
    return declarations;
}

/**
 * Validates if the provided AST represents an object structure.
 *
 * @param {unknown} ast - AST to validate.
 * @returns {boolean} True if AST is a valid object.
 */
function isObjectAST(ast: unknown): boolean {
    if (!ast) {
        return false;
    }
    return typeof ast === 'object';
}

/**
 * Extracts Web Service definitions declared in the $functions array of a services.php AST.
 * Every statement building `$functions` is honoured (element assignments, `+=`, array_merge,
 * conditional blocks and unset), mirroring the array Moodle sees after including the file.
 *
 * @example
 * Given Moodle db/services.php file content:
 * ```php
 * <?php
 * $functions = array(
 *     // Traditional Moodle 2.x/3.x format
 *     'moodle_enrol_manual_enrol_users' => array(
 *         'classname'   => 'moodle_enrol_manual_external',
 *         'methodname'  => 'manual_enrol_users',
 *         'classpath'   => 'enrol/manual/externallib.php',
 *         'description' => 'Manual enrol users',
 *         'type'        => 'write'
 *     ),
 *     // Modern Moodle 4.x+ PSR-4 format
 *     'aiplacement_editor_generate_image' => [
 *         'classname'   => \aiplacement_editor\external\generate_image::class,
 *         'description' => 'Generate image with AI',
 *         'type'        => 'write'
 *     ]
 * );
 * ```
 * In TypeScript:
 * ```ts
 * const { services, unreadable } = extractServices(servicesAst);
 *
 * // Result:
 * // [
 * //   {
 * //     name: 'moodle_enrol_manual_enrol_users',
 * //     classname: 'moodle_enrol_manual_external',
 * //     methodname: 'manual_enrol_users',
 * //     classpath: 'enrol/manual/externallib.php',
 * //     description: 'Manual enrol users',
 * //     type: 'write'
 * //   },
 * //   {
 * //     name: 'aiplacement_editor_generate_image',
 * //     classname: '\\aiplacement_editor\\external\\generate_image',
 * //     methodname: 'execute', // Defaults to 'execute' for Moodle 4.x+
 * //     description: 'Generate image with AI',
 * //     type: 'write'
 * //   }
 * // ]
 * // unreadable: [] — e.g. [{ name: 'local_x_get', reason: 'its classname is not a string or ::class literal' }]
 * ```
 *
 * @param {unknown} ast - Abstract Syntax Tree of a services.php file.
 * @returns {ServiceDeclarations} Extracted service definitions and the declarations that could not be read.
 */
export function extractServices(ast: unknown): ServiceDeclarations {
    if (!isObjectAST(ast)) {
        return { services: [], unreadable: [] };
    }

    return collectServices(collectArrayVariableEntries(ast as Node, 'functions'), collectClassImports(ast as Node));
}