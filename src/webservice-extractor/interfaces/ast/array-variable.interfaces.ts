import { Entry, Node, Assign } from 'php-parser';

/**
 * Statically tracked value of a PHP array variable while a file's statements are replayed.
 */
export interface TrackedArrayState {
    /** Name of the tracked variable, without the leading '$' (e.g. 'functions') */
    variableName: string;
    /** Current entries keyed by their string key, in PHP insertion order */
    entries: Map<string, Entry>;
}

/**
 * Replays one kind of statement against the tracked state.
 */
export type StatementHandler = (node: Node, state: TrackedArrayState) => void;

/**
 * Applies one assignment operator to the tracked variable.
 */
export type AssignHandler = (assign: Assign, state: TrackedArrayState) => void;
