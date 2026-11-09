import { WebServiceParametersSchema, WebServiceReturnSchema } from './signature.interfaces';

/**
 * Error code classification for extraction and environment failures.
 */
export type WebServiceErrorCode =
    | 'INVALID_MOODLE_PATH'
    | 'PHP_NOT_FOUND'
    | 'PHP_VERSION_UNSUPPORTED'
    | 'SERVICE_NOT_FOUND'
    | 'CLASS_NOT_FOUND'
    | 'INTROSPECTION_FAILED'
    | 'PERMISSION_DENIED';

/**
 * Detailed failure information reported during environment validation or single service extraction.
 */
export interface WebServiceExtractionError {
    /** Target Web Service function name (e.g. 'core_user_get_users') if applicable */
    serviceName?: string;
    /** Target PHP class name if applicable */
    classname?: string;
    /** Target PHP class file path if applicable */
    classFile?: string;
    /** Standardized error category code */
    code?: WebServiceErrorCode;
    /** Why `moodlePath` was rejected, on INVALID_MOODLE_PATH errors */
    reason?: InvalidMoodlePathReason;
    /** Human-readable explanation of what failed */
    message: string;
    /** Raw underlying error message or stack trace */
    cause?: string;
}

/**
 * Why `moodlePath` was rejected:
 * - `NOT_FOUND`: it does not exist;
 * - `NOT_ROOT`: it is not a Moodle root (a file, a folder without version.php, the parent of one
 *   Moodle codebase, or a folder that cannot be read);
 * - `MULTIPLE`: it contains several Moodle codebases;
 * - `NO_SERVICES`: no db/services.php was found in it.
 */
export type InvalidMoodlePathReason = 'NOT_FOUND' | 'NOT_ROOT' | 'MULTIPLE' | 'NO_SERVICES';

/**
 * Normalized schema contract for a single extracted Moodle Web Service.
 */
export interface WebServiceSchema {
    /** Web Service function name (e.g. 'core_user_get_users') */
    name: string;
    /**
     * Frankenstyle component whose db/services.php declares the service: `<type>_<name>` for a plugin
     * (e.g. 'tool_admin_presets'), 'core' for lib/db/services.php
     */
    component?: string;
    /** Human-readable description extracted from services.php or docblocks */
    description?: string;
    /** Parameter structure schema (maps to external_function_parameters) */
    parameters: WebServiceParametersSchema | null;
    /** Return structure schema (maps to external_description) */
    returns: WebServiceReturnSchema | null;
}

/**
 * Combined output contract returned by extractWebservice.
 */
export interface ExtractWebserviceResult {
    /** List of successfully extracted Web Service schemas */
    schemas: WebServiceSchema[];
    /** List of errors encountered during environment validation or individual service extraction */
    errors: WebServiceExtractionError[];
}

/**
 * Progress status snapshot emitted during web service schema extraction.
 */
export interface WebServiceProgress {
    /** Total number of services discovered for extraction */
    total: number;
    /** Number of services successfully or error-completed */
    completed: number;
    /** Current web service name being processed */
    currentService?: string;
    /** Percentage completed from 0 to 100 */
    percent: number;
    /** Formatted estimated time of arrival string (e.g. '~3s left') */
    eta: string;
}

/**
 * Progress option: boolean to show console loading card with ETA, or callback function.
 */
export type ProgressOption = boolean | ((progress: WebServiceProgress) => void);

/**
 * Options for extracting web services.
 */
export interface ExtractWebserviceOptions {
    /** Root directory path of the target Moodle codebase */
    moodlePath: string;
    /**
     * Filter list of webservices to extract.
     * Pass ['*'] or omit to extract all available webservices.
     * Supports exact service names or wildcard patterns (e.g. 'core_user_*').
     */
    services?: string[];
    /** Maximum number of concurrent isolated PHP fallback processes (default: 8) */
    concurrency?: number;
    /**
     * Maximum time in milliseconds the PHP sandbox may spend on a single service without progress
     * (default: 15000). Services left pending after a stall continue in a new batch process.
     */
    timeout?: number;
    /**
     * Enable terminal progress loading card with ETA, or provide a custom progress callback.
     * Set to true to print a live terminal card with progress bar and ETA.
     */
    progress?: ProgressOption;
}
