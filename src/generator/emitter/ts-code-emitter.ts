import { toFullPascalCase } from '../resolver/path-resolver';
import { escapeJsDocText, formatPropertyName } from './jsdoc-utils';
import { resolvePrimitiveType } from '../../webservice-extractor/utils/type-utils';
import {
    WebServiceSchema,
    WebServiceReturnSchema,
    WebServiceValueSchema,
    WebServiceObjectSchema,
    WebServiceArraySchema,
    NodeShape,
    NodeRenderer,
    OptionalRule
} from '../interfaces/generator.interfaces';

const INDENT = '    ';

/**
 * Formats the lines of a JSDoc comment as a single-line or a multi-line block.
 *
 * @param {string[]} lines - Escaped comment lines.
 * @param {string} indent - Indentation of the comment.
 * @returns {string} JSDoc block followed by a newline.
 */
function formatJsDocLines(lines: string[], indent: string): string {
    if (lines.length === 1) {
        return `${indent}/** ${lines[0]} */\n`;
    }
    const body = lines.map((line) => `${indent} * ${line}`).join('\n');
    return `${indent}/**\n${body}\n${indent} */\n`;
}

/**
 * Formats a single-line or multi-line JSDoc comment.
 *
 * @param {string | undefined} description - Description text.
 * @param {string} indent - Indentation of the comment.
 * @returns {string} JSDoc block, or an empty string without description.
 */
function formatJsDoc(description: string | undefined, indent: string): string {
    const text = description?.trim();
    return text ? formatJsDocLines(escapeJsDocText(text).split('\n'), indent) : '';
}

/**
 * Checks whether a node is an object (external_single_structure or external_function_parameters).
 *
 * @param {WebServiceReturnSchema} schema - Schema node.
 * @returns {boolean} True for objects.
 */
function isObjectShape(schema: WebServiceReturnSchema): boolean {
    return schema.kind === 'object' || 'keys' in schema;
}

/**
 * Checks whether a node is an array (external_multiple_structure).
 *
 * @param {WebServiceReturnSchema} schema - Schema node.
 * @returns {boolean} True for arrays.
 */
function isArrayShape(schema: WebServiceReturnSchema): boolean {
    return schema.kind === 'array' || 'content' in schema;
}

/**
 * Checks whether a node is a value (external_value).
 *
 * @param {WebServiceReturnSchema} schema - Schema node.
 * @returns {boolean} True for values.
 */
function isValueShape(schema: WebServiceReturnSchema): boolean {
    return schema.kind === 'value' || 'type' in schema;
}

const SHAPE_CHECKS: Array<[NodeShape, (schema: WebServiceReturnSchema) => boolean]> = [
    ['object', isObjectShape],
    ['array', isArrayShape],
    ['value', isValueShape]
];

/**
 * Resolves the structural shape of a node, by its kind or, without one, by its fields.
 *
 * @param {WebServiceReturnSchema} schema - Schema node.
 * @returns {NodeShape} Node shape.
 */
function shapeOf(schema: WebServiceReturnSchema): NodeShape {
    return SHAPE_CHECKS.find(([, matches]) => matches(schema))?.[0] ?? 'unknown';
}

/**
 * Renders a value node as its TypeScript primitive, with the same mapping the extractor uses.
 *
 * @param {WebServiceReturnSchema} schema - Value node.
 * @returns {string} 'string', 'number' or 'boolean'.
 */
function renderValueNode(schema: WebServiceReturnSchema): string {
    const value = schema as WebServiceValueSchema;
    return value.primitiveType ?? resolvePrimitiveType(value.type);
}

/**
 * Checks whether a rendered type needs Array<...> instead of the [] suffix.
 *
 * @param {string} typeStr - Rendered element type.
 * @returns {boolean} True for multi-line, object or union types.
 */
function isCompoundType(typeStr: string): boolean {
    return /[\n;|]/.test(typeStr);
}

/**
 * Renders an array node.
 *
 * @param {WebServiceReturnSchema} schema - Array node.
 * @param {number} indentLevel - Indentation level of the node.
 * @param {OptionalRule} isOptional - Which properties may be missing.
 * @returns {string} TypeScript array type.
 */
function renderArrayNode(schema: WebServiceReturnSchema, indentLevel: number, isOptional: OptionalRule): string {
    const inner = renderTypeNode((schema as WebServiceArraySchema).content, indentLevel, isOptional);
    return isCompoundType(inner) ? `Array<${inner}>` : `${inner}[]`;
}

/**
 * Renders one property of an object node, with its JSDoc and optional marker.
 *
 * @param {string} name - Property name.
 * @param {WebServiceReturnSchema} child - Property schema.
 * @param {number} indentLevel - Indentation level of the property.
 * @param {OptionalRule} isOptional - Which properties may be missing.
 * @returns {string} Property declaration.
 */
function renderProperty(name: string, child: WebServiceReturnSchema, indentLevel: number, isOptional: OptionalRule): string {
    const indent = INDENT.repeat(indentLevel);
    const optMark = isOptional(child) ? '?' : '';
    const rendered = renderTypeNode(child, indentLevel + 1, isOptional);
    return `${formatJsDoc(child.description, indent)}${indent}${formatPropertyName(name)}${optMark}: ${rendered};`;
}

/**
 * Renders the properties of an object node, one per line.
 *
 * @param {Record<string, WebServiceReturnSchema> | undefined} keys - Object properties.
 * @param {number} indentLevel - Indentation level of the properties.
 * @param {OptionalRule} isOptional - Which properties may be missing.
 * @returns {string} Property declarations, or an empty string without properties.
 */
function renderProperties(
    keys: Record<string, WebServiceReturnSchema> | undefined,
    indentLevel: number,
    isOptional: OptionalRule
): string {
    return Object.entries(keys ?? {})
        .map(([name, child]) => renderProperty(name, child, indentLevel, isOptional))
        .join('\n');
}

/**
 * Renders an object node as an inline type literal.
 *
 * @param {WebServiceReturnSchema} schema - Object node.
 * @param {number} indentLevel - Indentation level of its properties.
 * @param {OptionalRule} isOptional - Which properties may be missing.
 * @returns {string} Type literal, or Record<string, unknown> without properties.
 */
function renderObjectNode(schema: WebServiceReturnSchema, indentLevel: number, isOptional: OptionalRule): string {
    const props = renderProperties((schema as WebServiceObjectSchema).keys, indentLevel, isOptional);
    return props ? `{\n${props}\n${INDENT.repeat(Math.max(0, indentLevel - 1))}}` : 'Record<string, unknown>';
}

const NODE_RENDERERS: Record<NodeShape, NodeRenderer> = {
    object: renderObjectNode,
    array: renderArrayNode,
    value: renderValueNode,
    unknown: () => 'unknown'
};

/**
 * Recursively generates TypeScript type definition string from schema node.
 *
 * @param {WebServiceReturnSchema} schema - Schema node.
 * @param {number} indentLevel - Indentation level of the node's properties.
 * @param {OptionalRule} isOptional - Which properties may be missing.
 * @returns {string} TypeScript type.
 */
function renderTypeNode(schema: WebServiceReturnSchema, indentLevel: number, isOptional: OptionalRule): string {
    const typeStr = NODE_RENDERERS[shapeOf(schema)](schema, indentLevel, isOptional);
    return schema.allownull ? `${typeStr} | null` : typeStr;
}

/**
 * A parameter the caller may omit: anything but VALUE_REQUIRED (Moodle fills VALUE_DEFAULT in).
 *
 * @param {WebServiceReturnSchema} child - Parameter schema.
 * @returns {boolean} True if optional.
 */
const isOptionalParameter: OptionalRule = (child) => child.required !== 1;

/**
 * Checks whether Moodle always includes a returned field. Moodle cleans every response: a missing
 * VALUE_REQUIRED field is an error, and a missing VALUE_DEFAULT value is filled with its default.
 * A missing VALUE_DEFAULT structure, like a VALUE_OPTIONAL field, is left out.
 *
 * @param {WebServiceReturnSchema} child - Returned field schema.
 * @returns {boolean} True if always present.
 */
function isAlwaysReturned(child: WebServiceReturnSchema): boolean {
    return child.required === 1 || (child.required === 0 && shapeOf(child) === 'value');
}

/**
 * A returned field that may be missing from the response.
 *
 * @param {WebServiceReturnSchema} child - Returned field schema.
 * @returns {boolean} True if optional.
 */
const isOptionalReturn: OptionalRule = (child) => !isAlwaysReturned(child);

/**
 * Checks whether a parameters schema has at least one required field.
 */
export function hasRequiredParameters(schema: WebServiceSchema): boolean {
    return (Object.values(schema.parameters?.keys ?? {}) as WebServiceReturnSchema[]).some(
        (child) => child.required === 1
    );
}

/**
 * Emits a top-level interface with the given properties.
 *
 * @param {string} name - Interface name.
 * @param {Record<string, WebServiceReturnSchema> | undefined} keys - Interface properties.
 * @param {OptionalRule} isOptional - Which properties may be missing.
 * @returns {string} Interface declaration.
 */
function emitInterface(
    name: string,
    keys: Record<string, WebServiceReturnSchema> | undefined,
    isOptional: OptionalRule
): string {
    const body = renderProperties(keys, 1, isOptional);
    return body ? `export interface ${name} {\n${body}\n}` : `export interface ${name} {}`;
}

/**
 * Checks whether the returns schema is emitted as an interface. A nullable top-level object cannot
 * be an interface; it falls through to a `type ... | null` alias.
 *
 * @param {WebServiceReturnSchema} returns - Returns schema.
 * @returns {boolean} True for a non-nullable object.
 */
function isInterfaceReturn(returns: WebServiceReturnSchema): boolean {
    return isObjectShape(returns) && !returns.allownull;
}

/**
 * Emits the declaration of the returns type: an interface for objects, a type alias otherwise.
 *
 * @param {WebServiceReturnSchema | null | undefined} returns - Returns schema.
 * @param {string} name - Type name.
 * @returns {string} Returns declaration.
 */
function emitReturnsType(returns: WebServiceReturnSchema | null | undefined, name: string): string {
    if (!returns) {
        return `export type ${name} = unknown;`;
    }
    if (isInterfaceReturn(returns)) {
        return emitInterface(name, (returns as WebServiceObjectSchema).keys, isOptionalReturn);
    }
    return `export type ${name} = ${renderTypeNode(returns, 1, isOptionalReturn)};`;
}

/**
 * Emits full TypeScript code for a single webservice definition.
 *
 * @param {WebServiceSchema} schema - Extracted webservice schema
 * @returns {string} TypeScript source code for the webservice
 */
export function emitWebserviceCode(schema: WebServiceSchema): string {
    const pascalName = toFullPascalCase(schema.name);
    const returnsName = `${pascalName}Returns`;
    const paramsInterface = emitInterface(`${pascalName}Params`, schema.parameters?.keys, isOptionalParameter);
    const returnsDeclaration = formatJsDoc(schema.returns?.description, '') + emitReturnsType(schema.returns, returnsName);
    const aliases = [
        `export type ${pascalName}Return = ${pascalName}Returns;`,
        `export type ${schema.name}_returns = ${pascalName}Returns;`
    ].join('\n');

    return `${formatJsDoc(schema.description, '')}${paramsInterface}\n\n${returnsDeclaration}\n\n${aliases}\n`;
}
