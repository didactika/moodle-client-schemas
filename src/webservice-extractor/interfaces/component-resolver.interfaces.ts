/**
 * Where a Moodle version declares its plugin types: lib/components.json (json, 3.8+),
 * lib/classes/component.php (ast, 2.6 - 3.7) or lib/moodlelib.php (trimmed-ast, 2.0 - 2.5).
 */
export type ComponentStrategyType = 'json' | 'ast' | 'trimmed-ast';

/**
 * Configuration options and metadata for a specific component resolution strategy.
 */
export interface StrategyConfig {
    target: string;
    requiresTrimming: boolean;
    type: ComponentStrategyType;
}

/**
 * Raw data structure parsed from Moodle lib/components.json.
 */
export interface MoodleComponentsJson {
    plugintypes?: Record<string, string>;
    subsystems?: Record<string, string | null>;
}

/**
 * Raw data structure parsed from Moodle db/subplugins.json files.
 */
export interface MoodleSubpluginsJson {
    plugintypes?: Record<string, string>;
    subplugintypes?: Record<string, string>;
}

/**
 * Segregated registry storing Moodle plugin types and core subsystems independently.
 */
export interface ComponentMapRegistry {
    plugintypes: Map<string, string>;
    subsystems: Map<string, string>;
}

/**
 * Alias for ComponentMapRegistry.
 */
export type ComponentRegistry = ComponentMapRegistry;
