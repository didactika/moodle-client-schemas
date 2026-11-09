import { WebServiceExtractionError } from './schema-extractor.interfaces';

export interface MoodleService {
    name: string;
    classname: string;
    type?: string | null;
    // if methodname is null, is '' or not exists default is 'execute'
    methodname: string;
    classpath?: string | null;
    description?: string | null;
    /** Frankenstyle component whose db/services.php declares the service (e.g. 'tool_admin_presets') */
    component?: string;
}

/**
 * A $functions entry whose declaration cannot be read without running PHP.
 */
export interface UnreadableService {
    /** Service name: the key of the $functions entry */
    name: string;
    /** What could not be read, e.g. 'its classname is not a string or ::class literal' */
    reason: string;
}

/**
 * Services declared in one db/services.php file.
 */
export interface ServiceDeclarations {
    services: MoodleService[];
    unreadable: UnreadableService[];
}

/**
 * Services declared across all discovered db/services.php files, plus per-file read errors and one
 * error per declared service that could not be read.
 */
export interface ServiceCollection {
    services: MoodleService[];
    errors: WebServiceExtractionError[];
    unreadable: WebServiceExtractionError[];
}
