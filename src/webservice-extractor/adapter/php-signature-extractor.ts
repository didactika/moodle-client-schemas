import { execFile } from 'child_process';
import {
    WebserviceSignature,
    SignatureExtractionPayload,
    JsonErrorPayload,
    PhpProcessFailure,
    WebServiceReturnSchema,
    WebServiceParametersSchema
} from '../interfaces/signature.interfaces';
import { getPhpBinary } from './php-runtime';
import { resolveAdapterScript } from './script-locator';
import { sanitizeDescription } from '../utils/description-utils';
import { resolvePrimitiveType } from '../utils/type-utils';
import { resolveErrorCode } from '../utils/error-code-utils';
import { SignatureExtractionError } from './signature-extraction-error';
import { WebServiceErrorCode } from '../interfaces/schema-extractor.interfaces';
export { sanitizeDescription, resolvePrimitiveType };

/**
 * Resolves the absolute path to cli-executor.php across development and compiled dist/ bundles.
 *
 * @returns {string} Absolute path to cli-executor.php.
 */
export function getCliExecutorPath(): string {
    return resolveAdapterScript('cli-executor.php');
}

/**
 * Builds safe CLI argument list for the PHP runner without shell interpolation.
 *
 * @example
 * ```ts
 * const args = buildCliArgs({
 *     moodlePath: '/var/www/moodle',
 *     classFile: 'user/classes/external.php',
 *     classname: 'core_user_external',
 *     methodname: 'get_users'
 * });
 * ```
 *
 * @param {SignatureExtractionPayload} payload - Service metadata payload.
 * @returns {string[]} CLI arguments array.
 */
export function buildCliArgs(payload: SignatureExtractionPayload): string[] {
    return [
        getCliExecutorPath(),
        '--moodle-root',
        payload.moodlePath,
        '--file',
        payload.classFile,
        '--class',
        payload.classname,
        '--method',
        payload.methodname
    ];
}

/**
 * Normalizes description across object keys.
 *
 * @param {Record<string, unknown>} rawKeys - Raw keys dictionary.
 * @returns {Record<string, WebServiceReturnSchema>} Normalized keys dictionary.
 */
function normalizeKeys(rawKeys: Record<string, unknown>): Record<string, WebServiceReturnSchema> {
    const normalized: Record<string, WebServiceReturnSchema> = {};
    for (const [key, value] of Object.entries(rawKeys)) {
        const child = normalizeSchemaNode(value);
        if (child) {
            normalized[key] = child;
        }
    }
    return normalized;
}

/**
 * Resolves node kind property as parameters or object.
 *
 * @param {unknown} kind - Raw kind value.
 * @returns {'parameters' | 'object'} Normalized kind.
 */
function resolveObjectKind(kind: unknown): 'parameters' | 'object' {
    return kind === 'parameters' ? 'parameters' : 'object';
}

/**
 * Normalizes an object node, removing raw desc and setting cleaned description.
 *
 * @param {Record<string, unknown>} raw - Raw object node.
 * @param {string | undefined} desc - Sanitized description text.
 * @returns {WebServiceReturnSchema} Normalized object schema.
 */
function normalizeObjectNode(
    raw: Record<string, unknown>,
    desc?: string
): WebServiceReturnSchema {
    const { desc: _rawDesc, description: _rawDescription, keys: rawKeys, ...rest } = raw;
    const keys = normalizeKeys((rawKeys as Record<string, unknown>) ?? {});

    const node: Record<string, unknown> = {
        ...rest,
        kind: resolveObjectKind(raw.kind),
        keys
    };

    if (desc) {
        node.description = desc;
    }

    return node as unknown as WebServiceReturnSchema;
}

/**
 * Normalizes an array node, removing raw desc and setting cleaned description.
 *
 * @param {Record<string, unknown>} raw - Raw array node.
 * @param {string | undefined} desc - Sanitized description text.
 * @returns {WebServiceReturnSchema} Normalized array schema.
 */
function normalizeArrayNode(
    raw: Record<string, unknown>,
    desc?: string
): WebServiceReturnSchema {
    const { desc: _rawDesc, description: _rawDescription, content: rawContent, ...rest } = raw;
    const content = normalizeSchemaNode(rawContent);

    const node: Record<string, unknown> = {
        ...rest,
        kind: 'array',
        content: content ?? ({} as WebServiceReturnSchema)
    };

    if (desc) {
        node.description = desc;
    }

    return node as unknown as WebServiceReturnSchema;
}

/**
 * Extracts and sanitizes description from a raw node (checking description and desc).
 *
 * @param {Record<string, unknown>} raw - Raw node.
 * @returns {string | undefined} Extracted and cleaned description.
 */
function extractNodeDescription(raw: Record<string, unknown>): string | undefined {
    const rawDesc = typeof raw.description === 'string' ? raw.description : raw.desc;
    return sanitizeDescription(rawDesc);
}

/**
 * Checks if a raw node represents an associative object.
 *
 * @param {Record<string, unknown>} raw - Raw node.
 * @returns {boolean} True if object node.
 */
function isObjectNode(raw: Record<string, unknown>): boolean {
    return Boolean(raw.keys && typeof raw.keys === 'object');
}

/**
 * Normalizes a primitive leaf value node, removing raw desc and setting cleaned description.
 *
 * @param {Record<string, unknown>} raw - Raw value node.
 * @param {string | undefined} desc - Sanitized description string.
 * @returns {WebServiceReturnSchema} Normalized value schema.
 */
function normalizeValueNode(raw: Record<string, unknown>, desc?: string): WebServiceReturnSchema {
    const { desc: _rawDesc, description: _rawDescription, ...rest } = raw;
    const rawType = typeof raw.type === 'string' ? raw.type : '';

    const node: Record<string, unknown> = {
        ...rest,
        kind: 'value',
        type: rawType,
        primitiveType: resolvePrimitiveType(rawType)
    };

    if (desc) {
        node.description = desc;
    }

    return node as unknown as WebServiceReturnSchema;
}

/**
 * Normalizes an object, array, or value node into a typed WebServiceReturnSchema.
 *
 * @param {Record<string, unknown>} raw - Raw node.
 * @param {string | undefined} desc - Description string.
 * @returns {WebServiceReturnSchema} Normalized schema.
 */
function normalizeComplexNode(raw: Record<string, unknown>, desc?: string): WebServiceReturnSchema {
    if (isObjectNode(raw)) {
        return normalizeObjectNode(raw, desc);
    }
    if (raw.content) {
        return normalizeArrayNode(raw, desc);
    }
    return normalizeValueNode(raw, desc);
}

/**
 * Type guard checking if node is a non-null object record.
 *
 * @param {unknown} node - Candidate node.
 * @returns {node is Record<string, unknown>} True if valid object.
 */
function isRecord(node: unknown): node is Record<string, unknown> {
    return Boolean(node && typeof node === 'object');
}

/**
 * Recursively normalizes a schema node, ensuring description is populated from desc.
 *
 * @param {unknown} node - Raw node from PHP JSON output.
 * @returns {WebServiceReturnSchema | null} Normalized schema node or null.
 */
export function normalizeSchemaNode(node: unknown): WebServiceReturnSchema | null {
    if (!isRecord(node)) {
        return null;
    }
    const desc = extractNodeDescription(node);
    return normalizeComplexNode(node, desc);
}

/**
 * Normalizes a complete WebserviceSignature from raw PHP output.
 *
 * @param {WebserviceSignature} raw - Parsed raw signature.
 * @returns {WebserviceSignature} Normalized signature with description properties.
 */
export function normalizeWebserviceSignature(raw: WebserviceSignature): WebserviceSignature {
    return {
        parameters: raw.parameters ? (normalizeSchemaNode(raw.parameters) as WebServiceParametersSchema) : null,
        returns: raw.returns ? normalizeSchemaNode(raw.returns) : null
    };
}

/**
 * Parses raw JSON output from the PHP CLI adapter into a typed WebserviceSignature.
 *
 * @example
 * ```ts
 * const signature = parsePhpOutput('{"parameters":null,"returns":null}');
 * ```
 *
 * @param {string} stdout - Raw JSON string from PHP runner stdout.
 * @returns {WebserviceSignature} Parsed signature object.
 * @throws {Error} If stdout contains invalid JSON.
 */
export function parsePhpOutput(stdout: string): WebserviceSignature {
    const raw = parseJsonOutput(stdout);
    if (!isSignatureShape(raw)) {
        throw new Error(`Failed to parse PHP adapter JSON output: ${stdout}`);
    }
    return normalizeWebserviceSignature(raw);
}

/**
 * Parses PHP stdout as JSON.
 *
 * @param {string} stdout - Raw stdout.
 * @returns {unknown} Parsed value, or undefined when stdout is not JSON.
 */
function parseJsonOutput(stdout: string): unknown {
    try {
        return JSON.parse(stdout.trim());
    } catch {
        return undefined;
    }
}

/**
 * Checks whether a value is a non-null object.
 *
 * @param {unknown} value - Parsed value.
 * @returns {boolean} True for objects and arrays.
 */
function isObjectValue(value: unknown): value is object {
    return typeof value === 'object' && value !== null;
}

/**
 * Checks whether parsed PHP output has the shape of a signature, which the PHP adapter always
 * writes with both keys. Other JSON, such as `{"success":true}` printed by Moodle code before
 * die(), is not a signature.
 *
 * @example
 * ```ts
 * isSignatureShape({ parameters: null, returns: null }); // true
 * isSignatureShape({ success: true });                   // false
 * ```
 *
 * @param {unknown} value - Parsed value.
 * @returns {boolean} True if it has parameters and returns.
 */
export function isSignatureShape(value: unknown): value is WebserviceSignature {
    return isObjectValue(value) && 'parameters' in value && 'returns' in value;
}

/**
 * Appends source file and line location to error message if present.
 *
 * @param {string} msg - Base error message.
 * @param {string} [file] - Source file path.
 * @param {number} [line] - Source line number.
 * @returns {string} Enriched error string.
 */
function appendErrorLocation(msg: string, file?: string, line?: number): string {
    if (file && line) {
        return `${msg} in ${file}:${line}`;
    }
    return msg;
}

/**
 * Formats structured error payload with source file and line if available.
 *
 * @param {JsonErrorPayload} parsed - Parsed error object carrying an error message.
 * @returns {string} Formatted message.
 */
function formatJsonError(parsed: JsonErrorPayload): string {
    return appendErrorLocation(parsed.error as string, parsed.file, parsed.line);
}

/**
 * Checks whether a parsed payload carries an error message.
 *
 * @param {JsonErrorPayload | null} parsed - Parsed JSON value.
 * @returns {boolean} True if an error message is present.
 */
function hasErrorMessage(parsed: JsonErrorPayload | null): parsed is JsonErrorPayload {
    return Boolean(parsed?.error);
}

/**
 * Parses a JSON error payload candidate, keeping it only when it carries an error message.
 *
 * @param {string} candidate - Potential JSON string.
 * @returns {JsonErrorPayload | null} Parsed payload or null.
 */
function parseJsonCandidate(candidate: string): JsonErrorPayload | null {
    try {
        const parsed = JSON.parse(candidate) as JsonErrorPayload | null;
        return hasErrorMessage(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

/**
 * Extracts and parses an embedded JSON payload from stderr text.
 *
 * @param {string} stderr - Raw stderr string.
 * @returns {JsonErrorPayload | null} Parsed payload or null.
 */
function extractEmbeddedJson(stderr: string): JsonErrorPayload | null {
    const firstBrace = stderr.indexOf('{');
    const lastBrace = stderr.lastIndexOf('}');
    if (firstBrace === -1 || lastBrace <= firstBrace) {
        return null;
    }
    return parseJsonCandidate(stderr.slice(firstBrace, lastBrace + 1));
}

/**
 * Safely extracts the structured JSON error payload written to stderr by the PHP adapter.
 *
 * @param {string} [stderr] - Raw stderr string.
 * @returns {JsonErrorPayload | null} Parsed payload or null.
 */
function extractJsonErrorPayload(stderr?: string): JsonErrorPayload | null {
    if (!stderr) {
        return null;
    }
    return parseJsonCandidate(stderr.trim()) ?? extractEmbeddedJson(stderr);
}

/**
 * Extracts formatted error string from stderr payload.
 *
 * @param {string} stderr - Raw stderr content.
 * @returns {string} Clean error string.
 */
function formatStderrError(stderr: string): string {
    const payload = extractJsonErrorPayload(stderr);
    return payload ? formatJsonError(payload) : stderr.trim();
}

/**
 * Extracts base error message from raw error object.
 *
 * @param {PhpProcessFailure} err - Raw error object.
 * @returns {string} Clean base error.
 */
function extractRawErrorMessage(err: PhpProcessFailure): string {
    if (err.stderr) {
        return formatStderrError(err.stderr);
    }
    return err.message ? err.message.trim() : 'Unknown error';
}

/**
 * Formats a clean error message from PHP adapter execution failure.
 * execFile reports its own timeout by killing the child, not through an errno.
 *
 * @param {PhpProcessFailure} err - Raw execution error.
 * @returns {string} Formatted error message.
 */
function formatPhpError(err: PhpProcessFailure): string {
    if (err.killed) {
        return 'Execution timed out';
    }
    return extractRawErrorMessage(err);
}

/**
 * Resolves the structured error code of a PHP adapter failure: the code reported by PHP wins,
 * then Node.js errnos (e.g. EACCES); timeouts and unknown failures are introspection failures.
 *
 * @param {PhpProcessFailure} err - Raw execution error.
 * @returns {WebServiceErrorCode} Structured error code.
 */
function resolvePhpErrorCode(err: PhpProcessFailure): WebServiceErrorCode {
    const payload = extractJsonErrorPayload(err.stderr);
    if (payload?.errorCode) {
        return resolveErrorCode({ code: payload.errorCode });
    }
    return resolveErrorCode(err);
}

/**
 * Normalizes a thrown value into a PHP process failure description.
 *
 * @param {unknown} error - Thrown value.
 * @returns {PhpProcessFailure} Failure description.
 */
function toPhpProcessFailure(error: unknown): PhpProcessFailure {
    return (error ?? {}) as PhpProcessFailure;
}

/**
 * Handles error rejection in child process execution.
 *
 * @param {Error} error - Process execution error.
 * @param {string} stderr - Raw standard error string.
 * @param {(err: Error) => void} reject - Promise reject function.
 */
function handleProcessError(
    error: Error,
    stderr: string,
    reject: (err: Error) => void
): void {
    const enriched = error as Error & { stderr?: string };
    enriched.stderr = stderr;
    reject(enriched);
}

/**
 * Builds the PHP process environment, exporting the per-run scratch dataroot when provided.
 *
 * @param {string} [dataroot] - Scratch dataroot directory.
 * @returns {NodeJS.ProcessEnv} Process environment.
 */
export function buildPhpEnv(dataroot?: string): NodeJS.ProcessEnv {
    if (!dataroot) {
        return process.env;
    }
    return { ...process.env, MOODLE_SCHEMAS_DATAROOT: dataroot };
}

/**
 * Executes PHP CLI command asynchronously and returns standard output string.
 *
 * @param {string[]} args - Process arguments.
 * @param {number} timeoutMs - Execution timeout.
 * @param {NodeJS.ProcessEnv} env - Process environment.
 * @returns {Promise<string>} Output string from stdout.
 */
async function executePhpCli(args: string[], timeoutMs: number, env: NodeJS.ProcessEnv): Promise<string> {
    const binary = await getPhpBinary();
    return new Promise((resolve, reject) => {
        execFile(binary, args, { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024, env }, (error, stdout, stderr) => {
            if (error) {
                handleProcessError(error, stderr, reject);
                return;
            }
            resolve(stdout);
        });
    });
}

/**
 * Executes the ephemeral PHP mock runner to extract parameters and returns schemas.
 *
 * @example
 * ```ts
 * const signature = await extractWebserviceSignature({
 *     moodlePath: '/var/www/moodle',
 *     classFile: 'user/classes/external.php',
 *     classname: 'core_user_external',
 *     methodname: 'get_users'
 * });
 * ```
 *
 * @param {SignatureExtractionPayload} payload - Service metadata payload.
 * @param {number} [timeoutMs=5000] - Max execution timeout in ms.
 * @returns {Promise<WebserviceSignature>} Extracted structured signature.
 * @throws {SignatureExtractionError} When PHP runner fails or times out (carries a structured error code).
 */
export async function extractWebserviceSignature(
    payload: SignatureExtractionPayload,
    timeoutMs = 5000
): Promise<WebserviceSignature> {
    const args = buildCliArgs(payload);

    try {
        const stdout = await executePhpCli(args, timeoutMs, buildPhpEnv(payload.dataroot));
        return parsePhpOutput(stdout);
    } catch (error: unknown) {
        const failure = toPhpProcessFailure(error);
        throw new SignatureExtractionError(
            `PHP Signature Extraction failed: ${formatPhpError(failure)}`,
            resolvePhpErrorCode(failure)
        );
    }
}
