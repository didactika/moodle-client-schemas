import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { ExtractionRuntime } from '../interfaces/runtime.interfaces';

/**
 * Prepares an isolated, ephemeral runtime for one extraction run. The PHP sandbox reads the Moodle
 * codebase in place (Moodle < 4.0 is normalized for PHP 8 in memory, as each file is included) and
 * writes only into this run's scratch dataroot.
 *
 * @example
 * ```ts
 * const runtime = await prepareExtractionRuntime();
 * try {
 *     // invoke the PHP sandbox with runtime.dataroot
 * } finally {
 *     await disposeExtractionRuntime(runtime);
 * }
 * ```
 *
 * @returns {Promise<ExtractionRuntime>} Prepared runtime.
 */
export async function prepareExtractionRuntime(): Promise<ExtractionRuntime> {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'moodle-client-schemas-'));
    const dataroot = path.join(workDir, 'dataroot');
    try {
        await fs.mkdir(dataroot);
        return { dataroot, workDir };
    } catch (err) {
        await fs.rm(workDir, { recursive: true, force: true });
        throw err;
    }
}

/**
 * Removes every artifact created for an extraction run.
 *
 * @param {ExtractionRuntime | null} runtime - Runtime to dispose.
 * @returns {Promise<void>}
 */
export async function disposeExtractionRuntime(runtime: ExtractionRuntime | null): Promise<void> {
    if (!runtime) {
        return;
    }
    await fs.rm(runtime.workDir, { recursive: true, force: true });
}
