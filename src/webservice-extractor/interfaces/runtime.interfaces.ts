import { WebServiceExtractionError } from './schema-extractor.interfaces';

/**
 * Ephemeral per-extraction runtime prepared before invoking the PHP sandbox.
 */
export interface ExtractionRuntime {
    /** Scratch dataroot exported to PHP through MOODLE_SCHEMAS_DATAROOT */
    dataroot: string;
    /** Temporary directory owning every artifact of this run; removed on disposal */
    workDir: string;
}

/**
 * Optional runtime settings forwarded to the batch signature extractor.
 */
export interface BatchExtractionOptions {
    /** Scratch dataroot exported to PHP through MOODLE_SCHEMAS_DATAROOT */
    dataroot?: string;
    /** Maximum number of concurrent isolated fallback PHP processes */
    concurrency?: number;
}

/**
 * Outcome of checking the PHP CLI the sandbox runs on.
 */
export interface PhpValidationResult {
    valid: boolean;
    error?: WebServiceExtractionError;
    binaryPath?: string;
    /** Detected PHP version encoded as major * 100 + minor (e.g. 804 for PHP 8.4). */
    version?: number;
}
