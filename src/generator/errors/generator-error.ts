import {
    WebServiceExtractionError,
    InvalidMoodlePathReason
} from '../../webservice-extractor/interfaces/schema-extractor.interfaces';

/**
 * Standardized error codes for Moodle web service schema generation.
 */
export type MoodleGeneratorErrorCode =
    | 'ERR_PHP_NOT_FOUND'
    | 'ERR_PHP_VERSION_UNSUPPORTED'
    | 'ERR_GIT_NOT_FOUND'
    | 'ERR_NETWORK_DISCONNECTED'
    | 'ERR_ARCHIVE_EXTRACTION_FAILED'
    | 'ERR_CONFIG_INVALID_JSON'
    | 'ERR_CONFIG_MISSING_OUTDIR_LOCAL'
    | 'ERR_CONFIG_FILE_NOT_FOUND'
    | 'ERR_MOODLE_VERSION_UNSUPPORTED'
    | 'ERR_MOODLE_PATH_NOT_FOUND'
    | 'ERR_MOODLE_PATH_NOT_ROOT'
    | 'ERR_MOODLE_PATH_MULTIPLE_INSTANCES'
    | 'ERR_MOODLE_PATH_PERMISSION_DENIED'
    | 'ERR_NO_SERVICES_FOUND'
    | 'ERR_SERVICE_NOT_FOUND'
    | 'ERR_CLASS_NOT_FOUND'
    | 'ERR_INTROSPECTION_FAILED'
    | 'ERR_WRITE_PERMISSION_DENIED';

export interface MoodleGeneratorErrorOptions {
    code: MoodleGeneratorErrorCode;
    title: string;
    details: string;
    action: string;
    cause?: unknown;
}

/**
 * Controlled typed error class for all schema generation failures.
 * Produces structured, emoji-free CLI error messages formatted as:
 *
 * [moodle-client] ERROR: <Title> (<CODE>)
 * Details: <Clear description>
 * Action:  <Exact action the user should take>
 */
export class MoodleGeneratorError extends Error {
    readonly code: MoodleGeneratorErrorCode;
    readonly title: string;
    readonly details: string;
    readonly action: string;

    constructor(options: MoodleGeneratorErrorOptions) {
        super(
            `[moodle-client] ERROR: ${options.title} (${options.code})\n` +
            `Details: ${options.details}\n` +
            `Action:  ${options.action}`
        );
        this.name = 'MoodleGeneratorError';
        this.code = options.code;
        this.title = options.title;
        this.details = options.details;
        this.action = options.action;
        if (options.cause) {
            this.cause = options.cause;
        }
    }

    /**
     * Formats the error into standard CLI output blocks.
     */
    format(): string {
        return (
            `[moodle-client] ERROR: ${this.title} (${this.code})\n` +
            `Details: ${this.details}\n` +
            `Action:  ${this.action}`
        );
    }
}

/**
 * Formats any caught error (MoodleGeneratorError or generic Error) into standard CLI output.
 *
 * @param {unknown} error - Caught error
 * @returns {string} Formatted error string without emojis
 */
export function formatError(error: unknown): string {
    if (error instanceof MoodleGeneratorError) {
        return error.format();
    }
    const message = error instanceof Error ? error.message : String(error);
    return (
        `[moodle-client] ERROR: Generation Failed (ERR_UNKNOWN)\n` +
        `Details: ${message}\n` +
        `Action:  Verify your configuration and system environment.`
    );
}

/**
 * Extraction error fields the mapping reads.
 */
type MappableExtractionError = Pick<WebServiceExtractionError, 'message' | 'serviceName' | 'classname' | 'reason'> & {
    code?: string;
};

type ErrorOptionsBuilder = (err: MappableExtractionError, moodlePath?: string) => MoodleGeneratorErrorOptions;

/**
 * Generator error for each reason of an INVALID_MOODLE_PATH error.
 */
const INVALID_PATH_ERRORS: Record<InvalidMoodlePathReason, Omit<MoodleGeneratorErrorOptions, 'details'>> = {
    NOT_FOUND: {
        code: 'ERR_MOODLE_PATH_NOT_FOUND',
        title: 'Moodle Path Not Found',
        action: 'Verify that the directory specified in "moodlePath" exists on disk.'
    },
    NOT_ROOT: {
        code: 'ERR_MOODLE_PATH_NOT_ROOT',
        title: 'Invalid Moodle Root Directory',
        action: 'Set "moodlePath" to the direct root directory of your Moodle installation containing version.php.'
    },
    MULTIPLE: {
        code: 'ERR_MOODLE_PATH_MULTIPLE_INSTANCES',
        title: 'Multiple Moodle Instances Detected',
        action: 'Specify the exact subdirectory of the desired Moodle instance in "moodlePath".'
    },
    NO_SERVICES: {
        code: 'ERR_NO_SERVICES_FOUND',
        title: 'No Web Services Found',
        action: 'Verify that the Moodle installation is complete and contains standard plugins with db/services.php.'
    }
};

/**
 * Builds the generator error of an INVALID_MOODLE_PATH error, or of an error without a known code.
 *
 * @param {MappableExtractionError} err - Raw extraction error
 * @returns {MoodleGeneratorErrorOptions} Generator error options
 */
const invalidPathError: ErrorOptionsBuilder = (err) => ({
    ...INVALID_PATH_ERRORS[err.reason ?? 'NOT_ROOT'],
    details: err.message
});

/**
 * Generator error for each extraction error code.
 */
const CODE_ERRORS: Record<string, ErrorOptionsBuilder> = {
    PHP_NOT_FOUND: () => ({
        code: 'ERR_PHP_NOT_FOUND',
        title: 'PHP CLI Not Found',
        details: 'PHP CLI was not found on your system PATH.',
        action: 'Install PHP 8.0 or higher and ensure the "php" executable is accessible in your system PATH.'
    }),
    PHP_VERSION_UNSUPPORTED: (err) => ({
        code: 'ERR_PHP_VERSION_UNSUPPORTED',
        title: 'Unsupported PHP Version',
        details: err.message,
        action: 'Upgrade your PHP CLI installation to PHP 8.0 or higher.'
    }),
    PERMISSION_DENIED: (err, moodlePath) => ({
        code: 'ERR_MOODLE_PATH_PERMISSION_DENIED',
        title: 'Moodle Path Permission Denied',
        details: err.message || `Permission denied when accessing Moodle codebase at '${moodlePath ?? ''}'.`,
        action: 'Check read and execute permissions for the current user on the specified Moodle directory.'
    }),
    SERVICE_NOT_FOUND: (err) => ({
        code: 'ERR_SERVICE_NOT_FOUND',
        title: 'Web Service Not Found',
        details: err.message,
        action: 'Check the service names and wildcards passed in "services".'
    }),
    CLASS_NOT_FOUND: (err) => ({
        code: 'ERR_CLASS_NOT_FOUND',
        title: 'Web Service Class Not Found',
        details: err.message,
        action: `Verify that the plugin containing class '${err.classname ?? ''}' is installed and autoloadable in Moodle.`
    }),
    INTROSPECTION_FAILED: (err) => ({
        code: 'ERR_INTROSPECTION_FAILED',
        title: 'Web Service Introspection Failed',
        details: err.message,
        action: 'Check PHP error logs or ensure external function parameters and returns methods execute cleanly without fatal errors.'
    }),
    INVALID_MOODLE_PATH: invalidPathError
};

/**
 * Maps low-level WebServiceExtractionError to standard MoodleGeneratorError. INVALID_MOODLE_PATH
 * errors are told apart by their `reason`, never by the wording of their message.
 *
 * @param {MappableExtractionError} err - Raw extraction error
 * @param {string} [moodlePath] - Target Moodle codebase path
 * @returns {MoodleGeneratorError} Standardized generator error
 */
export function mapExtractionErrorToGeneratorError(
    err: MappableExtractionError,
    moodlePath?: string
): MoodleGeneratorError {
    const build = CODE_ERRORS[err.code ?? ''] ?? invalidPathError;
    return new MoodleGeneratorError(build(err, moodlePath));
}
