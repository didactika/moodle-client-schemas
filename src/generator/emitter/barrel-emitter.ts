import { toFullPascalCase } from '../resolver/path-resolver';
import { escapeJsDocText } from './jsdoc-utils';
import { BarrelEmitterOptions, GeneratedServiceMetadata } from '../interfaces/generator.interfaces';

const DEFAULT_IMPORT_SOURCE = '@didactika/moodle-client';

/**
 * Formats the description lines of a method JSDoc, followed by a blank comment line.
 *
 * @param {string | undefined} description - Service description.
 * @returns {string[]} JSDoc lines, or none without description.
 */
function formatDescriptionLines(description: string | undefined): string[] {
    const text = description?.trim();
    if (!text) {
        return [];
    }
    return [...text.split('\n').map((line) => `     * ${escapeJsDocText(line.trim())}`), '     *'];
}

/**
 * Formats the optional ` - description` suffix of a JSDoc tag, on a single line.
 *
 * @param {string | undefined} description - Tag description.
 * @returns {string} Suffix, or an empty string without description.
 */
function formatTagDescription(description: string | undefined): string {
    const text = description?.replace(/\n/g, ' ').trim();
    return text ? ` - ${escapeJsDocText(text)}` : '';
}

/**
 * Formats a multi-line JSDoc block for a generated webservice method.
 *
 * @param {GeneratedServiceMetadata} service - Service metadata
 * @param {string} pascalName - PascalCase name of the webservice
 * @returns {string[]} Array of lines for the JSDoc comment
 */
function formatMethodJsDoc(service: GeneratedServiceMetadata, pascalName: string): string[] {
    const paramName = service.hasRequiredParams ? 'params' : '[params]';
    return [
        '    /**',
        ...formatDescriptionLines(service.description),
        `     * @param {${pascalName}Params} ${paramName}${formatTagDescription(service.paramsDescription)}`,
        "     * @param {HttpMethod} [method] - Optional HTTP method override (defaults to the client's method)",
        `     * @returns {Promise<MoodleResponse<${pascalName}Returns>>}${formatTagDescription(service.returnsDescription)}`,
        '     */'
    ];
}

/**
 * Formats the method of GeneratedMoodleServices for one service, with its JSDoc.
 *
 * @param {GeneratedServiceMetadata} service - Service metadata
 * @returns {string[]} JSDoc and method signature lines
 */
function formatServiceMethod(service: GeneratedServiceMetadata): string[] {
    const pascal = toFullPascalCase(service.name);
    const optParam = service.hasRequiredParams ? '' : '?';
    return [
        ...formatMethodJsDoc(service, pascal),
        `    ${service.name}(params${optParam}: ${pascal}Params, method?: HttpMethod): Promise<MoodleResponse<${pascal}Returns>>;`
    ];
}

/**
 * Formats the type imports of every service's Params and Returns.
 *
 * @param {GeneratedServiceMetadata} service - Service metadata
 * @returns {string} Import statement
 */
function formatTypeImport(service: GeneratedServiceMetadata): string {
    const pascal = toFullPascalCase(service.name);
    return `import type { ${pascal}Params, ${pascal}Returns } from '${service.relativeImportPath}';`;
}

/**
 * Formats the module augmentation that attaches every generated service to MoodleClient. Only when
 * `augmentClient` is true are those methods merged into the MoodleClient of `importSource`.
 *
 * @param {string} importSource - Module whose MoodleClient is augmented
 * @param {boolean | undefined} augmentClient - Whether to augment it
 * @returns {string[]} Lines of the declare module block, or none
 */
function formatClientAugmentation(importSource: string, augmentClient: boolean | undefined): string[] {
    if (augmentClient !== true) {
        return [];
    }
    return [
        `declare module "${importSource}" {`,
        '    interface MoodleClient extends GeneratedMoodleServices {}',
        '}',
        ''
    ];
}

/**
 * Emits central barrel file (index.d.ts) that re-exports all generated webservice types and
 * declares GeneratedMoodleServices. Only when `augmentClient` is true does it also merge those
 * methods into the MoodleClient of `importSource` via TypeScript declaration merging.
 *
 * @param {GeneratedServiceMetadata[]} services - List of all emitted webservices metadata
 * @param {BarrelEmitterOptions} [options] - Optional configuration for imports
 * @returns {string} Source code for index.ts
 */
export function emitBarrelCode(
    services: GeneratedServiceMetadata[],
    options?: BarrelEmitterOptions
): string {
    const { importSource = DEFAULT_IMPORT_SOURCE, augmentClient } = options ?? {};
    return [
        `import type { MoodleResponse, HttpMethod } from "${importSource}";`,
        ...services.map((service) => `export * from '${service.relativeImportPath}';`),
        '',
        ...services.map(formatTypeImport),
        '',
        '/**',
        ' * Typed Moodle Web Service operations available on MoodleClient.',
        ' */',
        'export interface GeneratedMoodleServices {',
        ...services.flatMap(formatServiceMethod),
        '}',
        '',
        ...formatClientAugmentation(importSource, augmentClient)
    ].join('\n');
}
