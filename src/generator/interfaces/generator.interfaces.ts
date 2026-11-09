import { WebServiceSchema, WebServiceExtractionError } from '../../webservice-extractor/interfaces/schema-extractor.interfaces';
import {
    WebServiceParametersSchema,
    WebServiceReturnSchema,
    WebServiceObjectSchema,
    WebServiceArraySchema,
    WebServiceValueSchema,
    WebServiceBaseSchema,
    WebServiceSchemaKind,
    PrimitiveType
} from '../../webservice-extractor/interfaces/signature.interfaces';

export {
    WebServiceSchema,
    WebServiceParametersSchema,
    WebServiceReturnSchema,
    WebServiceObjectSchema,
    WebServiceArraySchema,
    WebServiceValueSchema,
    WebServiceBaseSchema,
    WebServiceSchemaKind,
    PrimitiveType
};

/**
 * Metadata for a generated webservice client file, used by the barrel generator.
 */
export interface GeneratedServiceMetadata {
    /** Exact webservice name as registered in Moodle (e.g. 'core_course_get_courses') */
    name: string;
    /**
     * Relative import path used verbatim by the barrel (e.g. './core/course/get_courses.webservice.js').
     * Keep the .js extension so the barrel also compiles under moduleResolution NodeNext.
     */
    relativeImportPath: string;
    /** Whether this service has at least one mandatory parameter (VALUE_REQUIRED) */
    hasRequiredParams: boolean;
    /** Optional human-readable description */
    description?: string;
    /** Optional human-readable description of parameters */
    paramsDescription?: string;
    /** Optional human-readable description of returns */
    returnsDescription?: string;
}

/**
 * Options controlling how the central barrel is emitted.
 */
export interface BarrelEmitterOptions {
    /**
     * Module the barrel imports `HttpMethod` and `MoodleResponse<T>` from, and the module whose
     * `MoodleClient` is augmented when `augmentClient` is true (default '@didactika/moodle-client').
     * A relative path is resolved from the barrel file itself.
     */
    importSource?: string;
    /**
     * Emit `declare module "<importSource>" { interface MoodleClient extends GeneratedMoodleServices {} }`,
     * which makes `client.<service>(params)` type-check (default false).
     * Enable it only when that client answers every service name with a function at runtime;
     * otherwise the calls compile and then fail with "is not a function".
     */
    augmentClient?: boolean;
}

/**
 * Options of generateWebserviceFiles.
 */
export type GenerateWebserviceFilesOptions = BarrelEmitterOptions;

/**
 * Structural shape of a schema node. `kind` is optional in the schema types, so the shape is also
 * read from the node itself: `keys` for objects, `content` for arrays and `type` for values.
 */
export type NodeShape = 'object' | 'array' | 'value' | 'unknown';

/**
 * Tells whether a property may be missing: parameters and returned fields follow different rules.
 */
export type OptionalRule = (child: WebServiceReturnSchema) => boolean;

/**
 * Renders a schema node of one shape as a TypeScript type.
 */
export type NodeRenderer = (schema: WebServiceReturnSchema, indentLevel: number, isOptional: OptionalRule) => string;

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

/**
 * Options of a MoodleGeneratorError.
 */
export interface MoodleGeneratorErrorOptions {
    code: MoodleGeneratorErrorCode;
    title: string;
    details: string;
    action: string;
    cause?: unknown;
}

/**
 * Extraction error fields the mapping reads.
 */
export type MappableExtractionError = Pick<WebServiceExtractionError, 'message' | 'serviceName' | 'classname' | 'reason'> & {
    code?: string;
};

/**
 * Builds the generator error options of one extraction error code.
 */
export type ErrorOptionsBuilder = (err: MappableExtractionError, moodlePath?: string) => MoodleGeneratorErrorOptions;
