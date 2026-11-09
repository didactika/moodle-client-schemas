import readline from 'readline';
import { spawn, ChildProcess } from 'child_process';
import {
    BatchServiceItem,
    BatchStreamItem,
    BatchExecutionResult,
    BatchProcessState,
    BatchProgressListener,
    IdleWatchdog
} from '../interfaces/batch.interfaces';
import { BatchExtractionOptions } from '../interfaces/runtime.interfaces';
import { SignatureExtractionPayload } from '../interfaces/signature.interfaces';
import { getPhpBinary } from './php-runtime';
import {
    normalizeWebserviceSignature,
    extractWebserviceSignature,
    buildPhpEnv,
    isSignatureShape
} from './php-signature-extractor';
import { resolveAdapterScript } from './script-locator';
import { runWithConcurrency, normalizeConcurrency } from '../utils/concurrency';
import { resolveErrorCode } from '../utils/error-code-utils';

const DEFAULT_FALLBACK_CONCURRENCY = 8;

/**
 * Resolves absolute path to batch-cli-executor.php across source and dist builds.
 *
 * @returns {string} Absolute path to batch-cli-executor.php.
 */
export function getBatchCliExecutorPath(): string {
    return resolveAdapterScript('batch-cli-executor.php');
}

/**
 * Safely parses a single stdout line as JSON.
 *
 * @param {string} line - Single stdout line text.
 * @returns {unknown} Parsed value, or null for blank or non-JSON lines.
 */
function parseJsonLine(line: string): unknown {
    const trimmed = line.trim();
    if (!trimmed) {
        return null;
    }
    try {
        return JSON.parse(trimmed);
    } catch {
        return null;
    }
}

/**
 * Checks whether a parsed value is a non-null object.
 *
 * @param {unknown} value - Parsed value.
 * @returns {boolean} True for objects and arrays.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

/**
 * Checks whether a parsed line names a service.
 *
 * @param {unknown} value - Parsed value.
 * @returns {boolean} True if it is an object with a string serviceName.
 */
function hasServiceName(value: unknown): value is Record<string, unknown> {
    return isRecord(value) && typeof value.serviceName === 'string';
}

/**
 * Checks the success shape: `success: true` with a signature.
 *
 * @param {Record<string, unknown>} value - Parsed line.
 * @returns {boolean} True for a success item.
 */
function isSuccessShape(value: Record<string, unknown>): boolean {
    return value.success === true && isSignatureShape(value.signature);
}

/**
 * Checks the failure shape: `success: false` with an error message.
 *
 * @param {Record<string, unknown>} value - Parsed line.
 * @returns {boolean} True for a failure item.
 */
function isFailureShape(value: Record<string, unknown>): boolean {
    return value.success === false && typeof value.error === 'string';
}

/**
 * Checks whether a parsed line is a result of the batch runner, so output that Moodle code printed
 * (a number, or JSON such as `{"success":true}` from code that answers AJAX and dies) is ignored.
 *
 * @param {unknown} value - Parsed value.
 * @returns {boolean} True for a success or failure item.
 */
function isStreamItem(value: unknown): value is BatchStreamItem {
    return hasServiceName(value) && (isSuccessShape(value) || isFailureShape(value));
}

/**
 * Safely parses a single NDJSON line emitted by the PHP batch runner.
 *
 * @param {string} line - Single stdout line text.
 * @returns {BatchStreamItem | null} Parsed item, or null for lines that are not results.
 */
function parseStreamLine(line: string): BatchStreamItem | null {
    const parsed = parseJsonLine(line);
    return isStreamItem(parsed) ? parsed : null;
}

/**
 * Applies parsed stream item into the consolidated batch result.
 *
 * @param {BatchStreamItem | null} item - Stream item or null.
 * @param {BatchExecutionResult} result - Accumulator result.
 */
function applyStreamItem(item: BatchStreamItem | null, result: BatchExecutionResult): void {
    if (!item) {
        return;
    }
    if (item.success) {
        result.signatures.set(item.serviceName, normalizeWebserviceSignature(item.signature));
        return;
    }
    result.errors.set(item.serviceName, { code: resolveErrorCode({ code: item.errorCode }), message: item.error });
}

/**
 * Notifies progress listener of completed item count and active service.
 *
 * @param {BatchExecutionResult} result - Accumulator.
 * @param {number} total - Total items.
 * @param {string} serviceName - Completed service name.
 * @param {BatchProgressListener} [onProgress] - Listener.
 */
function notifyStreamProgress(
    result: BatchExecutionResult,
    total: number,
    serviceName: string,
    onProgress?: BatchProgressListener
): void {
    if (!onProgress) {
        return;
    }
    const completed = result.signatures.size + result.errors.size;
    onProgress(completed, total, serviceName);
}

/**
 * Handles incoming stdout line from the active child process.
 *
 * @param {string} line - Raw line string.
 * @param {BatchExecutionResult} result - Results accumulator.
 * @param {number} [total] - Total batch items.
 * @param {BatchProgressListener} [onProgress] - Progress callback.
 */
function handleIncomingLine(
    line: string,
    result: BatchExecutionResult,
    total?: number,
    onProgress?: BatchProgressListener
): void {
    const item = parseStreamLine(line);
    applyStreamItem(item, result);
    if (item && total) {
        notifyStreamProgress(result, total, item.serviceName, onProgress);
    }
}

/**
 * Checks whether a given service item is still pending extraction.
 *
 * @param {BatchServiceItem} item - Candidate item.
 * @param {BatchExecutionResult} result - Active results.
 * @returns {boolean} True if pending.
 */
function isItemPending(item: BatchServiceItem, result: BatchExecutionResult): boolean {
    return !result.signatures.has(item.serviceName) && !result.errors.has(item.serviceName);
}

/**
 * Computes remaining items that were not completed during batch run.
 *
 * @param {BatchServiceItem[]} items - Original item list.
 * @param {BatchExecutionResult} result - Current results.
 * @returns {BatchServiceItem[]} Pending uncompleted items.
 */
function computeUncompletedItems(
    items: BatchServiceItem[],
    result: BatchExecutionResult
): BatchServiceItem[] {
    return items.filter((item) => isItemPending(item, result));
}

/**
 * Resolves first pending item name.
 *
 * @param {BatchServiceItem[]} uncompleted - Pending items.
 * @returns {string | undefined} First service name or undefined.
 */
function getFirstPendingName(uncompleted: BatchServiceItem[]): string | undefined {
    const first = uncompleted[0];
    return first ? first.serviceName : undefined;
}

/**
 * Pipes JSON serialized batch items to child process stdin stream.
 * Write errors (e.g. EPIPE when PHP dies early) are swallowed; the close handler reports the crash.
 *
 * @param {ChildProcess} child - Child process instance.
 * @param {BatchServiceItem[]} items - Services payload.
 */
function pipeBatchInput(child: ChildProcess, items: BatchServiceItem[]): void {
    child.stdin?.on('error', () => {});
    child.stdin?.end(JSON.stringify(items), 'utf-8');
}

/**
 * Terminates a child process, escalating to SIGKILL if it does not exit promptly.
 *
 * @param {ChildProcess} child - Child process to terminate.
 */
function terminateChild(child: ChildProcess): void {
    child.kill('SIGTERM');
    setTimeout(() => child.kill('SIGKILL'), 300).unref();
}

/**
 * Creates an inactivity watchdog: it fires only when no service completes within timeoutMs.
 *
 * @param {ChildProcess} child - Active child process.
 * @param {number} timeoutMs - Max idle duration in ms between completed services.
 * @param {BatchProcessState} state - Shared process state.
 * @returns {IdleWatchdog} Watchdog controller.
 */
function createIdleWatchdog(child: ChildProcess, timeoutMs: number, state: BatchProcessState): IdleWatchdog {
    let timer: NodeJS.Timeout | null = null;
    const arm = (): void => {
        timer = setTimeout(() => {
            state.timedOut = true;
            terminateChild(child);
        }, timeoutMs);
    };
    const clear = (): void => {
        if (timer) {
            clearTimeout(timer);
        }
    };
    arm();
    return {
        reset: () => {
            clear();
            arm();
        },
        clear
    };
}

/**
 * Marks every pending item as failed when the PHP runner could not be started.
 *
 * @param {Error} error - Spawn error.
 * @param {BatchServiceItem[]} items - Service items.
 * @param {BatchExecutionResult} result - Accumulator.
 */
function handleSpawnFailure(error: Error, items: BatchServiceItem[], result: BatchExecutionResult): void {
    for (const item of computeUncompletedItems(items, result)) {
        result.errors.set(item.serviceName, {
            code: 'INTROSPECTION_FAILED',
            message: `Failed to start PHP batch runner: ${error.message}`
        });
    }
    result.uncompleted = [];
}

/**
 * Marks the stalled service as timed out and queues the remaining ones for isolated fallback.
 *
 * @param {number} timeoutMs - Idle timeout that elapsed.
 * @param {BatchServiceItem[]} items - Service items.
 * @param {BatchExecutionResult} result - Accumulator.
 */
function handleIdleTimeout(timeoutMs: number, items: BatchServiceItem[], result: BatchExecutionResult): void {
    const stalled = getFirstPendingName(computeUncompletedItems(items, result));
    if (stalled) {
        result.errors.set(stalled, {
            code: 'INTROSPECTION_FAILED',
            message: `Execution timed out after ${timeoutMs} ms without progress`
        });
    }
    result.uncompleted = computeUncompletedItems(items, result);
}

/**
 * Handles spawn failures and idle timeouts.
 *
 * @param {BatchProcessState} state - Process state.
 * @param {BatchServiceItem[]} items - Service items.
 * @param {BatchExecutionResult} result - Accumulator.
 * @returns {boolean} True if the process was aborted and has been handled.
 */
function handleAbortedProcess(
    state: BatchProcessState,
    items: BatchServiceItem[],
    result: BatchExecutionResult
): boolean {
    if (state.spawnError) {
        handleSpawnFailure(state.spawnError, items, result);
        return true;
    }
    if (state.timedOut) {
        handleIdleTimeout(state.timeoutMs, items, result);
        return true;
    }
    return false;
}

/**
 * Handles termination of the batch child process. Every service without a result goes to the
 * isolated fallback, including the one the process died on (die(), exit() or a fatal error): all
 * services share the process, so the crash may come from state another service left behind, such
 * as a stub declared by the JIT autoloader for a class that a later service loads for real. If the
 * service also fails in isolation, that failure is its real error.
 *
 * @param {BatchProcessState} state - Process state.
 * @param {BatchServiceItem[]} items - Items array.
 * @param {BatchExecutionResult} result - Result object.
 */
function handleProcessClose(state: BatchProcessState, items: BatchServiceItem[], result: BatchExecutionResult): void {
    if (handleAbortedProcess(state, items, result)) {
        return;
    }
    result.uncompleted = computeUncompletedItems(items, result);
}

/**
 * Creates the initial mutable state of a batch process run.
 *
 * @param {number} timeoutMs - Idle timeout in ms.
 * @returns {BatchProcessState} Fresh state.
 */
function createProcessState(timeoutMs: number): BatchProcessState {
    return { timedOut: false, spawnError: null, settled: false, timeoutMs };
}

/**
 * Executes batch runner process via child_process.spawn.
 *
 * @param {BatchServiceItem[]} items - Service payloads.
 * @param {string} moodlePath - Moodle root path.
 * @param {number} timeoutMs - Idle timeout between completed services.
 * @param {BatchProgressListener} [onProgress] - Progress listener.
 * @param {BatchExtractionOptions} [options] - Runtime options.
 * @returns {Promise<BatchExecutionResult>} Extraction result.
 */
async function runBatchProcess(
    items: BatchServiceItem[],
    moodlePath: string,
    timeoutMs: number,
    onProgress?: BatchProgressListener,
    options?: BatchExtractionOptions
): Promise<BatchExecutionResult> {
    const binary = await getPhpBinary();
    const result = createEmptyBatchResult();
    const state = createProcessState(timeoutMs);

    return new Promise((resolve) => {
        const child = spawn(binary, [getBatchCliExecutorPath(), '--moodle-root', moodlePath], {
            stdio: ['pipe', 'pipe', 'ignore'],
            env: buildPhpEnv(options?.dataroot)
        });
        const watchdog = createIdleWatchdog(child, timeoutMs, state);
        const rl = readline.createInterface({ input: child.stdout! });

        const finalize = (): void => {
            if (state.settled) {
                return;
            }
            state.settled = true;
            watchdog.clear();
            rl.close();
            handleProcessClose(state, items, result);
            resolve(result);
        };

        rl.on('line', (line) => {
            watchdog.reset();
            handleIncomingLine(line, result, items.length, onProgress);
        });
        child.on('error', (err) => {
            state.spawnError = err;
            finalize();
        });
        child.on('close', finalize);

        pipeBatchInput(child, items);
    });
}

/**
 * Formats caught exception into descriptive error message string.
 *
 * @param {unknown} err - Caught exception.
 * @returns {string} Formatted error message.
 */
function formatFallbackError(err: unknown): string {
    if (err instanceof Error) {
        return err.message;
    }
    return String(err);
}

/**
 * Builds the single-service extraction payload for a batch item.
 *
 * @param {BatchServiceItem} item - Service item.
 * @param {string} moodlePath - Root path.
 * @param {BatchExtractionOptions} [options] - Runtime options.
 * @returns {SignatureExtractionPayload} Extraction payload.
 */
function buildFallbackPayload(
    item: BatchServiceItem,
    moodlePath: string,
    options?: BatchExtractionOptions
): SignatureExtractionPayload {
    return {
        moodlePath,
        classFile: item.classFile,
        classname: item.classname,
        methodname: item.methodname,
        dataroot: options?.dataroot
    };
}

/**
 * Executes isolated fallback extraction for a single service item.
 *
 * @param {BatchServiceItem} item - Service item.
 * @param {string} moodlePath - Root path.
 * @param {BatchExecutionResult} result - Target result accumulator.
 * @param {number} [total] - Total batch items count.
 * @param {BatchProgressListener} [onProgress] - Progress listener.
 * @param {BatchExtractionOptions} [options] - Runtime options.
 * @param {number} [timeoutMs] - Per-service timeout.
 */
async function runSingleFallback(
    item: BatchServiceItem,
    moodlePath: string,
    result: BatchExecutionResult,
    total?: number,
    onProgress?: BatchProgressListener,
    options?: BatchExtractionOptions,
    timeoutMs?: number
): Promise<void> {
    try {
        const sig = await extractWebserviceSignature(buildFallbackPayload(item, moodlePath, options), timeoutMs);
        result.signatures.set(item.serviceName, sig);
    } catch (err) {
        result.errors.set(item.serviceName, { code: resolveErrorCode(err), message: formatFallbackError(err) });
    }
    if (total) {
        notifyStreamProgress(result, total, item.serviceName, onProgress);
    }
}

/**
 * Resolves any uncompleted items using isolated single-service extraction with bounded concurrency.
 *
 * @param {BatchServiceItem[]} uncompleted - Uncompleted items list.
 * @param {string} moodlePath - Moodle root path.
 * @param {BatchExecutionResult} result - Target result map.
 * @param {number} timeoutMs - Per-service timeout.
 * @param {BatchProgressListener} [onProgress] - Progress listener.
 * @param {BatchExtractionOptions} [options] - Runtime options.
 */
async function resolveUncompletedViaFallback(
    uncompleted: BatchServiceItem[],
    moodlePath: string,
    result: BatchExecutionResult,
    timeoutMs: number,
    onProgress?: BatchProgressListener,
    options?: BatchExtractionOptions
): Promise<void> {
    const total = result.signatures.size + result.errors.size + uncompleted.length;
    const limit = normalizeConcurrency(options?.concurrency, DEFAULT_FALLBACK_CONCURRENCY);
    await runWithConcurrency(uncompleted, limit, (item) =>
        runSingleFallback(item, moodlePath, result, total, onProgress, options, timeoutMs)
    );
    result.uncompleted = [];
}

/**
 * Creates an empty execution result container.
 *
 * @returns {BatchExecutionResult} Empty result.
 */
function createEmptyBatchResult(): BatchExecutionResult {
    return {
        signatures: new Map(),
        errors: new Map(),
        uncompleted: []
    };
}

/**
 * Executes batch runner process and executes isolated fallback if any uncompleted items remain.
 *
 * @param {BatchServiceItem[]} items - Items to extract.
 * @param {string} moodlePath - Moodle root path.
 * @param {number} timeoutMs - Idle watchdog timeout in ms.
 * @param {BatchProgressListener} [onProgress] - Progress listener.
 * @param {BatchExtractionOptions} [options] - Runtime options.
 * @returns {Promise<BatchExecutionResult>} Result container.
 */
async function processBatchAndFallback(
    items: BatchServiceItem[],
    moodlePath: string,
    timeoutMs: number,
    onProgress?: BatchProgressListener,
    options?: BatchExtractionOptions
): Promise<BatchExecutionResult> {
    const result = await runBatchProcess(items, moodlePath, timeoutMs, onProgress, options);
    await resolveUncompletedViaFallback(result.uncompleted, moodlePath, result, timeoutMs, onProgress, options);
    return result;
}

/**
 * Extracts Web Service signatures in batch streaming mode with isolated safety fallback.
 *
 * @param {BatchServiceItem[]} items - List of resolved service items.
 * @param {string} moodlePath - Root directory path of Moodle instance.
 * @param {number} [timeoutMs=15000] - Max idle time without a completed service before the batch process is aborted.
 * @param {BatchProgressListener} [onProgress] - Optional progress listener.
 * @param {BatchExtractionOptions} [options] - Runtime options (dataroot, fallback concurrency).
 * @returns {Promise<BatchExecutionResult>} Consolidated extraction result.
 */
export async function extractBatchSignatures(
    items: BatchServiceItem[],
    moodlePath: string,
    timeoutMs = 15000,
    onProgress?: BatchProgressListener,
    options?: BatchExtractionOptions
): Promise<BatchExecutionResult> {
    if (items.length === 0) {
        return createEmptyBatchResult();
    }
    return processBatchAndFallback(items, moodlePath, timeoutMs, onProgress, options);
}
