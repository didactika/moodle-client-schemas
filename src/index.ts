export { extractWebservice, ExtractWebserviceOptions } from './webservice-extractor';
export { sanitizeDescription } from './webservice-extractor/utils/description-utils';
export { resolvePrimitiveType } from './webservice-extractor/utils/type-utils';
export {
    WebServiceSchema,
    WebServiceExtractionError,
    ExtractWebserviceResult,
    WebServiceErrorCode,
    InvalidMoodlePathReason,
    WebServiceProgress,
    ProgressOption
} from './webservice-extractor/interfaces/schema-extractor.interfaces';
export {
    WebServiceParametersSchema,
    WebServiceReturnSchema,
    WebServiceObjectSchema,
    WebServiceArraySchema,
    WebServiceValueSchema,
    WebServiceBaseSchema,
    WebServiceSchemaKind,
    PrimitiveType
} from './webservice-extractor/interfaces/signature.interfaces';

// Code emission & generation
export {
    generateWebserviceFiles,
    cleanPreviousWebserviceFiles
} from './generator/generator-pipeline';
export {
    emitWebserviceCode,
    hasRequiredParameters
} from './generator/emitter/ts-code-emitter';
export { emitBarrelCode } from './generator/emitter/barrel-emitter';
export {
    resolveWebserviceFilePath,
    toFullPascalCase
} from './generator/resolver/path-resolver';
export type {
    GeneratedServiceMetadata,
    BarrelEmitterOptions,
    GenerateWebserviceFilesOptions,
    MoodleGeneratorErrorCode,
    MoodleGeneratorErrorOptions
} from './generator/interfaces/generator.interfaces';

// Generator errors
export {
    MoodleGeneratorError,
    formatError,
    mapExtractionErrorToGeneratorError
} from './generator/errors/generator-error';
