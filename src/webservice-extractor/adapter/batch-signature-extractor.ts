import readline from 'readline';
import { spawn, ChildProcess } from 'child_process';
import {
    BatchServiceItem,
    BatchStreamItem,
    BatchExecutionResult,
    BatchProcessState,
    BatchProgressListener,
    IdleWatchdog,
    BatchRunContext,
    BatchRound,
    BatchRoundPlan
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

/** Time a batch process may take to boot the Moodle sandbox before its first service starts. */
const PHP_STARTUP_TIMEOUT_MS = 60000;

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
 * Creates an inactivity watchdog: it fires only when no service completes within timeoutMs. Until
 * the runner prints its first line (the `ready` line once Moodle has booted), it allows
 * PHP_STARTUP_TIMEOUT_MS instead, so a slow boot does not count against the first service.
 *
 * @param {ChildProcess} child - Active child process.
 * @param {number} timeoutMs - Max idle duration in ms between completed services.
 * @param {BatchProcessState} state - Shared process state.
 * @returns {IdleWatchdog} Watchdog controller.
 */
function createIdleWatchdog(child: ChildProcess, timeoutMs: number, state: BatchProcessState): IdleWatchdog {
    let timer: NodeJS.Timeout | null = null;
    const arm = (ms: number): void => {
        timer = setTimeout(() => {
            state.timedOut = true;
            terminateChild(child);
        }, ms);
    };
    const clear = (): void => {
        if (timer) {
            clearTimeout(timer);
        }
    };
    arm(Math.max(timeoutMs, PHP_STARTUP_TIMEOUT_MS));
    return {
        reset: () => {
            clear();
            arm(timeoutMs);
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
 * Handles termination of the batch child process, leaving in `uncompleted` every service without
 * a result. That includes the one the process died on (die(), exit() or a fatal error), which is
 * not reported as failed: all services share the process, so the crash may come from state another
 * service left behind, such as a stub declared by the JIT autoloader for a class that a later
 * service loads for real. It is retried alone, and if it also fails there, that is its real error.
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
 * Counts the services that already have a result.
 *
 * @param {BatchExecutionResult} result - Accumulator.
 * @returns {number} Signatures plus errors.
 */
function countResults(result: BatchExecutionResult): number {
    return result.signatures.size + result.errors.size;
}

/**
 * Summarizes how a batch process ended.
 *
 * @param {BatchProcessState} state - Process state.
 * @param {BatchExecutionResult} result - Accumulator, with the pending services of this process.
 * @param {number} resultsBefore - Results counted before the process started.
 * @returns {BatchRound} Outcome of the process.
 */
function describeRound(state: BatchProcessState, result: BatchExecutionResult, resultsBefore: number): BatchRound {
    return {
        pending: result.uncompleted,
        crashed: !state.timedOut && result.uncompleted.length > 0,
        progressed: countResults(result) > resultsBefore
    };
}

/**
 * Executes batch runner process via child_process.spawn.
 *
 * @param {BatchServiceItem[]} items - Service payloads.
 * @param {BatchRunContext} ctx - Settings and accumulator shared by every process of the extraction.
 * @returns {Promise<BatchRound>} How the process ended.
 */
async function runBatchProcess(items: BatchServiceItem[], ctx: BatchRunContext): Promise<BatchRound> {
    const binary = await getPhpBinary();
    const { result } = ctx;
    const state = createProcessState(ctx.timeoutMs);
    const resultsBefore = countResults(result);

    return new Promise((resolve) => {
        const child = spawn(binary, [getBatchCliExecutorPath(), '--moodle-root', ctx.moodlePath], {
            stdio: ['pipe', 'pipe', 'ignore'],
            env: buildPhpEnv(ctx.options?.dataroot)
        });
        const watchdog = createIdleWatchdog(child, ctx.timeoutMs, state);
        const rl = readline.createInterface({ input: child.stdout! });

        const finalize = (): void => {
            if (state.settled) {
                return;
            }
            state.settled = true;
            watchdog.clear();
            rl.close();
            handleProcessClose(state, items, result);
            resolve(describeRound(state, result, resultsBefore));
        };

        rl.on('line', (line) => {
            watchdog.reset();
            handleIncomingLine(line, result, ctx.total, ctx.onProgress);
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
 * Runs batch processes until no service is left, then retries alone the services a process died
 * on or that a process without any result left.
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
    const result = createEmptyBatchResult();
    const ctx: BatchRunContext = { moodlePath, timeoutMs, result, total: items.length, onProgress, options };
    const isolated = await runBatchRounds(items, ctx);
    await resolveUncompletedViaFallback(isolated, moodlePath, result, timeoutMs, onProgress, options);
    return result;
}

/**
 * Decides where the services a batch process left go next, so a crash costs one isolated
 * process instead of one per remaining service:
 * - the process gave no result (e.g. Moodle could not boot): every service is retried alone;
 * - it died on a service: that one is retried alone, the rest go to a new batch process;
 * - it timed out (the stalled service is already reported): the rest go to a new batch process.
 * Each new batch process starts with fewer services, so the rounds always end.
 *
 * @param {BatchRound} round - How the last batch process ended.
 * @returns {BatchRoundPlan} Services for the next batch process and for isolated retries.
 */
function planNextRound(round: BatchRound): BatchRoundPlan {
    if (!round.progressed) {
        return { batch: [], isolated: round.pending };
    }
    if (round.crashed) {
        return { batch: round.pending.slice(1), isolated: round.pending.slice(0, 1) };
    }
    return { batch: round.pending, isolated: [] };
}

/**
 * Runs batch processes until every service has a result or is left for an isolated retry.
 *
 * @param {BatchServiceItem[]} items - Items to extract.
 * @param {BatchRunContext} ctx - Settings and accumulator shared by every process.
 * @returns {Promise<BatchServiceItem[]>} Services to retry one per process.
 */
async function runBatchRounds(items: BatchServiceItem[], ctx: BatchRunContext): Promise<BatchServiceItem[]> {
    const isolated: BatchServiceItem[] = [];
    let pending = items;
    while (pending.length > 0) {
        const plan = planNextRound(await runBatchProcess(pending, ctx));
        isolated.push(...plan.isolated);
        pending = plan.batch;
    }
    return isolated;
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
