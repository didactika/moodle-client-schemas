import fs from 'fs/promises';
import { Dirent } from 'fs';
import path from 'path';
import { resolveWebserviceFilePath } from './resolver/path-resolver';
import { emitWebserviceCode, hasRequiredParameters } from './emitter/ts-code-emitter';
import { emitBarrelCode } from './emitter/barrel-emitter';
import {
    WebServiceSchema,
    GeneratedServiceMetadata,
    BarrelEmitterOptions
} from './interfaces/generator.interfaces';
import { MoodleGeneratorError } from './errors/generator-error';

export type GenerateWebserviceFilesOptions = BarrelEmitterOptions;

const GENERATED_SUFFIXES = [
    '.webservice.d.ts',
    '.webservice.ts',
    '.webservice-client.d.ts',
    '.webservice-client.ts'
];

const ROOT_BARREL_NAMES = new Set(['index.d.ts', 'index.d.mts', 'index.ts']);

const WRITE_PERMISSION_ERRNOS = new Set<unknown>(['EACCES', 'EPERM']);

/** Marker every barrel emitted by emitBarrelCode contains. */
const BARREL_MARKER = 'export interface GeneratedMoodleServices';

function isGeneratedServiceFile(filename: string): boolean {
    return GENERATED_SUFFIXES.some((suffix) => filename.endsWith(suffix));
}

/**
 * A root-level index file is only removed when its content proves it is a generated barrel.
 */
async function isGeneratedRootBarrel(fullPath: string, filename: string): Promise<boolean> {
    if (!ROOT_BARREL_NAMES.has(filename)) {
        return false;
    }
    try {
        const content = await fs.readFile(fullPath, 'utf-8');
        return content.includes(BARREL_MARKER);
    } catch {
        return false;
    }
}

async function isOwnedFile(fullPath: string, filename: string, isRoot: boolean): Promise<boolean> {
    if (isGeneratedServiceFile(filename)) {
        return true;
    }
    return isRoot && isGeneratedRootBarrel(fullPath, filename);
}

async function isEmptyDirectory(dir: string): Promise<boolean> {
    try {
        return (await fs.readdir(dir)).length === 0;
    } catch {
        return false;
    }
}

/**
 * Reads the entries of a directory.
 *
 * @param {string} dir - Directory to read.
 * @returns {Promise<Dirent[]>} Entries, or none when the directory cannot be read.
 */
async function readEntries(dir: string): Promise<Dirent[]> {
    try {
        return await fs.readdir(dir, { withFileTypes: true });
    } catch {
        return [];
    }
}

/**
 * Cleans a subdirectory and removes it when that left it empty.
 *
 * @param {string} fullPath - Subdirectory path.
 * @returns {Promise<boolean>} True if generated files were removed inside it.
 */
async function cleanSubdirectory(fullPath: string): Promise<boolean> {
    const removedInside = await cleanPreviousWebserviceFiles(fullPath, false);
    if (removedInside && (await isEmptyDirectory(fullPath))) {
        await fs.rmdir(fullPath);
    }
    return removedInside;
}

/**
 * Removes a file when it is a generated one.
 *
 * @param {string} fullPath - File path.
 * @param {string} filename - File name.
 * @param {boolean} isRoot - Whether the file is at the generation root.
 * @returns {Promise<boolean>} True if the file was removed.
 */
async function removeOwnedFile(fullPath: string, filename: string, isRoot: boolean): Promise<boolean> {
    if (!(await isOwnedFile(fullPath, filename, isRoot))) {
        return false;
    }
    await fs.unlink(fullPath);
    return true;
}

/**
 * Cleans one directory entry: a subdirectory recursively, a generated file by removing it.
 *
 * @param {Dirent} entry - Directory entry.
 * @param {string} dir - Directory containing the entry.
 * @param {boolean} isRoot - Whether dir is the generation root.
 * @returns {Promise<boolean>} True if generated files were removed.
 */
async function cleanEntry(entry: Dirent, dir: string, isRoot: boolean): Promise<boolean> {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
        return cleanSubdirectory(fullPath);
    }
    return entry.isFile() && removeOwnedFile(fullPath, entry.name, isRoot);
}

/**
 * Selectively removes previously generated webservice files:
 * - `*.webservice(.d).ts` / `*.webservice-client(.d).ts` files anywhere in the tree;
 * - `index.ts` / `index.d.ts` / `index.d.mts` only at the root, and only when they are generated barrels.
 * Directories are pruned only when they became empty because generated files were removed from them,
 * so user files and user directories (even empty ones) are never touched.
 *
 * @param {string} dir - Directory to clean.
 * @param {boolean} [isRoot=true] - Whether dir is the generation root.
 * @returns {Promise<boolean>} True if generated files were removed inside dir.
 */
export async function cleanPreviousWebserviceFiles(dir: string, isRoot = true): Promise<boolean> {
    const removed: boolean[] = [];
    for (const entry of await readEntries(dir)) {
        removed.push(await cleanEntry(entry, dir, isRoot));
    }
    return removed.includes(true);
}

/**
 * Generates all individual `.webservice.d.ts` files and the central `index.d.ts` barrel.
 * Selectively cleans previous webservice files before generating, preserving any user files.
 *
 * @param {WebServiceSchema[]} schemas - List of extracted webservice schemas
 * @param {string} targetDir - Target directory for schemas
 * @param {GenerateWebserviceFilesOptions} [options] - Optional barrel generation options
 * @returns {Promise<void>}
 */
export async function generateWebserviceFiles(
    schemas: WebServiceSchema[],
    targetDir: string,
    options?: GenerateWebserviceFilesOptions
): Promise<void> {
    try {
        await writeWebserviceFiles(schemas, targetDir, options);
    } catch (err: unknown) {
        throw toWriteError(err, targetDir);
    }
}

/**
 * Cleans the target directory and writes every webservice file and the barrel.
 *
 * @param {WebServiceSchema[]} schemas - List of extracted webservice schemas
 * @param {string} targetDir - Target directory for schemas
 * @param {GenerateWebserviceFilesOptions} [options] - Optional barrel generation options
 * @returns {Promise<void>}
 */
async function writeWebserviceFiles(
    schemas: WebServiceSchema[],
    targetDir: string,
    options?: GenerateWebserviceFilesOptions
): Promise<void> {
    await fs.mkdir(targetDir, { recursive: true });
    await cleanPreviousWebserviceFiles(targetDir, true);

    const metadataList: GeneratedServiceMetadata[] = [];
    for (const schema of schemas) {
        metadataList.push(await writeWebserviceFile(schema, targetDir));
    }

    await fs.writeFile(path.join(targetDir, 'index.d.ts'), emitBarrelCode(metadataList, options), 'utf-8');
}

/**
 * Writes the `.webservice.d.ts` file of one service.
 *
 * @param {WebServiceSchema} schema - Webservice schema
 * @param {string} targetDir - Target directory for schemas
 * @returns {Promise<GeneratedServiceMetadata>} Metadata the barrel needs for the service
 */
async function writeWebserviceFile(schema: WebServiceSchema, targetDir: string): Promise<GeneratedServiceMetadata> {
    const relFilePath = resolveWebserviceFilePath(schema.name);
    const dtsFilePath = path.join(targetDir, relFilePath);
    await fs.mkdir(path.dirname(dtsFilePath), { recursive: true });
    await fs.writeFile(dtsFilePath, emitWebserviceCode(schema), 'utf-8');

    return {
        name: schema.name,
        // The .js extension is what NodeNext requires; every moduleResolution maps it to the .d.ts.
        relativeImportPath: `./${relFilePath.replace(/\.d\.ts$/, '.js')}`,
        hasRequiredParams: hasRequiredParameters(schema),
        description: schema.description,
        paramsDescription: schema.parameters?.description,
        returnsDescription: schema.returns?.description
    };
}

/**
 * Turns a permission error while writing into ERR_WRITE_PERMISSION_DENIED; other errors pass through.
 *
 * @param {unknown} err - Caught error
 * @param {string} targetDir - Target directory for schemas
 * @returns {unknown} Error to throw
 */
function toWriteError(err: unknown, targetDir: string): unknown {
    if (!WRITE_PERMISSION_ERRNOS.has((err as Record<string, unknown>)?.code)) {
        return err;
    }
    return new MoodleGeneratorError({
        code: 'ERR_WRITE_PERMISSION_DENIED',
        title: 'Write Permission Denied',
        details: `Permission denied when writing schemas to destination directory: '${targetDir}'.`,
        action: 'Ensure the current user has write permissions to create and modify files in the destination directory.',
        cause: err
    });
}
